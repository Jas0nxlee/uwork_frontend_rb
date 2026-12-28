/** The phone protocol binds projects to single directory paths across desktop environment changes. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { MobileError, type MobileGrant } from '../src/protocol.ts'
import { MobileTasks } from '../src/tasks.ts'

const path = '/work'
const model = { provider: 'managed', model: 'test-model' }

async function setup() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const { signal } = new AbortController()
  const grant: MobileGrant = {
    signal, generation: 'fixture',
    identity: {
      origin: 'https://mobile.example.test', orgId: 'org', userId: 'user', name: 'User', token: 'fixture',
      expiresAt: Date.now() + 60_000,
    },
  }
  const project = { id: 'project', defaultEnvironmentId: 'env', sessionIds: ['chat'], title: 'Work' }
  const projects = [project]
  const directories = new Map([[project.defaultEnvironmentId, [path]]])
  const unavailable = vi.fn(async (_resources: { path: string }[]): Promise<{ path: string }[]> => [])
  ctx.provide('workspaceRegistry', {
    list: () => projects, archivedSessionIds: [], pinnedSessionIds: [],
    environments: {
      get: (id: string) => ({ id, resources: directories.get(id)?.map(path => ({ kind: 'dir', path })) }),
      mainDirectory: (id: string) => directories.get(id)?.[0],
      unavailable,
    },
  } as never)
  const create = vi.fn()
  ctx.provide('sessionController', {
    create,
    list: async () => ({ items: [{
      sessionId: 'chat', cwd: path, updatedAt: 1, blank: false,
      projections: { kind: 'sequenced', asOfSeq: 1, values: {
        agentPreset: 'standard', title: 'Example', modelSelection: { next: model },
      } },
    }] }),
  } as never)
  ctx.provide('agents', { get: () => undefined } as never)
  ctx.provide('uworkExperts', { mobileTask: async () => ({}) } as never)
  ctx.provide('uworkModelProvisioning', {
    getState: async () => ({ status: 'ready', provider: model.provider, modelIds: [model.model] }),
  } as never)
  ctx.provide('uworkIdentity', {
    withSession: (run: (session: MobileGrant) => Promise<void>) => run(grant),
  } as never)
  ctx.provide('permissionPresets', {
    resolve: (name: string) => ({ approval: 'ask', sandbox: name }), defaultPreset: 'workspace-write',
  } as never)
  const resolveCallConfig = vi.fn(async () => {})
  ctx.provide('llm', {
    resolveModelInfo: async () => ({ provider: model.provider, id: model.model, name: 'Test model' }), resolveCallConfig,
  } as never)
  const tasks = new MobileTasks(ctx, grant, signal, 'standard')
  await tasks.refresh()
  const submit = () => tasks.data.submit(path, 'draft', true, { submissionId: 'first', prompt: 'Test' }, model.model, () => {})
  return { projects, project, directories, tasks, create, submit, resolveCallConfig, unavailable }
}

describe('Mobile project paths', () => {
  test('revokes a moved project before refresh and does not move its original conversation', async () => {
    const { tasks, directories } = await setup()
    expect(tasks.data.workspaces()).toEqual([{ projectId: 'project', label: 'Work', workspacePath: path }])
    expect(tasks.data.session(path, 'chat').title).toBe('Example')
    directories.set('env', ['/moved'])
    expect(tasks.data.workspaces()).toEqual([])
    expect(tasks.data.sessions()).toEqual([])
    expect(() => tasks.data.session(path, 'chat')).toThrow(MobileError)
    await tasks.refresh()
    expect(tasks.data.sessions()).toEqual([])
  })

  test('hides multi-directory and ambiguous projects even when the second project is empty', async () => {
    const { tasks, project, projects, directories } = await setup()
    directories.set('env', [path, '/extra'])
    expect(tasks.data.workspaces()).toEqual([])
    expect(tasks.data.sessions()).toEqual([])
    directories.set('env', [path])
    projects.push({ ...project, id: 'other', sessionIds: [], defaultEnvironmentId: 'second' })
    directories.set('second', [path])
    expect(tasks.data.workspaces()).toEqual([])
    await tasks.refresh()
    expect(tasks.data.workspaces()).toEqual([])
    expect(tasks.data.sessions()).toEqual([])
  })

  test('checks directory availability before creating a task and on each refresh', async () => {
    const { submit, unavailable, create, tasks } = await setup()
    unavailable.mockResolvedValue([{ path }])
    await expect(submit()).rejects.toThrow(MobileError)
    expect(create).not.toHaveBeenCalled()
    await tasks.refresh()
    expect(tasks.data.workspaces()).toEqual([])
    expect(tasks.data.sessions()).toEqual([])
  })

  test('refuses a new task if the project gains another directory during model resolution', async () => {
    const { submit, resolveCallConfig, directories, create } = await setup()
    resolveCallConfig.mockImplementationOnce(async () => { directories.set('env', [path, '/extra']) })
    await expect(submit()).rejects.toThrow(MobileError)
    expect(resolveCallConfig).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
  })
})
