/** UWork Enterprise update flow adapted to the Next desktop coordinator and signed channel. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, lstat, mkdir, open, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  distribution, distributionKeys, downloadPublic, selectInstaller, verifyRelease, type NextInstaller,
} from '@deepseek-ai/dsh-uwork-distribution'

/** Inputs owned by the main process. A renderer can confirm a version, never a file or URL. */
interface NextUpdateOptions {
  readonly platform: string
  readonly arch: string
  readonly directory: string
  readonly fetcher: typeof fetch
  readonly publicKey?: string
  readonly reveal: (file: string, version: string) => Promise<void>
  readonly replace: (file: string, version: string, confirm: () => Promise<boolean>) => Promise<boolean>
}

/** Verify on-disk bytes after download and again at the point of use. */
async function matches(file: string, item: NextInstaller): Promise<boolean> {
  const stat = await lstat(file).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (!stat?.isFile() || stat.size !== item.size) return false
  const hash = createHash('sha256')
  const input: AsyncIterable<Uint8Array> = createReadStream(file)
  for await (const chunk of input) hash.update(chunk)
  return hash.digest('hex') === item.sha256
}

/** Main-process owner of a single consented Next installer. */
export class NextUpdates {
  private readonly lifetime = new AbortController()
  private candidate?: NextInstaller

  constructor(private readonly options: NextUpdateOptions) {}

  /** @returns The signed version for this machine. No installer is fetched here. */
  async check(): Promise<string> {
    const { platform, arch, fetcher, publicKey = distributionKeys.releases } = this.options
    if (!publicKey) throw new HarnessError('UWork Next update key missing from this build', 'UWORK_NO_KEY')
    const url = 'https://' + distribution.host + '/' + distribution.releases + 'latest.json'
    const { bytes } = await downloadPublic(fetcher, url, distribution.manifestLimit,
      AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30_000)]))
    const item = selectInstaller(verifyRelease(bytes, publicKey), platform, arch)
    if (this.candidate?.version === item.version && this.candidate.sha256 !== item.sha256) {
      throw new HarnessError('The published installer changed for this version', 'UWORK_VERSION_CHANGED')
    }
    this.candidate = item
    return item.version
  }

  private async resolve(version: string): Promise<{ item: NextInstaller; file: string }> {
    this.lifetime.signal.throwIfAborted()
    const item = this.candidate
    if (item?.version !== version) throw new HarnessError('Update confirmation expired', 'UWORK_VERSION_CHANGED')
    const { directory } = this.options
    await mkdir(directory, { recursive: true, mode: 0o700 })
    if (!(await lstat(directory)).isDirectory()) throw new HarnessError('Invalid update directory', 'UWORK_CACHE_INVALID')
    return { item, file: join(directory, item.filename) }
  }

  /**
   * Reuse only verified bytes. An interrupted transfer never replaces a completed download.
   * @param version - Confirmed version.
   * @param progress - Percentage of the signed byte count.
   */
  async download(version: string, progress: (percent: number) => void): Promise<void> {
    const { item, file } = await this.resolve(version)
    if (!await matches(file, item)) {
      const partial = file + '.' + randomUUID() + '.partial'
      const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(30 * 60_000)])
      try {
        await this.receive(partial, item, signal, progress)
        if (!await matches(partial, item)) throw new HarnessError('Installer failed on-disk verification', 'UWORK_INTEGRITY')
        signal.throwIfAborted()
        await rename(partial, file)
      } finally { await rm(partial, { force: true }) }
    }
    if (item.platform === 'linux') await chmod(file, 0o700)
  }

  private async receive(
    path: string, item: NextInstaller, signal: AbortSignal, progress: (percent: number) => void,
  ): Promise<void> {
    await using output = await open(path, 'wx', 0o600)
    let received = 0
    let last = -1
    const { size, sha256 } = await downloadPublic(this.options.fetcher, item.url, item.size, signal, async (chunk) => {
      await output.writeFile(chunk)
      received += chunk.length
      const percent = Math.floor(received * 100 / item.size)
      if (percent > last) { last = percent; progress(percent) }
    })
    if (size !== item.size || sha256 !== item.sha256) {
      throw new HarnessError('Installer checksum or size mismatch', 'UWORK_INTEGRITY')
    }
  }

  /**
   * @param version - Version selected by the user.
   * @param confirm - macOS task check, confirmation and shutdown.
   * @returns True only when macOS has accepted the restart.
   */
  async install(version: string, confirm: () => Promise<boolean>): Promise<boolean> {
    const { item, file } = await this.resolve(version)
    if (!await matches(file, item)) throw new HarnessError('Installer changed after verification', 'UWORK_INTEGRITY')
    this.lifetime.signal.throwIfAborted()
    if (item.platform === 'darwin') return this.options.replace(file, version, confirm)
    await this.options.reveal(file, version)
    return false
  }

  /** Cancel any in-flight metadata or binary transfer on desktop exit. */
  dispose(): void { this.lifetime.abort() }
}
