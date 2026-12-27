/** The phone task index resolves directories through the workspace environment registry. */
import { describe, expect, test } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { MobileTasks } from '../src/tasks.ts'
import type { MobileGrant, VerifiedIdentity } from '../src/protocol.ts'
import { MobileError, UWORK_PROVIDER_ID } from '../src/protocol.ts'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller'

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

interface FixtureOptions {
  readonly projects?: Project[]
  readonly directories?: Record<string, string>
  readonly sessions?: SessionSummary[]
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
    expiresAt: Date.now() + 60_000, name: 'Employee',
  }
  const grant: MobileGrant = { identity, generation: 'generation-a', signal: owner.signal }
  const calls = {
    create: [] as unknown[], queueText: [] as unknown[], resolveAgent: [] as string[],
    composedPreset: [] as unknown[],
  }
  const agent = {
    session: { header: { cwd: '/w/a', createdAt: 1 } },
    status: 'idle',
    inbox: { nextStep: [], nextTurn: [] },
    ctx: {},
    model: { current: () => ({ provider, model, reasoningEffort: undefined }), select: () => {} },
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
    getState: async () => ({ status: 'ready', provider, modelIds: [model], needsModelSelection: false }),
  } as never)
  ctx.provide('llm', {
    resolveModelInfo: async (route: string, id: string) => ({ provider: route, id, name: 'Flash' }),
    resolveCallConfig: async (config: unknown) => config,
  } as never)
  ctx.provide('sessionController', {
    list: async () => ({ items }),
    projections: async () => undefined,
    events: async () => ({ records: [], hasMore: false }),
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
    cancel: () => ({}),
  } as never)
  ctx.provide('uworkExperts', {
    ownsSession: async () => true,
    mobileTask: async () => ({}),
  } as never)
  ctx.provide('agents', { get: () => undefined, turnBoundaryOf: () => ({ openTurnStartSeq: null }) } as never)
  ctx.provide('agentPresets', {
    composedPreset: (value: unknown) => { calls.composedPreset.push(value); return 'standard' },
  } as never)
  ctx.provide('permissionPresets', {
    resolve: (name: string) => ({ approval: 'ask', sandbox: name }),
    current: () => 'workspace-write',
    defaultPreset: 'workspace-write',
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider, model }) } as never)
  ctx.provide('sessions', { get: () => undefined } as never)
  ctx.provide('uworkIdentity', {
    withSession: async (run: (session: unknown) => Promise<unknown>) => await run({
      orgId: identity.orgId, userId: identity.userId, generation: grant.generation, token: identity.token,
      signal: owner.signal,
    }),
  } as never)
  const tasks = new MobileTasks(ctx, grant, owner.signal, 'standard')
  return { tasks, ctx, records, directories, unavailable, archived, pinned, items, calls, agent, owner, grant }
}

describe('UWork mobile tasks', () => {
  test('lists projects and conversations from the environment main directory', async () => {
    const f = fixture()
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toEqual([{ projectId: wid('ws'), workspacePath: '/w/a', label: 'Work' }])
    expect(f.tasks.data.sessions()).toMatchObject([{ id: sid('one'), cwd: '/w/a', title: 'Hello' }])
    expect(f.tasks.data.session('/w/a', 'one')).toMatchObject({
      id: sid('one'), cwd: '/w/a', modelOverride: provider + '/' + model,
    })
  })

  test('drops a project whose registry record no longer exists or names another directory', async () => {
    const f = fixture()
    await f.tasks.refresh()
    f.records.set('ws', project('ws', 'env-b', 'Work', ['one']))
    f.directories.set('env-b', '/w/b')
    expect(f.tasks.data.workspaces()).toEqual([])
    f.records.delete('ws')
    expect(f.tasks.data.workspaces()).toEqual([])
  })

  test('withholds a conversation after its workspace directory moves, disappears or archives it', async () => {
    const f = fixture()
    await f.tasks.refresh()
    f.records.set('ws', project('ws', 'env-b', 'Work', ['one']))
    f.directories.set('env-b', '/w/b')
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
    f.records.set('ws', project('ws', 'env-a', 'Work', ['one']))
    f.archived.push(sid('one'))
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
    f.archived.length = 0
    f.records.delete('ws')
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
  })

  test('hides a project with no visible conversation, keeping an empty project listed', async () => {
    const f = fixture({
      projects: [project('ws', 'env-a', 'Work', ['one', 'two']), project('empty', 'env-empty', 'Empty')],
      directories: { 'env-a': '/w/a', 'env-empty': '/w/empty' },
      sessions: [summary('one', '/w/elsewhere'), summary('two', '/w/a', { origin: 'subagent' })],
    })
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toEqual([
      { projectId: wid('empty'), workspacePath: '/w/empty', label: 'Empty' },
    ])
    expect(f.tasks.data.sessions()).toEqual([])
  })

  test('excludes a project whose main directory is unavailable until it returns', async () => {
    const f = fixture()
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toHaveLength(1)
    f.unavailable.add('/w/a')
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toEqual([])
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
    f.unavailable.clear()
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toHaveLength(1)
  })

  test('creates a task only after confirming the workspace directory and its Session membership', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toHaveLength(1)
    const draftId = 'draft-one'
    await f.tasks.data.submit('/w/a', draftId, true, { submissionId: 'submission-one', prompt: 'Hello' }, model, () => {})
    expect(f.calls.create).toEqual([{ sessionId: sid(draftId), workspaceId: wid('ws'), agentPreset: 'standard' }])
    expect(f.calls.queueText).toEqual([{ id: sid(draftId), requestId: 'desktop-submission-one', text: 'Hello' }])
    expect(f.agent.model.current()).toEqual({ provider, model, reasoningEffort: undefined })
  })

  test('refuses a new task when the workspace directory becomes unavailable before admission', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    f.unavailable.add('/w/a')
    await expect(f.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission-one', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Task unavailable')
    expect(f.calls.create).toEqual([])
    expect(f.calls.queueText).toEqual([])
  })

  test('continues an existing task through its Workspace record without creating a Session', async () => {
    const f = fixture()
    await f.tasks.refresh()
    await f.tasks.data.submit('/w/a', 'one', false, { submissionId: 'submission-two', prompt: 'Again' }, model, () => {})
    expect(f.calls.create).toEqual([])
    expect(f.calls.queueText).toEqual([{ id: sid('one'), requestId: 'desktop-submission-two', text: 'Again' }])
  })

  test('refuses a new task when the resolved Agent drives another workspace directory', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    f.agent.session.header.cwd = '/w/elsewhere'
    await expect(f.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission-one', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Task unavailable')
    expect(f.calls.queueText).toEqual([])
  })

  test('clears the listed projects when a refresh fails', async () => {
    const f = fixture()
    await f.tasks.refresh()
    f.ctx.sessionController.list = async () => { throw new Error('list failed') }
    await expect(f.tasks.refresh()).rejects.toThrow('list failed')
    expect(f.tasks.data.workspaces()).toEqual([])
  })
})
