import { z } from 'zod'

import {
  CoworkSessionStatusValue as Status, desktopRequestId, CoworkTurnOutcome as Outcome, UWORK_PROVIDER_ID, type UworkModel,
  type CoworkMessage, type CoworkSession,
} from './protocol.ts'
import { truncateRedactedChars } from './redact.ts'

// UWork_frontend 33cede2c, packages/shared/src/zcode-protocol-v4/{rows,snapshot}.ts.
const Role = { User: 'user', Assistant: 'assistant' } as const
const Kind = { Header: 'turnHeader', User: 'userInput', Assistant: 'assistantText' } as const
const Phase = {
  Draft: 'draft', Running: 'running', Done: 'completedSuccess', Stopped: 'completedInterrupted', Error: 'error',
} as const
const TextState = { Streaming: 'streaming', Done: 'complete', Stopped: 'interrupted', Failed: 'failed' } as const
const unsupported = { allowed: false, reasonCode: 'guard.unsupported' } as const
const absent: null = null
const NoReasoning = 'none'
const MAX_ROWS = 160
const MAX_TEXT = 96 * 1024
const MAX_MESSAGE = 32 * 1024
const prefix = desktopRequestId('')
const commandId = z.uuid()

// A phone command may have a UUIDv7 while SQLite assigns its user row a
// separate ID. Only the validated command ID reconciles the optimistic input.
function sourceCommandId(message: CoworkMessage) {
  const request = message.metadata?.requestId
  if (typeof request !== 'string' || !request.startsWith(prefix)) return message.id
  const parsed = commandId.safeParse(request.slice(prefix.length))
  return parsed.success ? parsed.data : message.id
}

function outcome(message?: CoworkMessage) {
  if (message?.metadata?.turnOutcome === Outcome.Stopped) return Phase.Stopped
  if (message?.metadata?.turnOutcome === Outcome.Failed) return Phase.Error
  return Phase.Done
}

function replyText(message: CoworkMessage, limit: number) {
  const { type, content, metadata } = message
  if (type !== Role.Assistant || metadata?.isThinking || metadata?.hidden || metadata?.toolUseId
    || !content.trim() || content.trim() === 'NO_REPLY') return ''
  const visible = content.replace(/<think(?:ing)?\b[^>]*>[\s\S]*?(?:<\/think(?:ing)?>|$)/giu, '')
  return truncateRedactedChars(visible, limit)
}

function base(message: CoworkMessage, turnId: string, rowId: number) {
  return {
    rowId, turnId, productTurnId: turnId, entityId: message.id, visibility: 'visible',
    createdAt: message.timestamp, createdAtSeq: rowId,
  }
}
type Row = ReturnType<typeof base> & (
  | { kind: typeof Kind.Header; origin: string; executionKind: string; sourceCommandId: string; state: string; startedAt: number }
  | { kind: typeof Kind.User; origin: string; sourceCommandId: string; text: string }
  | { kind: typeof Kind.Assistant; state: string; text: string }
)

interface Snapshot {
  readonly protocolVersion: number
  readonly sessionId: string
  readonly logEpoch: string
  readonly seq: number
  readonly revision: number
  readonly control: { activeWorks: readonly { foregroundExecutionId: string; sourceCommandId: string; startedAt: number; kind: string }[] }
    & Record<string, unknown>
  readonly config: { modelSelection?: { providerId: string; modelId: string; options: { reasoningLevel: string } } }
    & Record<string, unknown>
  readonly inputRouting: { mode: string; reasonCode?: string }
  readonly availability: Readonly<Record<string, { allowed: boolean; reasonCode?: string }>>
  readonly rows: ReturnType<typeof conversationRows>
  readonly [field: string]: unknown
}

function conversationRows(session: CoworkSession, phase: string) {
  const { messages, messagesOffset = 0 } = session
  const rows: Row[] = []
  let remaining = MAX_TEXT
  // Reserve the user's rows before taking the latest replies of each turn. IDs
  // come from the stored ordinal, so loading a different tail keeps them stable.
  for (let end = messages.length; end > 0 && remaining && rows.length <= MAX_ROWS - 2;) {
    let start = end - 1
    while (start >= 0 && messages[start]?.type !== Role.User) start--
    const user = messages[start]
    const turnId = user?.id ?? messages[0]?.id
    if (turnId === undefined) break
    const state = end === messages.length ? phase : outcome(user)
    const input = user ? truncateRedactedChars(user.content, Math.min(MAX_MESSAGE, remaining)) : ''
    remaining -= input.length
    for (let i = end - 1; i > start && remaining && rows.length < MAX_ROWS - 2; i--) {
      const msg = messages[i]
      if (!msg) continue
      const text = replyText(msg, Math.min(MAX_MESSAGE, remaining))
      if (!text.trim()) continue
      const failed = msg.metadata?.isError || outcome(msg) === Phase.Error
      let textState: typeof TextState[keyof typeof TextState] = TextState.Done
      if (failed) textState = TextState.Failed
      else if (state === Phase.Running && msg.metadata?.isStreaming) textState = TextState.Streaming
      else if (outcome(msg) === Phase.Stopped) textState = TextState.Stopped
      rows.push({
        ...base(msg, turnId, (msg.ordinal ?? (messagesOffset + i)) * 2 + 2), kind: Kind.Assistant, text,
        state: textState,
      })
      remaining -= text.length
    }
    // A paged history can start in the middle of an assistant response.
    if (!user) break
    const rowId = (user.ordinal ?? (messagesOffset + start)) * 2 + 1
    const command = sourceCommandId(user)
    rows.push({
      ...base(user, turnId, rowId + 1), kind: Kind.User, origin: 'realUser', sourceCommandId: command, text: input,
    }, {
      ...base(user, turnId, rowId), kind: Kind.Header, entityId: 'turn:' + user.id,
      origin: Kind.User, executionKind: 'agent', sourceCommandId: command, startedAt: user.timestamp,
      state: state === Phase.Error ? TextState.Failed : state,
    })
    end = start
  }
  rows.reverse()
  return { window: rows, totalCount: rows.length, firstRowId: rows[0]?.rowId ?? null }
}

/**
 * Build the supported text-only conversation projection and foreground stop target.
 * @param session - One verified Session or unsent draft.
 * @param modelId - Visible enterprise model id.
 * @param logEpoch - Current subscription epoch.
 * @param seq - Snapshot sequence.
 * @param draft - Whether this is an unsent draft.
 * @param model - Managed model metadata.
 * @returns Bounded conversation snapshot.
 */
export function conversationSnapshot(session: CoworkSession, modelId: string, logEpoch: string,
  seq: number, draft: boolean, model?: UworkModel): Snapshot {
  const lastUser = session.messages.findLast(m => m.type === Role.User)
  let phase: typeof Phase[keyof typeof Phase] = outcome(lastUser)
  if (draft) phase = Phase.Draft
  else if (session.status === Status.Running) phase = Phase.Running
  else if (session.status === Status.Error) phase = Phase.Error
  const running = phase === Phase.Running
  const target = running && lastUser?.id && (session.foregroundExecutionId === undefined
    || session.foregroundExecutionId === lastUser.id) ? lastUser : undefined
  const config = model?.id === modelId ? model.thinkingConfig : undefined
  const thoughtLevels: string[] = config?.options.map(option => option.level) ?? [NoReasoning]
  const thought = session.thinkingLevel && thoughtLevels.includes(session.thinkingLevel)
    ? session.thinkingLevel : config?.defaultLevel ?? NoReasoning
  const providerId = UWORK_PROVIDER_ID
  return {
    protocolVersion: 1, sessionId: session.id, logEpoch, seq, revision: seq,
    control: {
      phase, sessionEnded: phase === Phase.Done || phase === Phase.Stopped,
      canStop: !!target, stopState: target ? 'stoppable' : 'idle',
      stopTargetKind: target ? Role.Assistant : 'unknown',
      activeWorks: target ? [{
        kind: 'primaryTurn', foregroundExecutionId: target.id, sourceCommandId: sourceCommandId(target), startedAt: target.timestamp,
      }] : [],
      lastError: absent, apiRetry: absent,
    },
    availability: {
      fork: unsupported, compact: unsupported, switchModelConfig: draft ? { allowed: true } : unsupported,
      setFollowupMode: unsupported,
      queueEdit: unsupported, sendQueuedNow: unsupported, pauseGoal: unsupported, resumeGoal: unsupported, rewindFiles: unsupported,
    },
    inputRouting: running ? { mode: 'reject', reasonCode: 'guard.busy' } : { mode: 'startNow' },
    meta: { title: truncateRedactedChars(session.title, 512), titleSource: session.title ? 'custom' : 'default' },
    config: {
      provider: providerId, model: modelId, thought, thoughtLevels, followupMode: 'queue', mode: 'build',
      ...(modelId ? { modelSelection: { providerId, modelId, options: { reasoningLevel: thought } } } : {}),
    },
    modelTransition: absent,
    usage: { contextWindow: absent, cumulative: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } },
    queue: { items: [], autoDrain: false }, pendingInteractions: [], pendingCommands: [], backgroundWorks: [],
    goal: absent, plan: absent, workspaceHookAdmission: absent,
    rows: draft ? { window: [] as Row[], totalCount: 0, firstRowId: absent } : conversationRows(session, phase),
  } as const
}
