/** The phone task index resolves directories through the workspace environment registry. */
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { Command } from '../src/commands.ts'
import { Conversation, createConversation } from '../src/conversation.ts'
import { MobileError } from '../src/protocol.ts'
import { fixture, model, project, provider, sid, summary, wid } from './mobile-tasks-fixture.ts'

async function twoProjects() {
  const f = fixture({
    projects: [project('first', 'env-a', 'Work'), project('second', 'env-b', 'Other')],
    directories: { 'env-a': '/w/a', 'env-b': '/w/b' },
    sessions: [],
  })
  await f.tasks.refresh()
  const reassign = async () => {
    f.directories.set('env-a', '/w/c')
    f.directories.set('env-b', '/w/a')
    await f.tasks.refresh()
  }
  const send = (type: string, sessionId: string | null, payload: unknown) => f.tasks.commands.send(
    '/w/a', 'phone', { type, sessionId, payload, clientId: 'phone', commandId: randomUUID() }, () => {},
  )
  return { ...f, reassign, send }
}

async function disconnectedDraft() {
  const f = await twoProjects()
  const draft = await f.send(Command.Create, null, { workspaceId: '/w/a' })
  const { sessionId } = draft.result as { sessionId: string }
  const connect = (signal: AbortSignal) => {
    const connection = createConversation(f.tasks.data, f.tasks.commands, () => {})
    connection.call('/w/a', Conversation.Connect, [{ kind: 'clientHello', protocolVersion: 3, clientId: 'phone' }], signal)
    const send = (commandId: string, text = 'Hello') => connection.call('/w/a', Conversation.Send, [{
      envelope: { commandId, clientId: 'phone', sessionId, type: Command.Send, payload: { text } },
    }], signal)
    return { send, dispose: () => { connection.dispose() } }
  }
  const terminal = new AbortController()
  const initial = connect(terminal.signal)
  const create = f.controller.create
  f.controller.create = async (request) => {
    const result = await create(request)
    f.items.push(summary(request.sessionId, '/w/a', { blank: true }))
    terminal.abort()
    return result
  }
  const failed = randomUUID()
  await expect(initial.send(failed)).rejects.toMatchObject({ name: 'AbortError' })
  initial.dispose()
  await f.tasks.refresh()
  expect(f.tasks.commands.read('/w/a', sessionId).draft).toBe(true)
  expect(f.queued).toEqual([])
  return { ...f, failed, id: sid(sessionId), reconnect: () => connect(new AbortController().signal) }
}

describe('UWork mobile tasks', () => {
  test('retries a disconnected first prompt only on a new command and admits it once', async () => {
    const f = await disconnectedDraft()
    const next = f.reconnect()
    await expect(next.send(f.failed)).resolves.toMatchObject({ status: 'failed' })
    expect(f.queued).toEqual([])
    const commandId = randomUUID()
    const receipt = await next.send(commandId)
    expect(receipt).toMatchObject({ status: 'accepted', result: { inputId: commandId } })
    await expect(next.send(commandId)).resolves.toEqual(receipt)
    await expect(next.send(commandId, 'Other')).resolves.toMatchObject({ status: 'rejected' })
    expect(f.tasks.commands.read('/w/a', f.id).draft).toBe(false)
    await expect(f.tasks.data.submit('/w/a', f.id, true, { submissionId: 'reuse', prompt: 'Again' }, model, () => {}))
      .rejects.toThrow(MobileError)
    expect(f.created).toEqual([{ sessionId: f.id, workspaceId: wid('first'), agentPreset: 'standard' }])
    expect(f.queued).toEqual([{ id: f.id, requestId: 'desktop-' + commandId, text: 'Hello' }])
    next.dispose()
  })

  type Draft = Awaited<ReturnType<typeof disconnectedDraft>>
  test.each<[string, (f: Draft) => void | Promise<void>]>([
    ['the project changes', f => f.reassign()],
    ['the login changes', (f) => { f.identityService.withSession = async run => run({ generation: 'other' }) }],
    ['ownership is lost', (f) => { f.experts.mobileTask.mockResolvedValueOnce(undefined) }],
    ['the Session is archived', (f) => { f.archived.push(f.id) }],
    ['the Session is unloaded', (f) => { f.registered.delete(f.id) }],
    ['the Session is replaced', (f) => { f.registered.set(f.id, { ...f.agent.session }) }],
    ['the Agent has another Session', (f) => {
      f.controller.resolveAgent = async () => ({ agent: { ...f.agent, session: { ...f.agent.session } } })
    }],
    ['a turn finished', (f) => { f.agents.turnBoundaryOf = () => ({ openTurnStartSeq: null, lastTurn: 1 }) }],
    ['a turn opened', (f) => { f.agents.turnBoundaryOf = () => ({ openTurnStartSeq: 1, lastTurn: 0 }) }],
    ['input is queued', (f) => { f.agent.inbox.nextTurn.push('desktop prompt') }],
    ['the project loses the Session before admission', (f) => {
      const queue = f.controller.queueText
      f.controller.queueText = async (...args) => {
        f.records.set('first', project('first', 'env-a', 'Work'))
        return queue(...args)
      }
    }],
    ['the Session detaches during admission', (f) => {
      const queue = f.controller.queueText
      f.controller.queueText = async (...args) => {
        f.registered.delete(f.id)
        return queue(...args)
      }
    }],
  ])('refuses to retry a disconnected draft when %s', async (_reason, invalidate) => {
    const f = await disconnectedDraft()
    const next = f.reconnect()
    await invalidate(f)
    await expect(next.send(randomUUID())).resolves.toMatchObject({ status: 'failed' })
    expect(f.created).toHaveLength(1)
    expect(f.queued).toEqual([])
    next.dispose()
  })

  test('lists projects and conversations from the environment main directory', async () => {
    const f = fixture()
    await f.tasks.refresh()
    expect(f.tasks.data.workspaces()).toEqual([{ projectId: wid('ws'), workspacePath: '/w/a', label: 'Work' }])
    expect(f.tasks.data.sessions()).toMatchObject([{ id: sid('one'), cwd: '/w/a', title: 'Hello' }])
    expect(f.tasks.data.session('/w/a', 'one')).toMatchObject({
      id: sid('one'), cwd: '/w/a', modelOverride: provider + '/' + model,
    })
  })

  test('revokes access when the default environment disappears before a refresh', async () => {
    const f = fixture()
    await f.tasks.refresh()
    f.directories.delete('env-a')
    expect(f.tasks.data.workspaces()).toEqual([])
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toEqual([])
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
    expect(f.created).toEqual([{ sessionId: sid(draftId), workspaceId: wid('ws'), agentPreset: 'standard' }])
    expect(f.queued).toEqual([{ id: sid(draftId), requestId: 'desktop-submission-one', text: 'Hello' }])
    expect(f.agent.model.current()).toEqual({ provider, model, reasoningEffort: undefined })
  })

  test('refuses a Session that disappears while the Host is creating the draft', async () => {
    const f = await twoProjects()
    const create = f.controller.create
    f.controller.create = async (request) => {
      const result = await create(request)
      f.registered.delete(sid(request.sessionId))
      return result
    }
    await expect(f.send(Command.Create, null, { workspaceId: '/w/a', firstInput: { text: 'Hello' } }))
      .resolves.toMatchObject({ status: 'failed' })
    expect(f.queued).toEqual([])
  })

  test('refuses a new task when the workspace directory becomes unavailable before admission', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    f.unavailable.add('/w/a')
    await expect(f.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission-one', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Task unavailable')
    expect(f.created).toEqual([])
    expect(f.queued).toEqual([])
  })

  test('keeps a phone draft with the project that owned its directory when it was created', async () => {
    const f = await twoProjects()
    const created = await f.send(Command.Create, null, { workspaceId: '/w/a' })
    const { sessionId } = created.result as { sessionId: string }
    await f.reassign()
    expect(() => f.tasks.commands.read('/w/a', sessionId)).toThrow(MobileError)
    await expect(f.send(Command.Send, sessionId, { text: 'For the first project' })).resolves.toMatchObject({ status: 'failed' })
    expect(f.created).toEqual([])
    expect(f.queued).toEqual([])

    const fresh = await f.send(Command.Create, null, { workspaceId: '/w/a' })
    const replacement = fresh.result as { sessionId: string }
    await expect(f.send(Command.Send, replacement.sessionId, { text: 'For the second project' }))
      .resolves.toMatchObject({ status: 'accepted' })
    expect(f.created).toMatchObject([{ workspaceId: wid('second') }])
    expect(f.queued).toMatchObject([{ text: 'For the second project' }])
  })

  test('rejects a first message when the directory changes hands while confirming the employee identity', async () => {
    const f = await twoProjects()
    const withSession = f.identityService.withSession
    f.identityService.withSession = async (run, signal) => {
      await f.reassign()
      return withSession(run, signal)
    }
    await expect(f.send(Command.Create, null, { workspaceId: '/w/a', firstInput: { text: 'For the first project' } }))
      .resolves.toMatchObject({ status: 'failed' })
    expect(f.created).toEqual([])
    expect(f.queued).toEqual([])
  })

  test('refuses a follow-up when both the session and directory move during the identity check', async () => {
    const f = fixture()
    await f.tasks.refresh()
    const withSession = f.identityService.withSession
    f.identityService.withSession = async (run, signal) => {
      f.records.delete('ws')
      f.records.set('other', project('other', 'env-b', 'Other', ['one']))
      f.directories.set('env-b', '/w/a')
      await f.tasks.refresh()
      return withSession(run, signal)
    }
    await expect(f.tasks.data.submit(
      '/w/a', 'one', false, { submissionId: 'follow-up', prompt: 'Again' }, model, () => {},
    )).rejects.toThrow(MobileError)
    expect(f.queued).toEqual([])
  })

  test('refuses creation if a different project takes the same directory during model resolution', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    f.llm.resolveCallConfig = async (config) => {
      f.records.delete('ws')
      f.records.set('other', project('other', 'env-a', 'Other'))
      await f.tasks.refresh()
      return config
    }
    await expect(f.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission-one', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Task unavailable')
    expect(f.created).toEqual([])
    expect(f.queued).toEqual([])
  })

  test('continues an existing task through its Workspace record without creating a Session', async () => {
    const f = fixture()
    await f.tasks.refresh()
    await f.tasks.data.submit('/w/a', 'one', false, { submissionId: 'submission-two', prompt: 'Again' }, model, () => {})
    expect(f.created).toEqual([])
    expect(f.queued).toEqual([{ id: sid('one'), requestId: 'desktop-submission-two', text: 'Again' }])
  })

  test('refuses a new task when the resolved Agent drives another workspace directory', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    f.agent.session.header.cwd = '/w/elsewhere'
    await expect(f.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission-one', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Task unavailable')
    expect(f.queued).toEqual([])
  })

  test('clears the listed projects when a refresh fails', async () => {
    const f = fixture()
    await f.tasks.refresh()
    f.ctx.sessionController.list = async () => { throw new Error('list failed') }
    await expect(f.tasks.refresh()).rejects.toThrow('list failed')
    expect(f.tasks.data.workspaces()).toEqual([])
  })
})
