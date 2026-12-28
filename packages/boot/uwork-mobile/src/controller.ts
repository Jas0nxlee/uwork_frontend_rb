import { MobileError, type MobileGrant } from './protocol.ts'
import { randomUUID } from 'node:crypto'

import { MobileFailure, type MobileState, MobileStatus } from './types.ts'
import { type Relay, type RelayOptions, startRelay } from './relay.ts'

type Session = MobileGrant

interface ControllerOptions {
  account: { mobileSession(): Session | null }
  blocked(): boolean
  changed(): void
  appVersion: string
  deviceName: string
  connect(relay: Relay, assertCurrent: () => void): { receive(payload: unknown): void; dispose(): void }
}

interface Run {
  session: Session
  lifetime: AbortController
  relay?: Relay
  wire?: ReturnType<ControllerOptions['connect']>
  terminal: number
  status: MobileStatus
}

/**
 * Own a single desktop opt-in across terminal changes.
 * @param options - Identity, device and lifetime callbacks.
 * @param start - Device transport factory.
 * @returns Status, opt-in and shutdown operations.
 */
export function createMobileController(
  options: ControllerOptions, start: (options: RelayOptions) => Relay = startRelay,
): {
  state(): MobileState
  setEnabled(enabled: boolean, generation: string): MobileState
  stop(): Promise<void>
} {
  const deviceMid = randomUUID()
  let active: Run | undefined
  let failure: { generation: string; detail: MobileFailure } | undefined
  const closing = new Set<Promise<void>>()

  function session() {
    const value = options.account.mobileSession()
    return value && !value.signal.aborted && value.identity.expiresAt > Date.now() && !options.blocked()
      ? value : null
  }

  function disposeWire(run: Run) {
    // Invalidate before disposing. Pending RPCs and queued acknowledgements can
    // still finish after a phone was replaced on the same relay socket.
    run.terminal++
    const wire = run.wire
    delete run.wire
    wire?.dispose()
  }

  function end(run: Run, detail?: MobileFailure) {
    if (active !== run) return
    active = undefined
    failure = detail ? { generation: run.session.generation, detail } : undefined
    run.session.signal.removeEventListener('abort', onLogout)
    run.lifetime.abort()
    if (run.relay) {
      const close = run.relay.stop().catch(() => undefined)
      closing.add(close)
      void close.then(() => closing.delete(close))
    }
    disposeWire(run)
    options.changed()
  }

  function onLogout() {
    /* v8 ignore next -- registered on the active session signal and removed by end(), so the run is still active. */
    if (active) end(active)
  }

  function current(run: Run): boolean {
    if (active !== run) return false
    const owner = session()
    if (owner?.generation === run.session.generation && owner.signal === run.session.signal
      && owner.identity.orgId === run.session.identity.orgId && owner.identity.userId === run.session.identity.userId
      && owner.identity.token === run.session.identity.token) return true
    end(run)
    return false
  }

  function state(): MobileState {
    if (active) current(active)
    const generation = session()?.generation ?? null
    if (failure && failure.generation !== generation) failure = undefined
    return {
      generation, deviceName: options.deviceName, enabled: Boolean(active),
      status: active?.status ?? (failure ? MobileStatus.Failed : MobileStatus.Off),
      ...(failure && { detail: failure.detail }),
    }
  }

  function update(run: Run, status: MobileStatus, detail?: string) {
    if (!current(run)) return
    if (status === MobileStatus.Off) { end(run); return }
    if (status === MobileStatus.Failed) {
      const safe = Object.values(MobileFailure).find(value => value === detail)
      end(run, safe ?? MobileFailure.Relay)
      return
    }
    if (run.status === status) return
    disposeWire(run)
    run.status = status
    if (status === MobileStatus.Connected) {
      const { relay, terminal } = run
      if (!relay?.deviceSid) { end(run, MobileFailure.Relay); return }
      const valid = () => terminal === run.terminal && current(run)
      const assertCurrent = () => {
        if (!valid()) throw new MobileError('Mobile connection has ended')
      }
      try {
        const wire = options.connect({
          deviceSid: relay.deviceSid,
          send: payload => valid() && relay.send(payload),
          stop: async () => { if (valid()) await stop() },
        }, assertCurrent)
        if (!valid()) { wire.dispose(); return }
        run.wire = wire
      } catch (_error) {
        end(run, MobileFailure.Relay)
        return
      }
    }
    options.changed()
  }

  function setEnabled(enabled: boolean, generation: string): MobileState {
    const owner = session()
    if (active) current(active)
    if (typeof enabled !== 'boolean' || !owner || owner.generation !== generation) {
      throw new MobileError('Mobile connection requires the current enterprise session')
    }
    if (!enabled) {
      void stop()
      return state()
    }
    if (active) return state()
    failure = undefined
    const run: Run = {
      session: owner, lifetime: new AbortController(), status: MobileStatus.Connecting, terminal: 0,
    }
    active = run
    owner.signal.addEventListener('abort', onLogout, { once: true })
    // The transport can synchronously publish its first state during start.
    let initial: [MobileStatus, string | undefined] | undefined
    try {
      run.relay = start({
        identity: owner.identity, signal: run.lifetime.signal, deviceMid,
        deviceName: options.deviceName, appVersion: options.appVersion,
        currentIdentity: () => current(run) ? owner.identity : null,
        onStatus: (status, detail) => {
          if (run.relay) update(run, status, detail)
          else initial = [status, detail]
        },
        onPayload: (payload) => { if (current(run)) run.wire?.receive(payload) },
      })
      if (initial && initial[0] !== MobileStatus.Connecting) update(run, ...initial)
      else options.changed()
    } catch (_error) {
      end(run, MobileFailure.Relay)
    }
    return state()
  }

  async function stop() {
    if (active) end(active)
    else if (failure) {
      failure = undefined
      options.changed()
    }
    await Promise.all(closing)
  }

  return { state, setEnabled, stop }
}
