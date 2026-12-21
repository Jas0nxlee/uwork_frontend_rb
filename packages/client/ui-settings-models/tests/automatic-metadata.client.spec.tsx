// @vitest-environment jsdom
/** Custom model discovery suggests capabilities the user can complete or override. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CustomProviderCard } from '../src/client/CustomProviderCard.tsx'
import { discoveredReasoningEfforts, resolveModelMetadata } from '../src/client/resolve-model-metadata.ts'
import type { ModelsOperations } from '../src/client/operations.ts'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)

function fixture() {
  const writeSettings = vi.fn<ModelsOperations['writeSettings']>().mockResolvedValue({ kind: 'written', view: {
    ns: 'llm-pi-ai', schema: {}, value: {}, secrets: [], revision: 2, applies: 'live', autoGenerate: true,
  } })
  const discoverModels = vi.fn<ModelsOperations['discoverModels']>().mockResolvedValue({
    kind: 'found', models: [{ id: 'vision', contextWindow: 200000, maxTokens: 8000, inputModalities: ['text', 'image'],
      reasoningLevels: ['none', 'low', 'high', 'xhigh'] }],
  })
  const storeCredential = vi.fn<ModelsOperations['storeCredential']>().mockResolvedValue(undefined)
  const operations: ModelsOperations = { discoverModels, writeSettings, storeCredential, removeCredential: vi.fn() }
  return { operations, writeSettings, discoverModels, storeCredential }
}

function openCard(operations: ModelsOperations, reasoningLevels: readonly string[] = ['off', 'low', 'medium', 'high', 'xhigh']) {
  render(<CustomProviderCard taken={[]} protocols={['openai-completions']} reasoningLevels={reasoningLevels}
    revision={1} operations={operations} t={key => en[key]} readOnly={false} onClose={() => {}} automaticModelMetadata />)
  fireEvent.change(screen.getByLabelText(en.customRoute), { target: { value: 'personal' } })
  fireEvent.change(screen.getByLabelText(en.baseUrl), { target: { value: 'https://private.example/v1' } })
  fireEvent.change(screen.getByLabelText(en.keyInput), { target: { value: 'private-key' } })
}

function addModel() {
  fireEvent.click(screen.getByRole('button', { name: en.addModel }))
  fireEvent.change(screen.getByLabelText(`${en.modelId} 1`), { target: { value: 'vision' } })
}

async function fetchModels() {
  fireEvent.click(screen.getByRole('button', { name: en.fetchModels }))
  const dialog = await screen.findByRole('dialog', { name: en.fetchTitle })
  fireEvent.click(within(dialog).getByRole('button', { name: en.fetchAdopt }))
}

const capacity = (field: 'contextWindow' | 'maxTokens') => screen.getByLabelText<HTMLInputElement>(`${en[field]} 1`)
const reasoning = () => screen.getByRole('switch', { name: `${en.modelReasoning} 1` })

it('fills missing capabilities on create without sending the draft key to the metadata lookup', async () => {
  const { operations, writeSettings, discoverModels, storeCredential } = fixture()
  openCard(operations)
  addModel()
  fireEvent.click(screen.getByRole('button', { name: en.create }))
  await waitFor(() => { expect(storeCredential).toHaveBeenCalledTimes(1) })
  expect(discoverModels).toHaveBeenCalledWith('llm-pi-ai', {
    provider: 'personal', baseURL: 'https://private.example/v1', api: 'openai-completions', modelIds: ['vision'],
  })
  expect(writeSettings.mock.calls[0]?.[1]).toMatchObject([{ op: 'set', value: { models: [{
    id: 'vision', contextWindow: 200000, maxTokens: 8000, input: ['text', 'image'],
    reasoningEfforts: { off: 'none', low: 'low', high: 'high', xhigh: 'xhigh' },
  }] } }])
})

it('lets the user complete an unknown API model and submit it while the public directory is unavailable', async () => {
  const { operations, discoverModels, writeSettings, storeCredential } = fixture()
  discoverModels.mockResolvedValueOnce({ kind: 'found', models: [{ id: 'vision' }] })
    .mockResolvedValueOnce({ kind: 'found', models: [{ id: 'vision' }] })
    .mockResolvedValue({ kind: 'refused', message: 'offline' })
  openCard(operations)
  await fetchModels()
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  fireEvent.click(screen.getByRole('button', { name: en.create }))
  await screen.findByText(en.metadataMissing.replace('{models}', 'vision'))
  expect(writeSettings).not.toHaveBeenCalled()
  expect(storeCredential).not.toHaveBeenCalled()

  expect(capacity('contextWindow').readOnly).toBe(false)
  expect(capacity('maxTokens').readOnly).toBe(false)
  fireEvent.change(capacity('contextWindow'), { target: { value: '32768' } })
  fireEvent.change(capacity('maxTokens'), { target: { value: '4096' } })
  fireEvent.click(screen.getByRole('checkbox', { name: en.modelInputText }))
  fireEvent.click(screen.getByRole('checkbox', { name: en.modelInputImage }))
  fireEvent.click(reasoning())
  expect(screen.queryByLabelText(`off ${en.modelReasoningValue}`)).toBeNull()
  fireEvent.change(screen.getByLabelText(`high ${en.modelReasoningValue}`), { target: { value: 'deep' } })
  fireEvent.click(screen.getByRole('button', { name: en.create }))
  await waitFor(() => { expect(storeCredential).toHaveBeenCalledOnce() })
  expect(discoverModels).toHaveBeenCalledTimes(2)
  expect(writeSettings.mock.calls[0]?.[1]).toMatchObject([{ value: { models: [{
    id: 'vision', contextWindow: 32768, maxTokens: 4096, input: ['text', 'image'],
    reasoningEfforts: { low: 'low', medium: 'medium', high: 'deep' },
  }] } }])
})

it('retains edited limits, image-only input and disabled reasoning when fetching the model again', async () => {
  const { operations, discoverModels, writeSettings, storeCredential } = fixture()
  openCard(operations)
  await fetchModels()
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  expect(reasoning().getAttribute('aria-checked')).toBe('true')
  fireEvent.change(capacity('contextWindow'), { target: { value: '16384' } })
  fireEvent.change(capacity('maxTokens'), { target: { value: '2048' } })
  fireEvent.click(screen.getByRole('checkbox', { name: en.modelInputText }))
  fireEvent.click(reasoning())
  await fetchModels()
  expect(capacity('contextWindow').value).toBe('16384')
  expect(capacity('maxTokens').value).toBe('2048')
  expect(reasoning().getAttribute('aria-checked')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: en.create }))
  await waitFor(() => { expect(storeCredential).toHaveBeenCalledOnce() })
  expect(discoverModels).toHaveBeenCalledTimes(2)
  expect(writeSettings.mock.calls[0]?.[1]).toMatchObject([{ value: { models: [{
    id: 'vision', contextWindow: 16384, maxTokens: 2048, input: ['image'], reasoningEfforts: false,
  }] } }])
})

it('clears capacities and reasoning belonging to the previous model when its ID changes', async () => {
  const { operations } = fixture()
  openCard(operations)
  await fetchModels()
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  fireEvent.change(capacity('maxTokens'), { target: { value: '4096' } })
  fireEvent.change(screen.getByLabelText(`${en.modelId} 1`), { target: { value: 'replacement' } })
  expect(capacity('maxTokens').value).toBe('')
  expect(capacity('contextWindow').value).toBe('')
  expect(reasoning().getAttribute('aria-checked')).toBe('false')
})

it('fills only the missing output limit without replacing manual capacities, inputs or reasoning', async () => {
  const { operations } = fixture()
  const result = await resolveModelMetadata(operations, { settingsNs: 'llm-pi-ai', provider: 'personal' },
    [{ id: 'vision', contextWindow: 1000000, input: ['text'], name: 'My vision model', reasoningEfforts: false }], key => en[key])
  expect(result.models).toEqual([{ id: 'vision', contextWindow: 1000000, maxTokens: 8000,
    input: ['text'], name: 'My vision model', reasoningEfforts: false }])
})

it('queries only incomplete models and reports a requested ID omitted from the reply', async () => {
  const { operations, discoverModels } = fixture()
  const complete = { id: 'local', contextWindow: 8192, maxTokens: 1024, input: ['text'] }
  const result = await resolveModelMetadata(operations, { settingsNs: 'llm-pi-ai', baseURL: 'https://gateway.example/v1' },
    [complete, { id: 'vision' }, { id: 'unknown' }], key => en[key])
  expect(discoverModels).toHaveBeenCalledExactlyOnceWith('llm-pi-ai', {
    baseURL: 'https://gateway.example/v1', modelIds: ['vision', 'unknown'],
  })
  expect(result).toEqual({ error: en.metadataMissing.replace('{models}', 'unknown') })
})

it('maps only disclosed reasoning levels and distinguishes unsupported from unknown', () => {
  expect(discoveredReasoningEfforts(false)).toBe(false)
  expect(discoveredReasoningEfforts(undefined)).toBeUndefined()
  expect(discoveredReasoningEfforts(['none'])).toBeUndefined()
  expect(discoveredReasoningEfforts(['minimal', 'medium', 'max'])).toEqual({ minimal: 'minimal', medium: 'medium', max: 'max' })
})

it.each([
  [false, en.modelReasoningUnsupported],
  [undefined, en.modelReasoningUnknown],
  [['none', 'low', 'high'], 'none · low · high'],
] as const)('shows the disclosed reasoning status when the adapter offers no editable levels (%s)', async (reasoningLevels, label) => {
  const { operations, discoverModels } = fixture()
  discoverModels.mockResolvedValue({ kind: 'found', models: [{ id: 'vision',
    ...reasoningLevels === undefined ? {} : { reasoningLevels } }] })
  openCard(operations, [])
  await fetchModels()
  fireEvent.click(screen.getByRole('button', { name: `${en.modelAdvanced} 1` }))
  expect(screen.getByRole('group', { name: `${en.modelReasoning} 1` }).textContent).toContain(label)
  expect(screen.queryByRole('switch', { name: `${en.modelReasoning} 1` })).toBeNull()
})
