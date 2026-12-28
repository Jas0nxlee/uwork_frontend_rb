import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { CoworkSessionStatusValue as Status, UWORK_PROVIDER_ID } from '../src/protocol.ts'
import {
  CatalogAgent as Agent, CatalogChannel as Channel, CatalogMethod as Method, CatalogMutation as Mutation,
  CatalogTopic as Topic, createCatalog, isCatalogAgentMethod,
} from '../src/catalog.ts'
import type { MobileData } from '../src/data.ts'
import type { UworkModel } from '../src/protocol.ts'
import { Local } from '../src/catalogViews.ts'
import { phoneCopy } from '../src/protocol.ts'
import { DeliveryKind } from '../src/frame.ts'

const path = '/workspace'
const other = '/other'
const flash = 'ucas-deepseek-flash'
const providerId = UWORK_PROVIDER_ID
const taskId = 'first'
const address = { taskId, workspacePath: path }
const target = { workspacePath: path }
const projects = [{ ...target, projectId: 'one', label: 'Work' }, { workspacePath: other, projectId: 'two', label: 'Home' }]

function fixture() {
  const base = {
    id: taskId, title: 'Review password=test-secret', cwd: path, agentId: 'private-agent',
    pinned: false, createdAt: 1, updatedAt: 2, scheduledTaskId: null,
  }
  const sessions: ReturnType<MobileData['sessions']> = [
    { ...base, status: Status.Running },
    { ...base, id: 'second', title: 'Closed', pinned: true, status: Status.Completed, cwd: other },
    { ...base, id: 'excluded', status: Status.Idle, cwd: '/unavailable' },
  ]
  const models: UworkModel[] = [{ id: 'pro', name: 'Pro', supportsImage: true }, { id: flash, name: 'Flash', supportsImage: false }]
  const data: MobileData = {
    workspaces: vi.fn(() => projects), sessions: vi.fn(() => sessions), models: () => models, defaultModel: () => flash,
  }
  const catalog = createCatalog(data)
  const call = (channel: string, method: string, input?: unknown) => catalog.call(path, channel, method, [input])
  return { ...catalog, data, sessions, models, call, raw: catalog.call }
}

describe('UWork mobile catalog', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  test('lists only authorized local tasks, filters by workspace and redacts titles across both projections', () => {
    const { call } = fixture()
    const tree = call(Channel.WindowProject, Method.Tree)
    expect(tree).toMatchObject({
      projects: [{ id: 'one', roots: [{ rootPath: path }] }, { id: 'two', roots: [{ rootPath: other }] }],
      tasks: [{ ...address, projectId: 'one', title: 'Review password=[redacted]' }, { taskId: 'second', projectId: 'two' }],
      deletedTasks: [],
    })
    expect(JSON.stringify(tree)).not.toMatch(/test-secret|private-agent|excluded/)
    expect(call(Channel.Project, Method.Prepare, { projectId: 'two' })).toMatchObject({ workspacePath: other })
    expect(call(Channel.Project, Method.Directories, address)).toMatchObject({ workspacePath: path, projectId: 'one' })
    expect(call(Channel.Task, Method.Initialize, target)).toEqual({ available: true })
    expect(call(Channel.Task, Method.Tasks, target)).toMatchObject([address])
    expect(call(Channel.Task, Method.ActiveIds)).toEqual([taskId])
    expect(call(Channel.Task, Method.Meta, { ...address, taskId: 'second' })).toBeNull()
    expect(call(Channel.Controller, Method.List, {
      kind: 'pinned', workspaceScopes: projects, sortBy: 'updated', search: 'closed',
    })).toMatchObject({ items: [{ workspacePath: other, taskId: 'second' }], total: 1, hasMore: false })
    expect(call(Channel.Controller, Method.List, {
      kind: 'active', workspaceScopes: projects, sortBy: 'updated', limit: 1,
    })).toMatchObject({ total: 2, hasMore: true })
  })

  test('rejects writes, remote sources and unbound paths while allowing a read-only open', () => {
    const { call, raw } = fixture()
    expect(call(Channel.Controller, Method.Mutate, { address, mutation: { kind: Mutation.Open } })).toMatchObject(address)
    expect(call(Channel.Controller, Method.Mutate, {
      address, mutation: { kind: Mutation.Read, expectedUnreadAt: 1 },
    })).toMatchObject(address)
    expect(() => call(Channel.Controller, Method.Mutate, { address, mutation: { kind: 'delete' } })).toThrow()
    expect(() => call(Channel.Controller, Method.Meta, { address: { ...address, sourceServerId: 'remote' } })).toThrow()
    expect(() => call(Channel.Task, Method.Unread, { ...address, unread: true })).toThrow()
    expect(() => call(Channel.Task, Method.Meta, { ...address, workspacePath: other })).toThrow()
    expect(() => call(Channel.Project, Method.Tree, { hostId: 'remote' })).toThrow()
    expect(() => call(Channel.Project, 'saveProject')).toThrow()
    expect(() => call(Channel.Setting, 'set')).toThrow()
    expect(() => call('filesystem', 'read')).toThrow()
    expect(() => raw('/unavailable', Channel.Task, Method.Tasks, [])).toThrow()
    expect(call(Channel.Identity, Method.View)).toMatchObject({ profile: null, organizations: [], configured: false })
  })

  test('sends controller ACK before the snapshot, skips unchanged data and cancels on unsubscribe', () => {
    const { call, listen, sessions, raw } = fixture()
    const emit = vi.fn()
    const stop = listen(path, Channel.Controller, Method.Frame, undefined, emit)
    const topic = Topic.Tasks
    const { ack } = call(Channel.Controller, Method.Subscribe, { topic }) as {
      ack: { subscriptionId: string; logEpoch: string }
    }
    const { subscriptionId, logEpoch } = ack
    expect(ack).toEqual({ subscriptionId, mode: 'snapshot', logEpoch })
    expect(emit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(0)
    expect(emit).toHaveBeenCalledWith({
      topic, subscriptionId, logEpoch, fromSeq: 0, toSeq: 1, sentAt: Date.now(),
      payload: { kind: 'snapshot', snapshot: {
        protocolVersion: 1, logEpoch, tasks: [
          expect.objectContaining({
            address, membership: { pinned: false, archived: false, active: true },
            liveStatus: Status.Running, sourceAvailability: 'online',
          }),
          expect.objectContaining({ address: { taskId: 'second', workspacePath: other } }),
        ],
      } },
    })
    vi.advanceTimersByTime(4000)
    expect(emit).toHaveBeenCalledTimes(1)
    if (!sessions[0]) throw new Error('Missing first task')
    sessions[0].status = Status.Completed
    vi.advanceTimersByTime(2000)
    expect(emit.mock.calls[1]?.[0]).toMatchObject({ subscriptionId, toSeq: 2, fromSeq: 0 })
    expect(() => raw(other, Channel.Controller, Method.Resync, [{ subscriptionId }])).toThrow()
    expect(call(Channel.Controller, Method.Resync, { subscriptionId })).toEqual({ ack })
    vi.advanceTimersByTime(0)
    expect(emit.mock.calls[2]?.[0]).toMatchObject({ subscriptionId, toSeq: 3 })
    call(Channel.Controller, Method.Unsubscribe, { subscriptionId })
    expect(vi.getTimerCount()).toBe(0)
    stop()
  })

  test('delivers scoped sessions-index and config on agent wire frames and drops pending frames on close', () => {
    const { call, listen, dispose } = fixture()
    const emit = vi.fn()
    expect(isCatalogAgentMethod(Agent.Sessions)).toBe(true)
    expect(isCatalogAgentMethod(Agent.ConfigFrame)).toBe(true)
    expect(isCatalogAgentMethod('sendCommandV4')).toBe(false)
    listen(path, Channel.Agent, Agent.SessionsFrame, target, emit)
    listen(path, Channel.Agent, Agent.ConfigFrame, target, emit)
    const { ack } = call(Channel.Agent, Agent.Sessions, target) as { ack: { subscriptionId: string } }
    call(Channel.Agent, Agent.Config, target)
    vi.advanceTimersByTime(0)
    expect(emit.mock.calls[0]?.[0]).toMatchObject({
      wireVersion: 3, kind: 'complete', subscriptionId: ack.subscriptionId, deliveryKind: DeliveryKind.Initial,
      frame: { payload: { snapshot: { workspaceId: path, sessions: [{ sessionId: taskId }] } } },
    })
    expect(emit.mock.calls[1]?.[0]).toMatchObject({ frame: { payload: { snapshot: {
      config: { configOptions: [], slashCommands: [] },
    } } } })
    expect(() => call(Channel.Agent, Agent.ResyncConfig, { ...target, subscriptionId: ack.subscriptionId })).toThrow()
    call(Channel.Agent, Agent.ResyncSessions, { ...target, subscriptionId: ack.subscriptionId })
    vi.advanceTimersByTime(0)
    expect(emit.mock.calls[2]?.[0]).toMatchObject({ logicalFrameOrdinal: 2, deliveryKind: DeliveryKind.Recovery })
    listen(path, Channel.Controller, Method.Frame, undefined, emit)
    call(Channel.Controller, Method.Subscribe, { topic: Topic.Workspaces })
    dispose()
    expect(vi.getTimerCount()).toBe(0)
    expect(emit).toHaveBeenCalledTimes(3)
    expect(() => call(Channel.Project, Method.Tree)).toThrow()
  })

  test('serves projects, prepares and resolves directories with local targets only', () => {
    const { call, raw } = fixture()
    expect(call(Channel.Project, Method.Projects)).toMatchObject([
      { id: 'one', hostId: Local, roots: [{ rootPath: path }] },
      { id: 'two', hostId: Local, roots: [{ rootPath: other }] },
    ])
    expect(call(Channel.Project, Method.Prepare)).toMatchObject({ workspacePath: path, projectId: 'one' })
    expect(() => call(Channel.Project, Method.Prepare, { projectId: 'unknown' })).toThrow()
    expect(() => call(Channel.Project, Method.Directories, { taskId: 'missing' })).toThrow()
    expect(() => raw(path, Channel.Project, Method.Tree, [{}, 'remote'])).toThrow()
    expect(raw(path, Channel.Project, Method.Tree, [{}, Local])).toMatchObject({ projects: expect.any(Array) as object[] })
  })

  test('serves pinned, archived, deleted, unread, list and rejects unknown task methods', () => {
    const { call, sessions } = fixture()
    const first = sessions[0]
    if (!first) throw new Error('Missing first task')
    first.pinned = true
    sessions.push({ ...first, id: 'idle', title: 'Idle', pinned: false, status: Status.Idle })
    expect(call(Channel.Task, Method.Pinned, target)).toMatchObject([{ taskId }])
    expect(call(Channel.Task, Method.PinnedIds, target)).toEqual([taskId])
    expect(call(Channel.Task, Method.Archived, target)).toEqual([])
    expect(call(Channel.Task, Method.Deleted, target)).toEqual([])
    expect(call(Channel.Task, Method.Unread, { ...target, taskId, unread: false })).toMatchObject({ taskId })
    expect(call(Channel.Task, Method.List, { kind: 'pinned' })).toMatchObject({ items: [{ taskId }], total: 1 })
    expect(() => call(Channel.Task, 'deleteTask', target)).toThrow()
  })

  test('serves read-only stub channels and rejects unsupported methods', () => {
    const { call } = fixture()
    for (const channel of [Channel.Remote, Channel.WindowRemote]) {
      expect(call(channel, Method.Directory)).toEqual({ hosts: [], entries: [] })
      expect(() => call(channel, Method.Tree)).toThrow()
    }
    expect(call(Channel.Changes, Method.Capabilities)).toEqual({ version: 1 })
    expect(() => call(Channel.Changes, Method.Tree)).toThrow()
    expect(call(Channel.Groups, Method.Read)).toEqual({ groups: [], members: [], order: [] })
    expect(() => call(Channel.Groups, Method.Tree)).toThrow()
    expect(call(Channel.Setting, Method.Get)).toEqual({ recentProjects: [path, other], locale: phoneCopy.locale })
    expect(() => call(Channel.Identity, Method.Get)).toThrow()
    expect(call(Channel.Model, Method.View)).toMatchObject({ providers: expect.any(Array) as object[] })
    expect(() => call(Channel.Model, Method.Get)).toThrow()
    expect(() => call(Channel.Controller, Method.Tasks)).toThrow()
  })

  test('publishes workspace facts and completed session summaries for agent and controller topics', () => {
    const { call, listen, sessions } = fixture()
    const first = sessions[0]
    if (!first) throw new Error('Missing first task')
    first.status = Status.Completed
    sessions.push({ ...first, id: 'idle', title: 'Idle', cwd: path, status: Status.Idle })
    const controller = vi.fn()
    const agent = vi.fn()
    const stopController = listen(path, Channel.Controller, Method.Frame, undefined, controller)
    const stopAgent = listen(path, Channel.Agent, Agent.SessionsFrame, target, agent)
    call(Channel.Controller, Method.Subscribe, { topic: Topic.Workspaces })
    call(Channel.Agent, Agent.Sessions, target)
    vi.advanceTimersByTime(0)
    expect(controller.mock.calls[0]?.[0]).toMatchObject({
      payload: { kind: 'snapshot', snapshot: {
        workspaces: [
          { workspacePath: path, sourceAvailability: 'online', connectionState: 'online' },
          { workspacePath: other, sourceAvailability: 'online', connectionState: 'online' },
        ],
      } },
    })
    expect(agent.mock.calls[0]?.[0]).toMatchObject({
      frame: { payload: { snapshot: {
        sessions: [
          { sessionId: taskId, sessionEnded: true, phase: 'completedSuccess' },
          { sessionId: 'idle', sessionEnded: false, phase: 'completedSuccess' },
        ],
      } } },
    })
    stopController()
    stopAgent()
  })

  test('limits concurrent catalog subscriptions and requires a matching listener', () => {
    const { call, listen } = fixture()
    expect(() => call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks })).toThrow()
    const stop = listen(path, Channel.Controller, Method.Frame, undefined, vi.fn())
    for (let index = 0; index < 16; index++) call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks })
    expect(() => call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks })).toThrow()
    stop()
  })

  test('rejects invalid listeners and drops matching subscriptions when the last listener closes', () => {
    const { call, listen, raw } = fixture()
    const emit = vi.fn()
    expect(() => listen(path, Channel.Task, Method.Change, undefined, emit)).toThrow()
    expect(() => listen(path, Channel.Controller, 'unknown', undefined, emit)).toThrow()
    expect(() => listen(path, Channel.Model, 'unknown', undefined, emit)).toThrow()
    const stopOther = listen(other, Channel.Controller, Method.Frame, undefined, emit)
    const stopPath = listen(path, Channel.Controller, Method.Frame, undefined, emit)
    const stopAgent = listen(path, Channel.Agent, Agent.SessionsFrame, target, emit)
    call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks })
    const controller = call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks }) as {
      ack: { subscriptionId: string }
    }
    raw(other, Channel.Controller, Method.Subscribe, [{ topic: Topic.Workspaces }])
    const agent = call(Channel.Agent, Agent.Sessions, target) as { ack: { subscriptionId: string } }
    stopPath()
    expect(() => call(Channel.Controller, Method.Resync, { subscriptionId: controller.ack.subscriptionId })).toThrow()
    expect(call(Channel.Agent, Agent.ResyncSessions, { ...target, subscriptionId: agent.ack.subscriptionId }))
      .toMatchObject({ ack: { subscriptionId: agent.ack.subscriptionId } })
    stopAgent()
    stopOther()
  })

  test('publishes without listeners or on refresh errors to state subscriptions cleanly', () => {
    const { call, listen, data } = fixture()
    const emit = vi.fn()
    const stop = listen(path, Channel.Controller, Method.Frame, undefined, emit)
    call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks })
    stop()
    expect(() => call(Channel.Controller, Method.Resync, { subscriptionId: 'missing' })).toThrow()
    const second = listen(path, Channel.Model, Method.Change, undefined, vi.fn())
    const previous = data.workspaces
    data.workspaces = vi.fn(() => { throw new Error('gone') })
    vi.advanceTimersByTime(2000)
    data.workspaces = previous
    second()
  })

  test('validates model selections and lists tasks with created order and scoped filters', () => {
    const { call, models, sessions } = fixture()
    const base = { providerId, modelId: flash }
    expect(call(Channel.Model, Method.View, { selection: null })).toMatchObject({ selectionIssue: 'selection-missing' })
    expect(call(Channel.Model, Method.View, { selection: { ...base, modelId: 'missing' } }))
      .toMatchObject({ selectionIssue: 'model-not-found' })
    expect(call(Channel.Model, Method.View, { selection: base })).toMatchObject({ selectionIssue: 'reasoning-level-missing' })
    expect(call(Channel.Model, Method.View, { selection: { ...base, options: { reasoningLevel: 'high' } } }))
      .toMatchObject({ selectionIssue: 'reasoning-level-not-supported' })
    models.pop()
    models.pop()
    expect(call(Channel.Model, Method.View)).toMatchObject({ providers: [], preferredSelection: null })
    const second = sessions[1]
    if (!second) throw new Error('Missing second task')
    second.createdAt = 5
    expect(call(Channel.Controller, Method.List, { kind: 'active', sortBy: 'created' }))
      .toMatchObject({ items: [{ taskId: 'second' }, { taskId }] })
    expect(call(Channel.Controller, Method.List, {
      kind: 'active', workspaceScopes: [{ workspacePath: other }],
    })).toMatchObject({ items: [{ taskId: 'second' }] })
    expect(call(Channel.Task, Method.List, {
      kind: 'active', workspaceScopes: [{ workspacePath: other }],
    })).toMatchObject({ items: [], total: 0 })
    expect(call(Channel.Task, Method.Meta, { taskId })).toMatchObject({ taskId, workspacePath: path })
    models.push({ id: 'think', name: 'Think', thinkingConfig: { defaultLevel: 'high', options: [{ level: 'off' }, { level: 'high' }] } })
    expect(call(Channel.Model, Method.View, { selection: {
      providerId, modelId: 'think', options: { reasoningLevel: 'high' },
    } })).toMatchObject({ providers: [{ models: [{ modelId: 'think', config: {
      optionSpecs: { reasoningLevel: { values: ['off', 'high'] } },
    } }] }] })
  })

  test('skips listeners removed mid-refresh and subscriptions left without a listener', () => {
    const { call, listen } = fixture()
    const emitted = vi.fn()
    const stops: (() => void)[] = []
    const stopFirst = listen(path, Channel.Controller, Method.Frame, undefined, () => { stops[1]?.() })
    stops.push(stopFirst)
    stops.push(listen(path, Channel.Controller, Method.Frame, undefined, emitted))
    const stopSecond = stops[1]!
    call(Channel.Controller, Method.Subscribe, { topic: Topic.Tasks })
    vi.advanceTimersByTime(0)
    expect(emitted).not.toHaveBeenCalled()
    stopFirst()
    const stopChange = listen(path, Channel.Model, Method.Change, undefined, vi.fn())
    vi.advanceTimersByTime(2000)
    stopSecond()
    stopChange()
  })

  test('projects the desktop default and only emits changed provider and project views while subscribed', () => {
    const { call, listen, models, sessions } = fixture()
    const changed = vi.fn()
    const projectsChanged = vi.fn()
    const stop = listen(path, Channel.Model, Method.Change, undefined, changed)
    const stopProjects = listen(path, Channel.Changes, Method.Change, undefined, projectsChanged)
    const selection = { providerId, modelId: flash, options: { reasoningLevel: 'none' } }
    expect(call(Channel.Model, Method.View, { selection })).toMatchObject({
      revision: 1, preferredSelection: selection, effectiveSelection: selection,
      providers: [{ providerId, models: [
        { modelId: 'pro', config: { properties: { inputFormat: { supportsImage: true } } } }, { modelId: flash },
      ] }],
    })
    expect(call(Channel.Model, Method.View, { selection: { ...selection, providerId: 'external' } }))
      .toMatchObject({ effectiveSelection: null, selectionIssue: 'provider-not-found' })
    models.pop()
    sessions.pop()
    vi.advanceTimersByTime(2000)
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ revision: 2 }))
    expect(projectsChanged).not.toHaveBeenCalled()
    sessions.pop()
    vi.advanceTimersByTime(2000)
    expect(projectsChanged).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    stop()
    stopProjects()
    expect(vi.getTimerCount()).toBe(0)
  })
})
