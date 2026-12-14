import { MobileError, type DirectoryFetch, type VerifiedIdentity } from './protocol.ts'
import { setTimeout as delay } from 'node:timers/promises'

import { z } from 'zod'

import { MobileFailure } from './types.ts'

// UWork_frontend 33cede2c, backend=uwork. The identity issuer and the
// pairing directory are both fixed to the deployment's control plane.
const maxBytes = 65536
const subject = z.object({ user: z.object({
  id: z.union([z.string(), z.number().int().nonnegative()]).transform(String),
  org_id: z.string(),
}) })
const nextPairing = z.object({ pairing: z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/),
  deviceSid: z.string().optional(),
}).nullable() })

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new MobileError('Missing response')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new MobileError('Response too large')
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

async function request(
  origin: string, fetchImpl: DirectoryFetch, token: string, path: string, method: string, signal: AbortSignal,
  body?: object, read = false, timeout = 8_000,
): Promise<unknown> {
  signal.throwIfAborted()
  const response = await fetchImpl(origin + path, {
    method, redirect: 'error', credentials: 'omit', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  if (read && response.ok) return readJson(response)
  await response.body?.cancel().catch(() => undefined)
  if (response.status === 401 || response.status === 403) throw new SessionRejected()
  if (!response.ok) throw new MobileError('Request failed')
}

class SessionRejected extends MobileError {
  constructor() { super('Session rejected') }
}

/**
 * Check issuer-confirmed organization and employee ids before allowing RPC.
 * @param identity - Active desktop identity.
 * @param token - Short-lived terminal credential.
 * @param signal - Terminal lifetime.
 * @param fetchImpl - Credential-isolated request transport.
 * @returns Whether the identities match.
 */
export async function verifyPhone(
  identity: VerifiedIdentity, token: string, signal: AbortSignal, fetchImpl: DirectoryFetch,
): Promise<boolean> {
  const { user } = subject.parse(await request(identity.origin, fetchImpl, token, '/api/auth/refresh', 'POST', signal, {}, true))
  // Both sides use the same issuer. Compare its canonical ID, never a display name.
  return user.org_id === identity.orgId && user.id.trim() === identity.userId
}

interface DirectoryOptions {
  origin: string
  deviceSid: string
  deviceMid: string
  deviceName: string
  passHash: string
  token: string
  fetchImpl: DirectoryFetch
  active(): boolean
  onReady(): void
  onFailure(detail: MobileFailure): void
}

/**
 * Lease the local device listing and answer pairings only for its registered id.
 * @param options - Authenticated device and directory callbacks.
 * @returns Lease cancellation and best-effort unregister operations.
 */
export function startDirectory(options: DirectoryOptions): { cancel(): void; unregister(): Promise<void> } {
  const { deviceSid, deviceMid, deviceName, fetchImpl, token } = options
  const controller = new AbortController()
  const { signal } = controller
  const path = '/api/client/remote-devices/' + encodeURIComponent(deviceSid)
  const pairings = '/api/client/remote-pairings/'
  const active = () => !signal.aborted && options.active()
  const register = () => request(options.origin, fetchImpl, token, path, 'PUT', signal,
    { deviceMid, name: deviceName, platform: process.platform })
  const fail = (error: unknown) => {
    if (active()) options.onFailure(error instanceof SessionRejected ? MobileFailure.Session : MobileFailure.Directory)
  }

  const poll = async () => {
    let failures = 0
    while (active()) {
      try {
        const next = await request(options.origin, fetchImpl, token, pairings + 'next?deviceSid=' + encodeURIComponent(deviceSid)
          + '&wait=25', 'GET', signal, undefined, true, 32_000)
        const { pairing } = nextPairing.parse(next)
        if (!active()) return
        if (pairing) {
          if (pairing.deviceSid !== undefined && pairing.deviceSid !== deviceSid) throw new MobileError('Device mismatch')
          await request(options.origin, fetchImpl, token, pairings + pairing.id + '/answer', 'POST', signal,
            { sid: deviceSid, hash: options.passHash })
        } else {
          // Avoid a tight loop if the server returns an immediate empty poll.
          await delay(250, undefined, { signal })
        }
        failures = 0
      } catch (error) {
        if (!active()) return
        if (error instanceof SessionRejected || ++failures >= 3) { fail(error); return }
        await delay(2_000, undefined, { signal }).catch(() => undefined)
      }
    }
  }

  // Never overlap renewals. The directory TTL is 120s.
  const lease = async () => {
    await register()
    if (!active()) return
    options.onReady()
    void poll().catch(fail)
    while (active()) {
      await delay(40_000, undefined, { signal })
      if (active()) await register()
    }
  }
  void lease().catch(fail)
  return {
    cancel: () => { controller.abort() },
    async unregister() {
      // Offline cleanup falls back to the directory TTL.
      await request(options.origin, fetchImpl, token, path, 'DELETE', AbortSignal.timeout(3_000)).catch(() => undefined)
    },
  }
}
