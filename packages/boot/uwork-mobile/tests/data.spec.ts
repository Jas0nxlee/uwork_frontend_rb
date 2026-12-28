import { describe, expect, test, vi } from 'vitest'

import {
  AgentId, CoworkSessionStatusValue as Status, DshPermissionPreset, UWORK_PROVIDER_ID,
  type CoworkMessage, type CoworkSession, type UworkModel,
} from '../src/protocol.ts'
import { createMobileData, type MobileDesktop } from '../src/data.ts'

const path = '/workspace'
const modelId = 'ucas-deepseek-flash'
const modelOverride = UWORK_PROVIDER_ID + '/' + modelId
const defaultModels: UworkModel[] = [{
  id: modelId, name: 'Flash', thinkingConfig: { defaultLevel: 'low', options: [{ level: 'low' }, { level: 'high' }] },
}]
const turn = { submissionId: 'submission', prompt: 'Hello' }
const check = () => {}
const userMessage: CoworkMessage = { id: 'local-input', timestamp: 3, type: 'user', content: 'Hello' }

function task(overrides: Partial<CoworkSession> = {}): CoworkSession {
  return {
    id: 'task', title: 'Task', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
    scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
    modelOverride, ...overrides,
  }
}

function fixture() {
  const tasks = new Map<string, CoworkSession>()
  const models = [...defaultModels]
  const desktop = {
    store: () => ({
      getSession: (id: string, limit: number) => {
        const stored = tasks.get(id)
        if (!stored) return null
        return limit === 0 ? { ...stored, messages: [] } : stored
      },
      listSessions: () => [...tasks.values()],
    }),
    projects: () => [{ workspacePath: path, label: 'Work', projectId: 'one' }],
    canView: () => true,
    defaultModel: vi.fn<MobileDesktop['defaultModel']>(() => modelOverride),
    permission: () => DshPermissionPreset.WorkspaceWrite,
    start: vi.fn<MobileDesktop['start']>(async () => ({ success: true })),
    resume: vi.fn<MobileDesktop['resume']>(async () => ({ success: true })),
    stop: vi.fn<MobileDesktop['stop']>(async () => true),
  }
  const changed = vi.fn()
  const data = createMobileData(desktop, () => models, changed)
  return { data, desktop, tasks, models, changed }
}

describe('UWork mobile data guards', () => {
  test('falls back to the first available model or an empty id', () => {
    const f = fixture()
    expect(f.data.defaultModel()).toBe(modelId)
    f.desktop.defaultModel.mockReturnValue('other/model')
    expect(f.data.defaultModel()).toBe(modelId)
    f.models.pop()
    expect(f.data.defaultModel()).toBe('')
  })

  test('refuses a stored session whose model preset, model or thinking level changed', async () => {
    const f = fixture()
    f.tasks.set('preset', task({ id: 'preset', modelPresetId: 'preset-id' }))
    await expect(f.data.submit(path, 'preset', false, turn, modelId, check)).rejects.toThrow('Session model changed')
    const defaulted = task({ id: 'model' })
    Reflect.deleteProperty(defaulted, 'modelOverride')
    f.tasks.set('model', defaulted)
    f.desktop.defaultModel.mockReturnValue('other/model')
    await expect(f.data.submit(path, 'model', false, turn, modelId, check)).rejects.toThrow('Session model changed')
    f.desktop.defaultModel.mockReturnValue(modelOverride)
    f.tasks.set('thought', task({ id: 'thought', thinkingLevel: undefined }))
    await expect(f.data.submit(path, 'thought', false, turn, modelId, check, 'high')).rejects.toThrow('Session model changed')
    expect(f.desktop.resume).not.toHaveBeenCalled()
  })

  test('reports a refused desktop turn as unavailable', async () => {
    const f = fixture()
    f.tasks.set('task', task())
    f.desktop.resume.mockResolvedValueOnce({ success: false })
    await expect(f.data.submit(path, 'task', false, turn, modelId, check)).rejects.toThrow('Turn unavailable')
    expect(f.changed).not.toHaveBeenCalled()
  })

  test('checks the foreground execution and reports a refused stop', async () => {
    const f = fixture()
    f.tasks.set('task', task({ status: Status.Running, foregroundExecutionId: 'other', messages: [userMessage] }))
    await expect(f.data.stop(path, 'task', 'local-input', check)).rejects.toThrow('Turn changed')
    expect(f.desktop.stop).not.toHaveBeenCalled()
    f.tasks.set('task', task({ status: Status.Running, messages: [userMessage] }))
    await expect(f.data.stop(path, 'task', 'local-input', check)).resolves.toBeUndefined()
    f.tasks.set('task', task({ status: Status.Running, foregroundExecutionId: 'local-input', messages: [userMessage] }))
    await expect(f.data.stop(path, 'task', 'local-input', check)).resolves.toBeUndefined()
    f.desktop.stop.mockResolvedValueOnce(false)
    await expect(f.data.stop(path, 'task', 'local-input', check)).rejects.toThrow('Stop unavailable')
  })
})
