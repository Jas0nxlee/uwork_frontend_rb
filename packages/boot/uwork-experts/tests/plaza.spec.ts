/** Service lifecycle, account ownership and remote behavior of the expert plaza. */
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { IdentityGeneration, OrganizationId } from '@deepseek-ai/dsh-uwork-enterprise/types'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { distribution } from '@deepseek-ai/dsh-uwork-distribution'
import { bundledExperts, publicPack, type ExpertPack, type Receipt } from '../src/catalog.ts'
import { employeeScope, presetName } from '../src/ownership.ts'
import ExpertPlaza, { type Config, type OnlineSource } from '../src/index.ts'
import type { ExpertId } from '../src/types.ts'

const org = brandString<OrganizationId>('synthetic-org')
const origin = 'https://pivot.example.com:23090'
const expertId = brandString<ExpertId>('software-test-planner')
const otherExpert = brandString<ExpertId>('app-builder')

const authenticated = (userId = 'employee', generation = 'g1') => ({
  status: 'authenticated' as const, orgId: org, userId, generation: brandString<IdentityGeneration>(generation),
  name: 'Employee', expiresAt: Date.now() + 60_000,
})
const signedOut = { status: 'signed-out' as const }
const restoring = { status: 'restoring' as const }
const scopeOf = (userId = 'employee') => employeeScope({ orgId: org, userId })
const sessionOf = (userId: string, signal = new AbortController().signal) => ({
  orgId: org, userId, generation: brandString<IdentityGeneration>('g1'), token: 'private-token', signal,
})
const localRevision = (id: ExpertId = expertId) => {
  const pack = bundledExperts().get(id)
  if (pack === undefined) throw new Error('Missing bundled expert')
  return pack.expert.revision
}

interface IdentityLike {
  issuerOrigin(): string
  getState(): Promise<unknown>
  withSession(run: (session: ReturnType<typeof sessionOf>) => Promise<unknown>, signal?: AbortSignal): Promise<unknown>
}

type Retire = () => Promise<void>

interface PresetOptions {
  composed?: (ctx: unknown) => string | undefined
  registerVariant?: (template: string, identity: { id: string }, omit: readonly string[], configure: unknown) => Promise<Retire>
}

function presetService(options: PresetOptions = {}) {
  const registered: string[] = []
  let composed = options.composed ?? (() => 'standard')
  const service = {
    registerVariant: options.registerVariant ?? (async (_template: string, identity: { id: string }) => {
      registered.push(identity.id)
      return async () => {}
    }),
    resolve: async () => ({}),
    composedPreset: (ctx: unknown) => composed(ctx),
    recompose: async () => ({}),
  }
  return {
    service, registered,
    setComposed(next: (ctx: unknown) => string | undefined) { composed = next },
  }
}

interface MountOptions {
  directory?: string
  profileDir?: string
  online?: OnlineSource
  template?: string
  timeoutMs?: number
  getState?: () => Promise<unknown>
  issuerOrigin?: () => string
  withSession?: (run: (session: ReturnType<typeof sessionOf>) => Promise<unknown>, signal?: AbortSignal) => Promise<unknown>
  presets?: ReturnType<typeof presetService>
  agents?: unknown[]
  subagents?: { startActivation: (request: never) => Promise<{ name: string }> }
  beforeStart?: (ctx: Context) => void
}

async function mount(options: MountOptions = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  if (options.profileDir !== undefined) ctx.provide('profileContext', { dir: options.profileDir } as never)
  let getState = options.getState ?? (async () => authenticated())
  const identity: IdentityLike = {
    issuerOrigin: options.issuerOrigin ?? (() => origin),
    getState: async () => await getState(),
    withSession: async (run, signal) => options.withSession
      ? await options.withSession(run, signal)
      : await run(sessionOf('employee', signal)),
  }
  const presets = options.presets ?? presetService()
  const tools: ToolDefinition[] = []
  const registrations: unknown[] = []
  const agents = options.agents ?? []
  const subagents = options.subagents ?? {
    startActivation: async (request: never) => {
      registrations.push(request)
      return { name: 'child-session' }
    },
  }
  ctx.provide('uworkIdentity', identity as never)
  ctx.provide('agentPresets', presets.service as never)
  ctx.provide('tools', {
    register: (definition: ToolDefinition) => {
      tools.push(definition)
      return () => {}
    },
  } as never)
  ctx.provide('skills', {} as never)
  ctx.provide('systemPrompt', {} as never)
  ctx.provide('agents', { list: () => agents } as never)
  ctx.provide('subagents', subagents as never)
  options.beforeStart?.(ctx)
  const config: Config = {
    template: options.template ?? 'standard',
    timeoutMs: options.timeoutMs ?? 30_000,
    ...(options.directory === undefined ? {} : { directory: options.directory }),
    ...(options.online === undefined ? {} : { online: options.online }),
  }
  const fiber = ctx.plugin(ExpertPlaza, config)
  await fiber.await()
  return {
    ctx, fiber, presets, tools, registrations, plaza: ctx.uworkExperts,
    setGetState(next: () => Promise<unknown>) { getState = next },
    setWithSession(next: IdentityLike['withSession']) { identity.withSession = next },
  }
}

async function temporary() {
  const root = await mkdtemp(join(tmpdir(), 'expert-plaza-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

const libraryFile = (root: string, owner = scopeOf()) => join(root, owner + '.json')
async function writeLibrary(root: string, items: Record<string, { revision: number; receipt?: Receipt }>, owner = scopeOf()) {
  await writeFile(libraryFile(root, owner), JSON.stringify({ version: 1, items }) + '\n')
}
const signal = () => new AbortController().signal

function fixtureCatalog(revision = 7) {
  const local = bundledExperts().get(expertId)
  if (local === undefined) throw new Error('Missing bundled expert')
  const pack: ExpertPack = { ...structuredClone(local), expert: { ...local.expert, revision } }
  const { bytes, entry } = publicPack(pack)
  const release = { product: distribution.product, channel: 'experts', revision: 3, entries: [entry] }
  return { revision, latest: Buffer.from(JSON.stringify(release) + '\n'), pack: bytes }
}

function requestUrl(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const seen: { url: string; init?: RequestInit }[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = requestUrl(input)
    seen.push({ url, ...(init === undefined ? {} : { init }) })
    return await handler(url, init)
  }
  vi.stubGlobal('fetch', fetcher)
  return seen
}

function enterpriseFetch(fixture: ReturnType<typeof fixtureCatalog>, onLatest?: () => void) {
  return stubFetch((url) => {
    if (url.endsWith('/api/client/experts/latest.json')) {
      onLatest?.()
      return new Response(fixture.latest.toString('utf8'))
    }
    if (url.endsWith('/api/client/experts/' + expertId + '/' + String(fixture.revision) + '/pack.json')) {
      return new Response(fixture.pack.toString('utf8'))
    }
    return new Response('{}', { status: 404 })
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('expert plaza construction', () => {
  it('rejects a relative library directory and an enterprise channel without an origin', () => {
    const first = new Context()
    onTestFinished(() => first.fiber.dispose())
    expect(() => new ExpertPlaza(first, { directory: 'relative/path', template: 'standard', timeoutMs: 1000 }))
      .toThrow(expect.objectContaining({ reason: 'storage' }))
    const second = new Context()
    onTestFinished(() => second.fiber.dispose())
    expect(() => new ExpertPlaza(second, { directory: join(tmpdir(), 'experts'), template: 'standard', timeoutMs: 1000, online: { source: 'enterprise' } }))
      .toThrow(expect.objectContaining({ code: 'UWORK_EXPERTS_CONFIG' }))
  })

  it('derives the storage directory from profileContext and keeps an in-memory library without one', async () => {
    const profile = await temporary()
    const withProfile = await mount({ profileDir: profile })
    const role = withProfile.plaza.list(false, signal())
    expect((await role).experts).toHaveLength(6)
    const offer = await withProfile.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    expect(offer.installedRevision).toBe(localRevision())
    expect(await readdir(join(profile, 'experts'))).toContain(scopeOf() + '.json')
    const memory = await mount()
    await memory.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const restored = await memory.plaza.list(false, signal())
    expect(restored.experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())
  })
})

describe('expert plaza lifecycle', () => {
  it('registers the lifecycle listeners and switches the active library on identity changes', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())

    h.setGetState(async () => signedOut)
    h.ctx.emit('uwork-identity/changed', signedOut)
    await h.plaza.list(false, signal())
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBeUndefined()

    h.setGetState(async () => authenticated())
    h.ctx.emit('uwork-identity/changed', authenticated())
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())

    h.ctx.emit('uwork-identity/changed', restoring)
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())
  })

  it('logs a failed account restore but stays silent when disposal aborted the queued work', async () => {
    const root = await temporary()
    const warnings: string[] = []
    const h = await mount({
      directory: root,
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
      },
    })
    const other = scopeOf('other')
    await writeLibrary(root, { [expertId]: { revision: 1 } }, other)
    await writeFile(libraryFile(root, other), 'invalid')
    h.setGetState(async () => authenticated('other'))
    h.ctx.emit('uwork-identity/changed', authenticated('other'))
    await vi.waitFor(() => {
      expect(warnings.some(message => message.includes('Could not restore UWork experts after account change'))).toBe(true)
    })

    warnings.length = 0
    const aborted = await mount({
      directory: root,
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
      },
    })
    aborted.setGetState(async () => authenticated('other'))
    aborted.ctx.emit('uwork-identity/changed', authenticated('other'))
    await aborted.fiber.dispose()
    expect(warnings.some(message => message.includes('Could not restore UWork experts after account change'))).toBe(false)
  })

  it('warns when the initial library cannot be restored and accepts a restoring identity', async () => {
    const root = await temporary()
    const warnings: string[] = []
    await writeLibrary(root, { [expertId]: { revision: localRevision() + 1 } })
    const h = await mount({
      directory: root,
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
      },
    })
    expect(warnings.some(message => message.includes('The UWork expert library could not be restored'))).toBe(true)
    await expect(h.plaza.list(false, signal())).rejects.toMatchObject({ details: { reason: 'integrity' } })

    const restoringWarnings: string[] = []
    const r = await mount({
      getState: async () => restoring,
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { restoringWarnings.push(String(message)) })
      },
    })
    expect(r.plaza).toBeDefined()
    expect(restoringWarnings.some(message => message.includes('The UWork expert library could not be restored'))).toBe(false)

    const plainWarnings: string[] = []
    const failed = await mount({
      getState: async () => { throw new Error('identity unavailable') },
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { plainWarnings.push(String(message)) })
      },
    })
    expect(failed.plaza).toBeDefined()
    expect(plainWarnings.some(message => message.includes('The UWork expert library could not be restored'))).toBe(true)
  })

  it('restores an installation without a receipt from the bundled roles and rejects a missing or stale pack', async () => {
    const root = await temporary()
    await writeLibrary(root, { [expertId]: { revision: localRevision() } })
    const h = await mount({ directory: root })
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())

    const missing = await temporary()
    await writeLibrary(missing, { 'missing-role': { revision: 1 } })
    const missingWarnings: string[] = []
    const m = await mount({
      directory: missing,
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { missingWarnings.push(String(message)) })
      },
    })
    expect(missingWarnings.some(message => message.includes('The UWork expert library could not be restored'))).toBe(true)
    await expect(m.plaza.list(false, signal())).rejects.toMatchObject({ details: { reason: 'integrity' } })
  })

  it('checks composed expert presets on new agents and before each step', async () => {
    const h = await mount({ directory: await temporary() })
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const preset = offer.preset
    if (preset === undefined) throw new Error('Missing preset')
    const agent = { id: brandString<SessionId>('agent-1'), ctx: {} }

    h.presets.setComposed(() => 'standard')
    await agentEvents(h.ctx, agent as never).serial('agent/created', { source: 'startup' })
    expect(await agentEvents(h.ctx, agent as never).waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1, signal: signal(), modelSelection: { provider: 'mock', model: 'mock' },
    }, async () => ({ kind: 'enter' as const, messages: [] }))).toEqual({ kind: 'enter', messages: [] })

    h.presets.setComposed(() => preset)
    await agentEvents(h.ctx, agent as never).serial('agent/created', { source: 'startup' })
    expect(await agentEvents(h.ctx, agent as never).waterfall('agent/pre-step', {
      messages: [], turn: 1, step: 1, signal: signal(), modelSelection: { provider: 'mock', model: 'mock' },
    }, async () => ({ kind: 'enter' as const, messages: [] }))).toEqual({ kind: 'enter', messages: [] })

    h.presets.setComposed(() => 'uwork-expert-missing')
    await expect(agentEvents(h.ctx, agent as never).serial('agent/created', { source: 'startup' }))
      .rejects.toMatchObject({ reason: 'changed' })
  })

  it('enrolls a new direct Session only when the authenticated generation stayed current', async () => {
    const root = await temporary()
    const warnings: string[] = []
    const h = await mount({
      directory: root,
      beforeStart: (ctx) => {
        vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
      },
    })
    const identity = { orgId: org, userId: 'employee' }
    let calls = 0
    let next: () => Promise<unknown> = async () => authenticated()
    h.setGetState(async () => {
      calls += 1
      return await next()
    })
    const creating = async (id: SessionId, agent: unknown) =>
      await h.ctx.waterfall('api-session/creating', id, async () => agent as never)
    const plain = (id: SessionId, header: Record<string, unknown> = {}) => ({ id, session: { header } })

    next = async () => { throw new Error('unavailable') }
    expect(await creating(brandString<SessionId>('failed-read'), plain(brandString<SessionId>('failed-read')))).toBeDefined()
    expect(calls).toBe(1)

    next = async () => signedOut
    expect(await creating(brandString<SessionId>('signed-out'), plain(brandString<SessionId>('signed-out')))).toBeDefined()

    calls = 0
    next = async () => authenticated()
    expect(await creating(brandString<SessionId>('mismatch'), plain(brandString<SessionId>('other')))).toBeDefined()
    expect(calls).toBe(1)

    calls = 0
    next = async () => authenticated()
    expect(await creating(brandString<SessionId>('origin'), plain(brandString<SessionId>('origin'), { origin: 'subagent' }))).toBeDefined()
    expect(calls).toBe(1)

    calls = 0
    next = async () => authenticated()
    expect(await creating(brandString<SessionId>('parent'), plain(brandString<SessionId>('parent'), { parentSession: brandString<SessionId>('parent') }))).toBeDefined()
    expect(calls).toBe(1)

    let reads = 0
    next = async () => { reads += 1; return reads === 1 ? authenticated() : signedOut }
    const afterSignedOut = brandString<SessionId>('after-signed-out')
    expect(await creating(afterSignedOut, plain(afterSignedOut))).toBeDefined()
    expect(await h.plaza.ownsSession(identity, afterSignedOut)).toBe(false)

    reads = 0
    next = async () => { reads += 1; return reads === 1 ? authenticated('employee', 'g1') : authenticated('employee', 'g2') }
    const afterGeneration = brandString<SessionId>('after-generation')
    expect(await creating(afterGeneration, plain(afterGeneration))).toBeDefined()
    expect(await h.plaza.ownsSession(identity, afterGeneration)).toBe(false)

    reads = 0
    next = async () => {
      reads += 1
      if (reads === 1) return authenticated()
      throw new Error('identity lost')
    }
    const afterFailure = brandString<SessionId>('after-failure')
    expect(await creating(afterFailure, plain(afterFailure))).toBeDefined()
    expect(warnings.some(message => message.includes('Mobile ownership could not be confirmed'))).toBe(true)
    expect(await h.plaza.ownsSession(identity, afterFailure)).toBe(false)

    reads = 0
    next = async () => authenticated()
    const enrolled = brandString<SessionId>('enrolled')
    expect(await creating(enrolled, plain(enrolled))).toBeDefined()
    expect(await h.plaza.ownsSession(identity, enrolled)).toBe(true)
    expect(await readdir(join(root, 'owners'))).toHaveLength(1)
  })
})

describe('expert plaza remote requests', () => {
  it('lists online through the selected catalog and preserves typed failures', async () => {
    const oss = await mount({ directory: await temporary() })
    await expect(oss.plaza.list(true, signal())).rejects.toMatchObject({
      code: 'uwork-experts/failed', details: { reason: 'unconfigured' },
    })

    const fixture = fixtureCatalog()
    const seen = enterpriseFetch(fixture)
    const enterprise = await mount({
      directory: await temporary(), online: { source: 'enterprise', baseUrl: origin },
    })
    const cards = await enterprise.plaza.list(true, signal())
    expect(cards.experts.find(card => card.id === expertId)?.revision).toBe(fixture.revision)
    expect(seen[0]?.url).toBe(origin + '/api/client/experts/latest.json')
    expect(new Headers(seen[0]?.init?.headers).get('authorization')).toBe('Bearer private-token')
  })

  it('reports cancellation and an aborted attempt as unavailable', async () => {
    const cancelled = await mount({ directory: await temporary() })
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(cancelled.plaza.list(false, controller.signal)).rejects.toThrow('cancelled')

    stubFetch((_url, init) => new Promise<Response>((_resolve, reject) => {
      const active = init?.signal
      if (!active) throw new Error('Missing download signal')
      if (active.aborted) reject(new Error('timed out'))
      else active.addEventListener('abort', () => { reject(new Error('timed out')) }, { once: true })
    }))
    const timedOut = await mount({
      directory: await temporary(), timeoutMs: 10, online: { source: 'enterprise', baseUrl: origin },
    })
    await expect(timedOut.plaza.list(true, signal())).rejects.toMatchObject({ details: { reason: 'unavailable' } })
  })

  it('rejects a request whose owner changed while the online catalog was read', async () => {
    const fixture = fixtureCatalog()
    let current = authenticated()
    enterpriseFetch(fixture, () => { current = authenticated('other') })
    const h = await mount({
      directory: await temporary(), online: { source: 'enterprise', baseUrl: origin },
      getState: async () => current,
    })
    await expect(h.plaza.list(true, signal())).rejects.toMatchObject({ details: { reason: 'changed' } })
  })

  it('maps an unexpected activation failure to the activation problem', async () => {
    const h = await mount({
      directory: await temporary(),
      presets: presetService({ registerVariant: async () => { throw new Error('preset broken') } }),
    })
    await expect(h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal()))
      .rejects.toMatchObject({ details: { reason: 'activation' } })
  })
})

describe('expert plaza summon and recall', () => {
  it('summons once per revision and rejects stale or missing local revisions', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    expect(offer.installedRevision).toBe(localRevision())
    expect(offer.preset).toBe(presetName(scopeOf(), expertId))
    const repeated = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    expect(repeated).toEqual(offer)
    await expect(h.plaza.summon({ id: expertId, revision: localRevision() + 1, online: false }, signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())
  })

  it('installs an online enterprise expert with its receipt and rejects another employee', async () => {
    const fixture = fixtureCatalog()
    enterpriseFetch(fixture)
    const h = await mount({ directory: await temporary(), online: { source: 'enterprise', baseUrl: origin } })
    const offer = await h.plaza.summon({ id: expertId, revision: fixture.revision, online: true }, signal())
    expect(offer).toMatchObject({ installedRevision: fixture.revision, preset: presetName(scopeOf(), expertId) })

    const foreignFixture = fixtureCatalog()
    enterpriseFetch(foreignFixture)
    const foreign = await mount({
      directory: await temporary(), online: { source: 'enterprise', baseUrl: origin },
      withSession: async run => await run(sessionOf('other')),
    })
    await expect(foreign.plaza.summon({ id: expertId, revision: foreignFixture.revision, online: true }, signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })
    expect((await foreign.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBeUndefined()
  })

  it('rejects an owner change during persistence and wraps a raw storage fault', async () => {
    const root = await temporary()
    let sequence: Array<() => unknown> = []
    const h = await mount({
      directory: root,
      getState: async () => sequence.length > 0 ? (sequence.shift()!()) : authenticated(),
    })
    await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    sequence = [() => authenticated(), () => authenticated('other')]
    await expect(h.plaza.summon({ id: otherExpert, revision: localRevision(otherExpert), online: false }, signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === otherExpert)?.installedRevision).toBeUndefined()

    await rm(root, { recursive: true, force: true })
    await writeFile(root, 'not a directory')
    await expect(h.plaza.summon({ id: otherExpert, revision: localRevision(otherExpert), online: false }, signal()))
      .rejects.toMatchObject({ details: { reason: 'storage' } })
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === otherExpert)?.installedRevision).toBeUndefined()
  })

  it('wraps both a typed and a raw persistence failure while summoning', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    await writeFile(libraryFile(root), 'invalid')
    await expect(h.plaza.summon({ id: otherExpert, revision: localRevision(otherExpert), online: false }, signal()))
      .rejects.toMatchObject({ details: { reason: 'storage' } })
    const active = (await h.plaza.list(false, signal())).experts
    expect(active.some(card => card.id === otherExpert && card.installedRevision !== undefined)).toBe(false)

    await rm(root, { recursive: true, force: true })
    await writeFile(root, 'not a directory')
    await expect(h.plaza.summon({ id: otherExpert, revision: localRevision(otherExpert), online: false }, signal()))
      .rejects.toMatchObject({ details: { reason: 'storage' } })
    const afterFault = (await h.plaza.list(false, signal())).experts
    expect(afterFault.some(card => card.id === otherExpert && card.installedRevision !== undefined)).toBe(false)
  })

  it('recalls an idle expert and rejects stale, unknown or unconfirmed roles', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const preset = offer.preset
    if (preset === undefined) throw new Error('Missing preset')
    await expect(h.plaza.recall('uwork-expert-unknown', localRevision(), signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })
    await expect(h.plaza.recall(preset, localRevision() + 1, signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })

    let sequence: Array<() => unknown> = [() => authenticated(), () => authenticated('other')]
    h.setGetState(async () => sequence.length > 0 ? (sequence.shift()!()) : authenticated())
    await expect(h.plaza.recall(preset, localRevision(), signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })
    sequence = []
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())

    const recalled = await h.plaza.recall(preset, localRevision(), signal())
    expect(recalled.experts.find(card => card.id === expertId)?.installedRevision).toBeUndefined()
    expect(await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal()))
      .toMatchObject({ installedRevision: localRevision() })
  })

  it('restores the roster when a recall write fails with a typed or raw storage fault', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const preset = offer.preset
    if (preset === undefined) throw new Error('Missing preset')
    await writeLibrary(root, { [expertId]: { revision: localRevision() + 1 } })
    await expect(h.plaza.recall(preset, localRevision(), signal()))
      .rejects.toMatchObject({ details: { reason: 'changed' } })
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())

    await rm(root, { recursive: true, force: true })
    await writeFile(root, 'not a directory')
    await expect(h.plaza.recall(preset, localRevision(), signal()))
      .rejects.toMatchObject({ details: { reason: 'storage' } })
    await rm(root, { force: true })
    await mkdir(root)
    await writeLibrary(root, { [expertId]: { revision: localRevision() } })
    expect((await h.plaza.list(false, signal())).experts.find(card => card.id === expertId)?.installedRevision).toBe(localRevision())
  })

  it('removes the stored revision before a recalled role can be listed again', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const preset = offer.preset
    if (preset === undefined) throw new Error('Missing preset')
    const recalled = await h.plaza.recall(preset, localRevision(), signal())
    expect(recalled.experts.some(card => card.installedRevision !== undefined)).toBe(false)
  })
})

describe('expert plaza ownership and delegation', () => {
  it('confirms session ownership for the active account only', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    const identity = { orgId: org, userId: 'employee' }
    let reads = 0
    h.setGetState(async () => {
      reads += 1
      return authenticated()
    })
    const enrolled = brandString<SessionId>('owned')
    const agent = { id: enrolled, session: { header: {} } }
    expect(await h.ctx.waterfall('api-session/creating', enrolled, async () => agent as never)).toBe(agent)
    expect(reads).toBe(2)
    expect(await h.plaza.ownsSession(identity, enrolled)).toBe(true)
    expect(await h.plaza.ownsSession(identity, brandString<SessionId>('unknown'))).toBe(false)
    expect(await h.plaza.ownsSession({ orgId: org, userId: 'other' }, enrolled)).toBe(false)
  })

  it('resolves a mobile task only for its enrolled owner and active preset', async () => {
    const root = await temporary()
    const h = await mount({ directory: root })
    const identity = { orgId: org, userId: 'employee' }
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const preset = offer.preset
    if (preset === undefined) throw new Error('Missing preset')
    const sessionId = brandString<SessionId>('task-1')
    const agent = { id: sessionId, session: { header: {} } }
    await h.ctx.waterfall('api-session/creating', sessionId, async () => agent as never)

    expect(await h.plaza.mobileTask({ orgId: org, userId: 'other' }, sessionId, preset)).toBeUndefined()
    expect(await h.plaza.mobileTask(identity, brandString<SessionId>('missing'), preset)).toBeUndefined()
    expect(await h.plaza.mobileTask(identity, sessionId, 'standard')).toEqual({})
    expect(await h.plaza.mobileTask(identity, sessionId, null)).toBeUndefined()
    expect(await h.plaza.mobileTask(identity, sessionId, 'other')).toBeUndefined()
    expect(await h.plaza.mobileTask(identity, sessionId, 'uwork-expert-unknown-' + expertId)).toBeUndefined()
    const task = await h.plaza.mobileTask(identity, sessionId, preset)
    expect(task?.expert?.id).toBe(expertId)
    expect(task?.expert?.revision).toBe(localRevision())
  })

  it('delegates to an active expert through the registered tool', async () => {
    const h = await mount({ directory: await temporary() })
    const offer = await h.plaza.summon({ id: expertId, revision: localRevision(), online: false }, signal())
    const tool = h.tools.find(candidate => candidate.name === 'delegate_expert')
    if (tool === undefined) throw new Error('Missing delegation tool')
    const parent = { id: brandString<SessionId>('parent'), session: { header: {} }, ctx: {} }
    const result = await tool.execute(
      { expert: expertId, prompt: 'Inspect the release plan' },
      { agent: parent, signal: signal() } as never,
    )
    expect(result).toEqual({ name: 'child-session', expert: bundledExperts().get(expertId)?.expert.name })
    expect(h.registrations[0]).toMatchObject({ agentPreset: offer.preset, label: bundledExperts().get(expertId)?.expert.name })
  })
})
