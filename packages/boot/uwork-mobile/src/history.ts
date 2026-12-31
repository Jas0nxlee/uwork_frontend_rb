/** Restrict mobile history to human messages and visible model text in a bounded Session page. */
import { z } from 'zod'
import type { SessionHistoryRecord } from '@deepseek-ai/dsh-api-session-controller'
import { CoworkTurnOutcome as Outcome, MOBILE_MESSAGE_CHARS, phoneCopy, type CoworkMessage } from './protocol.ts'
import { phoneReplyText, truncateRedactedChars } from './redact.ts'

const visibleText = z.object({ type: z.literal('text'), text: z.string(), hidden: z.literal(false).optional() })
const message = z.object({ id: z.string(), content: z.array(z.unknown()), hidden: z.literal(false).optional() })
const user = message.extend({
  role: z.literal('user'),
  source: z.object({ kind: z.literal('user'), rpcId: z.string().optional(), principal: z.never().optional() }),
})
// These Host inputs accompany a person's turn without creating a phone command.
const context = message.extend({
  role: z.literal('user'),
  source: z.object({
    kind: z.enum(['output-continuation', 'runtime-context', 'skill-catalog', 'latest-reminder', 'agent-instructions',
      'time-context', 'tmux-context', 'todo-reminder']),
    principal: z.never().optional(),
  }),
})
const assistant = z.object({
  message: message.extend({ role: z.literal('assistant'), source: z.object({ kind: z.literal('model') }) }),
})
const ending = z.object({ reason: z.object({ kind: z.string() }) })

function textOf(blocks: readonly unknown[]): string {
  const text: string[] = []
  for (const block of blocks) {
    const part = visibleText.safeParse(block)
    if (part.success) text.push(part.data.text)
  }
  return text.join('')
}

/**
 * Select human turns and visible text. Continued segments share the original reply id.
 * Output-limit guidance uses the last joined reply after filtering. A page without
 * that reply keeps the manual continuation hint. Status rows never enter model history.
 * @param records - A message-aligned page for one authorized direct Session.
 * @returns Sanitized, sequence-addressed display messages.
 */
export function phoneHistory(records: readonly SessionHistoryRecord[]): CoworkMessage[] {
  const rows: CoworkMessage[] = []
  let active: CoworkMessage | undefined
  let reply: CoworkMessage | undefined
  let continuing: CoworkMessage | undefined
  function finishReply(): string | undefined {
    continuing = undefined
    if (!reply) return undefined
    const content = phoneReplyText(reply.content, MOBILE_MESSAGE_CHARS)
    if (content) rows.push({ ...reply, content })
    reply = undefined
    return content
  }
  for (const { event } of records) {
    if (event.type === 'turn/start') {
      finishReply()
      active = undefined
    } else if (event.type === 'user/message') {
      const internal = context.safeParse(event.data)
      if (active && internal.success) {
        if (internal.data.source.kind === 'output-continuation') {
          continuing = { type: 'assistant', id: `continuing:${event.seq}`, ordinal: event.seq,
            timestamp: event.time, content: phoneCopy.continuing, metadata: { continuing: true } }
        }
        continue
      }
      finishReply()
      const input = user.safeParse(event.data)
      if (!input.success) {
        active = undefined
        continue
      }
      const { id, content, source } = input.data
      active = { type: 'user', id, ordinal: event.seq, timestamp: event.time,
        content: truncateRedactedChars(textOf(content), MOBILE_MESSAGE_CHARS),
        ...(source.rpcId ? { metadata: { requestId: source.rpcId } } : {}) }
      rows.push(active)
    } else if (active && event.type === 'assistant/message') {
      const parsed = assistant.safeParse(event.data)
      if (!parsed.success) continue
      const { id, content } = parsed.data.message
      // A continuation can split a credential or a private thought across two messages.
      if (!continuing) finishReply()
      continuing = undefined
      reply ??= { type: 'assistant', id, ordinal: event.seq, timestamp: event.time, content: '' }
      reply.content += textOf(content)
    } else if (active && event.type === 'turn/end') {
      const finalText = finishReply()
      const kind = ending.safeParse(event.data).data?.reason.kind
      const stopped = kind === 'aborted' || kind === 'interrupted' || kind === 'max-tokens'
      const failure = stopped ? Outcome.Stopped : Outcome.Failed
      const turnOutcome = kind === 'completed' ? Outcome.Completed : failure
      active.metadata = { ...active.metadata, turnOutcome }
      const last = rows.at(-1)
      if (last?.type === 'assistant') last.metadata = { turnOutcome }
      if (kind === 'max-tokens') {
        rows.push({ type: 'assistant', id: `output-limit:${event.seq}`, ordinal: event.seq,
          timestamp: event.time, content: finalText === '' ? phoneCopy.outputLimitNoText : phoneCopy.outputLimit })
      }
      active = undefined
    }
  }
  const pending = continuing
  finishReply()
  if (pending) rows.push(pending)
  return rows.slice(-60)
}
