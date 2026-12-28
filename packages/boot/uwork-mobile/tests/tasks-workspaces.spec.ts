/** The phone task index resolves directories through the workspace environment registry. */
import { randomUUID } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { Command } from '../src/commands.ts'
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
