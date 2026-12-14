/** Restrict mobile history to human messages and visible model text in a bounded Session page. */
import { z } from 'zod'
import type { SessionHistoryRecord } from '@deepseek-ai/dsh-api-session-controller'
import { CoworkTurnOutcome as Outcome, type CoworkMessage } from './protocol.ts'
import { truncateRedactedChars } from './redact.ts'

const visibleText = z.object({ type: z.literal('text'), text: z.string(), hidden: z.literal(false).optional() })
const message = z.object({ id: z.string(), content: z.array(z.unknown()), hidden: z.literal(false).optional() })
const user = message.extend({
  role: z.literal('user'),
  source: z.object({ kind: z.literal('user'), rpcId: z.string().optional(), principal: z.never().optional() }),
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
  return truncateRedactedChars(text.join(''), 32 * 1024)
}

/**
 * Select human turns and their visible text, omitting tool outputs, approval data, thoughts and background inputs.
 * @param records - A message-aligned page for one authorized direct Session.
 * @returns Sanitized, sequence-addressed display messages.
 */
export function phoneHistory(records: readonly SessionHistoryRecord[]): CoworkMessage[] {
  const rows: CoworkMessage[] = []
  let active: CoworkMessage | undefined
  for (const { event } of records) {
    if (event.type === 'turn/start') {
      active = undefined
    } else if (event.type === 'user/message') {
      const input = user.safeParse(event.data)
      if (!input.success) {
        active = undefined
        continue
      }
      const { id, content, source } = input.data
      active = { type: 'user', id, ordinal: event.seq, timestamp: event.time, content: textOf(content),
        ...(source.rpcId ? { metadata: { requestId: source.rpcId } } : {}) }
      rows.push(active)
    } else if (active && event.type === 'assistant/message') {
      const parsed = assistant.safeParse(event.data)
      if (!parsed.success) continue
      const { id, content } = parsed.data.message
      const text = textOf(content)
      if (text.trim()) rows.push({ type: 'assistant', id, ordinal: event.seq, timestamp: event.time, content: text })
    } else if (active && event.type === 'turn/end') {
      const kind = ending.safeParse(event.data).data?.reason.kind
      const stopped = kind === 'aborted' || kind === 'interrupted'
      const failure = stopped ? Outcome.Stopped : Outcome.Failed
      const turnOutcome = kind === 'completed' ? Outcome.Completed : failure
      active.metadata = { ...active.metadata, turnOutcome }
      const last = rows.at(-1)
      if (last?.type === 'assistant') last.metadata = { turnOutcome }
      active = undefined
    }
  }
  return rows.slice(-60)
}
