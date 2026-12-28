/** The enterprise catalog trusts its authenticated employee connection, checks pack digests and never leaks refusals. */
import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { distribution, distributionKeys } from '@deepseek-ai/dsh-uwork-distribution'
import type { IdentitySession } from '@deepseek-ai/dsh-uwork-enterprise/types'
import { bundledExperts, ExpertFailure, publicPack, readReceipt, readTrustedReceipt, verifyCatalog, type ExpertPack, type Receipt } from '../src/catalog.ts'
import { EnterpriseExperts, type ExpertIdentity } from '../src/enterprise.ts'
import { employeeScope, ExpertStore } from '../src/ownership.ts'
import ExpertPlaza, { type OnlineSource } from '../src/index.ts'
import type { ExpertId } from '../src/types.ts'

const id = brandString<ExpertId>('software-test-planner')
const origin = 'https://pivot.example.com:23090'

interface Catalog {
  latest: Buffer
  packs: Map<string, Buffer>
}
let catalog: Catalog

/**
 * Build a catalog envelope. `signed` picks the classic signed envelope the backend emits while a
 * publishing key exists; unsigned is the plain release the backend emits without one.
 */
function build(entries: number, signed = false): Catalog {
  const local = bundledExperts().get(id)
  if (!local) throw new Error('missing bundled expert')
  const packs = Array.from({ length: entries }, (_, index) => {
    const pack: ExpertPack = structuredClone(local)
    pack.expert.revision = index + 1
    if (index > 0) pack.expert.id = brandString<ExpertId>('expert-' + String(index))
    return publicPack(pack)
  })
  const release = { product: distribution.product, channel: 'experts', revision: 3, entries: packs.map(pack => pack.entry) }
  const latest = signed
    ? Buffer.from(JSON.stringify({ release, signature: sign(null, Buffer.from(JSON.stringify(release)), generateKeyPairSync('ed25519').privateKey).toString('base64') }) + '\n')
    : Buffer.from(JSON.stringify(release) + '\n')
  const files = new Map<string, Buffer>()
  for (const { bytes, entry: { card } } of packs) files.set(card.id + '/' + String(card.revision) + '/pack.json', bytes)
  return { latest, packs: files }
}

beforeEach(() => { catalog = build(2) })

const session = (overrides: Partial<IdentitySession> = {}, controller = new AbortController()): IdentitySession => ({
  orgId: 'synthetic-org' as IdentitySession['orgId'], userId: 'employee', generation: 'g' as IdentitySession['generation'],
  token: 'private-token', signal: controller.signal, ...overrides,
})

const owner = employeeScope(session())

async function restoredOffer(directory: string, online: OnlineSource) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const { orgId, userId, generation } = session()
  ctx.provide('uworkIdentity', {
    issuerOrigin: () => online.baseUrl,
    getState: async () => ({ status: 'authenticated', orgId, userId, generation }),
  } as never)
  ctx.provide('agentPresets', { registerVariant: async () => async () => {}, resolve: async () => ({}) } as never)
  ctx.provide('tools', { register: () => () => {} } as never)
  const plaza = new ExpertPlaza(ctx, { directory, template: 'standard', timeoutMs: 30_000, online })
  const result = await plaza.list(false, new AbortController().signal)
  return result.experts.find(card => card.id === id)
}

function source(respond: (url: string, init?: RequestInit) => Promise<Response>, identity?: Pick<ExpertIdentity, 'withSession'>) {
  const seen: { url: string; init?: RequestInit }[] = []
  const fetcher: typeof fetch = async (input, init) => {
    let url: string
    if (typeof input === 'string') url = input
    else if (input instanceof URL) url = input.href
    else url = input.url
    seen.push({ url, ...(init === undefined ? {} : { init }) })
    return respond(url, init)
  }
  const withSession = identity === undefined
    ? async <T>(run: (session: IdentitySession) => Promise<T>): Promise<T> => run(session())
    : async <T>(run: (session: IdentitySession) => Promise<T>, signal?: AbortSignal): Promise<T> => identity.withSession(run, signal)
  return { experts: new EnterpriseExperts({ withSession, issuerOrigin: () => origin }, origin, fetcher), seen }
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
const failure = (status: number, code?: string) => json({ error: { code, message: 'prose' }, requestId: 'r' }, status)
const reasonOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; return 'resolved' } catch (error) { return (error as { reason?: string }).reason ?? String(error) }
}

describe('enterprise catalog', () => {
  it('lists offers over the authenticated connection without a publisher key and also accepts an empty catalog', async () => {
    const { experts, seen } = source(async () => new Response(catalog.latest.toString('utf8')))
    const cards = await experts.list(new AbortController().signal)
    expect(cards.map(card => card.id)).toEqual([id, 'expert-1'])
    expect(seen[0]!.url).toBe(origin + '/api/client/experts/latest.json')
    const init = seen[0]!.init!
    const headers = new Headers(init.headers)
    expect(headers.get('authorization')).toBe('Bearer private-token')
    expect(headers.get('cookie')).toBeNull()
    expect([...headers.keys()].sort()).toEqual(['accept', 'authorization'])
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store' })

    catalog = build(0)
    const empty = await source(async () => new Response(catalog.latest.toString('utf8'))).experts.list(new AbortController().signal)
    expect(empty).toEqual([])
  })

  it('accepts the classic signed envelope as well as an unsigned release and never consults the build key', async () => {
    expect(distributionKeys.experts).toBe('')
    const signed = build(1, true)
    const cards = await source(async () => new Response(signed.latest.toString('utf8'))).experts.list(new AbortController().signal)
    expect(cards.map(card => card.id)).toEqual([id])
    // A wrong signature member is not verified either: the authenticated connection is the trust anchor.
    const envelope = JSON.parse(signed.latest.toString('utf8')) as { release: unknown; signature: string }
    const wrong = Buffer.from(JSON.stringify({ ...envelope, signature: Buffer.alloc(64).toString('base64') }) + '\n')
    const still = await source(async () => new Response(wrong.toString('utf8'))).experts.list(new AbortController().signal)
    expect(still.map(card => card.id)).toEqual([id])
  })

  it.each([
    [401, undefined, 'signin'], [402, undefined, 'entitled'],
    [403, 'IP_DENIED', 'forbidden'], [403, 'NO_SEAT', 'entitled'], [403, 'MEMBER_DISABLED', 'entitled'],
    [403, 'MEMBER_UNMAPPED', 'entitled'], [403, 'TENANT_REQUIRED', 'entitled'],
    [403, 'SOMETHING_ELSE', 'forbidden'], [403, undefined, 'forbidden'],
    [404, 'EXPERT_NOT_FOUND', 'changed'], [409, 'EXPERT_VERSION_CHANGED', 'changed'],
    [429, undefined, 'unavailable'], [500, undefined, 'unavailable'], [503, undefined, 'unavailable'],
  ] as const)('maps HTTP %i %s to %s without trusting the message', async (status, code, expected) => {
    const { experts } = source(async () => failure(status, code))
    expect(await reasonOf(experts.list(new AbortController().signal))).toBe(expected)
  })

  it('maps an unreadable or oversized 403 refusal to forbidden rather than promising entitlement', async () => {
    const { experts } = source(async () => new Response('not-json', { status: 403 }))
    expect(await reasonOf(experts.list(new AbortController().signal))).toBe('forbidden')
  })

  it('maps missing sign-in and expired identity errors to signin, and other identity errors to unavailable', async () => {
    const unauthorized = { withSession: async () => { throw Object.assign(new Error('Sign in'), { isDSHRemoteError: true, code: 'uwork-enterprise/failed', details: { reason: 'UNAUTHORIZED' } }) } }
    const expired = { withSession: async () => { throw Object.assign(new Error('Expired'), { isDSHRemoteError: true, code: 'uwork-enterprise/failed', details: { reason: 'EXPIRED' } }) } }
    const network = { withSession: async () => { throw Object.assign(new Error('Network'), { isDSHRemoteError: true, code: 'uwork-enterprise/failed', details: { reason: 'NETWORK' } }) } }
    expect(await reasonOf(source(async () => json({}), unauthorized).experts.list(new AbortController().signal))).toBe('signin')
    expect(await reasonOf(source(async () => json({}), expired).experts.list(new AbortController().signal))).toBe('signin')
    expect(await reasonOf(source(async () => json({}), network).experts.list(new AbortController().signal))).toBe('unavailable')
  })

  it('maps a transport failure to unavailable and honours caller cancellation', async () => {
    const { experts } = source(async () => { throw new TypeError('socket closed') })
    expect(await reasonOf(experts.list(new AbortController().signal))).toBe('unavailable')
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    const { experts: cancelled, seen } = source(async () => json({}), { withSession: async run => run(session({}, controller)) })
    await expect(cancelled.list(controller.signal)).rejects.toThrow('cancelled')
    expect(seen).toHaveLength(0)
  })

  it('acquires the confirmed revision, rechecks the receipt offline without a key and refuses a stale revision without fetching a pack', async () => {
    const { experts, seen } = source(async url => new Response((url.endsWith('latest.json') ? catalog.latest : catalog.packs.get('software-test-planner/1/pack.json')!).toString('utf8')))
    const signal = new AbortController().signal
    const { pack, receipt } = await experts.acquire(id, 1, signal)
    expect(pack.expert.id).toBe(id)
    expect(seen.map(item => item.url)).toEqual([origin + '/api/client/experts/latest.json', origin + '/api/client/experts/software-test-planner/1/pack.json'])
    expect(seen[1]!.url).toBe(origin + '/api/client/experts/' + id + '/1/pack.json')
    expect(new Headers(seen[1]!.init!.headers).get('authorization')).toBe('Bearer private-token')
    expect(receipt).toMatchObject({ source: 'enterprise', origin, owner })
    expect(experts.restore(id, receipt, owner)).toEqual(pack)

    const stale = source(async () => new Response(catalog.latest.toString('utf8')))
    expect(await reasonOf(stale.experts.acquire(id, 9, signal))).toBe('changed')
    expect(stale.seen).toHaveLength(1)
    expect(await reasonOf(stale.experts.acquire(brandString<ExpertId>('absent'), 1, signal))).toBe('changed')
    expect(stale.seen).toHaveLength(2)
  })

  it('keeps digest, size, schema and canonical checks on acquisition and restore without a publisher key', async () => {
    const tampered = source(async url => new Response(
      (url.endsWith('latest.json') ? catalog.latest
        : catalog.packs.get('software-test-planner/1/pack.json')!).toString('utf8').replace('"expert"', '"Expert"'),
    ))
    expect(await reasonOf(tampered.experts.acquire(id, 1, new AbortController().signal))).toBe('integrity')
    let touched = 0
    const fetcher: typeof fetch = async () => { touched++; return new Response(null, { status: 500 }) }
    const offline = new EnterpriseExperts({ issuerOrigin: () => origin, withSession: async () => { throw new Error('no session needed') } }, origin, fetcher)
    const receipt: Receipt = { source: 'enterprise', origin, owner, manifest: catalog.latest.toString('base64'), body: catalog.packs.get('software-test-planner/1/pack.json')!.toString('base64') }
    expect(offline.restore(id, receipt, owner).expert.id).toBe(id)
    const declined = { ...receipt, body: Buffer.from('{}').toString('base64') }
    expect(() => offline.restore(id, declined, owner)).toThrow('UWork expert operation failed')
    expect(await reasonOf(Promise.resolve().then(() => offline.restore(id, declined, owner)))).toBe('integrity')
    expect(touched).toBe(0)
  })

  it('requires the pinned signature only on the anonymous OSS channel', async () => {
    expect(await reasonOf(Promise.resolve().then(() => verifyCatalog(catalog.latest)))).toBe('unconfigured')
    const key = generateKeyPairSync('ed25519')
    const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const local = bundledExperts().get(id)!
    const { bytes, entry } = publicPack(local)
    const release = { product: distribution.product, channel: 'experts', revision: 3, entries: [entry] }
    const signed = Buffer.from(JSON.stringify({ release, signature: sign(null, Buffer.from(JSON.stringify(release)), key.privateKey).toString('base64') }) + '\n')
    expect(verifyCatalog(signed, publicKey).entries.map(item => item.card.id)).toEqual([id])
    expect(() => verifyCatalog(catalog.latest, publicKey)).toThrow()
    const receipt: Receipt = { manifest: signed.toString('base64'), body: bytes.toString('base64') }
    expect(readReceipt(id, receipt, publicKey).expert.id).toBe(id)
    expect(() => readTrustedReceipt(id, receipt, origin, owner)).toThrow(expect.objectContaining({ reason: 'integrity' }))
    const trusted: Receipt = { ...receipt, source: 'enterprise', origin, owner }
    expect(readTrustedReceipt(id, trusted, origin, owner).expert.id).toBe(id)
    expect(await reasonOf(Promise.resolve().then(() => readReceipt(id, trusted, publicKey)))).toBe('integrity')
  })

  it('keeps enterprise installations bound to the authenticated issuer and employee', async () => {
    const { experts } = source(async url => new Response((url.endsWith('latest.json') ? catalog.latest : catalog.packs.get('software-test-planner/1/pack.json')!).toString('utf8')))
    const signal = new AbortController().signal
    const { receipt, pack } = await experts.acquire(id, 1, signal)
    const store = new ExpertStore(undefined)
    await store.save(owner, id, undefined, { revision: 1, receipt }, signal)
    const saved = (await store.read(owner)).items[id]!.receipt!
    expect(experts.restore(id, saved, owner)).toEqual(pack)
    for (const other of [employeeScope({ ...session(), userId: 'other' }), employeeScope({ ...session(), orgId: 'other-org' }), 'personal']) {
      expect((await store.read(other)).items).toEqual({})
      expect(() => experts.restore(id, saved, other)).toThrow(expect.objectContaining({ reason: 'integrity' }))
    }
    expect(() => readTrustedReceipt(id, saved, 'https://other.example.com', owner)).toThrow(expect.objectContaining({ reason: 'integrity' }))
  })

  it('restores only the original enterprise installation after restart and keeps unmarked receipts on OSS', async () => {
    const root = await mkdtemp(join(tmpdir(), 'expert-catalog-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const store = new ExpertStore(root)
    const signal = new AbortController().signal
    const enterprise = { source: 'enterprise', baseUrl: origin } as const
    const manifest = catalog.latest.toString('base64')
    const body = catalog.packs.get('software-test-planner/1/pack.json')!.toString('base64')
    const receipt: Receipt = { source: 'enterprise', origin, owner, manifest, body }
    await store.save(owner, id, undefined, { revision: 1, receipt }, signal)
    expect((await restoredOffer(root, { source: 'oss' }))?.installedRevision).toBeUndefined()
    expect((await restoredOffer(root, { ...enterprise, baseUrl: 'https://other.example.com' }))?.installedRevision).toBeUndefined()
    expect((await restoredOffer(root, enterprise))?.installedRevision).toBe(1)
    await store.save(owner, id, 1, { revision: 1, receipt: { manifest, body } }, signal)
    await expect(restoredOffer(root, enterprise)).rejects.toMatchObject({ details: { reason: 'unconfigured' } })
  })

  it('rejects origins other than the sign-in issuer before requesting any session', () => {
    const identity = { issuerOrigin: () => origin, withSession: async () => { throw new Error('unexpected session') } }
    for (const bad of ['', 'not a url', 'http://pivot.example.com', 'https://user:pw@pivot.example.com', 'https://pivot.example.com:23090/api', 'https://pivot.example.com/?a=1', 'https://pivot.example.com/#x', 'https://other.example.com:23090', 'https://pivot.example.com']) {
      expect(() => new EnterpriseExperts(identity, bad)).toThrow(expect.objectContaining({ code: 'UWORK_EXPERTS_CONFIG' }))
    }
    expect(new EnterpriseExperts(identity, origin + '/')).toBeInstanceOf(EnterpriseExperts)
  })

  it('maps plain, foreign-code and re-thrown download failures without trusting their text', async () => {
    const plain = { withSession: async () => { throw new Error('plain failure') } }
    expect(await reasonOf(source(async () => json({}), plain).experts.list(new AbortController().signal))).toBe('unavailable')
    const foreign = { withSession: async () => { throw Object.assign(new Error('Foreign'), { isDSHRemoteError: true, code: 'other/failed', details: {} }) } }
    expect(await reasonOf(source(async () => json({}), foreign).experts.list(new AbortController().signal))).toBe('unavailable')
    const failureThrown = source(async () => { throw new ExpertFailure('unavailable') })
    expect(await reasonOf(failureThrown.experts.list(new AbortController().signal))).toBe('unavailable')
    expect(await reasonOf(failureThrown.experts.acquire(id, 1, new AbortController().signal))).toBe('unavailable')
  })

  it('never leaks the token or refusal prose in a failure', async () => {
    const { experts } = source(async () => failure(403, 'IP_DENIED'))
    try { await experts.list(new AbortController().signal); expect.unreachable() } catch (error) {
      expect(String(error)).not.toContain('private-token')
      expect(String(error)).not.toContain('prose')
      expect((error as { reason?: string }).reason).toBe('forbidden')
      expect(error).toBeInstanceOf(Error)
      expect((error as { code?: string }).code).toBe('UWORK_EXPERT_FAILURE')
    }
  })
})

describe('online source configuration', () => {
  it('keeps oss as the default and accepts an enterprise origin, refusing unknown channels', () => {
    expect(ExpertPlaza.Config({})).toMatchObject({ template: 'standard', online: { source: 'oss' } })
    expect(ExpertPlaza.Config({ online: { source: 'enterprise', baseUrl: origin } }).online).toEqual({ source: 'enterprise', baseUrl: origin })
    expect(() => ExpertPlaza.Config({ online: { source: 'elsewhere' } } as never)).toThrow()
  })
})
