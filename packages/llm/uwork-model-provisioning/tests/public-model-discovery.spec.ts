/** Public catalog matching, credential isolation, shared refresh and cancellation. */
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseCatalog } from '../src/public-model-catalog.ts'
import { installPublicModelDiscovery, type PublicModelCatalogConfig } from '../src/public-model-discovery.ts'

const data = {
  vendor: { id: 'vendor', api: 'https://models.example/v1', models: {
    vision: { reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'xhigh'] }], id: 'vision', canonical_model_id: 'vendor/vision', limit: { context: 200000, output: 8000 }, modalities: { input: ['text', 'image'], output: ['text'] } },
    text: { reasoning: false, id: 'text', canonical_model_id: 'vendor/text', limit: { context: 100000, output: 4000 }, modalities: { input: ['text'] } },
  } },
}
const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
  vi.unstubAllGlobals()
})

const catalogURL = 'https://catalog.example/api.json'
const config: PublicModelCatalogConfig = { url: catalogURL, timeoutMs: 15000, ttlMs: 86400000, retryMs: 300000, maxBytes: 12000000 }

async function setup(dir?: string, overrides: Partial<PublicModelCatalogConfig> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  if (dir !== undefined) ctx.provide('profileContext', {
    name: 'test', dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: dir,
    cwd: dir, home: dir, startedBundles: [], overlays: [], telemetryDisabledEnv: undefined,
  })
  installPublicModelDiscovery(ctx, { ...config, ...overrides })
  ctx.llm.registerModelDiscovery('test', request => Promise.resolve((request.modelIds ?? ['vision']).map(id => ({ id }))))
  return ctx
}

it('matches exact endpoints and canonical identities without guessing aliases', () => {
  const catalog = parseCatalog(data)
  expect(catalog.match('https://models.example/v1/', 'vendor/vision')?.model.limit?.context).toBe(200000)
  expect(catalog.match('https://relay.example/v1', 'vision')?.providerId).toBe('vendor')
  expect(catalog.match('https://relay.example/v1', 'vision-latest')).toBeUndefined()
  expect(catalog.match('https://models.example/v1', 'unknown')).toBeUndefined()
  const ambiguous = parseCatalog({ ...data, other: { id: 'other', api: 'https://models.example', models: data.vendor.models } })
  expect(ambiguous.match('https://models.example/v1', 'vision')).toBeUndefined()
  expect(() => parseCatalog({ vendor: { models: { invalid: { limit: { context: -1 } } } } })).toThrow()
})

it('shares one public request, never forwards credentials, and caches text and vision capabilities', async () => {
  const reply = Promise.withResolvers<Response>()
  const fetcher = vi.fn(() => reply.promise)
  vi.stubGlobal('fetch', fetcher)
  const ctx = await setup()
  const first = ctx.llm.discoverModels('test', { baseURL: 'https://private.example', apiKey: 'private-secret', modelIds: ['vision'] })
  const second = ctx.llm.discoverModels('test', { baseURL: 'https://private.example', modelIds: ['text'] })
  await vi.waitFor(() => { expect(fetcher).toHaveBeenCalledTimes(1) })
  reply.resolve(new Response(JSON.stringify(data)))
  expect(await first).toEqual([{ id: 'vision', contextWindow: 200000, maxTokens: 8000, inputModalities: ['text', 'image'], reasoningLevels: ['none', 'low', 'high', 'xhigh'] }])
  expect(await second).toEqual([{ id: 'text', contextWindow: 100000, maxTokens: 4000, inputModalities: ['text'], reasoningLevels: false }])
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain('private-secret')
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain('private.example')
  await ctx.llm.discoverModels('test', { provider: 'personal', modelIds: ['vision'] })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('keeps missing capabilities unknown on an unavailable directory and backs off retries', async () => {
  const fetcher = vi.fn(() => Promise.reject(new Error('offline')))
  vi.stubGlobal('fetch', fetcher)
  const ctx = await setup()
  for (let i = 0; i < 2; i++) {
    expect(await ctx.llm.discoverModels('test', { provider: 'personal' })).toEqual([{ id: 'vision' }])
  }
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('cancels one waiter without cancelling the shared catalog refresh', async () => {
  const reply = Promise.withResolvers<Response>()
  vi.stubGlobal('fetch', vi.fn(() => reply.promise))
  const ctx = await setup()
  const controller = new AbortController()
  const first = ctx.llm.discoverModels('test', { provider: 'personal' }, controller.signal)
  const rejected = expect(first).rejects.toThrow('cancelled')
  await vi.waitFor(() => { expect(fetch).toHaveBeenCalledTimes(1) })
  controller.abort(new Error('cancelled'))
  await rejected
  reply.resolve(new Response(JSON.stringify(data)))
  expect((await ctx.llm.discoverModels('test', { provider: 'personal' }))[0]?.contextWindow).toBe(200000)
})

it('uses a validated last-good disk cache while offline after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'uwork-catalog-'))
  directories.push(dir)
  const folder = join(dir, '.model-catalog')
  await mkdir(folder)
  const cache = JSON.stringify({ source: 'https://catalog.example/api.json', fetchedAt: 1, data })
  await writeFile(join(folder, 'models-dev.json'), cache)
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
  const ctx = await setup(dir)
  const models = await ctx.llm.discoverModels('test', { provider: 'personal' })
  expect(models[0]?.contextWindow).toBe(200000)
  expect(await readFile(join(folder, 'models-dev.json'), 'utf8')).toBe(cache)
})

it('rejects oversized responses and preserves explicit provider capabilities', async () => {
  const fetcher = vi.fn(() => Promise.resolve(new Response('{}', { headers: { 'content-length': '999999999' } })))
  vi.stubGlobal('fetch', fetcher)
  const ctx = await setup()
  ctx.llm.registerModelDiscovery('complete', () => Promise.resolve([
    { id: 'vision', contextWindow: 32000, maxTokens: 4000, inputModalities: ['text'], reasoningLevels: false },
  ]))
  expect(await ctx.llm.discoverModels('complete', { provider: 'personal' }))
    .toEqual([{ id: 'vision', contextWindow: 32000, maxTokens: 4000, inputModalities: ['text'], reasoningLevels: false }])
  expect(fetcher).not.toHaveBeenCalled()
  expect(await ctx.llm.discoverModels('test', { provider: 'personal' })).toEqual([{ id: 'vision' }])
})

it('fills missing endpoint fields without replacing its declared context limit', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify(data)))))
  const ctx = await setup()
  ctx.llm.registerModelDiscovery('partial', () => Promise.resolve([{ id: 'vision', contextWindow: 32000 }]))
  expect(await ctx.llm.discoverModels('partial', { provider: 'personal' }))
    .toEqual([{ id: 'vision', contextWindow: 32000, maxTokens: 8000, inputModalities: ['text', 'image'], reasoningLevels: ['none', 'low', 'high', 'xhigh'] }])
})

it('keeps reasoning levels unknown when the directory discloses only a reasoning flag', async () => {
  const fixture = structuredClone(data)
  fixture.vendor.models.vision.reasoning_options = []
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify(fixture)))))
  const ctx = await setup()
  const models = await ctx.llm.discoverModels('test', { provider: 'personal' })
  expect(models[0]).not.toHaveProperty('reasoningLevels')
})

it('obtains reasoning levels when the endpoint already supplies capacities and input types', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify(data)))))
  const ctx = await setup()
  ctx.llm.registerModelDiscovery('capacities', () => Promise.resolve([
    { id: 'vision', contextWindow: 32000, maxTokens: 4000, inputModalities: ['text'] },
  ]))
  expect(await ctx.llm.discoverModels('capacities', { provider: 'personal' })).toEqual([
    { id: 'vision', contextWindow: 32000, maxTokens: 4000, inputModalities: ['text'],
      reasoningLevels: ['none', 'low', 'high', 'xhigh'] },
  ])
})

it.each([
  'http://catalog.example/', 'https://user@catalog.example/', 'https://:secret@catalog.example/',
  'https://catalog.example/?token=secret', 'https://catalog.example/#fragment',
])('rejects unsuitable directory URL %s during installation', async (url) => {
  await expect(setup(undefined, { url })).rejects.toThrow('Public model catalog requires an HTTPS URL')
})

it('cancels an HTTP error body without reading its model metadata', async () => {
  const cancel = vi.fn()
  const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(JSON.stringify(data))) }, cancel })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 503 })))
  const ctx = await setup()
  expect(await ctx.llm.discoverModels('test', { provider: 'personal' })).toEqual([{ id: 'vision' }])
  expect(cancel).toHaveBeenCalledOnce()
})

it('returns endpoint models on a successful response with no body', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
  const ctx = await setup()
  expect(await ctx.llm.discoverModels('test', { provider: 'personal' })).toEqual([{ id: 'vision' }])
})

it('cancels a chunked response as soon as its cumulative bytes exceed the limit', async () => {
  const cancel = vi.fn()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(6))
      controller.enqueue(new Uint8Array(6))
    },
    cancel,
  })
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)))
  const ctx = await setup(undefined, { maxBytes: 10 })
  expect(await ctx.llm.discoverModels('test', { provider: 'personal' })).toEqual([{ id: 'vision' }])
  expect(cancel).toHaveBeenCalledOnce()
})

it.each(['wrong source', 'future timestamp', 'oversize'])('replaces a %s disk cache and reuses the replacement after restart', async (defect) => {
  const dir = await mkdtemp(join(tmpdir(), 'uwork-catalog-'))
  directories.push(dir)
  const folder = join(dir, '.model-catalog')
  await mkdir(folder)
  const file = join(folder, 'models-dev.json')
  const cached = {
    source: defect === 'wrong source' ? 'https://old.example/' : catalogURL,
    fetchedAt: Date.now() + (defect === 'future timestamp' ? 86400000 : 0),
    data,
    padding: defect === 'oversize' ? ' '.repeat(4096) : '',
  }
  await writeFile(file, JSON.stringify(cached))
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(data)))
  vi.stubGlobal('fetch', fetcher)
  const ctx = await setup(dir, { maxBytes: 4096 })
  expect((await ctx.llm.discoverModels('test', { provider: 'personal' }))[0]?.contextWindow).toBe(200000)
  expect(fetcher).toHaveBeenCalledOnce()
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ source: catalogURL, data: { vendor: { id: 'vendor' } } })
  const restarted = await setup(dir, { maxBytes: 4096 })
  expect((await restarted.llm.discoverModels('test', { provider: 'personal' }))[0]?.contextWindow).toBe(200000)
  expect(fetcher).toHaveBeenCalledOnce()
})

it('retains the refreshed catalog in memory and cleans up if the disk write cannot be committed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'uwork-catalog-'))
  directories.push(dir)
  const folder = join(dir, '.model-catalog')
  await mkdir(join(folder, 'models-dev.json'), { recursive: true })
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(data)))
  vi.stubGlobal('fetch', fetcher)
  const ctx = await setup(dir)
  for (const modelId of ['vision', 'text']) {
    expect((await ctx.llm.discoverModels('test', { provider: 'personal', modelIds: [modelId] }))[0]?.contextWindow).toBeDefined()
  }
  expect(fetcher).toHaveBeenCalledOnce()
  expect(await readdir(folder)).toEqual(['models-dev.json'])
})

it('normalizes a non-Error caller cancellation without aborting the refresh', async () => {
  const reply = Promise.withResolvers<Response>()
  const controller = new AbortController()
  vi.stubGlobal('fetch', vi.fn(() => {
    controller.abort('cancelled by client')
    return reply.promise
  }))
  const ctx = await setup()
  await expect(ctx.llm.discoverModels('test', { provider: 'personal' }, controller.signal)).rejects.toThrow('Model discovery cancelled')
  reply.resolve(new Response(JSON.stringify(data)))
  expect((await ctx.llm.discoverModels('test', { provider: 'personal' }))[0]?.contextWindow).toBe(200000)
})

it('preserves endpoint models when a transport rejects with a non-Error reason', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue('connection closed'))
  const ctx = await setup()
  expect(await ctx.llm.discoverModels('test', { provider: 'personal' })).toEqual([{ id: 'vision' }])
})

it('maps catalog MIME types to supported inputs and omits unsupported types', async () => {
  const fixture = structuredClone(data)
  fixture.vendor.models.vision.modalities.input = ['audio/ogg', 'image/jpeg', 'text/plain']
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture))))
  const ctx = await setup()
  expect((await ctx.llm.discoverModels('test', { provider: 'personal' }))[0]?.inputModalities).toEqual(['image', 'text'])
})
