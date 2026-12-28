import { crc32 } from 'node:zlib'

import { afterEach, describe, expect, test, vi } from 'vitest'

import { createFrames, FrameKind } from '../src/wireFrames.ts'

const id = { bridgeSessionId: 'bridge-1', bridgeGeneration: 1, recoveryId: 'recovery-1' }
const active: ReturnType<typeof createFrames>[] = []

function fixture(send: Parameters<typeof createFrames>[1], fault: () => void = () => {}) {
  const frames = createFrames(id, send, fault)
  active.push(frames)
  return frames
}

afterEach(() => {
  for (const frames of active.splice(0)) frames.dispose()
  vi.useRealTimers()
})

function outboundBase64(packet: Record<string, unknown>): Buffer {
  const data = packet.dataBase64
  if (typeof data !== 'string') throw new Error('Missing outbound frame data')
  return Buffer.from(data, 'base64')
}

function frame(message: Buffer, seq: number) {
  return {
    ...id, zcode_type: FrameKind.Data, seq, messageSeq: seq,
    fragmentIndex: 0, fragmentCount: 1, messageBytes: message.length,
    checksum: { algorithm: 'crc32', value: crc32(message).toString(16).padStart(8, '0') },
    dataBase64: message.toString('base64'),
  }
}

describe('UWork wire frames', () => {
  test('ignores flush reentry and disposal', () => {
    vi.useFakeTimers()
    const sent: Record<string, unknown>[] = []
    let depth = 0
    const frames = fixture((payload: Record<string, unknown>) => {
      sent.push(payload)
      if (payload.zcode_type === FrameKind.Data && depth === 0) {
        depth = 1
        frames.sendMessage(Buffer.from([1]))
      }
    })
    frames.sendMessage(Buffer.from([9]))
    expect(sent).toHaveLength(2)
    frames.dispose()
    frames.replay()
    frames.sendMessage(Buffer.from([2]))
    expect(sent).toHaveLength(2)
  })

  test('retries fragmented outbound sends after backpressure', () => {
    vi.useFakeTimers()
    const message = Buffer.alloc(512 * 1024 + 1, 0x61)
    const sent: Record<string, unknown>[] = []
    let blocked = true
    const frames = fixture((packet: Record<string, unknown>) => {
      if (blocked) return false
      sent.push(packet)
    })
    frames.sendMessage(message)
    expect(sent).toHaveLength(0)
    blocked = false
    vi.advanceTimersByTime(100)
    expect(sent.map(packet => packet.fragmentIndex)).toEqual([0, 1])
    expect(Buffer.concat(sent.map(outboundBase64))).toEqual(message)
    frames.receive({ ...id, zcode_type: FrameKind.Ack, ackMessageSeq: 1 })
  })

  test('faults when the relay writer throws and buffers no further send', () => {
    const faults = vi.fn()
    const frames = fixture(() => { throw new Error('relay down') }, faults)
    frames.sendMessage(Buffer.from([1]))
    expect(faults).toHaveBeenCalledOnce()
  })

  test('faults when unsent replays exceed the replay buffer', () => {
    const faults = vi.fn()
    const frames = fixture(() => {}, faults)
    const chunk = Buffer.alloc(1024 * 1024, 0x62)
    for (let i = 0; i < 12 && faults.mock.calls.length === 0; i++) frames.sendMessage(chunk)
    expect(faults).toHaveBeenCalledOnce()
  })

  test('acknowledges cumulative messages and keeps later pending batches', () => {
    const sent: Record<string, unknown>[] = []
    const frames = fixture((packet: Record<string, unknown>) => { sent.push(packet) })
    frames.sendMessage(Buffer.from([1]))
    frames.sendMessage(Buffer.from([2]))
    expect(sent).toHaveLength(2)
    frames.receive({ ...id, zcode_type: FrameKind.Ack, ackMessageSeq: 1 })
    sent.length = 0
    frames.replay()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.messageSeq).toBe(2)
  })

  test('reassembles duplicate final frames into one message', () => {
    const sent: Record<string, unknown>[] = []
    const frames = fixture((packet: Record<string, unknown>) => { sent.push(packet) })
    const message = Buffer.from('payload')
    expect(frames.receive(frame(message, 1))).toEqual(message)
    expect(frames.receive(frame(message, 1))).toBeUndefined()
    expect(sent.map(packet => packet.zcode_type)).toEqual([FrameKind.Ack, FrameKind.Ack])
  })
})
