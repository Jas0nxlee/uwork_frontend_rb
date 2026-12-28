/** Next manifests are self-contained, product specific and bounded. */
import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { distribution, distributionKeys, downloadAuthorized, downloadPublic, selectInstaller, verifyRelease } from '../src/index.ts'

const keys = generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const version = '0.3.0-rc.2.20261215.1'
const release = {
  product: distribution.product, channel: 'preview', commit: 'b'.repeat(40), version,
  packages: distribution.targets.map(({ platform, arch, suffix }) => ({
    platform, arch, filename: 'uwork-next-' + version + '-' + suffix, size: 1, sha256: 'c'.repeat(64),
  })),
}
function envelope(fields: object, damage = false): Buffer {
  const signature = sign(null, Buffer.from(JSON.stringify(fields)), keys.privateKey)
  if (damage) signature.fill(0)
  return Buffer.from(JSON.stringify({ release: fields, signature: signature.toString('base64') }))
}
function rejectingCancel(body: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode(body)) },
    cancel() { throw new Error('synthetic cancel failure') },
  })
}

describe('Next releases', () => {
  it('resolves only local targets from a complete signed set', () => {
    const verified = verifyRelease(envelope(release), publicKey)
    for (const target of distribution.targets) {
      const installer = selectInstaller(verified, target.platform, target.arch)
      expect(installer.url).toBe('https://' + distribution.host + '/uwork-next/releases/' + version + '/' + installer.filename)
      expect(installer.filename.endsWith(target.suffix)).toBe(true)
    }
    expect(() => selectInstaller(verified, 'linux', 'arm64')).toThrow('Unsupported')
    expect(() => verifyRelease(envelope(release), '')).toThrow('not configured')
    expect(() => verifyRelease(envelope(release, true), publicKey)).toThrow('Signature')
    expect(() => verifyRelease(envelope(release), 'bad')).toThrow('Invalid')
    expect(() => verifyRelease(Buffer.alloc(distribution.manifestLimit + 1), publicKey)).toThrow('Oversized')
  })
  it('uses the build-pinned public keys when the bundler defines them and fails closed without them', async () => {
    expect(distributionKeys).toEqual({ releases: '', experts: '' })
    vi.stubGlobal('__UWORK_NEXT_UPDATE_KEY__', 'pinned-update-key')
    vi.stubGlobal('__UWORK_NEXT_EXPERT_KEY__', 'pinned-expert-key')
    try {
      vi.resetModules()
      const built = await import('../src/index.ts')
      expect(built.distributionKeys).toEqual({ releases: 'pinned-update-key', experts: 'pinned-expert-key' })
    } finally {
      vi.unstubAllGlobals()
      vi.resetModules()
    }
  })
  it.each([
    { product: 'io.github.jas0nxlee.uwork.enterprise', version: '2099.12.31' },
    { product: 'io.github.jas0nxlee.uwork.enterprise' },
    { version: '2026.12.15' }, { version: '0.3.0-rc.2.20261215.01' },
    { channel: 'stable' }, { commit: 'x' }, { url: 'https://other.invalid' },
    { packages: release.packages.slice(1) }, { packages: release.packages.map(() => release.packages[0]) },
    ...[{ filename: '../other' }, { arch: 'ia32' }, { size: 0 }, { size: 2 ** 31 }, { sha256: 'a' }].map(fields => ({
      packages: release.packages.map((item, index) => index === 0 ? { ...item, ...fields } : item),
    })),
  ])('refuses an invalid signed release %#', (changes) => {
    expect(() => verifyRelease(envelope({ ...release, ...changes }), publicKey)).toThrow()
  })
  it('enforces response status and size even without Content-Length and cancels failed sinks', async () => {
    const signal = new AbortController().signal
    const read = (response: Response) => downloadPublic(async () => response, 'https://test.invalid', 3, signal)
    await expect(read(new Response(null, { status: 302 }))).rejects.toThrow('unavailable')
    await expect(read(new Response('1234'))).rejects.toThrow('size limit')
    await expect(read(new Response('12', { headers: { 'Content-Length': '4' } }))).rejects.toThrow('oversized')
    await expect(downloadPublic(async () => new Response('12'), '', 3, signal, () => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full')
    await expect(read(new Response('123'))).resolves.toMatchObject({ size: 3, bytes: Buffer.from('123') })
  })
  it('retains the transfer failure when cancelling the response body also rejects', async () => {
    const signal = new AbortController().signal
    await expect(downloadPublic(async () => new Response(rejectingCancel('12')), 'https://test.invalid', 3, signal,
      () => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full')
  })
})

describe('Authorized enterprise catalog downloads', () => {
  const signal = new AbortController().signal
  const read = (response: Response, limit = 3) => downloadAuthorized(async () => response, 'https://enterprise.invalid/api/client/experts/latest.json', 'private-token', limit, signal)
  const error = (status: number, body?: string) => new Response(body ?? null, body === undefined ? { status } : { status, headers: { 'content-type': 'application/json' } })

  it('sends only the bearer token with no cookies, redirects or cache and returns bounded bytes', async () => {
    const seen: { url: string; init?: RequestInit }[] = []
    const result = await downloadAuthorized(async (url, init) => {
      let resolved: string
      if (typeof url === 'string') resolved = url
      else if (url instanceof URL) resolved = url.href
      else resolved = url.url
      seen.push({ url: resolved, ...(init === undefined ? {} : { init }) })
      return new Response('123', { headers: { 'content-length': '3' } })
    }, 'https://enterprise.invalid/a', 'private-token', 3, signal)
    expect(result).toEqual({ ok: true, bytes: Buffer.from('123') })
    expect(seen[0]!.url).toBe('https://enterprise.invalid/a')
    const headers = new Headers(seen[0]!.init!.headers)
    expect([...headers.keys()].sort()).toEqual(['accept', 'authorization'])
    expect(headers.get('authorization')).toBe('Bearer private-token')
    expect(seen[0]!.init).toMatchObject({ credentials: 'omit', redirect: 'error', cache: 'no-store', signal })
  })

  it('returns refusal statuses for non-200 responses without reading bodies', async () => {
    await expect(read(error(401), 16)).resolves.toEqual({ ok: false, status: 401 })
    await expect(read(error(404), 16)).resolves.toEqual({ ok: false, status: 404 })
    await expect(read(error(429), 16)).resolves.toEqual({ ok: false, status: 429 })
    await expect(read(error(503), 16)).resolves.toEqual({ ok: false, status: 503 })
  })

  it('extracts only the error code of a bounded 403 envelope and ignores the message', async () => {
    const result = await read(error(403, JSON.stringify({ error: { code: 'IP_DENIED', message: 'secret prose' }, requestId: 'r' })), 16)
    expect(result).toEqual({ ok: false, status: 403, code: 'IP_DENIED' })
    await expect(read(error(403, JSON.stringify({ error: { code: 'NO_SEAT' } })), 16)).resolves.toEqual({ ok: false, status: 403, code: 'NO_SEAT' })
    await expect(read(error(403, 'not json'), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(error(403, JSON.stringify({ error: { code: 7 } })), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(error(403), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(new Response(JSON.stringify({ error: { code: 'x'.repeat(9000) } }), { status: 403 }), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(new Response(JSON.stringify({ error: { code: 'IP_DENIED' } }), { status: 403, headers: { 'content-length': '9000' } }), 16)).resolves.toEqual({ ok: false, status: 403 })
  })

  it('ignores cleanup cancellation failures and refusal envelopes without an object code', async () => {
    await expect(read(new Response(rejectingCancel('refusal'), { status: 401 }), 16)).resolves.toEqual({ ok: false, status: 401 })
    await expect(read(new Response(rejectingCancel('x'.repeat(9000)), { status: 403, headers: { 'content-length': '9000' } }), 16))
      .resolves.toEqual({ ok: false, status: 403 })
    await expect(read(new Response(rejectingCancel('x'.repeat(9000)), { status: 403 }), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(error(403, 'null'), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(error(403, JSON.stringify({ error: 'IP_DENIED' })), 16)).resolves.toEqual({ ok: false, status: 403 })
    await expect(read(new Response(rejectingCancel('1234'), { headers: { 'content-length': '4' } }), 3)).rejects.toThrow('oversized')
    await expect(read(new Response(rejectingCancel('1234')), 3)).rejects.toThrow('Download exceeded size limit')
  })

  it('bounds a 200 body by Content-Length and by decoded size, and rejects an empty body', async () => {
    await expect(read(new Response('1234'), 3)).rejects.toThrow('Download exceeded size limit')
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
    const oversized = new Response(body, { headers: { 'content-length': '4' } })
    await expect(read(oversized, 3)).rejects.toThrow('oversized')
    expect(cancelled).toBe(true)
    expect(body.locked).toBe(false)
    await expect(read(new Response(null, { status: 200 }), 3)).rejects.toThrow('oversized')
  })

  it('honours an aborted signal before and during the request', async () => {
    const aborted = AbortSignal.abort(new Error('stopped'))
    const fetcher = async () => { throw new Error('must not send') }
    await expect(downloadAuthorized(fetcher, 'https://enterprise.invalid/a', 't', 3, aborted)).rejects.toThrow('stopped')
  })
})
