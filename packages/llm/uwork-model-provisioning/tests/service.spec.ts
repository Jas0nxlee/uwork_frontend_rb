import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createHash } from 'node:crypto'
import LlmRuntime, { type ModelCatalogVisibility } from '@deepseek-ai/dsh-llm'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import Provisioning from '../src/index.ts'
import type { ProvisionInput } from '../src/transaction.ts'

const input = (): ProvisionInput => ({ binding: { orgId: 'org', userId: 'user', generation: 'gen' },
  provider: 'uwork-gen', credentialRef: 'UWORK_GEN', endpoint: 'https://gateway.example/v1', apiKey: 'fixture-key',
  authorizedModels: ['m'], capabilities: [{ id: 'm', contextWindow: 8192, maxTokens: 1024, input: ['text', 'image'] }],
  preferredModels: ['m'], signal: new AbortController().signal })
afterEach(() => vi.unstubAllGlobals())
async function fixture(options: {
  gateway?: boolean
  retryDelaysMs?: number[]
  catalogs?: Pick<Schemastery.TypeS<typeof Provisioning.Config>, 'legacyTextCatalog' | 'modelCatalog' | 'publicModelCatalog'>
  initial?: CredentialRecord
  preferredModels?: string[]
  skipRecovery?: boolean
  journalUnavailable?: boolean
  journalRead?: Promise<undefined>
} = {}) {
  const records = new Map<string, CredentialRecord>()
  const journalKey = 'uwork-model-provisioning/route'
  if (options.initial) records.set(journalKey, options.initial)
  let journalUnavailable = options.journalUnavailable ?? false
  let revision = 0
  let value: { providers?: object } = {}
  let available = true
  let conflict = false
  let conflictRecord: CredentialRecord | undefined
  let journalGate: { promise: Promise<void>; started: boolean } | undefined
  let defaultSelection = { provider: '', model: '' }
  const secrets = new Map<string, string>()
  const protections = new Set<string>()
  const ctx = new Context(); onTestFinished(() => ctx.fiber.dispose())
  const credentials = {
    readRecord: async (key: string) => {
      await options.journalRead
      const gate = journalGate
      if (key === journalKey && gate !== undefined) {
        journalGate = undefined
        gate.started = true
        await gate.promise
      }
      if (key === journalKey && journalUnavailable) throw new Error('Credential backend unavailable')
      return records.get(key)
    },
    modifyRecord: async (key: string, change: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      if (conflict) { records.set(key, conflictRecord ?? { kind: 'grant', payload: { version: 1, phase: 'staged', route: { provider: 'uwork-other', credentialRef: 'UWORK_OTHER', binding: { orgId: 'org', userId: 'user', generation: 'other' }, profile: { apiKeyEnv: 'UWORK_OTHER', api: 'openai-completions', baseURL: 'https://gateway.example/v1', models: [] } } } }); conflict = false }
      const next = await change(records.get(key)); if (next) records.set(key, next); return next
    },
    describe: async (ref: string) => ({ configured: secrets.has(ref), writable: true }),
    set: async (ref: string, secret: string) => { secrets.set(ref, secret) }, unset: async (ref: string) => { secrets.delete(ref) },
  }
  ctx.provide('credentials', credentials as never)
  ctx.provide('settings', {
    protectPath: (_ns: string, path: readonly string[]) => {
      const key = path.join('/')
      protections.add(key)
      return () => { protections.delete(key) }
    },
    describe: () => available ? [{ ns: 'llm-pi-ai', revision, value, user: value }] : [],
    mutate: async (_ns: string, ops: { op: string; path: readonly [string, string]; value?: object }[]) => {
      const providers: Record<string, unknown> = { ...value.providers }
      for (const op of ops) {
        if (op.op === 'unset') Reflect.deleteProperty(providers, op.path[1])
        else providers[op.path[1]] = structuredClone(op.value)
      }
      value = { providers }; revision++
    },
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => defaultSelection, saveSelection: async (next: typeof defaultSelection) => { defaultSelection = next } } as never)
  await ctx.plugin(Provisioning, { ...options.catalogs, ...(options.gateway ? { gatewayApiBaseUrl: 'https://control.example',
    retryDelaysMs: options.retryDelaysMs,
    allowedModelEndpointOrigins: ['https://models.example'], preferredModels: options.preferredModels ?? ['m'] } : {}) })
  if (!options.skipRecovery) await ctx.uworkModelProvisioning.recover()
  return { ctx, secrets, records, protections, credentials,
    repairJournal: () => { journalUnavailable = false },
    holdJournalRead: () => {
      const deferred = Promise.withResolvers<undefined>()
      const gate = { promise: deferred.promise, started: false }
      journalGate = gate
      return { gate, resolve: () => { deferred.resolve(undefined) } }
    },
    setDefault: (next: typeof defaultSelection) => { defaultSelection = next },
    setRecord: (next: CredentialRecord) => { records.set(journalKey, next) },
    setAvailable: (next: boolean) => { available = next },
    conflict: (next?: CredentialRecord) => { conflict = true; conflictRecord = next },
    get record() { return records.get(journalKey) }, get value() { return value } }
}
it('composes request lifecycle listeners and keeps secret values outside settings', async () => {
  const f = await fixture(); const controller = new AbortController()
  const inherited = new AbortController()
  f.ctx.on('llm-pi-ai/request-signal', (_request, next) => { next(); return inherited.signal })
  await f.ctx.uworkModelProvisioning.provision({ ...input(), signal: controller.signal })
  const request = { provider: 'uwork-gen', model: 'm', baseURL: 'https://gateway.example/v1' }
  const managed = f.ctx.waterfall('llm-pi-ai/request-signal', request, () => undefined)!
  expect(f.protections.has('providers/uwork-gen')).toBe(true)
  expect(managed.aborted).toBe(false); controller.abort(); expect(managed.aborted).toBe(true)
  expect(f.ctx.waterfall('llm-pi-ai/request-signal', { ...request, provider: 'personal' }, () => undefined)).toBe(inherited.signal)
  f.ctx.uworkModelProvisioning.revoke()
  expect(() => f.ctx.waterfall('llm-pi-ai/request-signal', request, () => undefined)).toThrow()
  await f.ctx.uworkModelProvisioning.recover()
  expect(f.secrets.size).toBe(0)
  expect(f.protections.size).toBe(0)
})
it('returns a standalone route signal without requiring another listener', async () => {
  const f = await fixture(); await f.ctx.uworkModelProvisioning.provision(input())
  expect(f.ctx.waterfall('llm-pi-ai/request-signal', { provider: 'uwork-gen', model: 'm', baseURL: 'https://gateway.example/v1' }, () => undefined)).toBeInstanceOf(AbortSignal)
  expect(f.ctx.waterfall('llm-pi-ai/request-signal', { provider: 'personal', model: 'm', baseURL: 'https://gateway.example/v1' }, () => undefined)).toBeUndefined()
  expect(f.ctx.waterfall('llm-pi-ai/discovery-signal', {}, () => undefined)).toBeUndefined()
})
it.each([null, {}, { version: 2 }, { version: 1, phase: 'other', route: {} },
  { version: 1, phase: 'staged', route: {} },
  { version: 1, phase: 'staged', route: { provider: 'uwork-gen', credentialRef: 'UWORK_GEN', binding: { orgId: 'org', userId: 'user', generation: 'gen' }, profile: {} } },
])('rejects malformed durable journal %j', async (payload) => {
  const f = await fixture(); f.setRecord({ kind: 'grant', payload })
  if (payload === null) { await f.ctx.uworkModelProvisioning.recover(); return }
  await expect(f.ctx.uworkModelProvisioning.recover()).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
})
it('rejects a foreign record kind without interpreting it', async () => {
  const f = await fixture(); f.setRecord({ kind: 'api-key', key: 'foreign' })
  await expect(f.ctx.uworkModelProvisioning.recover()).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
})
it('detects a cross-process journal race before writing a secret', async () => {
  const f = await fixture(); f.conflict()
  await expect(f.ctx.uworkModelProvisioning.provision(input())).rejects.toMatchObject({ code: 'ROUTE_CONFLICT' })
  expect(f.secrets.size).toBe(0)
})
it('fails closed when the native settings namespace is unavailable', async () => {
  const f = await fixture(); f.setAvailable(false)
  await expect(f.ctx.uworkModelProvisioning.provision(input())).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
})
it('contains startup reconciliation rejection and permits an explicit repair retry', async () => {
  await expect(fixture({ initial: { kind: 'api-key', key: 'foreign' } })).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
})

function identity(ctx: Context, state: object = { status: 'authenticated' }) {
  const getState = vi.fn(async () => state)
  ctx.provide('uworkIdentity', { getState,
    withSession: async (run: (session: object) => Promise<unknown>) => run({ orgId: 'org', userId: 'user', generation: 'gen', token: 'private-token', signal: new AbortController().signal }),
  } as never)
  return getState
}
function gateway(options: { noKeys?: boolean; unknown?: boolean; fail?: boolean; revealFailures?: number; hold?: Promise<void> } = {}) {
  const calls = vi.fn(async (target: URL, init: RequestInit) => {
    if (options.hold !== undefined) await options.hold
    const path = target.pathname
    if (options.fail) return Response.json({}, { status: 503 })
    if (path === '/api/auth/orgs') return Response.json({ llm_base_url: 'https://models.example/v1' })
    if (path === '/api/usage/models') return Response.json({ models: ['m'], unrestricted: false, hasSubscription: true })
    if (path === '/api/keys') return Response.json({ keys: options.noKeys ? [] : [{ id: 'one', alias: 'existing', masked_key: '***', status: 'active' }] })
    if (path === '/api/keys/one/reveal') {
      if ((options.revealFailures ?? 0) > 0) { options.revealFailures!--; return Response.json({}, { status: 503 }) }
      return Response.json({ key: 'private-key' })
    }
    if (path === '/api/keys/generate') return options.unknown ? Response.json({}, { status: 503 }) : Response.json({ id: 'two', key: 'created-key', masked_key: '***', status: 'active' })
    expect(path).toBe('/v1/models')
    expect(new Headers(init.headers).get('authorization')).toMatch(/^Bearer (private|created)-key$/)
    return Response.json({ data: [{ id: 'm', context_window: 8192, max_output_tokens: 1024, input_modalities: ['text'], supports_tools: true, supports_reasoning: false }] })
  })
  vi.stubGlobal('fetch', calls)
  return calls
}
it('returns safe idle/configuration failure states without exposing Host provisioning input', async () => {
  const f = await fixture(); const signal = new AbortController().signal
  expect(await f.ctx.uworkModelProvisioning.getState(signal)).toEqual({ status: 'idle' })
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toEqual({ status: 'error', reason: 'storage' })
})
it('refreshes the authenticated account through gateway and native routes from the safe Remote facade', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); gateway()
  const signal = new AbortController().signal
  const state = await f.ctx.uworkModelProvisioning.getState(signal)
  expect(state).toMatchObject({ status: 'ready', modelIds: ['m'] })
  expect(JSON.stringify(state)).not.toContain('private')
  expect((await f.ctx.uworkModelProvisioning.getState(signal)).status).toBe('ready')
  expect((await f.ctx.uworkModelProvisioning.syncCurrent()).status).toBe('ready')
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toMatchObject({ status: 'ready' })
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, signal)).toMatchObject({ status: 'ready' })
  expect(f.secrets.size).toBe(1)
})
it('syncs after login, seals routes after logout and observes cross-process identity absence', async () => {
  const f = await fixture({ gateway: true }); const getState = identity(f.ctx); gateway()
  await f.ctx.fiber.await()
  f.ctx.emit('uwork-identity/changed', { status: 'authenticated', orgId: 'org', userId: 'user', name: 'User', expiresAt: Date.now() + 10000, generation: 'gen' } as never)
  await vi.waitFor(async () => { expect((await f.ctx.uworkModelProvisioning.getState(new AbortController().signal)).status).toBe('ready') })
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  getState.mockResolvedValue({ status: 'signed-out' })
  expect(await f.ctx.uworkModelProvisioning.getState(new AbortController().signal)).toEqual({ status: 'signed-out' })
})
it('rechecks the authorized model route after a cancelled settings read', async () => {
  const f = await fixture({ gateway: true })
  identity(f.ctx)
  gateway()
  const signal = new AbortController().signal
  expect((await f.ctx.uworkModelProvisioning.refresh(signal)).status).toBe('ready')
  await f.ctx.uworkModelProvisioning.refresh(AbortSignal.abort())
  expect((await f.ctx.uworkModelProvisioning.getState(signal)).status).toBe('ready')
})
it('classifies identity absence and backend failures without serializing private upstream errors', async () => {
  const f = await fixture({ gateway: true }); const signal = new AbortController().signal
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toEqual({ status: 'error', reason: 'storage' })
  const getState = identity(f.ctx); gateway({ fail: true })
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toEqual({ status: 'error', reason: 'gateway' })
  getState.mockRejectedValue(new Error('private failure'))
  expect(await f.ctx.uworkModelProvisioning.getState(signal)).toEqual({ status: 'error', reason: 'identity' })
  const cancelled = new AbortController(); cancelled.abort()
  expect(await f.ctx.uworkModelProvisioning.refresh(cancelled.signal)).toEqual({ status: 'error', reason: 'unavailable' })
})
it('reconciles a pending UUID alias from a previous build without issuing another POST', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); const calls = gateway({ noKeys: true })
  const digest = createHash('sha256').update(JSON.stringify(['org', 'user'])).digest('hex')
  f.records.set(`uwork-model-provisioning/key-intent-${digest}`, { kind: 'grant', payload: {
    version: 1, orgId: 'org', userId: 'user', alias: 'UWork-9dce63c6-fd26-49c3-835a-b3749cad4a98', outcome: 'pending',
  } })
  expect(await f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)).toEqual({ status: 'key-outcome-unknown' })
  expect(calls.mock.calls.some(([url]) => url.pathname === '/api/keys/generate')).toBe(false)
})
it('persists unknown key outcomes across refreshes without repeating the user POST', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); const calls = gateway({ noKeys: true, unknown: true })
  const signal = new AbortController().signal
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, signal)).toEqual({ status: 'key-outcome-unknown' })
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, signal)).toEqual({ status: 'key-outcome-unknown' })
  expect(calls.mock.calls.filter(([url]) => url.pathname === '/api/keys/generate')).toHaveLength(1)
})
it.each([{ kind: 'api-key', key: 'foreign' }, { kind: 'grant', payload: {} }])('rejects malformed durable key intents %j', async (record) => {
  const f = await fixture({ gateway: true }); identity(f.ctx); gateway()
  const digest = createHash('sha256').update(JSON.stringify(['org', 'user'])).digest('hex')
  f.records.set(`uwork-model-provisioning/key-intent-${digest}`, record as CredentialRecord)
  expect(await f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)).toEqual({ status: 'error', reason: 'storage' })
})
it('commits successful explicit key creation and accepts the owner tombstone for the next intent', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); gateway({ noKeys: true })
  const signal = new AbortController().signal
  expect((await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, signal)).status).toBe('ready')
  expect((await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, signal)).status).toBe('ready')
})
it('rejects a key intent race under the credential record lock before posting', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); const calls = gateway({ noKeys: true })
  f.conflict()
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, new AbortController().signal)).toEqual({ status: 'error', reason: 'storage' })
  expect(calls.mock.calls.some(([url]) => url.pathname === '/api/keys/generate')).toBe(false)
})
it('prompts for a missing default while preserving an already chosen personal default', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); gateway()
  const signal = new AbortController().signal
  f.setDefault({ provider: 'personal', model: '' })
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toMatchObject({ status: 'ready', needsModelSelection: true })
  f.setDefault({ provider: 'personal', model: 'mine' })
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toMatchObject({ status: 'ready', needsModelSelection: false })
})
function catalog(ctx: Context): ModelCatalogVisibility {
  const visibility: ModelCatalogVisibility = { providers: ['personal', 'uwork-gen'], hidden: new Set() }
  ctx.emit('llm/catalog-visibility', visibility)
  return visibility
}

async function signedIn(ctx: Context) {
  const verifiedAccount = { ...input().binding, status: 'authenticated', name: 'User', expiresAt: Date.now() + 10_000 }
  ctx.provide('uworkIdentity', {
    verifiedAccount, getState: async () => verifiedAccount,
    withSession: async (run: (session: object) => Promise<unknown>) =>
      run({ ...input().binding, token: 'private-token', signal: new AbortController().signal }),
  } as never)
  await ctx.fiber.await()
}

it('loads an already authenticated account, keeps a safe preview through transient failure and retries once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  const f = await fixture({ gateway: true, retryDelaysMs: [100] })
  await f.ctx.uworkModelProvisioning.provision(input())
  const options = { fail: true }
  const calls = gateway(options)
  const changed = vi.fn()
  f.ctx.on('llm/models-updated', changed)
  await signedIn(f.ctx)
  await vi.advanceTimersByTimeAsync(0)
  expect(catalog(f.ctx).preview?.status).toBe('offline')
  expect(catalog(f.ctx).hidden).toEqual(new Set(['uwork-gen']))
  expect(catalog(f.ctx).preview?.group).toEqual({ id: 'uwork-gen', name: 'UWork', models: [{ id: 'm', name: 'm' }] })
  options.fail = false
  await vi.advanceTimersByTimeAsync(100)
  expect(catalog(f.ctx).hidden.size).toBe(0)
  expect(catalog(f.ctx).preview).toBeUndefined()
  expect(calls.mock.calls.filter(([url]) => url.pathname === '/api/keys')).toHaveLength(2)
  expect(changed).toHaveBeenCalledWith('uwork-gen')
})

it('marks a cached preview as verifying during a refresh and contains failing model catalog listeners', async () => {
  const gate = Promise.withResolvers<undefined>()
  const f = await fixture({ gateway: true, retryDelaysMs: [] })
  await f.ctx.uworkModelProvisioning.provision(input())
  const warning = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
  onTestFinished(() => { warning.mockRestore() })
  const dispatch = vi.spyOn(f.ctx.events, 'dispatch').mockReturnValueOnce([
    () => { throw new Error('synchronous listener failure') },
    () => Promise.reject(new Error('asynchronous listener failure')),
  ] as never)
  onTestFinished(() => { dispatch.mockRestore() })
  gateway({ fail: true, hold: gate.promise })
  await signedIn(f.ctx)
  const pending = f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)
  const visibility: ModelCatalogVisibility = { providers: [], hidden: new Set() }
  f.ctx.emit('llm/catalog-visibility', visibility)
  expect(visibility.preview).toEqual({ status: 'verifying', group: {
    id: 'uwork-gen', name: 'UWork', models: [{ id: 'm', name: 'm' }],
  } })
  gate.resolve(undefined)
  expect(await pending).toEqual({ status: 'error', reason: 'gateway' })
  expect(warning).toHaveBeenCalled()
})

it('ignores a superseded refresh result after sign-out and releases its work reference', async () => {
  const gate = Promise.withResolvers<undefined>()
  const f = await fixture({ gateway: true, retryDelaysMs: [] })
  await f.ctx.uworkModelProvisioning.provision(input())
  gateway({ noKeys: true, hold: gate.promise })
  await signedIn(f.ctx)
  const pending = f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  gate.resolve(undefined)
  expect(await pending).toEqual({ status: 'error', reason: 'unavailable' })
})

it('ignores a superseded refresh failure after sign-out', async () => {
  const gate = Promise.withResolvers<undefined>()
  const f = await fixture({ gateway: true, retryDelaysMs: [] })
  await f.ctx.uworkModelProvisioning.provision(input())
  gateway({ fail: true, hold: gate.promise })
  await signedIn(f.ctx)
  const pending = f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  gate.resolve(undefined)
  expect(await pending).toEqual({ status: 'error', reason: 'unavailable' })
})

it('abandons a refresh superseded while startup reconciliation is pending', async () => {
  const f = await fixture({ gateway: true, skipRecovery: true })
  identity(f.ctx)
  await f.ctx.fiber.await()
  const held = f.holdJournalRead()
  const recovering = f.ctx.uworkModelProvisioning.recover()
  await vi.waitFor(() => { expect(held.gate.started).toBe(true) })
  const pending = f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  held.resolve()
  await recovering
  expect(await pending).toEqual({ status: 'error', reason: 'unavailable' })
})

it('skips route cleanup for a sign-out superseded before its startup chain ran', async () => {
  const f = await fixture({ gateway: true })
  await f.ctx.uworkModelProvisioning.provision(input())
  identity(f.ctx)
  await f.ctx.fiber.await()
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  await vi.waitFor(() => { expect(f.record).toEqual({ kind: 'grant', payload: null }) })
  expect(f.secrets.size).toBe(0)
})

it('publishes a storage failure for the current sign-out when route cleanup fails', async () => {
  const f = await fixture({ gateway: true })
  await f.ctx.uworkModelProvisioning.provision(input())
  identity(f.ctx)
  await f.ctx.fiber.await()
  const deferred = Promise.withResolvers<undefined>()
  const modify = vi.spyOn(f.credentials, 'modifyRecord').mockImplementationOnce(() => deferred.promise)
  onTestFinished(() => { modify.mockRestore() })
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  await vi.waitFor(() => { expect(modify).toHaveBeenCalled() })
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  deferred.reject(new Error('write failed'))
  await vi.waitFor(async () => {
    expect(await f.ctx.uworkModelProvisioning.getState(new AbortController().signal)).toEqual({ status: 'error', reason: 'storage' })
  })
})

it('reports a storage failure when a rejected refresh cannot withdraw its route', async () => {
  const f = await fixture({ gateway: true, retryDelaysMs: [] })
  await f.ctx.uworkModelProvisioning.provision(input())
  identity(f.ctx)
  await f.ctx.fiber.await()
  gateway({ noKeys: true })
  const modify = vi.spyOn(f.credentials, 'modifyRecord').mockRejectedValueOnce(new Error('write failed'))
  onTestFinished(() => { modify.mockRestore() })
  expect(await f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)).toEqual({ status: 'error', reason: 'storage' })
})

it('ignores a withdrawal storage failure superseded during its commit', async () => {
  const f = await fixture({ gateway: true, retryDelaysMs: [] })
  await f.ctx.uworkModelProvisioning.provision(input())
  identity(f.ctx)
  await f.ctx.fiber.await()
  gateway({ noKeys: true })
  const deferred = Promise.withResolvers<undefined>()
  const modify = vi.spyOn(f.credentials, 'modifyRecord').mockImplementationOnce(() => deferred.promise)
  onTestFinished(() => { modify.mockRestore() })
  const pending = f.ctx.uworkModelProvisioning.refresh(new AbortController().signal)
  await vi.waitFor(() => { expect(modify).toHaveBeenCalled() })
  f.ctx.emit('uwork-identity/changed', { status: 'signed-out' })
  deferred.reject(new Error('write failed'))
  expect(await pending).toEqual({ status: 'error', reason: 'unavailable' })
})

it('keeps the committed preview and retries an unreadable active key until the gateway answers', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  const f = await fixture({ gateway: true, retryDelaysMs: [100] })
  await f.ctx.uworkModelProvisioning.provision(input())
  const options = { revealFailures: 1 }
  const calls = gateway(options)
  await signedIn(f.ctx)
  await vi.advanceTimersByTimeAsync(0)
  expect(await f.ctx.uworkModelProvisioning.getState(new AbortController().signal)).toEqual({ status: 'key-unavailable' })
  expect(catalog(f.ctx).preview?.status).toBe('offline')
  expect(catalog(f.ctx).hidden).toEqual(new Set(['uwork-gen']))
  expect(f.records.get('uwork-model-provisioning/route')).not.toEqual({ kind: 'grant', payload: null })
  await vi.advanceTimersByTimeAsync(100)
  expect(await f.ctx.uworkModelProvisioning.getState(new AbortController().signal)).toMatchObject({ status: 'ready' })
  expect(catalog(f.ctx).preview).toBeUndefined()
  expect(catalog(f.ctx).hidden.size).toBe(0)
  expect(calls.mock.calls.filter(([url]) => url.pathname === '/api/keys/one/reveal')).toHaveLength(2)
  expect(calls.mock.calls.some(([url]) => url.pathname === '/api/keys/generate')).toBe(false)
})

it('withdraws the committed preview after the bounded key-read retries are exhausted', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  const f = await fixture({ gateway: true, retryDelaysMs: [100, 200] })
  await f.ctx.uworkModelProvisioning.provision(input())
  gateway({ revealFailures: 10 })
  await signedIn(f.ctx)
  await vi.advanceTimersByTimeAsync(0)
  expect(catalog(f.ctx).preview?.status).toBe('offline')
  await vi.advanceTimersByTimeAsync(100)
  expect(catalog(f.ctx).preview?.status).toBe('offline')
  await vi.advanceTimersByTimeAsync(200)
  expect(await f.ctx.uworkModelProvisioning.getState(new AbortController().signal)).toEqual({ status: 'key-unavailable' })
  expect(catalog(f.ctx).preview).toBeUndefined()
  expect(catalog(f.ctx).hidden).toEqual(new Set(['uwork-gen']))
  expect(f.secrets.size).toBe(0)
  expect(f.record).toEqual({ kind: 'grant', payload: null })
})

it('drops a rejected cached grant without a retry or a key creation', async () => {
  const f = await fixture({ gateway: true })
  await f.ctx.uworkModelProvisioning.provision(input())
  const calls = gateway()
  calls.mockImplementation(async () => Response.json({}, { status: 403 }))
  await signedIn(f.ctx)
  await vi.waitFor(() => { expect(f.secrets.size).toBe(0) })
  expect(catalog(f.ctx).preview).toBeUndefined()
  expect(catalog(f.ctx).hidden).toEqual(new Set(['uwork-gen']))
  expect(calls).toHaveBeenCalledTimes(3)
  expect(f.record).toEqual({ kind: 'grant', payload: null })
})

it('coalesces simultaneous refreshes for the current identity', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); const requests = gateway()
  const signal = new AbortController().signal
  const first = f.ctx.uworkModelProvisioning.refresh(signal)
  const second = f.ctx.uworkModelProvisioning.refresh(signal)
  expect(await first).toMatchObject({ status: 'ready' })
  expect(await second).toMatchObject({ status: 'ready' })
  expect(requests).toHaveBeenCalledTimes(5)
})
it('shares the same confirmation while an authorized callback is still settling', async () => {
  const f = await fixture({ gateway: true }); gateway()
  const prepared = Promise.withResolvers<undefined>(); const release = Promise.withResolvers<undefined>()
  let calls = 0
  f.ctx.provide('uworkIdentity', {
    getState: async () => ({ status: 'authenticated' }),
    withSession: async (run: (session: object) => Promise<unknown>) => {
      const result = await run({ orgId: 'org', userId: 'user', generation: 'gen', token: 'private-token', signal: new AbortController().signal })
      if (++calls === 1) { prepared.resolve(undefined); await release.promise }
      return result
    },
  } as never)
  const signal = new AbortController().signal
  const first = f.ctx.uworkModelProvisioning.refresh(signal)
  await prepared.promise
  const second = f.ctx.uworkModelProvisioning.refresh(signal)
  release.resolve(undefined)
  expect((await first).status).toBe('ready')
  expect(calls).toBe(1)
  expect((await second).status).toBe('ready')
})
it('does not overwrite a newer cross-process key intent when an old POST settles', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); const calls = gateway({ noKeys: true })
  const original = calls.getMockImplementation()!
  const digest = createHash('sha256').update(JSON.stringify(['org', 'user'])).digest('hex')
  const recordKey = `uwork-model-provisioning/key-intent-${digest}`
  const later = { version: 1, orgId: 'org', userId: 'user', alias: 'UWork-11111111-1111-1111-1111-111111111111', outcome: 'pending' }
  calls.mockImplementation(async (url, init) => {
    const reply = await original(url, init)
    if (url.pathname === '/api/keys/generate') f.records.set(recordKey, { kind: 'grant', payload: later })
    return reply
  })
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, new AbortController().signal)).toEqual({ status: 'error', reason: 'storage' })
  expect(f.records.get(recordKey)).toEqual({ kind: 'grant', payload: later })
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'user', generation: 'gen' }, new AbortController().signal)).toEqual({ status: 'key-outcome-unknown' })
  expect(calls.mock.calls.filter(([url]) => url.pathname === '/api/keys/generate')).toHaveLength(1)
})
it('rejects an endpoint edit and cancels already admitted native requests on a settings change', async () => {
  const f = await fixture(); await f.ctx.uworkModelProvisioning.provision(input())
  const request = { provider: 'uwork-gen', model: 'm', baseURL: 'https://gateway.example/v1' }
  const signal = f.ctx.waterfall('llm-pi-ai/request-signal', request, () => undefined)!
  f.ctx.emit('settings/document-updated', 'other' as never, 1)
  f.ctx.emit('settings/document-updated', 'llm-pi-ai' as never, 1)
  expect(signal.aborted).toBe(false)
  const providers = f.value.providers as Record<string, { displayName?: string }>
  const managed = providers['uwork-gen']
  if (managed === undefined) throw new Error('Expected managed provider fixture')
  managed.displayName = 'Edited'
  f.ctx.emit('settings/document-updated', 'llm-pi-ai' as never, 2)
  expect(signal.aborted).toBe(true)
  expect(() => f.ctx.waterfall('llm-pi-ai/request-signal', request, () => undefined)).toThrow()
})
it('never overwrites a foreign record kind that races the journal reservation', async () => {
  const f = await fixture(); const foreign: CredentialRecord = { kind: 'api-key', key: 'foreign' }; f.conflict(foreign)
  await expect(f.ctx.uworkModelProvisioning.provision(input())).rejects.toMatchObject({ code: 'RECOVERY_REQUIRED' })
  expect(f.record).toEqual(foreign)
})
it('prompts for initial and revoked enterprise defaults when the release declares no preference', async () => {
  const f = await fixture({ gateway: true, preferredModels: [] }); identity(f.ctx); gateway()
  const signal = new AbortController().signal
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toMatchObject({ status: 'ready', needsModelSelection: true })
  f.setDefault({ provider: 'uwork-expired', model: 'revoked' })
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toMatchObject({ status: 'ready', needsModelSelection: true })
})
it('refuses a confirmation for a different account before gateway admission and returns a safe identity failure', async () => {
  const f = await fixture({ gateway: true }); identity(f.ctx); const calls = gateway({ noKeys: true })
  expect(await f.ctx.uworkModelProvisioning.createManagedKey({ orgId: 'org', userId: 'previous-user', generation: 'gen' },
    new AbortController().signal)).toEqual({ status: 'error', reason: 'identity' })
  expect(calls).not.toHaveBeenCalled(); expect(f.records.size).toBe(0)
})
it('retries a failed startup recovery once from the safe refresh action after the credential backend is repaired', async () => {
  const prior: CredentialRecord = { kind: 'grant', payload: { version: 1, phase: 'staged', route: {
    binding: { orgId: 'org', userId: 'user', generation: 'old' }, provider: 'uwork-old', credentialRef: 'UWORK_OLD',
    profile: { api: 'openai-completions', baseURL: 'https://gateway.example/v1', apiKeyEnv: 'UWORK_OLD', models: [] },
  } } }
  const f = await fixture({ gateway: true, initial: prior, skipRecovery: true, journalUnavailable: true })
  identity(f.ctx); const calls = gateway()
  const signal = new AbortController().signal
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toEqual({ status: 'error', reason: 'unavailable' })
  expect(f.record).toEqual(prior); expect(calls).not.toHaveBeenCalled()
  f.repairJournal()
  expect(await f.ctx.uworkModelProvisioning.refresh(signal)).toMatchObject({ status: 'ready' })
  expect(f.record).not.toEqual(prior)
})
it('waits for owned startup reconciliation to settle during disposal', async () => {
  const read = Promise.withResolvers<undefined>()
  const f = await fixture({ skipRecovery: true, journalRead: read.promise })
  let settled = false
  const closing = f.ctx.fiber.dispose().then(() => { settled = true })
  await Promise.resolve(); await Promise.resolve()
  try { expect(settled).toBe(false) } finally { read.resolve(undefined) }
  await closing
  expect(settled).toBe(true)
})

it('returns idle when a refresh runs after the plugin lifetime was disposed', async () => {
  const f = await fixture({ gateway: true })
  identity(f.ctx)
  gateway()
  const service = f.ctx.uworkModelProvisioning
  await f.ctx.fiber.dispose()
  expect(await service.refresh(new AbortController().signal)).toEqual({ status: 'error', reason: 'unavailable' })
  expect(await service.getState(new AbortController().signal)).toEqual({ status: 'idle' })
})

const legacy = { modelIds: ['m'], contextWindow: 8192, maxOutputTokens: 1024 }
const catalogModel = { id: 'm', contextWindow: 8192, maxOutputTokens: 1024,
  inputModalities: ['text' as const], supportsTools: true, supportsReasoning: true, reasoningLevels: ['low' as const] }

it.each([
  { ...legacy, maxOutputTokens: legacy.contextWindow }, { ...legacy, modelIds: [] },
  { ...legacy, modelIds: ['m', 'm'] }, { ...legacy, modelIds: [' '] }, { ...legacy, modelIds: ['m '] },
])('rejects invalid legacy model IDs or budgets at plugin startup: %j', async (legacyTextCatalog) => {
  await expect(fixture({ catalogs: { legacyTextCatalog } })).rejects.toThrow('Invalid legacy enterprise model catalog')
})

it.each([
  [catalogModel, catalogModel], [{ ...catalogModel, id: ' ' }], [{ ...catalogModel, id: 'm ' }],
  [{ ...catalogModel, maxOutputTokens: catalogModel.contextWindow }],
  [{ ...catalogModel, inputModalities: ['image' as const] }], [{ ...catalogModel, reasoningLevels: [] }],
  [{ ...catalogModel, compactionReasoningEffort: 'max' as const }],
  [{ ...catalogModel, supportsReasoning: false, compactionReasoningEffort: 'low' as const }],
])('rejects inconsistent enterprise model declarations at plugin startup: %j', async (...modelCatalog) => {
  await expect(fixture({ catalogs: { modelCatalog } })).rejects.toThrow('Invalid enterprise model capability catalog')
})

it('applies the catalog output cap and checkpoint effort only on the active enterprise route', async () => {
  const f = await fixture({ catalogs: { modelCatalog: [
    { ...catalogModel, useRuntimeOutputCap: true, compactionReasoningEffort: 'low' },
  ] } })
  const request = { provider: 'uwork-gen', model: 'm', baseURL: 'https://gateway.example/v1' }
  const policy = (change: Partial<typeof request> & { purpose?: string } = {}) =>
    f.ctx.waterfall('llm-pi-ai/chat-completions-policy', { ...request, ...change }, () => ({}))
  expect(policy()).toEqual({})
  await f.ctx.uworkModelProvisioning.provision(input())
  expect(policy()).toEqual({ useRuntimeOutputCap: true })
  expect(policy({ purpose: 'compaction' })).toEqual({ useRuntimeOutputCap: true, reasoningEffort: 'low' })
  expect(policy({ purpose: 'title' })).toEqual({ useRuntimeOutputCap: true })
  expect(policy({ provider: 'personal' })).toEqual({})
  expect(policy({ model: 'other' })).toEqual({})
  f.ctx.uworkModelProvisioning.revoke()
  expect(policy({ purpose: 'compaction' })).toEqual({})
})

it('applies a configured model declaration when the authorized endpoint returns only an ID', async () => {
  const f = await fixture({ gateway: true, catalogs: { modelCatalog: [catalogModel], legacyTextCatalog: legacy } })
  identity(f.ctx)
  const calls = gateway()
  const respond = calls.getMockImplementation()!
  calls.mockImplementation((url, init) => url.pathname === '/v1/models'
    ? Promise.resolve(Response.json({ data: [{ id: 'm' }] })) : respond(url, init))
  const result = await f.ctx.uworkModelProvisioning.syncCurrent()
  expect(result.status).toBe('ready')
  if (result.status !== 'ready') throw new Error('Expected a provisioned route')
  expect(f.value.providers).toMatchObject({ [result.provider]: { models: [{
    id: 'm', contextWindow: 8192, maxTokens: 1024, reasoningEfforts: { low: 'low' },
    compat: { maxTokensField: 'max_tokens', supportsReasoningEffort: true },
  }] } })
})

it('enriches personal model discovery when the public catalog is configured and the LLM service loads', async () => {
  const url = 'https://catalog.example/models.json'
  const fetcher = vi.fn(async () => Response.json({ vendor: { id: 'vendor', api: 'https://models.example/v1', models: {
    personal: { id: 'personal', limit: { context: 32768 } },
  } } }))
  vi.stubGlobal('fetch', fetcher)
  const f = await fixture({ catalogs: { publicModelCatalog: { url, maxBytes: 4096, timeoutMs: 1000, ttlMs: 1000, retryMs: 1000 } } })
  await f.ctx.plugin(LlmRuntime)
  await f.ctx.fiber.await()
  f.ctx.effect(() => f.ctx.llm.registerModelDiscovery('test', async () => [{ id: 'personal' }]))
  expect(await f.ctx.llm.discoverModels('test', { provider: 'personal', baseURL: 'https://models.example/v1' })).toMatchObject([{ id: 'personal', contextWindow: 32768 }])
  expect(fetcher).toHaveBeenCalledOnce()
})
