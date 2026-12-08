/** Public directory parsing and model capability matching for private and relay endpoints. */
import { expect, it } from 'vitest'
import { parseCatalog } from '../src/public-model-catalog.ts'
import { sanitizeMetadata } from '../src/public-model-metadata.ts'

it.each([
  [null, 'Invalid catalog'],
  [{}, 'Invalid catalog'],
  [{ vendor: null }, 'Invalid catalog provider'],
  [{ vendor: { models: [] } }, 'Invalid catalog provider'],
  [{ vendor: { id: ' ', models: {} } }, 'Invalid catalog ID'],
  [{ vendor: { id: 'other', models: {} } }, 'Conflicting catalog provider'],
  [{ vendor: { models: {} } }, 'Empty catalog'],
  [{ vendor: { models: { chat: null } } }, 'Invalid catalog model'],
  [{ vendor: { models: { chat: { id: 'other' } } } }, 'Conflicting catalog model'],
] as const)('rejects malformed directory data (%#)', (data, message) => {
  expect(() => parseCatalog(data)).toThrow(message)
})

it('bounds the number of providers and models accepted in a catalog', () => {
  const records = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, id) => [String(id), {}]))
  expect(() => parseCatalog(records(2001))).toThrow('Invalid catalog')
  expect(() => parseCatalog({ vendor: { models: records(30001) } })).toThrow('Catalog has too many models')
})

it('accepts both qualified listing IDs and provider-prefixed forms of unqualified IDs', () => {
  const catalog = parseCatalog({ vendor: { api: 'https://credentials:secret@example.com/v1', models: {
    'vendor/chat': {}, local: {},
  } } })
  expect(catalog.data['vendor']).not.toHaveProperty('api')
  expect(catalog.match('', 'Vendor/Chat')?.model.id).toBe('vendor/chat')
  expect(catalog.match('', 'Vendor/Local')?.model.id).toBe('local')
  expect(catalog.match('', 'Other/Local')).toBeUndefined()
})

it('requires multiple agreeing canonical declarations when a relay omits the canonical provider', () => {
  const model = { canonical_model_id: 'origin/chat', limit: { context: 64000 } }
  const first = { models: { chat: model } }
  const relay = 'https://relay.example/v1'
  expect(parseCatalog({ first }).match(relay, 'chat')).toBeUndefined()
  expect(parseCatalog({ first, second: first }).match(relay, 'chat')?.model.limit).toEqual({ context: 64000 })
  const second = { models: { chat: { ...model, limit: { context: 32000 } } } }
  expect(parseCatalog({ first, second }).match(relay, 'chat')).toBeUndefined()
})

it.each([
  [null, 'Invalid catalog model'],
  [{ limit: 'large' }, 'Invalid catalog model metadata'],
  [{ modalities: [] }, 'Invalid catalog model metadata'],
  [{ limit: { output: 0.5 } }, 'Invalid catalog token limit'],
  [{ reasoning: 'yes' }, 'Invalid catalog capability'],
  [{ modalities: { input: [false] } }, 'Invalid catalog modalities'],
  [{ reasoning_options: {} }, 'Invalid catalog reasoning options'],
  [{ reasoning_options: [{ type: 'effort', values: 'high' }] }, 'Invalid catalog reasoning efforts'],
  [{ reasoning_options: [{ type: 'effort', values: [0] }] }, 'Invalid catalog reasoning efforts'],
] as const)('rejects invalid public capability fields (%#)', (metadata, message) => {
  expect(() => sanitizeMetadata(metadata)).toThrow(message)
})

it('retains independent input and output fields and omits undisclosed capabilities', () => {
  expect(sanitizeMetadata({})).toEqual({})
  expect(sanitizeMetadata({ limit: { context: 16000 }, modalities: { input: ['text', 'text'] }, tool_call: false }))
    .toEqual({ limit: { context: 16000 }, modalities: { input: ['text'] }, tool_call: false })
  expect(sanitizeMetadata({ limit: { output: 4096 }, modalities: { output: ['image'] }, structured_output: true }))
    .toEqual({ limit: { output: 4096 }, modalities: { output: ['image'] }, structured_output: true })
})

it('uses only recognized effort values, ordered once across the reported options', () => {
  expect(sanitizeMetadata({ reasoning_options: [
    { type: 'budget', values: ['max'] },
    { type: 'effort', values: ['high', 'custom', 'none'] },
    { type: 'effort', values: ['low', 'high'] },
  ] })).toEqual({ reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high'] }] })
})
