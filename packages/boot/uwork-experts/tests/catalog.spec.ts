/** Public catalog verification, signed and trusted receipts, canonical pack checks and OSS downloads. */
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { distribution, distributionKeys } from '@deepseek-ai/dsh-uwork-distribution'
import {
  bundledExperts, displayCard, maxIndex, parseTrustedCatalog, publicPack, PublicExperts, readReceipt,
  readTrustedReceipt, receiptSchema, verifyCatalog, type ExpertPack, type Receipt,
} from '../src/catalog.ts'
import type { ExpertId } from '../src/types.ts'

/** Response body from exact bytes; Uint8Array copies Buffer storage into an owned ArrayBuffer. */
const respond = (bytes: Uint8Array): Response => new Response(new Uint8Array(bytes))

const duplicate = vi.hoisted(() => ({ experts: undefined as string | undefined }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (duplicate.experts !== undefined && args[0] instanceof URL && args[0].pathname.endsWith('/assets/experts.json')) {
        return duplicate.experts
      }
      return actual.readFileSync(...args)
    },
  }
})

const id = brandString<ExpertId>('software-test-planner')
const origin = 'https://pivot.example.com:23090'
const owner = 'a'.repeat(64)

function localPack(): ExpertPack {
  const pack = bundledExperts().get(id)
  if (!pack) throw new Error('missing bundled expert')
  return pack
}

function signedCatalog(entries: readonly unknown[], privateKey: KeyObject = generateKeyPairSync('ed25519').privateKey) {
  const release = { product: distribution.product, channel: 'experts', revision: 3, entries }
  const envelope = { release, signature: sign(null, Buffer.from(JSON.stringify(release)), privateKey).toString('base64') }
  return { release, bytes: Buffer.from(JSON.stringify(envelope) + '\n') }
}

function publicKeyOf(key: { readonly publicKey: KeyObject }): string {
  return key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
}

function trustedCatalog(entries: readonly unknown[]): Buffer {
  const release = { product: distribution.product, channel: 'experts', revision: 3, entries }
  return Buffer.from(JSON.stringify({ release }) + '\n')
}

const reasonOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; return 'resolved' } catch (error) { return (error as { reason?: string }).reason ?? String(error) }
}

describe('bundled experts', () => {
  it('refuses a bundle list that names the same role twice', () => {
    const roles = [...bundledExperts().values()].map(pack => pack.expert)
    duplicate.experts = JSON.stringify([...roles.slice(0, 5), structuredClone(roles[0])])
    try {
      expect(() => bundledExperts()).toThrow(expect.objectContaining({ reason: 'integrity' }))
    } finally { duplicate.experts = undefined }
    expect(bundledExperts().size).toBe(6)
  })

  it('indexes the six bundled roles with their advertised revision and skills', () => {
    const all = bundledExperts()
    expect([...all.keys()]).toEqual([
      'desktop-troubleshooting-guide', 'app-builder', 'workflow-automation-builder',
      'miniapp-advisor', 'api-backend-builder', 'software-test-planner',
    ])
    for (const [key, pack] of all) {
      expect(pack.expert.id).toBe(key)
      expect(pack.skills.map(skill => skill.id)).toEqual(pack.expert.skillIds)
      expect(pack.notices.join('\n')).toContain('MIT License')
    }
    expect(displayCard(localPack())).not.toHaveProperty('systemPrompt')
  })
})

describe('catalog verification', () => {
  it('requires a publisher key and rejects an oversized catalog before signature verification', () => {
    expect(() => verifyCatalog(Buffer.from('{}'))).toThrow(expect.objectContaining({ reason: 'unconfigured' }))
    expect(() => verifyCatalog(Buffer.alloc(maxIndex + 1), 'key')).toThrow(expect.objectContaining({ reason: 'integrity' }))
  })

  it('rejects a catalog whose signature does not verify', () => {
    const { entry } = publicPack(localPack())
    const key = generateKeyPairSync('ed25519')
    const signed = signedCatalog([entry], key.privateKey)
    expect(() => verifyCatalog(signed.bytes, publicKeyOf(generateKeyPairSync('ed25519'))))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(verifyCatalog(signed.bytes, publicKeyOf(key)).entries.map(item => item.card.id)).toEqual([id])
  })

  it('rejects a trusted catalog that is oversized, malformed or exceeds the entry bound', () => {
    expect(() => parseTrustedCatalog(Buffer.alloc(maxIndex + 1))).toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => parseTrustedCatalog(Buffer.from('{not json'))).toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => parseTrustedCatalog(Buffer.from('{"release":{"product":"wrong"}}'))).toThrow(expect.objectContaining({ reason: 'integrity' }))
    const pack = publicPack(localPack())
    const entries = Array.from({ length: 101 }, (_, index) => ({
      ...pack.entry, card: { ...pack.entry.card, id: 'expert-' + String(index) },
    }))
    expect(() => parseTrustedCatalog(trustedCatalog(entries))).toThrow(expect.objectContaining({ reason: 'integrity' }))
    const oversized = [...Array.from({ length: 100 }, (_, index) => ({
      ...pack.entry, card: { ...pack.entry.card, id: 'expert-' + String(index) },
    })), { ...pack.entry, card: { ...pack.entry.card, id: 'expert-oversized' }, size: 2 * 1024 * 1024 + 1 }]
    expect(() => parseTrustedCatalog(trustedCatalog(oversized))).toThrow(expect.objectContaining({ reason: 'integrity' }))
  })

  it('rejects duplicate expert identifiers in one catalog', () => {
    const pack = publicPack(localPack())
    expect(() => parseTrustedCatalog(trustedCatalog([pack.entry, pack.entry])))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
  })

  it('rejects owned receipts that are malformed, wrong-owner or carry another digest', () => {
    const pack = publicPack(localPack())
    const manifest = trustedCatalog([pack.entry])
    const body = pack.bytes.toString('base64')
    const receipt: Receipt = { source: 'enterprise', origin, owner, manifest: manifest.toString('base64'), body }
    expect(readTrustedReceipt(id, receipt, origin, owner).expert.id).toBe(id)
    expect(() => readTrustedReceipt(id, { ...receipt, manifest: Buffer.from('{').toString('base64') }, origin, owner))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => readTrustedReceipt(id, { ...receipt, body: Buffer.from('{}').toString('base64') }, origin, owner))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => readTrustedReceipt(id, receipt, 'https://other.example.com', owner))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => readTrustedReceipt(id, receipt, origin, 'b'.repeat(64)))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    const unsigned: Receipt = { manifest: manifest.toString('base64'), body }
    expect(() => readTrustedReceipt(id, unsigned, origin, owner)).toThrow(expect.objectContaining({ reason: 'integrity' }))
  })

  it('rejects a receipt whose pack differs from its advertised canonical entry', () => {
    const pack = localPack()
    const published = publicPack(pack)
    const altered = {
      ...published.entry,
      card: { ...published.entry.card, name: 'Another role name' },
    }
    const manifest = trustedCatalog([altered])
    const receipt: Receipt = { source: 'enterprise', origin, owner, manifest: manifest.toString('base64'), body: published.bytes.toString('base64') }
    expect(() => readTrustedReceipt(id, receipt, origin, owner)).toThrow(expect.objectContaining({ reason: 'integrity' }))
  })

  it('rejects signed receipts without a key or with malformed bytes, and keeps enterprise receipts off OSS', () => {
    const pack = publicPack(localPack())
    const key = generateKeyPairSync('ed25519')
    const signed = signedCatalog([pack.entry], key.privateKey)
    const receipt: Receipt = { manifest: signed.bytes.toString('base64'), body: pack.bytes.toString('base64') }
    const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    expect(readReceipt(id, receipt, publicKey).expert.id).toBe(id)
    expect(() => readReceipt(id, receipt)).toThrow(expect.objectContaining({ reason: 'unconfigured' }))
    expect(() => readReceipt(id, { ...receipt, manifest: Buffer.from('{').toString('base64') }, publicKey))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => readReceipt(id, { manifest: Buffer.alloc(maxIndex * 2 + 1).toString('base64'), body: receipt.body }, publicKey))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(() => readReceipt(id, { ...receipt, source: 'enterprise', origin, owner }, publicKey))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
    expect(receiptSchema.parse(receipt)).toEqual(receipt)
    expect(receiptSchema.parse({ ...receipt, source: 'enterprise', origin, owner }))
      .toEqual({ ...receipt, source: 'enterprise', origin, owner })
    expect(receiptSchema.safeParse({ manifest: receipt.manifest, body: receipt.body, source: 'enterprise', origin, owner: 'short' }).success)
      .toBe(false)
    expect(() => readReceipt(id, { ...receipt, body: pack.bytes.toString('base64').slice(0, 8) }, publicKey))
      .toThrow(expect.objectContaining({ reason: 'integrity' }))
  })
})

describe('public experts source', () => {
  it('reports unconfigured when constructed without a publisher key', async () => {
    const source = new PublicExperts(fetch, '')
    expect(await reasonOf(source.list(new AbortController().signal))).toBe('unconfigured')
    expect(await reasonOf(source.acquire(id, 1, new AbortController().signal))).toBe('unconfigured')
  })

  it('lists signed public offers and maps a failed download to unavailable', async () => {
    const pack = publicPack(localPack())
    const key = generateKeyPairSync('ed25519')
    const signed = signedCatalog([pack.entry], key.privateKey)
    const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const seen: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      seen.push(url)
      return respond(signed.bytes)
    }
    const source = new PublicExperts(fetcher, publicKey)
    const signal = new AbortController().signal
    expect((await source.list(signal)).map(card => card.id)).toEqual([id])
    expect(seen[0]).toBe('https://' + distribution.host + '/' + distribution.experts + 'latest.json')
    const failing = new PublicExperts(async () => { throw new TypeError('offline') }, publicKey)
    expect(await reasonOf(failing.list(signal))).toBe('unavailable')
    const refused = new PublicExperts(async () => new Response(null, { status: 404 }), publicKey)
    expect(await reasonOf(refused.list(signal))).toBe('unavailable')
  })

  it('acquires the confirmed revision into an unmarked receipt and restores it offline', async () => {
    const pack = publicPack(localPack())
    const key = generateKeyPairSync('ed25519')
    const signed = signedCatalog([pack.entry], key.privateKey)
    const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const seen: string[] = []
    const fetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      seen.push(url)
      return respond(url.endsWith('/latest.json') ? signed.bytes : pack.bytes)
    }
    const source = new PublicExperts(fetcher, publicKey)
    const signal = new AbortController().signal
    const acquired = await source.acquire(id, pack.entry.card.revision, signal)
    expect(acquired.pack).toEqual(localPack())
    expect(acquired.receipt).toEqual({
      manifest: signed.bytes.toString('base64'), body: pack.bytes.toString('base64'),
    })
    expect(seen).toEqual([
      'https://' + distribution.host + '/' + distribution.experts + 'latest.json',
      'https://' + distribution.host + '/' + distribution.experts + id + '/' + String(pack.entry.card.revision) + '/pack.json',
    ])
    expect(source.restore(id, acquired.receipt)).toEqual(localPack())
    expect(await reasonOf(source.acquire(id, pack.entry.card.revision + 1, signal))).toBe('changed')
    expect(await reasonOf(source.acquire(brandString<ExpertId>('absent'), 1, signal))).toBe('changed')
  })

  it('rejects a public pack whose bytes do not match the signed entry digest', async () => {
    const pack = publicPack(localPack())
    const key = generateKeyPairSync('ed25519')
    const signed = signedCatalog([pack.entry], key.privateKey)
    const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const fetcher: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return respond(url.endsWith('/latest.json') ? signed.bytes : Buffer.from('{}'))
    }
    const source = new PublicExperts(fetcher, publicKey)
    expect(await reasonOf(source.acquire(id, pack.entry.card.revision, new AbortController().signal))).toBe('integrity')
    expect(distributionKeys.experts).toBe('')
  })
})
