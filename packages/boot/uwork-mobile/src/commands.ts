import { MobileError, AgentId, CoworkSessionStatusValue, UWORK_PROVIDER_ID, type CoworkSession } from './protocol.ts'
import { createHash, randomUUID } from 'node:crypto'

import { z } from 'zod'

import type { MobileRuntime } from './data.ts'

/** Supported task operations. Delete and model changes are limited to unsent drafts. */
export const Command = {
  Create: 'createSession', Send: 'sendText', Delete: 'deleteSession', Stop: 'stop', Model: 'switchModelConfig',
} as const
const Decision = { Accepted: 'accepted', Rejected: 'rejected', Failed: 'failed' } as const
const key = z.object({ sessionId: z.string().min(1).max(256).nullable(), commandId: z.uuid() })
const envelope = key.extend({
  clientId: z.string().min(1).max(256), type: z.string().min(1).max(128), payload: z.unknown(),
})
const query = z.object({ commands: z.array(key.extend({ commandId: z.string().min(1).max(256) })).max(64) })
const selection = z.object({
  providerId: z.literal(UWORK_PROVIDER_ID), modelId: z.string().min(1).max(256),
  options: z.object({ reasoningLevel: z.string().optional() }).optional(),
})
const mode = z.literal('build').optional()
const input = z.object({
  text: z.string().trim().min(1).max(32000).refine(text => !text.includes('\0') && !text.startsWith('/')),
  attachments: z.array(z.never()).optional(),
  modelSelection: selection.optional(), mode, planEnabled: z.literal(false).optional(),
  requestedDelivery: z.literal('startNow').optional(), modelExecution: z.never().optional(),
  context_refs: z.array(z.never()).optional(), source: z.never().optional(),
})
const forbidden = { expertId: z.never().optional(), agentId: z.never().optional(), agentPreset: z.never().optional(),
  permission: z.never().optional(), permissionMode: z.never().optional(), cwd: z.never().optional() }
const create = z.object({
  ...forbidden,
  workspaceId: z.string(), config: z.object({
    ...forbidden,
    modelSelection: selection.optional(), provider: z.literal(UWORK_PROVIDER_ID).optional(),
    model: z.string().optional(), thought: z.string().optional(), mode, planEnabled: z.literal(false).optional(),
  }).optional(), firstInput: input.optional(), sessionId: z.never().optional(),
  additionalDirectories: z.array(z.never()).optional(), mcpServers: z.array(z.never()).optional(),
})

type Envelope = z.infer<typeof envelope>
/** One safe decision for a phone command and its retries. */
export interface Ack {
  commandId: string
  revisionAtDecision: number
  status: typeof Decision[keyof typeof Decision]
  reasonCode?: string
  result?: unknown
}

function blank(id: string, cwd: string, model: string): CoworkSession {
  const now = Date.now()
  return {
    id, cwd, agentId: AgentId.Main, status: CoworkSessionStatusValue.Idle, modelOverride: UWORK_PROVIDER_ID + '/' + model,
    title: '', pinned: false, messages: [], messagesOffset: 0,
    scheduledTaskId: null, createdAt: now, updatedAt: now,
  }
}

// Keep retries and in-memory composer drafts scoped to one explicit desktop opt-in.
// A phone never chooses the Session id or passes arbitrary arguments to a desktop command.
/**
 * Keep drafts and accepted command receipts across socket replacement.
 * @param data - Employee-bound desktop operations.
 * @returns Dispatcher and replay lookup for this opt-in.
 */
export function createCommands(data: MobileRuntime): MobileCommands {
  const drafts = new Map<string, { projectId: string; session: CoworkSession }>()
  const inFlight = new Set<string>()
  const history = new Map<string, { hash: string; result: Promise<Ack> }>()
  const bucket = (path: string, client: string, item: z.infer<typeof key>) =>
    JSON.stringify([path, client, item.sessionId, item.commandId])
  function level(model: string, thought?: string) {
    const available = data.models().find(m => m.id === model)
    if (!available) throw new MobileError('Unavailable model')
    const config = available.thinkingConfig
    if (!thought) return config?.defaultLevel
    if (!config && thought === 'none') return undefined
    const selected = config?.options.find(o => o.level === thought)
    if (!selected) throw new MobileError('Unsupported model option')
    return selected.level
  }

  const projectAt = (path: string) => data.workspaces().find(w => w.workspacePath === path)
  function reserveDraftSlot() {
    if (drafts.size < 32) return
    const owners = new Map(data.workspaces().map(w => [w.workspacePath, w.projectId]))
    for (const [id, draft] of drafts) {
      const owner = owners.get(draft.session.cwd)
      if (owner && owner !== draft.projectId && !inFlight.has(id)) {
        drafts.delete(id)
        return
      }
    }
    throw new MobileError('Draft limit')
  }

  function read(path: string, id: string) {
    const draft = drafts.get(id)
    if (draft && (draft.session.cwd !== path || draft.projectId !== projectAt(path)?.projectId)) throw new MobileError('Task unavailable')
    const session = draft?.session ?? data.session(path, id)
    const model = session.modelOverride
      ? data.models().find(m => UWORK_PROVIDER_ID + '/' + m.id === session.modelOverride)?.id ?? ''
      : data.defaultModel()
    return { session, draft: !!draft, model }
  }

  async function perform(path: string, cmd: Envelope, check: () => void) {
    const { commandId, type, payload } = cmd
    const creating = type === Command.Create
    if (creating !== (cmd.sessionId === null)) throw new MobileError('Invalid task')
    const id = cmd.sessionId ?? randomUUID()
    if (inFlight.has(id) || inFlight.size >= 8) throw new MobileError('Task busy')
    check()
    const requested = creating ? create.parse(payload) : undefined
    const project = projectAt(path)
    if (!project) throw new MobileError('Workspace unavailable')
    if (requested && requested.workspaceId !== path) throw new MobileError('Wrong workspace')
    const existing = !creating ? read(path, id) : undefined
    if (type === Command.Delete && existing?.draft) {
      drafts.delete(id)
      return
    }
    if (type === Command.Stop && existing && !existing.draft) {
      const { expectedForegroundExecutionId } = z.object({ expectedForegroundExecutionId: z.string().min(1) }).parse(payload)
      await data.stop(path, id, expectedForegroundExecutionId, check)
      return
    }
    if (type === Command.Model && existing?.draft) {
      const { model, thought } = z.object({ provider: z.literal(UWORK_PROVIDER_ID), model: z.string(), thought: z.string() }).parse(payload)
      existing.session.thinkingLevel = level(model, thought)
      existing.session.modelOverride = UWORK_PROVIDER_ID + '/' + model
      return
    }
    if (!creating && type !== Command.Send) throw new MobileError('Unsupported command')
    const message = requested ? requested.firstInput : input.parse(payload)
    const config = requested?.config
    const model = message?.modelSelection?.modelId ?? config?.modelSelection?.modelId ?? config?.model
      ?? existing?.model ?? data.defaultModel()
    const thought = message?.modelSelection?.options?.reasoningLevel ?? config?.modelSelection?.options?.reasoningLevel
      ?? config?.thought ?? (existing?.model === model ? existing.session.thinkingLevel : undefined)
    const thinkingLevel = level(model, thought)
    if (!message) {
      reserveDraftSlot()
      drafts.set(id, { projectId: project.projectId, session: { ...blank(id, path, model), thinkingLevel } })
      return { type: Command.Create, sessionId: id }
    }

    inFlight.add(id)
    try {
      const turn = { submissionId: commandId, prompt: message.text }
      await data.submit(path, id, creating || !!existing?.draft, turn, model, check, thinkingLevel)
      drafts.delete(id)
      const accepted = { delivery: 'startNow', inputId: commandId }
      return creating ? { type: Command.Create, sessionId: id, input: accepted } : { type: 'inputAccepted', ...accepted }
    } finally {
      inFlight.delete(id)
    }
  }

  return {
    read,
    send(path: string, client: string, raw: unknown, check: () => void) {
      const cmd = envelope.parse(raw)
      if (cmd.clientId !== client) throw new MobileError('Unknown client')
      const index = bucket(path, client, cmd)
      const hash = createHash('sha256').update(JSON.stringify([cmd.type, cmd.payload])).digest('hex')
      const previous = history.get(index)
      const decision = { commandId: cmd.commandId, revisionAtDecision: 0 }
      if (previous) return previous.hash === hash ? previous.result
        : Promise.resolve({ ...decision, status: Decision.Rejected, reasonCode: 'fault.command.conflict' })
      // Refuse new commands at capacity instead of evicting a still replayable command.
      if (history.size >= 4096) throw new MobileError('Command limit')
      const result: Promise<Ack> = perform(path, cmd, check).then(
        value => ({ ...decision, status: Decision.Accepted, result: value }),
        () => ({ ...decision, status: Decision.Failed, reasonCode: 'fault.command.unavailable' }),
      )
      history.set(index, { hash, result })
      return result
    },
    async query(path: string, client: string, params: unknown) {
      const results = await Promise.all(query.parse(params).commands.map(async item => ({
        key: item, result: await history.get(bucket(path, client, item))?.result ?? 'unknown' as const,
      })))
      return { results }
    },
  }
}

/** Idempotent command dispatcher shared across connections for one opt-in. */
export interface MobileCommands {
  read(path: string, id: string): { session: CoworkSession; draft: boolean; model: string }
  send(path: string, client: string, raw: unknown, check: () => void): Promise<Ack>
  query(path: string, client: string, params: unknown): Promise<{ results: { key: z.infer<typeof key>; result: Ack | 'unknown' }[] }>
}
