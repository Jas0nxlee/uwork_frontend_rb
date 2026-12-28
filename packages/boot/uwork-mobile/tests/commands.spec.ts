import { randomUUID } from 'node:crypto'

import { describe, expect, test, vi } from 'vitest'

import {
  AgentId, CoworkSessionStatusValue as Status, UWORK_PROVIDER_ID,
  type CoworkSession, type UworkModel,
} from '../src/protocol.ts'
import { Command, createCommands } from '../src/commands.ts'
import type { MobileRuntime } from '../src/data.ts'
import { phoneReplyText, truncateRedactedChars } from '../src/redact.ts'

const path = '/workspace'
const other = '/other'
const clientId = 'phone'
const modelId = 'ucas-deepseek-flash'
const plainModelId = 'ucas-deepseek-plain'
const models: UworkModel[] = [
  { id: modelId, name: 'Flash', thinkingConfig: { defaultLevel: 'low', options: [{ level: 'low' }, { level: 'high' }] } },
  { id: plainModelId, name: 'Plain' },
]
const command = (type: string, sessionId: string | null, payload: unknown) => ({
  commandId: randomUUID(), clientId, type, sessionId, payload,
})

function task(overrides: Partial<CoworkSession> = {}): CoworkSession {
  return {
    id: 'task', title: 'Task', cwd: path, agentId: AgentId.Main, status: Status.Idle, pinned: false,
    scheduledTaskId: null, messages: [], messagesOffset: 0, createdAt: 1, updatedAt: 2,
    modelOverride: UWORK_PROVIDER_ID + '/' + modelId, ...overrides,
  }
}

function fixture() {
  const tasks = new Map<string, CoworkSession>()
  const projects = [{ workspacePath: path, label: 'Work', projectId: 'one' }]
  const submit = vi.fn<MobileRuntime['submit']>(async () => undefined)
  const stop = vi.fn<MobileRuntime['stop']>(async () => {})
  const runtime: MobileRuntime = {
    workspaces: () => projects,
    sessions: () => [...tasks.values()],
    models: () => models,
    defaultModel: () => modelId,
    session: (selected: string, id: string) => {
      const stored = tasks.get(id)
      if (!stored || stored.cwd !== selected) throw new Error('Task unavailable')
      return stored
    },
    submit,
    stop,
    prepare: undefined,
  }
  const commands = createCommands(runtime)
  const send = (raw: ReturnType<typeof command>, pathValue = path, client = clientId) =>
    commands.send(pathValue, client, raw, () => {})
  return { commands, tasks, submit, stop, send, projects }
}

describe('UWork phone commands', () => {
  test('keeps a draft model, level and deletion across commands', async () => {
    const f = fixture()
    const created = await f.send(command(Command.Create, null, { workspaceId: path }))
    const draftId = (created.result as { sessionId: string }).sessionId
    expect(f.commands.read(path, draftId)).toMatchObject({ draft: true, model: modelId })
    expect(() => f.commands.read(other, draftId)).toThrow('Task unavailable')
    await expect(f.send(command(Command.Model, draftId, {
      provider: UWORK_PROVIDER_ID, model: plainModelId, thought: 'none',
    }))).resolves.toMatchObject({ status: 'accepted' })
    expect(f.commands.read(path, draftId)).toMatchObject({
      session: { modelOverride: UWORK_PROVIDER_ID + '/' + plainModelId, thinkingLevel: undefined },
    })
    await expect(f.send(command(Command.Model, draftId, {
      provider: UWORK_PROVIDER_ID, model: modelId, thought: 'high',
    }))).resolves.toMatchObject({ status: 'accepted' })
    expect(f.commands.read(path, draftId)).toMatchObject({ session: { thinkingLevel: 'high' } })
    await expect(f.send(command(Command.Delete, draftId, {}))).resolves.toMatchObject({ status: 'accepted' })
    expect(() => f.commands.read(path, draftId)).toThrow('Task unavailable')
    expect(f.submit).not.toHaveBeenCalled()
  })

  test('reads a stored session with its default model or an unknown override', () => {
    const f = fixture()
    const defaulted = task()
    Reflect.deleteProperty(defaulted, 'modelOverride')
    f.tasks.set('task', defaulted)
    expect(f.commands.read(path, 'task')).toMatchObject({ model: modelId, draft: false })
    f.tasks.set('missing', task({ id: 'missing', modelOverride: UWORK_PROVIDER_ID + '/missing' }))
    expect(f.commands.read(path, 'missing')).toMatchObject({ model: '' })
  })

  test('rejects invalid task shapes, busy ids, foreign workspaces and unknown clients', async () => {
    const f = fixture()
    await expect(f.send(command(Command.Send, null, { text: 'Hello', requestedDelivery: 'startNow' })))
      .resolves.toMatchObject({ status: 'failed' })
    f.tasks.set('task', task())
    const pending = Promise.withResolvers<undefined>()
    f.submit.mockImplementationOnce(() => pending.promise)
    const first = f.send(command(Command.Send, 'task', { text: 'Hello', requestedDelivery: 'startNow' }))
    await expect(f.send(command(Command.Send, 'task', { text: 'Hello', requestedDelivery: 'startNow' })))
      .resolves.toMatchObject({ status: 'failed' })
    await expect(f.send(command(Command.Create, null, { workspaceId: other })))
      .resolves.toMatchObject({ status: 'failed' })
    expect(() => f.send(command(Command.Send, 'task', { text: 'Hello' }), path, 'other-client'))
      .toThrow('Unknown client')
    pending.resolve(undefined)
    await expect(first).resolves.toMatchObject({ status: 'accepted' })
  })

  test('limits in-flight task concurrency to eight', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<undefined>()
    f.submit.mockImplementation(() => pending.promise)
    const running: Promise<unknown>[] = []
    for (let index = 0; index < 8; index++) {
      const id = `task-${index}`
      f.tasks.set(id, task({ id }))
      running.push(f.send(command(Command.Send, id, { text: 'Hello', requestedDelivery: 'startNow' })))
    }
    f.tasks.set('extra', task({ id: 'extra' }))
    await expect(f.send(command(Command.Send, 'extra', { text: 'Hello', requestedDelivery: 'startNow' })))
      .resolves.toMatchObject({ status: 'failed' })
    pending.resolve(undefined)
    await Promise.all(running)
    expect(f.submit).toHaveBeenCalledTimes(8)
  })

  test('reclaims a draft only at capacity after another project takes its directory', async () => {
    const f = fixture()
    const create = (workspaceId: string) => f.send(command(Command.Create, null, { workspaceId }), workspaceId)
    const original = { workspacePath: other, label: 'Other', projectId: 'two' }
    f.projects.push(original)
    const draft = (await create(other)).result as { sessionId: string }
    original.projectId = 'three'
    for (let index = 0; index < 31; index++) await create(path)
    original.projectId = 'two'
    expect(f.commands.read(other, draft.sessionId).draft).toBe(true)
    f.projects.pop()
    await expect(create(path)).resolves.toMatchObject({ status: 'failed' })
    f.projects.push(original)
    const pending = Promise.withResolvers<undefined>()
    f.submit.mockImplementationOnce(() => pending.promise)
    const sending = f.send(command(Command.Send, draft.sessionId, { text: 'Hello' }), other)
    original.projectId = 'three'
    await expect(create(path)).resolves.toMatchObject({ status: 'failed' })
    pending.reject(new Error('Project changed'))
    await expect(sending).resolves.toMatchObject({ status: 'failed' })
    await expect(create(path)).resolves.toMatchObject({ status: 'accepted' })
    original.projectId = 'two'
    expect(() => f.commands.read(other, draft.sessionId)).toThrow('Task unavailable')
    await expect(create(path)).resolves.toMatchObject({ status: 'failed' })
  })

  test('caps stored draft and command history entries and queries unknown receipts', async () => {
    const f = fixture()
    for (let index = 0; index < 32; index++) {
      await f.send(command(Command.Create, null, { workspaceId: path }))
    }
    await expect(f.send(command(Command.Create, null, { workspaceId: path })))
      .resolves.toMatchObject({ status: 'failed' })
    const unknown = command(Command.Send, 'task', {})
    await expect(f.commands.query(path, clientId, { commands: [unknown] }))
      .resolves.toEqual({ results: [{ key: { sessionId: 'task', commandId: unknown.commandId }, result: 'unknown' }] })
    let refused = false
    for (let index = 0; index < 5000 && !refused; index++) {
      try {
        await f.send(command('unknown', 'task', {}))
      } catch {
        refused = true
      }
    }
    expect(refused).toBe(true)
  })

  test('refuses a command for a workspace that is no longer authorized', async () => {
    const f = fixture()
    f.tasks.set('task', task())
    await expect(f.send(command(Command.Send, 'task', { text: 'Hello', requestedDelivery: 'startNow' }), other))
      .resolves.toMatchObject({ status: 'failed' })
    expect(f.submit).not.toHaveBeenCalled()
  })

  test('sanitizes reply previews with quoted, unquoted and structured credentials', () => {
    expect(phoneReplyText('password="secret"', 100)).toBe('password="[redacted]"')
    expect(phoneReplyText("password='secret'", 100)).toBe("password='[redacted]'")
    expect(truncateRedactedChars('api_key=secret', 100)).toBe('api_key=[redacted]')
    const nested = JSON.stringify({ value: { list: [{ token: 'secret' }, 'safe'] } })
    expect(phoneReplyText(nested, 100)).toBe('{"value":{"list":[{"token":"[redacted]"},"safe"]}}')
    const deep = '[1,null,true,"safe"]'
    expect(phoneReplyText(deep, 100)).toBe(deep)
  })
})
