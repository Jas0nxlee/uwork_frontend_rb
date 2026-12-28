import { describe, expect, test } from 'vitest'

import { ChannelType, decodeMessage, encodeMessage } from '../src/wireCodec.ts'

const rejection = 'Invalid remote RPC message'

describe('UWork wire codec', () => {
  test('round-trips byte values and decodes VSBuffer and text tags', () => {
    const bytes = new Uint8Array([1, 2, 3])
    const decoded = decodeMessage(encodeMessage([ChannelType.Success], bytes))
    expect(decoded.header).toEqual([ChannelType.Success])
    expect(decoded.value).toEqual(Buffer.from(bytes))
    expect(decodeMessage(Buffer.from([4, 1, 6, 1, 3, 3, 9, 8, 7]))).toEqual({
      header: [1],
      value: Buffer.from([9, 8, 7]),
    })
    expect(decodeMessage(encodeMessage([ChannelType.Success], 'text'))).toEqual({
      header: [ChannelType.Success],
      value: 'text',
    })
  })

  test('rejects oversized messages on both decode and encode paths', () => {
    expect(() => decodeMessage(Buffer.alloc(16 * 1024 * 1024 + 1))).toThrow(rejection)
    expect(() => encodeMessage([ChannelType.Success], 'x'.repeat(16 * 1024 * 1024))).toThrow(rejection)
  })

  test('rejects varint overflow, negative lengths, unknown tags and malformed headers', () => {
    expect(() => decodeMessage(Buffer.from([4, 0xff, 0xff, 0xff, 0xff, 0x10]))).toThrow(rejection)
    expect(() => decodeMessage(Buffer.from([1, 0xff, 0xff, 0xff, 0xff, 0x0f]))).toThrow(rejection)
    expect(() => decodeMessage(Buffer.from([7, 0]))).toThrow(rejection)
    expect(() => decodeMessage(Buffer.from([1, 5, 0x41]))).toThrow(rejection)
    expect(() => decodeMessage(Buffer.from([0, 0]))).toThrow(rejection)
    expect(() => decodeMessage(Buffer.concat([encodeMessage([ChannelType.Success]), Buffer.from([0])]))).toThrow(rejection)
    expect(() => decodeMessage(Buffer.from([4, 0xa0, 0x8d, 0x06]))).toThrow(rejection)
  })

  test('enforces nesting and node limits when decoding', () => {
    const nested = Buffer.alloc(34 * 2)
    for (let i = 0; i < 34; i++) {
      nested[i * 2] = 4
      nested[i * 2 + 1] = 1
    }
    expect(() => decodeMessage(nested)).toThrow(rejection)
    const nodes = Buffer.alloc(4 + 100_000)
    nodes.set([4, 0xa0, 0x8d, 0x06])
    expect(() => decodeMessage(nodes)).toThrow(rejection)
  })

  test('enforces nesting and node limits when encoding', () => {
    let deep: unknown = undefined
    for (let i = 0; i < 40; i++) deep = [deep]
    expect(() => encodeMessage([ChannelType.Success], deep)).toThrow(rejection)
    const many: unknown[] = Array.from({ length: 100_000 })
    expect(() => encodeMessage(many)).toThrow(rejection)
  })
})
