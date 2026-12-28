import { randomUUID } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  AgentId, CoworkSessionSource, CoworkSessionStatusValue as Status, desktopRequestId,
  DshPermissionPreset, UWORK_PROVIDER_ID, type CoworkSession,
} from '../src/protocol.ts'
import { Command, createCommands } from '../src/commands.ts'
import { Conversation, createConversation } from '../src/conversation.ts'
import { createMobileData, type MobileDesktop } from '../src/data.ts'
import { DeliveryKind } from '../src/frame.ts'
import { phoneHistory } from '../src/history.ts'

const Level = { Low: 'low', High: 'high' } as const
const clientId = 'phone'
const path = '/workspace'
const target = { workspacePath: path }
const modelId = 'ucas-deepseek-flash'
const modelOverride = UWORK_PROVIDER_ID + '/' + modelId
const modelSelection = { providerId: UWORK_PROVIDER_ID, modelId, options: { reasoningLevel: Level.High } }
const input = { text: 'Hello', modelSelection }
const initial = { workspaceId: path, firstInput: input }
const command = (type: string, sessionId: string | null, payload: unknown) => ({
  commandId: randomUUID(), clientId, type, sessionId, payload,
})

const defaultProjects = [{ projectId: 'one', label: 'Test', workspacePath: path }]

function setup(options: { projects?: typeof defaultProjects } = {}) {
  const tasks = new Map<string, CoworkSession>()
  const store = { getSession: (id: string) => tasks.get(id) ?? null,
    remoteCreationOwner: () => null, listSessions: () => [...tasks.values()] }
  const start = vi.fn<MobileDesktop['start']>(async (turn, permit) => {
    permit.assertCurrent()
    const id = permit.draftId!
    tasks.set(id, {
      id, title: 'Test', agentId: turn.agentId, modelOverride: turn.modelOverride, thinkingLevel: turn.thinkingLevel,
      status: Status.Running, scheduledTaskId: null, pinned: false, cwd: turn.cwd,
      messagesOffset: 0,
      messages: [{ id: 'local-input', timestamp: 3, type: 'user', content: turn.prompt,
        metadata: { requestId: desktopRequestId(turn.submissionId) } }], createdAt: 1, updatedAt: 3,
    })
    permit.assertCurrent()
    return { success: true }
  })
  const resume = vi.fn<MobileDesktop['resume']>(async (_turn, permit) => {
    permit.assertCurrent()
    return { success: true }
  })
  const stop = vi.fn<MobileDesktop['stop']>(async (_id, check) => { check(); return true })
  const permission = vi.fn<MobileDesktop['permission']>(() => DshPermissionPreset.WorkspaceWrite)
  const models = [{ id: modelId, name: 'Flash', thinkingConfig: { defaultLevel: 'low', options: [{ level: 'low' }, { level: 'high' }] } }]
  const changed = vi.fn()
  const data = createMobileData({
    start, resume, stop, permission, store: () => store, canView: id => tasks.has(id),
    projects: () => options.projects ?? defaultProjects, defaultModel: () => modelOverride,
  }, () => models, changed)
  const commands = createCommands(data)
  const lifetime = new AbortController()
  const current = () => { lifetime.signal.throwIfAborted() }
  const connect = () => createConversation(data, commands, current)
  const conversation = connect()
  const call = (method: string, params?: unknown) => conversation.call(path, method, [params], lifetime.signal)
  const send = (envelope: ReturnType<typeof command>) => call(Conversation.Send, { ...target, envelope })
  const hello = { protocolVersion: 3, kind: 'clientHello', clientId }
  call(Conversation.Connect, hello)
  return { conversation, call, send, commands, data, start, resume, stop, changed, tasks, models, permission, lifetime, connect, hello }
}

describe('Enterprise phone conversations', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })

  test('prewarms in memory, dispatches a single task and streams only visible content after the subscription ACK', async () => {
    const f = setup()
    const ack = await f.send(command(Command.Create, null, { workspaceId: path })) as { result: { sessionId: string } }
    const { sessionId } = ack.result
    expect(f.tasks.size).toBe(0)
    const emit = vi.fn()
    const close = f.conversation.listen(path, Conversation.Event, target, emit)
    const sub = f.call(Conversation.Subscribe, { ...target, sessionId }) as { ack: { subscriptionId: string } }
    expect(emit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(emit.mock.lastCall?.[0]).toMatchObject({ subscriptionId: sub.ack.subscriptionId,
      deliveryKind: DeliveryKind.Initial, frame: { payload: { snapshot: { control: { phase: 'draft' } } } } })
    const first = command(Command.Send, sessionId, input)
    const [sent, again] = await Promise.all([f.send(first), f.send(first)])
    expect(sent).toMatchObject({ status: 'accepted' })
    expect(sent).toEqual(again)
    expect(f.start).toHaveBeenCalledOnce()
    expect(f.start.mock.calls[0]?.[0]).toEqual({ cwd: path, agentId: AgentId.Main, submissionId: first.commandId,
      modelOverride, thinkingLevel: Level.High, prompt: input.text })
    expect(f.changed).toHaveBeenCalledWith(sessionId)
    await vi.advanceTimersByTimeAsync(1)
    expect(emit.mock.lastCall?.[0]).toMatchObject({ frame: { payload: { snapshot: {
      control: { activeWorks: [{ foregroundExecutionId: 'local-input', sourceCommandId: first.commandId }] },
    } } } })
    const task = f.tasks.get(sessionId)!
    task.status = Status.Completed
    task.messages.push({ id: 'answer', timestamp: 4, type: 'assistant', content: 'World' })
    await vi.advanceTimersByTimeAsync(750)
    expect(emit.mock.lastCall?.[0]).toMatchObject({ frame: { payload: { snapshot: {
      rows: { window: [{ kind: 'turnHeader' }, { kind: 'userInput' }, { kind: 'assistantText', text: 'World' }] },
    } } } })
    expect(JSON.stringify(emit.mock.calls)).not.toContain('internal-only')
    expect(await f.send(command(Command.Send, sessionId, input))).toMatchObject({ status: 'accepted' })
    expect(f.resume).toHaveBeenCalledOnce()
    f.call(Conversation.Resync, sub.ack)
    await vi.advanceTimersByTimeAsync(1)
    expect(emit.mock.lastCall?.[0]).toMatchObject({ deliveryKind: DeliveryKind.Recovery })
    f.call(Conversation.Unsubscribe, sub.ack)
    close()
    expect(vi.getTimerCount()).toBe(0)
  })

  test('accepts one manual continuation in the same task after an output limit', async () => {
    const f = setup()
    await f.send(command(Command.Create, null, initial))
    const [task] = f.tasks.values()
    if (!task) throw new Error('Missing task')
    task.messages = phoneHistory([
      { type: 'event', event: { seq: 1, time: 1, type: 'user/message', data: {
        role: 'user', id: 'local-input', source: { kind: 'user' }, content: [{ type: 'text', text: input.text }],
      } } },
      { type: 'event', event: { seq: 2, time: 2, type: 'assistant/message', data: { message: {
        role: 'assistant', id: 'reply', source: { kind: 'model' }, content: [{ type: 'text', text: '正文' }],
      } } } },
      { type: 'event', event: { seq: 3, time: 3, type: 'turn/end', data: { reason: { kind: 'max-tokens' } } } },
    ])
    task.status = Status.Completed
    const emit = vi.fn()
    const close = f.conversation.listen(path, Conversation.Event, target, emit)
    f.call(Conversation.Subscribe, { ...target, sessionId: task.id })
    await vi.advanceTimersByTimeAsync(1)
    expect(emit.mock.lastCall?.[0]).toMatchObject({ frame: { payload: { snapshot: {
      control: { phase: 'completedInterrupted', canStop: false }, inputRouting: { mode: 'startNow' },
      rows: { window: [{ kind: 'turnHeader' }, { kind: 'userInput' }, { text: '正文' },
        { text: '已达到输出上限，发送“继续”可让模型接着输出' }] },
    } } } })
    const followup = command(Command.Send, task.id, { text: '继续', requestedDelivery: 'startNow' })
    const result = await f.send(followup)
    expect(result).toMatchObject({ status: 'accepted' })
    expect(await f.send(followup)).toEqual(result)
    expect(f.resume).toHaveBeenCalledOnce()
    expect(f.resume.mock.calls[0]?.[0]).toMatchObject({ sessionId: task.id, prompt: '继续', submissionId: followup.commandId })
    close()
    f.conversation.dispose()
  })

  test('retains the unsent draft when the connection drops before admission', async () => {
    const f = setup()
    const draft = await f.send(command(Command.Create, null, { workspaceId: path })) as { result: { sessionId: string } }
    const { sessionId } = draft.result
    const envelope = command(Command.Send, sessionId, input)
    const terminal = new AbortController()
    f.start.mockImplementationOnce(async (_turn, permit) => {
      terminal.abort()
      permit.assertCurrent()
      return { success: true }
    })
    const sent = f.conversation.call(path, Conversation.Send, [{ ...target, envelope }], terminal.signal)
    await expect(sent).rejects.toThrow()
    expect(await f.send(envelope)).toMatchObject({ status: 'failed' })
    expect(f.commands.read(path, sessionId).draft).toBe(true)
    expect(f.changed).not.toHaveBeenCalled()
    expect(await f.send(command(Command.Send, sessionId, input))).toMatchObject({ status: 'accepted' })
    expect(f.tasks.get(sessionId)?.messages).toHaveLength(1)
  })

  test('keeps an admitted draft receipt for reconnect without replying to the disconnected terminal', async () => {
    const f = setup()
    const draft = await f.send(command(Command.Create, null, { workspaceId: path })) as { result: { sessionId: string } }
    const { sessionId } = draft.result
    const envelope = command(Command.Send, sessionId, input)
    const request = { ...target, envelope }
    const query = { ...target, commands: [envelope] }
    const terminal = new AbortController()
    const sent = f.conversation.call(path, Conversation.Send, [request], terminal.signal)
    const queried = f.conversation.call(path, Conversation.Query, [query], terminal.signal)
    expect(f.tasks.get(sessionId)?.messages).toHaveLength(1)
    terminal.abort()
    f.conversation.dispose()
    await Promise.all([expect(sent).rejects.toThrow(), expect(queried).rejects.toThrow()])
    const next = f.connect()
    const call = (method: string, params: unknown) => next.call(path, method, [params], f.lifetime.signal)
    call(Conversation.Connect, f.hello)
    const receipt = await call(Conversation.Send, request)
    expect(receipt).toMatchObject({ status: 'accepted', result: { inputId: envelope.commandId } })
    expect(await call(Conversation.Query, query)).toMatchObject({ results: [{ result: receipt }] })
    expect(f.commands.read(path, sessionId).draft).toBe(false)
    expect(f.start).toHaveBeenCalledOnce()
    const expired = call(Conversation.Query, query)
    f.lifetime.abort()
    await expect(expired).rejects.toThrow()
    next.dispose()
  })

  test('replays the original ACK across reconnect, rejects changed content and credentials', async () => {
    const f = setup()
    const create = command(Command.Create, null, initial)
    const result = await f.send(create)
    f.conversation.dispose()
    const next = f.connect()
    const call = (method: string, params: unknown) => next.call(path, method, [params], f.lifetime.signal)
    const packet = { ...target, envelope: create }
    expect(() => call(Conversation.Send, packet)).toThrow()
    call(Conversation.Connect, f.hello)
    expect(await call(Conversation.Send, packet)).toEqual(result)
    expect(await call(Conversation.Query, { ...target, commands: [create] })).toMatchObject({ results: [{ result }] })
    expect(await call(Conversation.Send, { ...target, envelope: { ...create, payload: {} } })).toMatchObject({ status: 'rejected' })
    expect(f.start).toHaveBeenCalledOnce()
    expect(() => call(Conversation.Connect, { ...f.hello, clientId: 'another' })).toThrow()
    f.lifetime.abort()
    expect(() => call(Conversation.Send, packet)).toThrow()
    expect(() => f.start.mock.calls[0]?.[1].assertCurrent()).toThrow()
  })

  test('disallows paths, commands, attachments, models and permissions outside the phone scope', async () => {
    const f = setup()
    for (const payload of [
      { ...initial, cwd: '/private' }, { ...initial, workspaceId: '/private' },
      { ...initial, sessionId: 'chosen-id' }, { ...initial, firstInput: { ...input, attachments: [{}] } },
      { ...initial, firstInput: { ...input, mode: 'yolo' } }, { ...initial, firstInput: { text: '/goal unrelated' } },
      { ...initial, firstInput: { ...input, modelSelection: { ...modelSelection, modelId: 'unapproved' } } },
      { ...initial, firstInput: { ...input, modelSelection: { ...modelSelection, options: { reasoningLevel: 'unsupported' } } } },
    ]) expect(await f.send(command(Command.Create, null, payload))).toMatchObject({ status: 'failed' })
    expect(() => f.call(Conversation.Send, { workspacePath: '/private', envelope: command(Command.Create, null, initial) })).toThrow()
    f.permission.mockReturnValue(DshPermissionPreset.FullAccess)
    expect(await f.send(command(Command.Create, null, initial))).toMatchObject({ status: 'failed' })
    expect(f.start).not.toHaveBeenCalled()
  })

  test('answers hello and initialize, rejects changed projects and unknown methods', async () => {
    const f = setup()
    expect(f.call(Conversation.Hello)).toMatchObject({
      kind: 'hello', protocolVersion: 3, clientMode: 'web-remote-replayable',
      capabilities: { nativeDialogs: false, localTerminal: false, binaryFrames: false, compression: 'none' },
    })
    expect(f.call(Conversation.Initialize, target)).toEqual({ available: true, workspaceKey: path })
    expect(() => f.call(Conversation.Initialize, { workspacePath: '/private' })).toThrow('Workspace unavailable')
    expect(() => f.call(Conversation.Send, {
      ...target, projectId: 'two', envelope: command(Command.Create, null, initial),
    })).toThrow('Project unavailable')
    await expect(f.call(Conversation.Send, {
      ...target, projectId: 'one', envelope: command(Command.Create, null, initial),
    })).resolves.toMatchObject({ status: 'accepted' })
    expect(() => f.call('unknownMethod', target)).toThrow('Unsupported method')
  })

  test('requires a handshake and rejects unsupported listener events', () => {
    const f = setup()
    const fresh = f.connect()
    const call = (method: string, params?: unknown) => fresh.call(path, method, [params], f.lifetime.signal)
    expect(() => call(Conversation.Send, { ...target, envelope: command(Command.Create, null, initial) }))
      .toThrow('Handshake required')
    expect(call(Conversation.Initialize, target)).toEqual({ available: true, workspaceKey: path })
    expect(() => fresh.listen(path, 'unsupportedEvent', target, vi.fn())).toThrow('Unsupported event')
  })

  test('serves rows and plans only for a subscribed session and honors row windows', async () => {
    const f = setup()
    await f.send(command(Command.Create, null, initial))
    const task = [...f.tasks.values()][0]
    if (!task) throw new Error('Missing task')
    task.messages = [
      { id: 'prompt', timestamp: 1, type: 'user', content: 'Hello' },
      { id: 'answer', timestamp: 2, type: 'assistant', content: 'World' },
    ]
    expect(() => f.call(Conversation.Rows, { ...target, sessionId: task.id, limit: 2 }))
      .toThrow('Subscription unavailable')
    expect(() => f.call(Conversation.Plans, { ...target, sessionId: task.id }))
      .toThrow('Subscription unavailable')
    const emit = vi.fn()
    const close = f.conversation.listen(path, Conversation.Event, target, emit)
    const sub = f.call(Conversation.Subscribe, { ...target, sessionId: task.id }) as { ack: { subscriptionId: string } }
    const plans = f.call(Conversation.Plans, { ...target, sessionId: task.id }) as {
      plans: readonly unknown[]
      atSeq: number
      atLogEpoch: string
    }
    expect(plans.plans).toEqual([])
    expect(plans.atSeq).toBe(0)
    expect(typeof plans.atLogEpoch).toBe('string')
    const all = f.call(Conversation.Rows, { ...target, sessionId: task.id, limit: 100 }) as {
      rows: { rowId: number }[]
      hasMore: boolean
      atSeq: number
    }
    expect(all.rows.length).toBeGreaterThan(1)
    expect(all.hasMore).toBe(false)
    const limited = f.call(Conversation.Rows, { ...target, sessionId: task.id, limit: 1 }) as {
      rows: { rowId: number }[]
      hasMore: boolean
    }
    expect(limited.rows).toHaveLength(1)
    expect(limited.hasMore).toBe(true)
    const firstRow = all.rows[0]
    if (!firstRow) throw new Error('Missing row')
    const before = f.call(Conversation.Rows, {
      ...target, sessionId: task.id, beforeRowId: firstRow.rowId + 1, limit: 2,
    }) as { rows: { rowId: number }[] }
    expect(before.rows.every(row => row.rowId < firstRow.rowId + 1)).toBe(true)
    const latest = all.rows.at(-1)
    if (!latest) throw new Error('Missing last row')
    expect((f.call(Conversation.Rows, { ...target, sessionId: task.id, beforeRowId: latest.rowId, limit: 2 }) as {
      rows: { rowId: number }[]
    }).rows.every(row => row.rowId < latest.rowId)).toBe(true)
    f.call(Conversation.Unsubscribe, { ...target, subscriptionId: sub.ack.subscriptionId })
    close()
    expect(vi.getTimerCount()).toBe(0)
  })

  test('replaces duplicate session subscriptions and enforces the subscription limit', async () => {
    const f = setup()
    for (let index = 0; index < 13; index++) {
      const sessionId = `session-${index}`
      f.tasks.set(sessionId, {
        id: sessionId, title: '', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
        scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
      })
    }
    const close = f.conversation.listen(path, Conversation.Event, target, vi.fn())
    const first = f.call(Conversation.Subscribe, { ...target, sessionId: 'session-0' }) as { ack: { subscriptionId: string } }
    const duplicate = f.call(Conversation.Subscribe, { ...target, sessionId: 'session-0' }) as {
      ack: { subscriptionId: string }
    }
    expect(duplicate.ack.subscriptionId).not.toBe(first.ack.subscriptionId)
    expect(() => f.call(Conversation.Resync, { ...target, subscriptionId: first.ack.subscriptionId }))
      .toThrow('Subscription unavailable')
    for (let index = 1; index < 12; index++) {
      f.call(Conversation.Subscribe, { ...target, sessionId: `session-${index}` })
    }
    expect(() => f.call(Conversation.Subscribe, { ...target, sessionId: 'session-12' }))
      .toThrow('Subscription limit')
    close()
  })

  test('drops subscriptions for a missing session or stale path and unsubscribes only matching ones', async () => {
    const f = setup()
    f.tasks.set('task', {
      id: 'task', title: '', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
      scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
    })
    const emit = vi.fn()
    const close = f.conversation.listen(path, Conversation.Event, target, emit)
    const sub = f.call(Conversation.Subscribe, { ...target, sessionId: 'task' }) as { ack: { subscriptionId: string } }
    const otherPath = '/workspace-other'
    expect(() => f.call(Conversation.Resync, { ...target, subscriptionId: 'missing' }))
      .toThrow('Subscription unavailable')
    expect(() => f.conversation.call(otherPath, Conversation.Resync, [{ subscriptionId: sub.ack.subscriptionId }],
      f.lifetime.signal)).toThrow('Subscription unavailable')
    expect(() => f.conversation.call(otherPath, Conversation.Unsubscribe, [{ subscriptionId: sub.ack.subscriptionId }],
      f.lifetime.signal)).toThrow('Subscription unavailable')
    await vi.advanceTimersByTimeAsync(0)
    const polls = emit.mock.calls.length
    await vi.advanceTimersByTimeAsync(750)
    expect(emit.mock.calls.length).toBe(polls)
    f.tasks.delete('task')
    await vi.advanceTimersByTimeAsync(750)
    expect(vi.getTimerCount()).toBe(0)
    expect(() => f.call(Conversation.Unsubscribe, { ...target, subscriptionId: sub.ack.subscriptionId }))
      .toThrow('Subscription unavailable')
    close()
    f.conversation.dispose()
  })

  test('skips subscriptions without a sink and stops the timer when the last listener closes', async () => {
    const f = setup()
    f.tasks.set('task', {
      id: 'task', title: '', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
      scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
    })
    const otherPath = '/other'
    const emit = vi.fn()
    const stop = f.conversation.listen(otherPath, Conversation.Event, { workspacePath: otherPath }, emit)
    const sub = f.call(Conversation.Subscribe, { ...target, sessionId: 'task' }) as { ack: { subscriptionId: string } }
    await vi.advanceTimersByTimeAsync(0)
    expect(emit).not.toHaveBeenCalled()
    f.call(Conversation.Unsubscribe, { ...target, subscriptionId: sub.ack.subscriptionId })
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  test('keeps other listeners and subscriptions while dropping a closed path', async () => {
    const otherPath = '/other'
    const f = setup({ projects: [...defaultProjects, { projectId: 'two', label: 'Other', workspacePath: otherPath }] })
    const task = {
      id: 'task', title: '', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
      scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
    }
    const otherTask = { ...task, id: 'other-task', cwd: otherPath }
    f.tasks.set(task.id, task)
    f.tasks.set(otherTask.id, otherTask)
    const emit = vi.fn()
    const stopFirst = f.conversation.listen(path, Conversation.Event, { workspacePath: path }, emit)
    const stopOther = f.conversation.listen(otherPath, Conversation.Event, { workspacePath: otherPath }, emit)
    const subPath = f.call(Conversation.Subscribe, { ...target, sessionId: task.id }) as { ack: { subscriptionId: string } }
    const subOther = f.conversation.call(otherPath, Conversation.Subscribe,
      [{ workspacePath: otherPath, sessionId: otherTask.id }], f.lifetime.signal) as { ack: { subscriptionId: string } }
    stopFirst()
    expect(() => f.call(Conversation.Resync, { subscriptionId: subPath.ack.subscriptionId }))
      .toThrow('Subscription unavailable')
    f.conversation.call(otherPath, Conversation.Unsubscribe,
      [{ subscriptionId: subOther.ack.subscriptionId }], f.lifetime.signal)
    expect(vi.getTimerCount()).toBe(0)
    stopOther()
    expect(vi.getTimerCount()).toBe(0)
  })

  test('keeps timers while another listener or subscription remains', async () => {
    const f = setup()
    const tasks = ['first-task', 'second-task'].map(id => ({
      id, title: '', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
      scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
    }))
    for (const task of tasks) f.tasks.set(task.id, task)
    const stopFirst = f.conversation.listen(path, Conversation.Event, { workspacePath: path }, vi.fn())
    const stopSecond = f.conversation.listen(path, Conversation.Event, { workspacePath: path }, vi.fn())
    const first = f.call(Conversation.Subscribe, { ...target, sessionId: 'first-task' }) as { ack: { subscriptionId: string } }
    const second = f.call(Conversation.Subscribe, { ...target, sessionId: 'second-task' }) as {
      ack: { subscriptionId: string }
    }
    stopFirst()
    f.call(Conversation.Unsubscribe, { subscriptionId: first.ack.subscriptionId })
    expect(f.call(Conversation.Resync, { subscriptionId: second.ack.subscriptionId }))
      .toMatchObject({ ack: { subscriptionId: second.ack.subscriptionId, mode: 'snapshot' } })
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    stopSecond()
    expect(vi.getTimerCount()).toBe(0)
  })

  test('protects running and existing tasks, checks the foreground ID, and excludes other task sources', async () => {
    const f = setup()
    await f.send(command(Command.Create, null, initial))
    const task = [...f.tasks.values()][0]
    if (!task) throw new Error('Missing task')
    for (const cmd of [command(Command.Delete, task.id, {}), command(Command.Stop, task.id, { expectedForegroundExecutionId: 'wrong' }),
      command(Command.Send, task.id, input)]) expect(await f.send(cmd)).toMatchObject({ status: 'failed' })
    expect(f.stop).not.toHaveBeenCalled()
    expect(await f.send(command(Command.Stop, task.id, { expectedForegroundExecutionId: 'local-input' }))).toMatchObject({ status: 'accepted' })
    expect(f.stop).toHaveBeenCalledOnce()
    task.status = Status.Completed
    expect(() => f.stop.mock.calls[0]?.[1]()).toThrow()
    expect(f.data.sessions()).toHaveLength(1)
    task.source = CoworkSessionSource.Im
    expect(f.data.sessions()).toEqual([])
    expect(() => f.data.session(path, task.id)).toThrow()
    task.source = CoworkSessionSource.Desktop
    f.models.length = 0
    expect(await f.send(command(Command.Send, task.id, input))).toMatchObject({ status: 'failed' })
    expect(f.resume).not.toHaveBeenCalled()
  })
})
