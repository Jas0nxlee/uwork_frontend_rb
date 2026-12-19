/**
 * UWork Next public downloads. Adapted from UWork Enterprise updateManifest.ts.
 * @module @deepseek-ai/dsh-uwork-distribution
 */
import { createHash, createPublicKey, verify } from 'node:crypto'
import { valid } from 'semver'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'

declare const __UWORK_NEXT_UPDATE_KEY__: string
declare const __UWORK_NEXT_EXPERT_KEY__: string

/** Public keys are pinned by the build. Local unconfigured builds fail closed. */
export const distributionKeys = {
  releases: typeof __UWORK_NEXT_UPDATE_KEY__ === 'string' ? __UWORK_NEXT_UPDATE_KEY__ : '',
  experts: typeof __UWORK_NEXT_EXPERT_KEY__ === 'string' ? __UWORK_NEXT_EXPERT_KEY__ : '',
}

/** The client never accepts publisher-supplied download origins, object paths or product IDs. */
export const distribution = {
  host: 'uwork-enterprise-updates-bj.oss-cn-beijing.aliyuncs.com',
  product: 'io.github.jas0nxlee.uwork.next',
  releases: 'uwork-next/releases/',
  experts: 'uwork-next/experts/',
  manifestLimit: 16_384,
  targets: [
    { platform: 'darwin', arch: 'arm64', suffix: 'mac-arm64-unsigned.dmg' },
    { platform: 'win32', arch: 'x64', suffix: 'win-x64-unsigned.exe' },
    { platform: 'linux', arch: 'x64', suffix: 'linux-x64-unsigned.AppImage' },
  ],
} as const

const schema = z.strictObject({
  product: z.literal(distribution.product),
  channel: z.literal('preview'),
  version: z.string().regex(/^\d+\.\d+\.\d+-[\da-zA-Z.-]+\.\d{8}\.[1-9]\d*$/u).refine(version => valid(version) === version),
  commit: z.string().regex(/^[a-f0-9]{40}$/u),
  packages: z.array(z.strictObject({
    platform: z.string(), arch: z.string(), filename: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    size: z.int().positive().max(2 ** 31 - 1),
  })).length(distribution.targets.length),
})
const envelopeSchema = z.strictObject({
  release: z.record(z.string(), z.unknown()),
  signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/u),
})

/** A release with all three installer identities verified. */
export type NextRelease = z.infer<typeof schema>

/** A checked file picked exclusively from the local operating system and architecture. */
export type NextInstaller = NextRelease['packages'][number] & { version: string; url: string }

/**
 * Verify the original JSON member order before any field normalization.
 * @param raw - Bounded response bytes.
 * @param publicKey - Pinned base64 Ed25519 public key in DER SPKI format.
 * @returns The authenticated JSON object for validation by its own channel.
 */
export function verifyDocument(raw: Uint8Array, publicKey: string): Record<string, unknown> {
  if (!publicKey) throw new HarnessError('The publisher key was not configured for this build', 'UWORK_NO_KEY')
  try {
    const { release, signature } = envelopeSchema.parse(JSON.parse(Buffer.from(raw).toString('utf8')))
    const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), type: 'spki', format: 'der' })
    const bytes = Buffer.from(signature, 'base64')
    if (key.asymmetricKeyType === 'ed25519' && bytes.toString('base64') === signature
      && verify(null, Buffer.from(JSON.stringify(release)), key, bytes)) return release
  } catch (cause) {
    throw new HarnessError('Invalid signed document', 'UWORK_DOCUMENT_INVALID', { cause })
  }
  throw new HarnessError('Signature verification failed', 'UWORK_SIGNATURE_INVALID')
}

/**
 * Verify the preview channel, platform matrix, version and exact artifact names.
 * @param raw - Signed JSON from the Next release prefix.
 * @param publicKey - Release key, separate from the expert catalog key.
 * @returns The complete, verified release.
 */
export function verifyRelease(raw: Uint8Array, publicKey = distributionKeys.releases): NextRelease {
  if (raw.byteLength > distribution.manifestLimit) throw new HarnessError('Oversized release', 'UWORK_DOCUMENT_LIMIT')
  const result = schema.safeParse(verifyDocument(raw, publicKey))
  if (!result.success) throw new HarnessError('Unexpected UWork Next release', 'UWORK_RELEASE_INVALID')
  const release = result.data
  for (const target of distribution.targets) {
    const asset = release.packages.find(p => p.platform === target.platform && p.arch === target.arch)
    if (asset?.filename !== 'uwork-next-' + release.version + '-' + target.suffix) {
      throw new HarnessError('Invalid release package set', 'UWORK_RELEASE_INCOMPLETE')
    }
  }
  return release
}

/**
 * Select exactly one local package from a verified manifest.
 * @param release - Signed and validated release.
 * @param platform - Local Node platform.
 * @param arch - Local Node architecture.
 * @returns Only the installer for this machine.
 */
export function selectInstaller(release: NextRelease, platform: string, arch: string): NextInstaller {
  const selected = release.packages.find(p => p.platform === platform && p.arch === arch)
  if (!selected) throw new HarnessError('Unsupported installer platform', 'UWORK_TARGET_UNSUPPORTED')
  return {
    ...selected, version: release.version,
    url: 'https://' + distribution.host + '/' + distribution.releases + release.version + '/' + selected.filename,
  }
}

/**
 * Fetch public bytes without redirects, cookies or client credentials.
 * @param fetcher - Network transport.
 * @param url - Locally constructed HTTPS URL.
 * @param limit - Maximum decoded response size.
 * @param signal - Deadline and owning service lifetime.
 * @param write - Backpressured destination for large objects. Omit to collect a small response.
 * @returns Bounded bytes (empty when streaming), size and SHA-256 digest.
 */
export async function downloadPublic(
  fetcher: typeof fetch, url: string, limit: number, signal: AbortSignal, write?: (chunk: Uint8Array) => Promise<void>,
): Promise<{ bytes: Buffer; size: number; sha256: string }> {
  const response = await fetcher(url, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal })
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new HarnessError('Public download unavailable or oversized', 'UWORK_DOWNLOAD_REJECTED')
  }
  const chunks: Uint8Array[] = []
  const hash = createHash('sha256')
  let size = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw new HarnessError('Download exceeded size limit', 'UWORK_DOWNLOAD_LIMIT')
      hash.update(value)
      if (write) await write(value)
      else chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally { reader.releaseLock() }
  return { bytes: Buffer.concat(chunks), size, sha256: hash.digest('hex') }
}

/** Authorized catalog download: bounded bytes for HTTP 200, otherwise the refusal status and an optional error code. */
export type AuthorizedDownload =
  | { readonly ok: true; readonly bytes: Buffer }
  | { readonly ok: false; readonly status: number; readonly code?: string }

/** Refusal bodies are not trusted beyond a small error code and are read only up to this many bytes. */
const refusalLimit = 8_192

/**
 * Extract only the machine-readable refusal code from a bounded JSON error envelope.
 * The human-facing message is never extracted, retained or logged.
 * @param response - Non-200 response whose body is still unread.
 * @param signal - Operation cancellation.
 * @returns The error code when the bounded body is a well-formed envelope; undefined otherwise.
 */
async function refusalCode(response: Response, signal: AbortSignal): Promise<string | undefined> {
  const body = response.body
  if (body === null) return undefined
  if (Number(response.headers.get('content-length')) > refusalLimit) {
    await body.cancel().catch(() => undefined)
    return undefined
  }
  const reader = body.getReader()
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > refusalLimit) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      chunks.push(value)
    }
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const envelope = typeof parsed === 'object' && parsed !== null ? (parsed as { error?: unknown }).error : undefined
    const code = typeof envelope === 'object' && envelope !== null ? (envelope as { code?: unknown }).code : undefined
    return typeof code === 'string' && code.length > 0 && code.length <= 64 ? code : undefined
  } catch {
    signal.throwIfAborted()
    return undefined
  } finally { reader.releaseLock() }
}

/**
 * Fetch an authorized catalog asset with the current enterprise bearer token.
 * Cookies and ambient credentials are never sent, redirects are refused and decoded bytes are bounded.
 * @param fetcher - Network transport.
 * @param url - Locally constructed HTTPS URL on the configured enterprise origin.
 * @param token - Current enterprise session token; never logged.
 * @param limit - Maximum decoded response size.
 * @param signal - Deadline and owning service lifetime.
 * @returns Bounded bytes for HTTP 200; otherwise the status and, for 403, a parsed error code.
 * @throws HarnessError for an oversized or unreadable 200 response, or the abort reason.
 */
export async function downloadAuthorized(
  fetcher: typeof fetch, url: string, token: string, limit: number, signal: AbortSignal,
): Promise<AuthorizedDownload> {
  signal.throwIfAborted()
  const response = await fetcher(url, {
    headers: { authorization: 'Bearer ' + token, accept: 'application/json' },
    credentials: 'omit', redirect: 'error', cache: 'no-store', signal,
  })
  if (response.status !== 200) {
    const code = response.status === 403 ? await refusalCode(response, signal) : undefined
    if (response.status !== 403) await response.body?.cancel().catch(() => undefined)
    return { ok: false, status: response.status, ...(code === undefined ? {} : { code }) }
  }
  const reader = response.body?.getReader()
  if (reader === undefined || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => undefined)
    throw new HarnessError('Authorized download unavailable or oversized', 'UWORK_DOWNLOAD_REJECTED')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw new HarnessError('Download exceeded size limit', 'UWORK_DOWNLOAD_LIMIT')
      chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally { reader.releaseLock() }
  return { ok: true, bytes: Buffer.concat(chunks) }
}
