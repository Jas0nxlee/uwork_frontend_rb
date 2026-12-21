/** Enterprise catalog reads with the signed-in employee's bearer token over an authenticated connection. */
import { downloadAuthorized, type AuthorizedDownload } from '@deepseek-ai/dsh-uwork-distribution'
import type { IdentitySession } from '@deepseek-ai/dsh-uwork-enterprise/types'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { ExpertFailure, maxIndex, parseTrustedCatalog, readTrustedReceipt, type ExpertPack, type ExpertSource, type Receipt } from './catalog.ts'
import { employeeScope } from './ownership.ts'
import type { ExpertCard, ExpertId } from './types.ts'

/** Path prefix served by the enterprise backend; the origin is validated at construction. */
const prefix = '/api/client/experts/'

/** The subset of the enterprise identity service needed for one authorized catalog read. */
export interface ExpertIdentity {
  /**
   * Identify the only origin allowed to receive the employee token.
   * @returns Canonical origin of the sign-in issuer.
   */
  issuerOrigin(): string
  /** Run an operation while an authenticated session remains current. */
  withSession<T>(run: (session: IdentitySession) => Promise<T>, signal?: AbortSignal): Promise<T>
}

/** Refusal codes that mean the account exists but has no access to the catalog. */
const entitlementCodes = new Set(['NO_SEAT', 'MEMBER_DISABLED', 'MEMBER_UNMAPPED', 'TENANT_REQUIRED'])

/**
 * Validate and normalize the enterprise catalog origin. Only a bare HTTPS origin is accepted:
 * no credentials, path, query or fragment, so no publisher-supplied URL can redirect a bearer token.
 * @param value - Configured base URL.
 * @returns Normalized origin without a trailing slash.
 * @throws HarnessError when the value is not a bare HTTPS origin.
 */
export function normalizeEnterpriseOrigin(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new HarnessError('Invalid enterprise catalog origin', 'UWORK_EXPERTS_CONFIG') }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.pathname !== '/') {
    throw new HarnessError('Invalid enterprise catalog origin', 'UWORK_EXPERTS_CONFIG')
  }
  return url.origin
}

/**
 * Map an identity failure to a catalog problem without leaking tokens or issuer payloads.
 * @param error - Failure raised by the identity service.
 * @returns The stable page reason.
 */
function identityProblem(error: unknown): 'signin' | 'unavailable' | undefined {
  const remote = remoteErrorOf(error)
  if (remote?.code !== 'uwork-enterprise/failed') return undefined
  const reason = (remote.details as { reason?: unknown }).reason
  if (reason === 'UNAUTHORIZED' || reason === 'EXPIRED') return 'signin'
  return 'unavailable'
}

/**
 * Enterprise catalog on the configured UWork backend. The authenticated HTTPS connection is the
 * trust anchor: no publisher key is needed, while the directory schema, each pack digest, size and
 * canonical bundle are still checked on download and on every offline restore.
 */
export class EnterpriseExperts implements ExpertSource {
  /** Canonical enterprise issuer allowed to receive the token and supply offline roles. */
  readonly origin: string

  /**
   * @param identity - Enterprise identity service providing the current employee session.
   * @param baseUrl - Bare HTTPS origin of the UWork backend; validated here.
   * @param fetcher - Network transport.
   */
  constructor(
    private readonly identity: ExpertIdentity, baseUrl: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.origin = normalizeEnterpriseOrigin(baseUrl)
    if (this.origin !== identity.issuerOrigin()) {
      throw new HarnessError('Enterprise catalog must use the sign-in issuer origin', 'UWORK_EXPERTS_CONFIG')
    }
  }

  /**
   * Map one authorized download result to catalog bytes or a stable failure reason.
   * @param result - Bounded download or refusal returned by the transport.
   * @returns Response bytes for HTTP 200.
   * @throws ExpertFailure for every refusal or transport failure.
   */
  private accept(result: AuthorizedDownload): Buffer {
    if (result.ok) return result.bytes
    const { status, code } = result
    if (status === 401) throw new ExpertFailure('signin')
    if (status === 402) throw new ExpertFailure('entitled')
    if (status === 403) throw new ExpertFailure(code !== undefined && entitlementCodes.has(code) ? 'entitled' : 'forbidden')
    if (status === 404 || status === 409) throw new ExpertFailure('changed')
    throw new ExpertFailure('unavailable')
  }

  /**
   * Read one catalog asset for the current employee. Only the HTTP status and a 403 error code
   * participate in classification; the human-readable message is never read.
   * @param path - Path below the catalog prefix.
   * @param limit - Maximum decoded response size.
   * @param session - Current authenticated session.
   * @param signal - Caller lifetime.
   * @returns Bounded response bytes.
   */
  private async read(path: string, limit: number, session: IdentitySession, signal: AbortSignal): Promise<Buffer> {
    const combined = AbortSignal.any([session.signal, signal])
    let result: AuthorizedDownload
    try {
      result = await downloadAuthorized(this.fetcher, this.origin + prefix + path, session.token, limit, combined)
    } catch (error) {
      if (combined.aborted) throw combined.reason
      if (error instanceof ExpertFailure) throw error
      throw new ExpertFailure('unavailable', error)
    }
    combined.throwIfAborted()
    return this.accept(result)
  }

  /**
   * Run a catalog read while the authenticated generation remains current.
   * @param operation - Catalog work using the verified session.
   * @param signal - Caller lifetime.
   * @returns Operation result.
   */
  private session<T>(operation: (session: IdentitySession, signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    return this.identity.withSession(async session => operation(session, signal), signal).catch((error: unknown) => {
      if (signal.aborted) throw signal.reason
      if (error instanceof ExpertFailure) throw error
      const problem = identityProblem(error)
      if (problem !== undefined) throw new ExpertFailure(problem, error)
      throw new ExpertFailure('unavailable', error)
    })
  }

  /**
   * Fetch display metadata from the enterprise catalog.
   * @param signal - Catalog request lifetime.
   * @returns Available enterprise offers.
   */
  list(signal: AbortSignal): Promise<ExpertCard[]> {
    return this.session(async (session, active) => {
      const manifest = await this.read('latest.json', maxIndex, session, active)
      return parseTrustedCatalog(manifest).entries.map(entry => entry.card)
    }, signal)
  }

  /**
   * Recheck the selection after consent. Never install a different revision on a stale click.
   * @param id - Expert in the user's confirmation.
   * @param revision - Confirmed expert revision.
   * @param signal - Download lifetime.
   * @returns The verified pack and its durable offline receipt.
   */
  acquire(id: ExpertId, revision: number, signal: AbortSignal): Promise<{ pack: ExpertPack; receipt: Receipt }> {
    return this.session(async (session, active) => {
      const manifest = await this.read('latest.json', maxIndex, session, active)
      const entry = parseTrustedCatalog(manifest).entries.find(item => item.card.id === id)
      if (entry?.card.revision !== revision) throw new ExpertFailure('changed')
      const body = await this.read(id + '/' + String(revision) + '/pack.json', entry.size, session, active)
      const owner = employeeScope(session)
      const receipt: Receipt = {
        source: 'enterprise', origin: this.origin, owner, manifest: manifest.toString('base64'), body: body.toString('base64'),
      }
      return { pack: this.restore(id, receipt, owner), receipt }
    }, signal)
  }

  /**
   * Open an offline installation from bytes this channel downloaded. Never touches the network.
   * @param id - Locally selected expert.
   * @param receipt - Durable catalog and pack bytes.
   * @param owner - Current employee scope.
   * @returns Verified role.
   */
  restore(id: ExpertId, receipt: Receipt, owner: string): ExpertPack { return readTrustedReceipt(id, receipt, this.origin, owner) }
}
