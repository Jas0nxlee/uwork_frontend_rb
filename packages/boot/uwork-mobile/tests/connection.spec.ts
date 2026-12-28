import { crc32 } from 'node:zlib'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { CatalogAgent as Agent, CatalogChannel as Channel, CatalogMethod as Method } from '../src/catalog.ts'
import { createCommands } from '../src/commands.ts'
import { connectMobile } from '../src/connection.ts'
import { Conversation } from '../src/conversation.ts'
import { createMobileData, type MobileDesktop } from '../src/data.ts'
import {
  AgentId, CoworkSessionStatusValue as Status, DshPermissionPreset, UWORK_PROVIDER_ID, type CoworkSession,
} from '../src/protocol.ts'
import type { Relay } from '../src/relay.ts'
import { MobilePayload, type MobileWire } from '../src/wire.ts'
import { ChannelType, decodeMessage, encodeMessage } from '../src/wireCodec.ts'
import { FrameKind } from '../src/wireFrames.ts'

const path = '/workspace'
const modelId = 'ucas-deepseek-flash'
const modelOverride = UWORK_PROVIDER_ID + '/' + modelId
const bridge = { bridgeSessionId: 'bridge-1', bridgeGeneration: 1, recoveryId: 'recovery-1' }
const openPayload = { ...bridge, zcode_type: MobilePayload.Open, requestId: 'open', workspaceKey: path }
const hello = { protocolVersion: 3, kind: 'clientHello', clientId: 'phone' }
const wires: MobileWire[] = []

function packet(message: Buffer, seq: number) {
  return {
    ...bridge, zcode_type: FrameKind.Data, seq, messageSeq: seq,
    fragmentIndex: 0, fragmentCount: 1, messageBytes: message.length,
    checksum: { algorithm: 'crc32', value: crc32(message).toString(16).padStart(8, '0') },
    dataBase64: message.toString('base64'),
  }
}

function decodeFrame(value: unknown) {
  if (!value || typeof value !== 'object' || !('dataBase64' in value) || typeof value.dataBase64 !== 'string') {
    throw new Error('Missing outbound frame')
  }
  return decodeMessage(Buffer.from(value.dataBase64, 'base64'))
}

function setup(prepare?: MobileDesktop['prepare']) {
  const tasks = new Map<string, CoworkSession>()
  const store = { getSession: (id: string) => tasks.get(id) ?? null, listSessions: () => [...tasks.values()] }
  const start = vi.fn<MobileDesktop['start']>(async () => ({ success: true }))
  const resume = vi.fn<MobileDesktop['resume']>(async () => ({ success: true }))
  const stop = vi.fn<MobileDesktop['stop']>(async () => true)
  const permission = vi.fn<MobileDesktop['permission']>(() => DshPermissionPreset.WorkspaceWrite)
  const data = createMobileData({
    start, resume, stop, permission, store: () => store,
    canView: id => tasks.has(id),
    projects: () => [{ projectId: 'one', label: 'Test', workspacePath: path }],
    defaultModel: () => modelOverride,
    ...(prepare ? { prepare } : {}),
  }, () => [{ id: modelId, name: 'Flash' }], vi.fn())
  const commands = createCommands(data)
  const out: unknown[] = []
  const relay: Relay = {
    deviceSid: 'paired-desktop',
    send(payload) { out.push(payload); return true },
    stop: async () => {},
  }
  const current = vi.fn()
  const wire = connectMobile(relay, current, data, commands)
  wires.push(wire)
  let seq = 0
  const enroll = (id: string) => {
    const task: CoworkSession = {
      id, title: 'Test', cwd: path, createdAt: 1, updatedAt: 2, status: Status.Completed,
      pinned: false, agentId: AgentId.Main, messages: [],
    }
    tasks.set(id, task)
    return task
  }
  const open = (patch: Record<string, unknown> = {}) => {
    wire.receive({ ...openPayload, ...patch })
  }
  const call = async (channel: string, method: string, args: unknown[] | undefined, header: number) => {
    wire.receive(packet(encodeMessage([ChannelType.Call, header, channel, method], args), ++seq))
    for (let i = 0; i < 8; i++) await Promise.resolve()
  }
  const listen = (channel: string, event: string, arg: unknown, header: number) => {
    wire.receive(packet(encodeMessage([ChannelType.Listen, header, channel, event], arg), ++seq))
  }
  return { wire, out, current, open, call, listen, enroll }
}

describe('UWork mobile connection', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    for (const wire of wires.splice(0)) wire.dispose()
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  test('routes catalog calls, conversation calls and workspace updates over the paired bridge', async () => {
    const f = setup()
    f.enroll('task-one')
    expect(f.out[0]).toMatchObject({ zcode_type: MobilePayload.RequestView })
    f.open({ taskId: 'task-one' })
    expect(f.out[1]).toMatchObject({
      zcode_type: MobilePayload.Ready, bridge: { workspacePath: path, initialTaskId: 'task-one' },
    })
    expect(f.out[2]).toMatchObject({ zcode_type: FrameKind.Data, messageSeq: 1, dataBase64: 'BAEGyAEA' })
    await f.call(Channel.Project, Method.Tree, [{}], 1)
    expect(decodeFrame(f.out.at(-1)).header).toEqual([ChannelType.Success, 1])
    expect(decodeFrame(f.out.at(-1)).value).toMatchObject({ projects: [{ id: 'one' }] })
    f.current.mockClear()
    await f.call(Channel.Agent, Conversation.Connect, [hello], 2)
    expect(decodeFrame(f.out.at(-1)).header).toEqual([ChannelType.Success, 2])
    expect(f.current).toHaveBeenCalledTimes(2)
    f.wire.updateWorkspaces()
    expect(f.out.at(-1)).toMatchObject({ zcode_type: MobilePayload.Updated, result: { activeWorkspaceKey: path } })
  })

  test('prepares the requested session before subscribing through the conversation channel', async () => {
    const prepare = vi.fn<NonNullable<MobileDesktop['prepare']>>(async () => {})
    const f = setup(prepare)
    f.enroll('task-one')
    f.open()
    await f.call(Channel.Agent, Conversation.Connect, [hello], 1)
    f.current.mockClear()
    await f.call(Channel.Agent, Conversation.Subscribe, [{ workspacePath: path, sessionId: 'task-one' }], 2)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(path, 'task-one')
    expect(f.current.mock.calls.length).toBeGreaterThanOrEqual(2)
    const reply = decodeFrame(f.out.at(-1))
    expect(reply.header).toEqual([ChannelType.Success, 2])
    expect(reply.value).toMatchObject({ ack: { mode: 'snapshot' } })
  })

  test('subscribes without prepare when the desktop does not expose one', async () => {
    const f = setup()
    f.enroll('task-one')
    f.open()
    await f.call(Channel.Agent, Conversation.Connect, [hello], 1)
    await f.call(Channel.Agent, Conversation.Subscribe, [{ workspacePath: path, sessionId: 'task-one' }], 2)
    expect(decodeFrame(f.out.at(-1)).header).toEqual([ChannelType.Success, 2])
  })

  test('skips prepare for subscribe requests without a string session id', async () => {
    const prepare = vi.fn<NonNullable<MobileDesktop['prepare']>>(async () => {})
    const f = setup(prepare)
    f.open()
    await f.call(Channel.Agent, Conversation.Connect, [hello], 1)
    await f.call(Channel.Agent, Conversation.Subscribe, undefined, 2)
    await f.call(Channel.Agent, Conversation.Subscribe, [], 3)
    await f.call(Channel.Agent, Conversation.Subscribe, ['request'], 4)
    await f.call(Channel.Agent, Conversation.Subscribe, [{}], 5)
    await f.call(Channel.Agent, Conversation.Subscribe, [{ sessionId: 7 }], 6)
    expect(prepare).not.toHaveBeenCalled()
    expect(decodeFrame(f.out.at(-1)).header).toEqual([ChannelType.Error, 6])
  })

  test('rejects a subscription when the identity becomes stale during preparation', async () => {
    const prepare = vi.fn<NonNullable<MobileDesktop['prepare']>>(async () => {})
    const f = setup(prepare)
    f.enroll('task-one')
    f.open()
    await f.call(Channel.Agent, Conversation.Connect, [hello], 1)
    f.current.mockReset()
    f.current.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('stale') })
    await f.call(Channel.Agent, Conversation.Subscribe, [{ workspacePath: path, sessionId: 'task-one' }], 2)
    expect(prepare).toHaveBeenCalledExactlyOnceWith(path, 'task-one')
    expect(f.current).toHaveBeenCalledTimes(2)
    expect(decodeFrame(f.out.at(-1)).header).toEqual([ChannelType.Error, 2])
  })

  test('routes catalog and conversation subscriptions and disposes every bridge resource', async () => {
    const f = setup()
    f.enroll('task-one')
    f.open()
    await f.call(Channel.Agent, Conversation.Connect, [hello], 1)
    await f.call(Channel.Agent, Conversation.Subscribe, [{ workspacePath: path, sessionId: 'task-one' }], 2)
    f.current.mockClear()
    f.listen(Channel.Controller, Method.Frame, undefined, 10)
    expect(f.current).toHaveBeenCalledTimes(1)
    f.listen(Channel.Agent, Agent.SessionsFrame, { workspacePath: path }, 11)
    expect(f.current).toHaveBeenCalledTimes(2)
    f.current.mockClear()
    f.listen(Channel.Agent, Conversation.Event, { workspacePath: path }, 12)
    expect(f.current).toHaveBeenCalledTimes(2)
    await f.call(Channel.Agent, Agent.Sessions, [{ workspacePath: path }], 3)
    expect(decodeFrame(f.out.at(-1)).header).toEqual([ChannelType.Success, 3])
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    const count = f.out.length
    f.wire.dispose()
    expect(vi.getTimerCount()).toBe(0)
    f.wire.updateWorkspaces()
    f.wire.receive({ ...openPayload, requestId: 'again' })
    expect(f.out).toHaveLength(count)
  })
})
