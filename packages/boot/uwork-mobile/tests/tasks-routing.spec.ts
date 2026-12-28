/** Mobile task routes, permissions and foreground ownership follow live desktop and provisioning state. */
import { describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionHistoryRecord, SessionSummary } from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { MobileTasks } from '../src/tasks.ts'
import type { MobileGrant, VerifiedIdentity } from '../src/protocol.ts'
import { MobileError, UWORK_PROVIDER_ID } from '../src/protocol.ts'

const provider = UWORK_PROVIDER_ID
const model = 'ucas-deepseek-flash'

const sid = (id: string): SessionId => brandString<SessionId>(id)
const wid = (id: string): WorkspaceId => brandString<WorkspaceId>(id)
const eid = (id: string): EnvironmentId => brandString<EnvironmentId>(id)

interface Project {
  readonly id: WorkspaceId
  readonly defaultEnvironmentId: EnvironmentId
  readonly title: string
  readonly sessionIds: SessionId[]
}

function project(id: string, environment: string, title: string, sessionIds: readonly string[] = []): Project {
  return { id: wid(id), defaultEnvironmentId: eid(environment), title, sessionIds: sessionIds.map(sid) }
}

function summary(id: string, cwd: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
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
}

function fixture(options: FixtureOptions = {}) {
  const owner = new AbortController()
  const records = new Map<string, Project>((options.projects ?? [project('ws', 'env-a', 'Work', ['one'])]).map(item => [item.id, item]))
  const directories = new Map<string, string>(Object.entries(options.directories ?? { 'env-a': '/w/a' }))
  const unavailable = new Set<string>()
  const archived: SessionId[] = []
  const pinned: SessionId[] = []
  const items: SessionSummary[] = [...(options.sessions ?? [summary('one', '/w/a')])]
  const identity: VerifiedIdentity = {
    origin: 'https://mobile.example.test', orgId: 'org', userId: 'employee', token: 'fixture-token',
    expiresAt: options.expiresAt ?? Date.now() + 60_000, name: 'Employee',
  }
  const grant: MobileGrant = { identity, generation: 'generation-a', signal: owner.signal }
  const calls = {
    create: [] as unknown[], queueText: [] as unknown[], resolveAgent: [] as string[],
    composedPreset: [] as unknown[], resolveModelInfo: [] as string[], cancel: [] as unknown[],
  }
  const agent = {
    session: { header: { cwd: '/w/a', createdAt: 1 } },
    status: options.agentStatus ?? 'idle',
    inbox: { nextStep: [], nextTurn: [] },
    ctx: {},
    model: { current: () => ({ provider, model, reasoningEffort: undefined }), select: () => {} },
  }
  const history = options.history ?? []
  const permissionPresets = options.permissionPresets ?? {
    resolve: (name: string) => ({ approval: 'ask', sandbox: name }),
    current: () => 'workspace-write',
    defaultPreset: 'workspace-write',
  }
  const registry = {
    list: () => [...records.values()],
    get: (id: WorkspaceId) => records.get(id),
    get archivedSessionIds() { return archived },
    get pinnedSessionIds() { return pinned },
    environments: {
      mainDirectory: (id: EnvironmentId) => {
        const directory = directories.get(id)
        if (directory === undefined) throw new Error(`unknown environment ${id}`)
        return directory
      },
      unavailable: async (resources: readonly { kind: 'dir'; path: string }[]) =>
        resources.filter(resource => unavailable.has(resource.path)),
    },
  }
  const ctx = new Context()
  ctx.provide('workspaceRegistry', registry as never)
  ctx.provide('uworkModelProvisioning', {
    getState: options.state ?? (async () => ({ status: 'ready', provider, modelIds: [model], needsModelSelection: false })),
  } as never)
  ctx.provide('llm', {
    resolveModelInfo: async (route: string, id: string) => {
      calls.resolveModelInfo.push(id)
      if (options.resolveModelInfo) return await options.resolveModelInfo(route, id)
      return { provider: route, id, name: 'Flash' }
    },
    resolveCallConfig: async (config: unknown) => config,
  } as never)
  ctx.provide('sessionController', {
    list: async () => ({ items }),
    projections: async () => undefined,
    events: async () => ({ records: history, hasMore: false }),
    create: async (request: { sessionId: string; workspaceId: WorkspaceId }) => {
      calls.create.push(request)
      records.get(request.workspaceId)?.sessionIds.push(sid(request.sessionId))
      return { sessionId: sid(request.sessionId) }
    },
    resolveAgent: async (id: SessionId) => {
      calls.resolveAgent.push(id)
      return { agent }
    },
    queueText: async (id: SessionId, requestId: string, text: string, admit: (target: unknown) => void) => {
      calls.queueText.push({ id, requestId, text })
      admit(agent)
      return {}
    },
    cancel: (request: unknown) => {
      calls.cancel.push(request)
      return {}
    },
  } as never)
  ctx.provide('uworkExperts', {
    ownsSession: async () => true,
    mobileTask: async () => ({}),
  } as never)
  ctx.provide('agents', {
    get: () => options.live ? agent : undefined,
    turnBoundaryOf: () => ({ openTurnStartSeq: options.openTurnStartSeq ?? null }),
  } as never)
  ctx.provide('agentPresets', {
    composedPreset: (value: unknown) => { calls.composedPreset.push(value); return 'standard' },
  } as never)
  ctx.provide('permissionPresets', permissionPresets as never)
  ctx.provide('agentDefaultModel', { currentSelection: options.currentSelection ?? (() => ({ provider, model })) } as never)
  ctx.provide('sessions', { get: () => options.liveSession } as never)
  ctx.provide('uworkIdentity', {
    withSession: async (run: (session: unknown) => Promise<unknown>) => await run({
      orgId: identity.orgId, userId: identity.userId, generation: grant.generation, token: identity.token,
      signal: owner.signal,
    }),
  } as never)
  const tasks = new MobileTasks(ctx, grant, owner.signal, 'standard')
  return { tasks, ctx, records, directories, unavailable, archived, pinned, items, calls, agent, owner, grant }
}

describe('UWork mobile task routes', () => {
  test('lists no models and falls back to the route default before provisioning is ready', async () => {
    const f = fixture({ state: async () => ({ status: 'syncing' }) })
    await f.tasks.refresh()
    expect(f.tasks.data.models()).toEqual([])
    expect(f.tasks.data.defaultModel()).toBe('')
  })

  test('maps model details and skips rejected and foreign model routes', async () => {
    const f = fixture({
      state: async () => ({
        status: 'ready', provider, modelIds: ['good', 'bad', 'foreign', 'plain', 'no-default'], needsModelSelection: false,
      }),
      resolveModelInfo: async (route, id) => {
        if (id === 'bad') throw new Error('model unavailable')
        if (id === 'foreign') return { provider: 'other', id, name: 'Foreign' }
        if (id === 'plain') return { provider: route, id, name: 'Plain', inputModalities: ['text'] }
        if (id === 'no-default') {
          return { provider: route, id, name: 'NoDefault', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }
        }
        return {
          provider: route, id, name: 'Full', context: { contextWindow: 4096 }, defaultMaxTokens: 1024,
          inputModalities: ['text', 'image'],
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
        }
      },
    })
    await f.tasks.refresh()
    expect(f.tasks.data.models()).toEqual([
      {
        id: 'good', name: 'Full', contextWindow: 4096, maxTokens: 1024, supportsImage: true,
        thinkingConfig: { options: [{ level: 'low' }, { level: 'high' }], defaultLevel: 'high' },
      },
      { id: 'plain', name: 'Plain', supportsImage: false },
      {
        id: 'no-default', name: 'NoDefault', supportsImage: false,
        thinkingConfig: { options: [{ level: 'low' }], defaultLevel: 'low' },
      },
    ])
  })

  test('reports the default model only when the selected provider owns the ready route', async () => {
    const f = fixture()
    await f.tasks.refresh()
    expect(f.tasks.data.defaultModel()).toBe(model)
    const mismatch = fixture({ currentSelection: () => ({ provider: 'other', model }) })
    await mismatch.tasks.refresh()
    expect(mismatch.tasks.data.defaultModel()).toBe(model)
    const empty = fixture({ state: async () => ({ status: 'idle' }) })
    await empty.tasks.refresh()
    expect(empty.tasks.data.defaultModel()).toBe('')
  })

  test('blocks unknown permission names and mismatched approval or sandbox presets', async () => {
    const unknown = fixture({
      permissionPresets: {
        resolve: (name: string) => ({ approval: 'ask', sandbox: name }),
        current: () => 'custom-mode',
        defaultPreset: 'custom-mode',
      },
    })
    await unknown.tasks.refresh()
    await expect(unknown.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Turn unavailable')
  })

  test('uses the live session permission and blocks a mismatched preset', async () => {
    const f = fixture({
      liveSession: { id: 'session' },
      permissionPresets: {
        resolve: () => ({ approval: 'ask', sandbox: 'other' }),
        current: () => 'read-only',
        defaultPreset: 'workspace-write',
      },
    })
    await f.tasks.refresh()
    await expect(f.tasks.data.submit(
      '/w/a', 'one', false, { submissionId: 'submission', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Turn unavailable')
  })

  test('keeps a foreground turn while its agent runs with an open user turn', async () => {
    const f = fixture({
      sessions: [summary('one', '/w/a', { running: true })],
      openTurnStartSeq: 4,
      agentStatus: 'running',
      live: true,
      history: [{
        type: 'event',
        event: {
          type: 'user/message', seq: 5, time: 5,
          data: { role: 'user', id: 'prompt', source: { kind: 'user' }, content: [{ type: 'text', text: 'Hi' }] },
        },
      }],
    })
    await f.tasks.refresh()
    await f.tasks.data.prepare?.('/w/a', 'one')
    expect(f.tasks.data.session('/w/a', 'one').foregroundExecutionId).toBe('prompt')
    await f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})
    expect(f.calls.cancel).toEqual([{ sessionId: sid('one') }])
  })

  test('rejects stop for a missing task and reads after grant expiry', async () => {
    const f = fixture()
    await f.tasks.refresh()
    await expect(f.tasks.data.stop('/w/a', 'absent', 'prompt', () => {})).rejects.toThrow(MobileError)
    const expired = fixture({ expiresAt: Date.now() - 1 })
    expect(() => expired.tasks.data.workspaces()).toThrow('Task unavailable')
  })

  test('reports no stored session when membership disappears between visibility and lookup', async () => {
    const f = fixture()
    await f.tasks.refresh()
    const base = project('ws', 'env-a', 'Work', ['one'])
    let reads = 0
    const flipping: Project = {
      ...base,
      get sessionIds() {
        reads += 1
        return reads === 1 ? base.sessionIds : []
      },
    }
    f.records.set('ws', flipping)
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
  })
})
