/** Mobile task fixtures share the Desktop workspace, model, grant and Session services. */
import { onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionHistoryRecord, SessionSummary } from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { MobileTasks } from '../src/tasks.ts'
import type { MobileGrant, VerifiedIdentity } from '../src/protocol.ts'
import { UWORK_PROVIDER_ID } from '../src/protocol.ts'

export const provider = UWORK_PROVIDER_ID
export const model = 'ucas-deepseek-flash'
export const sid = (id: string): SessionId => brandString<SessionId>(id)
export const wid = (id: string): WorkspaceId => brandString<WorkspaceId>(id)
const eid = (id: string): EnvironmentId => brandString<EnvironmentId>(id)

export interface Project {
  readonly id: WorkspaceId
  readonly defaultEnvironmentId: EnvironmentId
  readonly title: string
  readonly sessionIds: SessionId[]
}

export function project(id: string, environment: string, title: string, sessionIds: readonly string[] = []): Project {
  return { id: wid(id), defaultEnvironmentId: eid(environment), title, sessionIds: sessionIds.map(sid) }
}

export function summary(id: string, cwd: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: sid(id), updatedAt: 10, running: false, blank: false, cwd, agentAvailable: false,
    projections: {
      kind: 'sequenced', asOfSeq: 1,
      values: {
        agentPreset: 'standard', title: 'Hello',
        permissions: { currentValue: 'workspace-write' },
        modelSelection: { next: { provider, model }, lastUsed: null },
      },
    },
    ...overrides,
  }
}

interface ControllerDouble {
  list: () => Promise<{ items: SessionSummary[] }>
  projections: (request: unknown, signal?: AbortSignal) => Promise<unknown>
  events: (request: unknown, signal?: AbortSignal) => Promise<unknown>
  create: (request: { sessionId: string; workspaceId: WorkspaceId }) => Promise<unknown>
  resolveAgent: (id: SessionId) => Promise<unknown>
  queueText: (id: SessionId, requestId: string, text: string, admit: (target: unknown) => void) => Promise<unknown>
  cancel: (request: unknown) => unknown
}

interface PermissionPresets {
  resolve(name: string): { approval: string; sandbox: string }
  current(session: unknown): string
  defaultPreset: string
}

interface FixtureOptions {
  readonly projects?: Project[]
  readonly directories?: Record<string, string>
  readonly sessions?: SessionSummary[]
  readonly state?: () => Promise<unknown>
  readonly resolveModelInfo?: (route: string, id: string) => Promise<unknown>
  readonly currentSelection?: () => { provider: string; model: string }
  readonly permissionPresets?: PermissionPresets
  readonly liveSession?: unknown
  readonly live?: boolean
  readonly openTurnStartSeq?: number | null
  readonly history?: SessionHistoryRecord[]
  readonly expiresAt?: number
  readonly agentStatus?: string
  readonly sessionExists?: (id: SessionId) => unknown
  readonly liveAgent?: (id: SessionId) => unknown
  readonly composedPreset?: () => string | undefined
}

export function fixture(options: FixtureOptions = {}) {
  const owner = new AbortController()
  const records = new Map<string, Project>((options.projects ?? [project('ws', 'env-a', 'Work', ['one'])]).map(item => [item.id, item]))
  const directories = new Map(Object.entries(options.directories ?? { 'env-a': '/w/a' }))
  const unavailable = new Set<string>()
  const archived: SessionId[] = []
  const pinned: SessionId[] = []
  const items: SessionSummary[] = [...(options.sessions ?? [summary('one', '/w/a')])]
  const identity: VerifiedIdentity = {
    origin: 'https://mobile.example.test', orgId: 'org', userId: 'employee', token: 'fixture-token',
    expiresAt: options.expiresAt ?? Date.now() + 60_000, name: 'Employee',
  }
  const grant: MobileGrant = { identity, generation: 'generation-a', signal: owner.signal }
  const registered = new Map<SessionId, unknown>()
  const created: unknown[] = []
  const queued: unknown[] = []
  const cancelled: unknown[] = []
  const agent = {
    session: { header: { cwd: '/w/a', createdAt: 1 } },
    status: options.agentStatus ?? 'idle',
    inbox: { nextStep: [] as unknown[], nextTurn: [] as unknown[] },
    ctx: {},
    model: { current: () => ({ provider, model, reasoningEffort: undefined }), select: () => {} },
  }
  const registry = {
    list: () => [...records.values()],
    get: (id: WorkspaceId) => records.get(id),
    get archivedSessionIds() { return archived },
    get pinnedSessionIds() { return pinned },
    environments: {
      get: (id: EnvironmentId) => {
        const path = directories.get(id)
        if (path !== undefined) return { id, resources: [{ kind: 'dir', path }] }
      },
      mainDirectory: (id: EnvironmentId) => {
        const directory = directories.get(id)
        if (directory === undefined) throw new Error(`unknown environment ${id}`)
        return directory
      },
      unavailable: async (resources: readonly { kind: 'dir'; path: string }[]) =>
        resources.filter(resource => unavailable.has(resource.path)),
    },
  }
  const experts = {
    ownsSession: vi.fn(async (): Promise<boolean> => true),
    mobileTask: vi.fn(async (): Promise<Record<string, unknown> | undefined> => ({})),
  }
  const provisioning = {
    getState: options.state ?? (async (): Promise<unknown> => ({ status: 'ready', provider, modelIds: [model], needsModelSelection: false })),
  }
  const llm = {
    resolveModelInfo: options.resolveModelInfo ?? (async (route: string, id: string): Promise<unknown> => ({ provider: route, id, name: 'Flash' })),
    resolveCallConfig: async (config: unknown): Promise<unknown> => config,
  }
  const projectionsMock = vi.fn(async (): Promise<unknown> => undefined)
  const controller: ControllerDouble = {
    list: async () => ({ items }),
    projections: projectionsMock,
    events: async () => ({ records: options.history ?? [], hasMore: false }),
    create: async (request) => {
      created.push(request)
      registered.set(sid(request.sessionId), agent.session)
      records.get(request.workspaceId)?.sessionIds.push(sid(request.sessionId))
      return { sessionId: sid(request.sessionId) }
    },
    resolveAgent: async () => ({ agent }),
    queueText: async (id, requestId, text, admit) => {
      admit(agent)
      queued.push({ id, requestId, text })
      return {}
    },
    cancel: (request) => { cancelled.push(request); return {} },
  }
  const agents = {
    get: (id: SessionId): unknown => {
      if (options.liveAgent) return options.liveAgent(id)
      return options.live ? agent : undefined
    },
    turnBoundaryOf: () => ({ openTurnStartSeq: options.openTurnStartSeq ?? null, lastTurn: 0 }),
  }
  const presets = { composedPreset: options.composedPreset ?? (() => 'standard') }
  const sessions = { get: (id: SessionId) => registered.get(id) ?? options.sessionExists?.(id) ?? options.liveSession }
  const identityService: { withSession: (run: (session: unknown) => Promise<unknown>, signal?: AbortSignal) => Promise<unknown> } = {
    withSession: async (run, signal) => await run({
      orgId: identity.orgId, userId: identity.userId, generation: grant.generation, token: identity.token,
      signal: signal ?? owner.signal,
    }),
  }
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('workspaceRegistry', registry as never)
  ctx.provide('uworkModelProvisioning', provisioning as never)
  ctx.provide('llm', llm as never)
  ctx.provide('sessionController', controller as never)
  ctx.provide('uworkExperts', experts as never)
  ctx.provide('agents', agents as never)
  ctx.provide('agentPresets', presets as never)
  ctx.provide('permissionPresets', (options.permissionPresets ?? {
    resolve: (name: string) => ({ approval: 'ask', sandbox: name }),
    current: () => 'workspace-write',
    defaultPreset: 'workspace-write',
  }) as never)
  ctx.provide('agentDefaultModel', { currentSelection: options.currentSelection ?? (() => ({ provider, model })) } as never)
  ctx.provide('sessions', sessions as never)
  ctx.provide('uworkIdentity', identityService as never)
  const tasks = new MobileTasks(ctx, grant, owner.signal, 'standard')
  return {
    tasks, ctx, records, directories, unavailable, archived, items, created, queued, cancelled, agent, owner, experts,
    provisioning, llm, controller, projectionsMock, agents, identityService, registered,
  }
}
