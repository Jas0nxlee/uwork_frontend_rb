import { crc32 } from 'node:zlib'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { createMobileWire, MobilePayload, type MobileWire, type MobileWireHost } from '../src/wire.ts'
import { ChannelType, decodeMessage, encodeMessage } from '../src/wireCodec.ts'
import { FrameKind } from '../src/wireFrames.ts'

const id = { bridgeSessionId: 'bridge-1', bridgeGeneration: 1, recoveryId: 'recovery-1' }
const open = { ...id, zcode_type: MobilePayload.Open, requestId: 'open', workspaceKey: '/a' }
const call = [ChannelType.Call, 0, 'project', 'readTree']
const wires: MobileWire[] = []
function setup(overrides: Partial<MobileWireHost> = {}) {
  const out: Record<string, unknown>[] = []
  const host: MobileWireHost = {
    deviceSid: 'paired-desktop',
    send(packet) { out.push(packet) },
    workspaces: () => [
      { workspacePath: '/a', label: 'A', projectId: 'project-a' },
      { workspacePath: '/b', label: 'B', projectId: 'project-b' },
    ],
    taskWorkspace: task => task === 'second-task' ? '/b' : undefined,
    call: vi.fn(() => ({ tasks: [] })),
    ...overrides,
  }
  const wire = createMobileWire(host)
  wires.push(wire)
  return { wire, host, out }
}

afterEach(() => {
  for (const wire of wires.splice(0)) wire.dispose()
  vi.useRealTimers()
})

function packet(message: Buffer, seq = 1) {
  return {
    ...id, zcode_type: FrameKind.Data, seq, messageSeq: seq,
    fragmentIndex: 0, fragmentCount: 1, messageBytes: message.length,
    checksum: { algorithm: 'crc32', value: crc32(message).toString(16).padStart(8, '0') },
    dataBase64: message.toString('base64'),
  }
}
function inbound() {
  let seq = 0
  return (data: Buffer) => {
    seq += 1
    return packet(data, seq)
  }
}
const message = (data: Record<string, unknown>) => decodeMessage(Buffer.from(data.dataBase64 as string, 'base64'))

describe('UWork phone wire', () => {
  test('answers bootstrap and directory requests with local targets only', () => {
    const { wire, out } = setup()
    expect(out[0]).toMatchObject({ zcode_type: MobilePayload.RequestView })
    wire.receive({ zcode_type: MobilePayload.Bootstrap, requestId: 'boot' })
    expect(out[1]).toMatchObject({ requestId: 'boot', success: true, result: {
      windowControlSessionId: 'paired-desktop', mobileTaskViewEpoch: out[0]?.epoch,
      initialViewState: { activeWorkspaceKey: '/a' },
      workspaces: [{ workspacePath: '/a', kind: 'local' }, { workspacePath: '/b', kind: 'local' }],
    } })
    wire.receive({ ...open, workspaceKey: '/b', taskId: 'second-task' })
    wire.receive({ zcode_type: MobilePayload.List, requestId: 'list' })
    expect(out.at(-1)).toMatchObject({ requestId: 'list', result: { activeWorkspaceKey: '/b', activeTaskId: 'second-task' } })
    wire.updateWorkspaces()
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Updated)
  })

  test('opens local projects and tasks using the trusted catalog, not a caller supplied path', () => {
    const { wire, host, out } = setup()
    for (const patch of [
      { workspaceKey: '/outside' }, { taskId: 'second-task' }, { taskId: 'unknown' },
      { project: { projectId: 'project-a', hostId: 'remote' } },
      { project: { projectId: 'unknown' } }, { project: { projectId: null }, taskId: 'second-task' },
    ]) {
      wire.receive({ ...open, ...patch })
      expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Failed)
    }
    wire.receive({ ...open, project: { projectId: 'project-b', hostId: 'local' } })
    expect(out.at(-2)).toMatchObject({ zcode_type: MobilePayload.Ready, ...id, bridge: { ...id, workspacePath: '/b' } })
    wire.receive(packet(encodeMessage(call, [])))
    expect(host.call).toHaveBeenCalledWith('/b', 'project', 'readTree', [], expect.any(AbortSignal))
    wire.receive({ ...open, bridgeGeneration: 2, taskHostId: 'local', taskId: 'second-task' })
    expect(out.at(-2)).toMatchObject({ bridge: { initialTaskId: 'second-task', workspacePath: '/b' } })
    wire.receive(open)
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Failed)
  })

  test('implements ChannelClient initialization, raw frames and cumulative ACK without duplicate execution', async () => {
    const { host, wire, out } = setup()
    wire.receive(open)
    // Literal UWork_frontend ChannelServer Initialize and ChannelClient call packets.
    expect(out[2]).toMatchObject({ zcode_type: FrameKind.Data, messageSeq: 1, dataBase64: 'BAEGyAEA' })
    wire.receive({ ...id, zcode_type: FrameKind.Ack, ackMessageSeq: 1 })
    const bytes = Buffer.from('040406640600010770726f6a656374010872656164547265650400', 'hex')
    const first = { ...packet(bytes), dataBase64: bytes.subarray(0, 8).toString('base64'), fragmentCount: 2 }
    const last = { ...first, seq: 2, dataBase64: bytes.subarray(8).toString('base64'), fragmentIndex: 1 }
    wire.receive(first)
    wire.receive(first)
    wire.receive({ ...last, recoveryId: 'other' })
    expect(host.call).not.toHaveBeenCalled()
    wire.receive(last)
    await Promise.resolve()
    expect(host.call).toHaveBeenCalledTimes(1)
    expect(out[3]).toEqual({ ...id, zcode_type: FrameKind.Ack, ackMessageSeq: 1 })
    expect(message(out[4] ?? {})).toEqual({ header: [ChannelType.Success, 0], value: { tasks: [] } })
    wire.receive(last)
    expect(host.call).toHaveBeenCalledTimes(1)
    expect(out.at(-1)).toEqual(out[3])
    wire.receive({ ...open, requestId: 'retry' })
    expect(out.at(-1)).toEqual(out[4])
  })

  test('waits for the ready announcement before releasing RPC frames, even on a busy relay', () => {
    vi.useFakeTimers()
    const sent: unknown[] = []
    let blocked = true
    const { host, wire } = setup({ send(payload) {
      if (blocked) return false
      sent.push(payload.zcode_type)
    } })
    wire.receive(open)
    wire.receive(packet(encodeMessage(call)))
    expect(host.call).not.toHaveBeenCalled()
    blocked = false
    vi.advanceTimersByTime(100)
    expect(sent).toEqual([MobilePayload.Ready, FrameKind.Data])
    blocked = true
    wire.receive(packet(encodeMessage(call)))
    blocked = false
    vi.advanceTimersByTime(100)
    expect(sent.at(-1)).toBe(FrameKind.Ack)
    expect(host.call).toHaveBeenCalledOnce()
  })

  test('cancels in-flight requests and unsubscribes on navigation; late results cannot escape', async () => {
    let emit!: (value: unknown) => void
    let signal!: AbortSignal
    let resolve!: (value: unknown) => void
    const unsubscribe = vi.fn()
    const { wire, out } = setup({
      listen: (_p, _c, _n, _a, callback) => { emit = callback; return unsubscribe },
      call: (_p, _c, _n, _a, abort) => {
        signal = abort
        return new Promise((done) => { resolve = done })
      },
    })
    wire.receive(open)
    wire.receive(packet(encodeMessage([ChannelType.Listen, 1, 'zcode-task', 'onDynamicTaskEvent'], { taskId: 't' })))
    emit('测试')
    expect(message(out.at(-1)!)).toEqual({ header: [ChannelType.Event, 1], value: '测试' })
    wire.receive(packet(encodeMessage(call), 2))
    wire.receive({ ...open, bridgeGeneration: 2, workspaceKey: '/b' })
    expect(signal.aborted).toBe(true)
    expect(unsubscribe).toHaveBeenCalledOnce()
    const count = out.length
    emit('stale')
    resolve('stale')
    await Promise.resolve()
    expect(out).toHaveLength(count)
  })

  test('rejects native writes and conceals internal exception details', async () => {
    const { wire, out } = setup({ call: () => { throw new Error('secret') } })
    wire.receive({ zcode_type: MobilePayload.Platform, method: 'saveMcpToUserDirectory', requestId: 'native' })
    expect(out.at(-1)).toMatchObject({ success: false })
    wire.receive(open)
    wire.receive(packet(encodeMessage(call, [])))
    await Promise.resolve()
    const reply = message(out.at(-1)!)
    expect(reply.header).toEqual([ChannelType.Error, 0])
    expect(JSON.stringify(reply.value)).not.toContain('secret')
  })

  test.each([
    { seq: 2 }, { messageSeq: 2 }, { dataBase64: '====' }, { messageBytes: 20_000_000 },
    { checksum: { algorithm: 'crc32', value: '00000000' } },
  ])('fails closed on damaged or oversized frames (%j)', (patch) => {
    const { wire, host, out } = setup()
    wire.receive(open)
    const good = packet(encodeMessage(call))
    wire.receive({ ...good, ...patch })
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
    wire.receive(good)
    expect(host.call).not.toHaveBeenCalled()
  })

  test('ignores retries after shutdown and times out a partial frame', () => {
    vi.useFakeTimers()
    const { wire, out } = setup()
    wire.receive(open)
    wire.receive({ ...packet(encodeMessage(call)), fragmentCount: 2 })
    vi.advanceTimersByTime(30_001)
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
    wire.dispose()
    const count = out.length
    wire.receive(open)
    wire.updateWorkspaces()
    vi.advanceTimersByTime(60_000)
    expect(out).toHaveLength(count)
  })

  test('validates task, file tree and project bindings before opening a bridge', () => {
    const { wire, out } = setup()
    for (const patch of [
      { taskId: 'second-task', fileTreeTaskId: 'second-task' },
      { fileTreeTaskId: 'second-task' },
      { taskId: 'second-task', taskHostId: 'remote' },
      { taskHostId: 'local' },
      { taskId: 'second-task', project: { projectId: 'project-a' } },
      { project: { projectId: 'project-a', draftId: '123e4567-e89b-12d3-a456-426614174000' } },
      { project: { projectId: 'project-a', reuseDraft: true } },
    ]) {
      wire.receive({ ...open, ...patch })
      expect(out.at(-1)?.zcode_type, JSON.stringify(patch)).toBe(MobilePayload.Failed)
    }
    const draft = '123e4567-e89b-12d3-a456-426614174000'
    wire.receive({ ...open, project: { projectId: null, draftId: draft, reuseDraft: true } })
    expect(out.at(-2)).toMatchObject({ zcode_type: MobilePayload.Ready, bridge: { workspacePath: '/a' } })
    wire.receive({ ...open, bridgeGeneration: 2, project: { projectId: 'project-a' } })
    expect(out.at(-2)).toMatchObject({ zcode_type: MobilePayload.Ready, bridge: { workspacePath: '/a' } })
    wire.receive({ ...open, bridgeGeneration: 3, fileTreeTaskId: 'second-task', taskHostId: 'local' })
    expect(out.at(-2)).toMatchObject({ zcode_type: MobilePayload.Ready, bridge: { workspacePath: '/b' } })
  })

  test('rejects bridge reuse with a changed path or task and an older generation', () => {
    const first = setup()
    first.wire.receive(open)
    first.wire.receive({ ...open, workspaceKey: '/b', taskId: 'second-task' })
    expect(first.out.at(-1)?.zcode_type).toBe(MobilePayload.Failed)
    const second = setup()
    second.wire.receive({ ...open, workspaceKey: '/b', taskId: 'second-task' })
    second.wire.receive({ ...open, workspaceKey: '/b' })
    expect(second.out.at(-1)?.zcode_type).toBe(MobilePayload.Failed)
    const third = setup()
    third.wire.receive(open)
    third.wire.receive({
      bridgeSessionId: 'bridge-1', recoveryId: 'recovery-1',
      zcode_type: MobilePayload.Open, requestId: 'open', workspaceKey: '/a',
    })
    expect(third.out.at(-1)?.zcode_type).toBe(MobilePayload.Failed)
  })

  test.each(['refresh', 'reopen', 'dispatch'])('rejects a reused directory on %s until a new bridge selects its new project', (action) => {
    const project = { workspacePath: '/a', label: 'Same', projectId: 'project-a' }
    const { wire, host, out } = setup({ workspaces: () => [project] })
    wire.receive({ ...open, project: { projectId: 'project-a' } })
    project.projectId = 'project-b'
    if (action === 'refresh') {
      wire.updateWorkspaces()
      expect(out.at(-2)?.zcode_type).toBe(MobilePayload.Degraded)
      wire.receive({ zcode_type: MobilePayload.Bootstrap, requestId: 'boot' })
      expect(out.at(-1)).toMatchObject({ result: { mobileViewState: undefined } })
    } else if (action === 'reopen') {
      wire.receive(open)
      expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Failed)
    }
    const first = packet(encodeMessage([ChannelType.Call, 1, 'zcode-agent', 'sendConversationCommandV4'], [{
      workspacePath: '/a', envelope: {
        clientId: 'phone', commandId: '123e4567-e89b-42d3-a456-426614174000', sessionId: null,
        type: 'createSession', payload: { workspaceId: '/a', firstInput: { text: 'First input' } },
      },
    }]))
    wire.receive(first)
    expect(host.call).not.toHaveBeenCalled()
    expect(out.some(entry => entry.zcode_type === MobilePayload.Degraded)).toBe(true)
    wire.receive({ ...open, bridgeGeneration: 2, project: { projectId: 'project-b' } })
    wire.receive({ ...first, bridgeGeneration: 2 })
    expect(host.call).toHaveBeenCalledOnce()
  })

  test('accepts a directory-only catalog but never downgrades a project binding to a path match', () => {
    const entry = { workspacePath: '/a', label: 'A' }
    const legacy = setup({ workspaces: () => [entry] })
    legacy.wire.receive(open)
    legacy.wire.updateWorkspaces()
    legacy.wire.receive(packet(encodeMessage(call)))
    expect(legacy.host.call).toHaveBeenCalledOnce()
    let tagged = true
    const { wire, host, out } = setup({ workspaces: () => [tagged ? { ...entry, projectId: 'one' } : entry] })
    wire.receive(open)
    tagged = false
    wire.receive(packet(encodeMessage(call)))
    expect(host.call).not.toHaveBeenCalled()
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
  })

  test('rejects malformed open requests without disturbing an existing bridge', () => {
    const { wire, out } = setup()
    const count = out.length
    wire.receive({ zcode_type: MobilePayload.Open, requestId: 'open', workspaceKey: '/a' })
    expect(out).toHaveLength(count)
    wire.receive({ ...open, workspaceKey: '' })
    expect(out.at(-1)).toMatchObject({ zcode_type: MobilePayload.Failed, requestId: 'open' })
  })

  test('degrades on invalid control-frame identifiers and headers', () => {
    const cases: { header: unknown[]; value?: unknown }[] = [
      { header: [ChannelType.Call, 'x', 'project', 'readTree'] },
      { header: [ChannelType.Call, -1, 'project', 'readTree'] },
      { header: [ChannelType.Call, 1.5, 'project', 'readTree'] },
      { header: [ChannelType.Call, 0] },
      { header: [ChannelType.Call, 0, 5, 'readTree'] },
      { header: [ChannelType.Call, 0, '', 'readTree'] },
      { header: [ChannelType.Call, 0, 'a'.repeat(129), 'readTree'] },
      { header: [ChannelType.Call, 0, 'project'] },
      { header: [ChannelType.Call, 0, 'project', ''] },
      { header: [ChannelType.Call, 0, 'project', 'm'.repeat(257)] },
      { header: [999, 0, 'project', 'readTree'] },
      { header: call, value: { not: 'an array' } },
    ]
    for (const entry of cases) {
      const { wire, out } = setup()
      wire.receive(open)
      wire.receive(packet(encodeMessage(entry.header, entry.value)))
      expect(out.at(-1)?.zcode_type, JSON.stringify(entry.header)).toBe(MobilePayload.Degraded)
    }
    const { wire, out } = setup()
    wire.receive(open)
    wire.receive(packet(encodeMessage([ChannelType.Call, 1e30, 'project', 'readTree'])))
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
  })

  test('rejects duplicate active ids and the active subscription limit', () => {
    const duplicate = setup({ listen: () => () => {} })
    const next = inbound()
    duplicate.wire.receive(open)
    duplicate.wire.receive(next(encodeMessage([ChannelType.Listen, 1, 'channel', 'event'])))
    duplicate.wire.receive(next(encodeMessage([ChannelType.Listen, 1, 'channel', 'event'])))
    expect(duplicate.out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
    const limited = setup({ listen: () => () => {} })
    const frames = inbound()
    limited.wire.receive(open)
    for (let i = 0; i < 512; i++) {
      limited.wire.receive(frames(encodeMessage([ChannelType.Listen, i, 'channel', 'event'])))
    }
    limited.wire.receive(frames(encodeMessage([ChannelType.Call, 512, 'project', 'readTree'])))
    expect(limited.out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
  })

  test('cancels in-flight calls and unsubscribes listeners by id', async () => {
    let signal: AbortSignal | undefined
    let rejectCall: ((error: Error) => void) | undefined
    const unsubscribe = vi.fn()
    const { wire, out } = setup({
      listen: () => unsubscribe,
      call: (_p, _c, _m, _a, abort) => {
        signal = abort
        return new Promise((_resolve, reject) => { rejectCall = reject })
      },
    })
    const next = inbound()
    wire.receive(open)
    wire.receive(next(encodeMessage([ChannelType.Listen, 3, 'channel', 'event'])))
    wire.receive(next(encodeMessage([ChannelType.Call, 4, 'project', 'readTree'])))
    wire.receive(next(encodeMessage([ChannelType.Cancel, 4])))
    expect(signal?.aborted).toBe(true)
    wire.receive(next(encodeMessage([ChannelType.Unlisten, 3])))
    expect(unsubscribe).toHaveBeenCalledOnce()
    wire.receive(next(encodeMessage([ChannelType.Cancel, 99])))
    const count = out.length
    rejectCall?.(new Error('late failure'))
    await Promise.resolve()
    await Promise.resolve()
    expect(out).toHaveLength(count)
  })

  test('swallows listener registration failures and missing optional listeners', async () => {
    const throwing = setup({ listen: () => { throw new Error('unavailable') } })
    throwing.wire.receive(open)
    throwing.wire.receive(packet(encodeMessage([ChannelType.Listen, 1, 'channel', 'event'])))
    expect(throwing.out.some(entry => entry.zcode_type === MobilePayload.Degraded)).toBe(false)
    throwing.wire.receive(packet(encodeMessage([ChannelType.Call, 1, 'project', 'readTree']), 2))
    await Promise.resolve()
    expect(throwing.host.call).toHaveBeenCalledOnce()
    const missing = setup()
    missing.wire.receive(open)
    missing.wire.receive(packet(encodeMessage([ChannelType.Listen, 1, 'channel', 'event'])))
    expect(missing.out.some(entry => entry.zcode_type === MobilePayload.Degraded)).toBe(false)
    missing.wire.receive(packet(encodeMessage([ChannelType.Call, 1, 'project', 'readTree']), 2))
    await Promise.resolve()
    expect(missing.host.call).toHaveBeenCalledOnce()
  })

  test('unsubscribes a listener cancelled while registration was in progress', () => {
    const ref: { wire?: MobileWire } = {}
    const unsubscribe = vi.fn()
    const { wire } = setup({
      listen: () => {
        ref.wire?.receive(packet(encodeMessage([ChannelType.Cancel, 7]), 2))
        return unsubscribe
      },
    })
    ref.wire = wire
    wire.receive(open)
    wire.receive(packet(encodeMessage([ChannelType.Listen, 7, 'channel', 'event']), 1))
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  test('degrades when an event callback cannot encode its value', () => {
    let emit: ((value: unknown) => void) | undefined
    const { wire, out } = setup({
      listen: (_p, _c, _n, _a, callback) => { emit = callback; return () => {} },
    })
    wire.receive(open)
    wire.receive(packet(encodeMessage([ChannelType.Listen, 1, 'channel', 'event'])))
    emit?.(1n)
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
  })

  test('stops answering when the bridge closes during a ready send', () => {
    const ref: { wire?: MobileWire } = {}
    const sent: unknown[] = []
    const { wire } = setup({
      send(payload) {
        sent.push(payload.zcode_type)
        if (payload.zcode_type === MobilePayload.Ready) ref.wire?.dispose()
      },
    })
    ref.wire = wire
    wire.receive(open)
    expect(sent).toEqual([MobilePayload.RequestView, MobilePayload.Ready])
  })

  test('degrades after one hundred busy-relay ready retries', () => {
    vi.useFakeTimers()
    const sent: { zcode_type?: unknown }[] = []
    const { wire } = setup({
      send(payload) {
        sent.push(payload)
        if (payload.zcode_type === MobilePayload.Ready) return false
      },
    })
    wire.receive(open)
    vi.advanceTimersByTime(10_000)
    expect(sent.filter(entry => entry.zcode_type === MobilePayload.Ready)).toHaveLength(101)
    expect(sent.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
    const count = sent.length
    vi.advanceTimersByTime(10_000)
    expect(sent).toHaveLength(count)
  })

  test('stops retrying when closed during a ready retry', () => {
    vi.useFakeTimers()
    const ref: { wire?: MobileWire } = {}
    const sent: { zcode_type?: unknown }[] = []
    const { wire } = setup({
      send(payload) {
        sent.push(payload)
        if (payload.zcode_type === MobilePayload.Ready) {
          ref.wire?.dispose()
          return false
        }
      },
    })
    ref.wire = wire
    wire.receive(open)
    expect(vi.getTimerCount()).toBe(0)
    expect(sent.some(entry => entry.zcode_type === MobilePayload.Degraded)).toBe(false)
  })

  test('handles ready retries closed by a later dispose through the degrade guard', () => {
    vi.useFakeTimers()
    const ref: { wire?: MobileWire } = {}
    let readyAttempts = 0
    const sent: { zcode_type?: unknown }[] = []
    const { wire } = setup({
      send(payload) {
        sent.push(payload)
        if (payload.zcode_type === MobilePayload.Ready) {
          readyAttempts += 1
          if (readyAttempts === 101) {
            ref.wire?.dispose()
            return false
          }
          return false
        }
      },
    })
    ref.wire = wire
    wire.receive(open)
    vi.advanceTimersByTime(10_000)
    expect(readyAttempts).toBe(101)
    expect(sent.some(entry => entry.zcode_type === MobilePayload.Degraded)).toBe(false)
  })

  test('records validated view updates and ignores unrelated ones', () => {
    const { wire, out } = setup({
      taskWorkspace: (task: string) => {
        if (task === 'second-task') return '/b'
        if (task === 'first-task') return '/a'
        return undefined
      },
    })
    wire.receive(open)
    wire.receive({ zcode_type: MobilePayload.View, viewState: { activeWorkspaceKey: '/a' } })
    wire.receive({ zcode_type: MobilePayload.Bootstrap, requestId: 'boot-1' })
    expect(out.at(-1)).toMatchObject({ result: { mobileViewState: { activeWorkspaceKey: '/a' } } })
    wire.receive({ zcode_type: MobilePayload.View, viewState: { activeWorkspaceKey: '/a', activeTaskId: 'first-task' } })
    wire.receive({ zcode_type: MobilePayload.List, requestId: 'list-1' })
    expect(out.at(-1)).toMatchObject({ result: { activeTaskId: 'first-task' } })
    for (const viewState of [
      { activeWorkspaceKey: '/b' },
      { activeWorkspaceKey: '/a', activeTaskId: 'second-task' },
      { activeWorkspaceKey: '' },
      undefined,
    ]) {
      wire.receive({ zcode_type: MobilePayload.View, viewState })
      wire.receive({ zcode_type: MobilePayload.List, requestId: 'list-2' })
      expect(out.at(-1)).toMatchObject({ result: { activeWorkspaceKey: '/a', activeTaskId: 'first-task' } })
    }
  })

  test('answers platform capability lookups and refuses reconnect requests', () => {
    const { wire, out } = setup()
    wire.receive({ zcode_type: MobilePayload.Platform, requestId: 'platform-1' })
    expect(out).toHaveLength(1)
    wire.receive({ zcode_type: MobilePayload.Platform, requestId: 'platform-2', method: 'isDockerAvailable' })
    expect(out.at(-1)).toMatchObject({ method: 'isDockerAvailable', success: true, result: false })
    wire.receive({ zcode_type: MobilePayload.Platform, requestId: 'platform-3', method: 'unknown' })
    expect(out.at(-1)).toMatchObject({ method: 'unknown', success: false })
    wire.receive({ zcode_type: MobilePayload.Reconnect, requestId: 'reconnect', workspaceKey: '/a' })
    expect(out.at(-1)).toMatchObject({
      zcode_type: MobilePayload.Reconnected, requestId: 'reconnect', workspaceKey: '/a', success: false,
    })
  })

  test('ignores requests without a usable request id and degrades a bridge whose workspace disappears', () => {
    const workspaces = [
      { workspacePath: '/a', label: 'A', projectId: 'project-a' },
      { workspacePath: '/b', label: 'B', projectId: 'project-b' },
    ]
    const { wire, out } = setup({ workspaces: () => workspaces })
    const count = out.length
    wire.receive({ zcode_type: MobilePayload.Bootstrap, requestId: '' })
    expect(out).toHaveLength(count)
    wire.receive(open)
    workspaces.shift()
    wire.updateWorkspaces()
    expect(out.at(-2)?.zcode_type).toBe(MobilePayload.Degraded)
    expect(out.at(-1)).toMatchObject({
      zcode_type: MobilePayload.Updated,
      result: { workspaces: [{ workspacePath: '/b' }], activeWorkspaceKey: '/b' },
    })
  })

  test('fails a repeated open request once the bridge degraded', () => {
    const { wire, out } = setup()
    wire.receive(open)
    wire.receive({ ...packet(encodeMessage(call)), dataBase64: '====' })
    expect(out.at(-1)?.zcode_type).toBe(MobilePayload.Degraded)
    wire.receive(open)
    expect(out.at(-1)).toMatchObject({ zcode_type: MobilePayload.Failed, requestId: 'open' })
  })

  test('reports no initial view state when the terminal has no workspaces', () => {
    const { wire, out } = setup({ workspaces: () => [] })
    wire.receive({ zcode_type: MobilePayload.Bootstrap, requestId: 'empty' })
    expect(out.at(-1)).toMatchObject({ result: { workspaces: [] } })
    expect(JSON.stringify(out.at(-1))).not.toContain('initialViewState')
    expect(JSON.stringify(out.at(-1))).not.toContain('mobileViewState')
  })
})
