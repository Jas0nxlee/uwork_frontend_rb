/** Next manifests are self-contained, product specific and bounded. */
import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { distribution, downloadPublic, selectInstaller, verifyRelease } from '../src/index.ts'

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
})
