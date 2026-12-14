/** Signed OSS transfers, consent, handoff and recoverable Mac replacement. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { distribution } from '@deepseek-ai/dsh-uwork-distribution'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { NextUpdates } from '../src/updates/uwork.ts'
import { swapNextBundle } from '../src/updates/uwork-mac.ts'
import { DesktopUpdateCoordinator } from '../src/update-coordinator.ts'

vi.mock('electron', () => ({ app: { isPackaged: true } }))
vi.mock('electron-updater', () => ({ default: { autoUpdater: {} } }))

const version = '0.3.0-rc.2.20261215.11'
const bytes = Buffer.from('synthetic installer')
async function fixture(platform: string, installed = '0.3.0-rc.2.20261215.9') {
  const directory = await mkdtemp(join(tmpdir(), 'next-update-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const keys = generateKeyPairSync('ed25519')
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const release = {
    product: distribution.product, channel: 'preview', version, commit: '1'.repeat(40),
    packages: distribution.targets.map(({ platform, arch, suffix }) => ({
      platform, arch, filename: 'uwork-next-' + version + '-' + suffix,
      size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    })),
  }
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' })
    const address = url instanceof Request ? url.url : String(url)
    if (!address.endsWith('latest.json')) return new Response(bytes)
    const signature = sign(null, Buffer.from(JSON.stringify(release)), keys.privateKey).toString('base64')
    return Response.json({ release, signature })
  })
  const reveal = vi.fn(async () => {})
  const replace = vi.fn(async (_file: string, _version: string, confirm: () => Promise<boolean>) => confirm())
  const confirm = vi.fn(async () => true)
  const source = new NextUpdates({ fetcher, reveal, replace, publicKey, platform, directory, arch: platform === 'darwin' ? 'arm64' : 'x64' })
  const holder = new DesktopUpdateCoordinator(state => state, confirm, undefined, () => true, () => installed,
    undefined, 'stable', undefined, undefined, source)
  onTestFinished(() => { holder.dispose() })
  return { directory, fetcher, source, holder, reveal, replace, confirm, release }
}

describe('Next updates', () => {
  it.each(['win32', 'linux', 'darwin'])('waits for consent and checks local bytes twice on %s', async (platform) => {
    const { directory, holder, fetcher, source, reveal, replace, confirm } = await fixture(platform)
    await expect(holder.check()).resolves.toEqual({ phase: 'available', version })
    expect(fetcher).toHaveBeenCalledTimes(1)
    await expect(holder.switchChannel('develop', async () => {})).rejects.toThrow('fixed')
    await expect(holder.download('0.0.1')).rejects.toThrow('stale')
    await expect(holder.download(version)).resolves.toMatchObject({ phase: 'ready' })
    expect(reveal).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    await source.download(version, () => {})
    expect(fetcher).toHaveBeenCalledTimes(2)
    const names = await readdir(directory)
    expect(names).toHaveLength(1)
    const file = join(directory, names[0]!)
    if (platform === 'linux' && process.platform !== 'win32') expect((await lstat(file)).mode & 0o777).toBe(0o700)
    await writeFile(file, Buffer.alloc(bytes.length))
    await expect(holder.install(version)).resolves.toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(reveal).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
    await holder.download(version)
    if (platform === 'darwin') {
      confirm.mockResolvedValueOnce(false)
      await expect(holder.install(version)).resolves.toMatchObject({ phase: 'ready' })
      await expect(holder.install(version)).resolves.toMatchObject({ phase: 'installing' })
      expect(replace).toHaveBeenCalledTimes(2)
      expect(reveal).not.toHaveBeenCalled()
    } else {
      await expect(holder.install(version)).resolves.toMatchObject({ phase: 'ready' })
      expect(reveal).toHaveBeenCalledWith(file, version)
      expect(confirm).not.toHaveBeenCalled()
      expect(replace).not.toHaveBeenCalled()
    }
  })
  it('does not offer an older build or honor changed content for a known version', async () => {
    const { holder, release } = await fixture('linux', '0.3.0-rc.2.20261215.12')
    await expect(holder.check()).resolves.toEqual({ phase: 'idle' })
    for (const item of release.packages) item.sha256 = 'a'.repeat(64)
    await expect(holder.check(true)).resolves.toMatchObject({ phase: 'error', failedOperation: 'check' })
  })
  it('cleans partial files and never reveals a failed download', async () => {
    const { directory, holder, fetcher, reveal, source } = await fixture('win32')
    await holder.check()
    fetcher.mockResolvedValueOnce(new Response('truncated'))
    await expect(holder.download(version)).resolves.toMatchObject({ phase: 'error', failedOperation: 'download' })
    expect(await readdir(directory)).toEqual([])
    await expect(source.install(version, async () => true)).rejects.toThrow('verification')
    expect(reveal).not.toHaveBeenCalled()
    source.dispose()
    await expect(source.download(version, () => {})).rejects.toThrow()
  })
  it('restores the old application on swap or relaunch failure', async () => {
    const { directory } = await fixture('darwin')
    const current = join(directory, 'Current.app')
    const staged = join(directory, 'Staged.app')
    const previous = join(directory, 'Previous.app')
    await writeFile(current, 'old')
    await expect(swapNextBundle(staged, current, previous, () => {})).rejects.toThrow('restored')
    await writeFile(staged, 'new')
    await expect(swapNextBundle(staged, current, previous, () => { throw new Error('relaunch') })).rejects.toThrow('restored')
    expect(await readFile(current, 'utf8')).toBe('old')
    await swapNextBundle(staged, current, previous, () => {})
    expect(await readFile(current, 'utf8')).toBe('new')
    expect(await readFile(previous, 'utf8')).toBe('old')
  })
})
