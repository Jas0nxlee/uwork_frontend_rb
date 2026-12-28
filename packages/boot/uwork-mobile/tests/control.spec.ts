/** Owner-scoped mobile control honors identity state, verified grants and transport lifetimes. */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PeerId, PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import type { IdentityGeneration, IdentitySession, IdentityState, OrganizationId } from '@deepseek-ai/dsh-uwork-enterprise/types'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import MobileControl, { type Config } from '../src/index.ts'
import type { MobileGrant } from '../src/protocol.ts'
import type { Relay, RelayOptions } from '../src/relay.ts'
import { MobileFailure, MobileStatus } from '../src/types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    /** Restricted principal used to verify owner-only mobile controls. */
    'uwork-mobile-guest': { readonly kind: 'uwork-mobile-guest' }
  }
}

const injected = vi.hoisted(() => ({
  hostname: 'desktop.example',
  start: undefined as ((options: RelayOptions) => Relay) | undefined,
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, hostname: () => injected.hostname }
})

interface ControllerOptions {
  account: { mobileSession(): MobileGrant | null }
  blocked(): boolean
  changed(): void
  appVersion: string
  deviceName: string
  connect(relay: Relay, assertCurrent: () => void): { receive(payload: unknown): void; dispose(): void }
}

vi.mock('../src/controller.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/controller.ts')>()
  const create = (options: ControllerOptions, start?: (options: RelayOptions) => Relay) =>
    actual.createMobileController(options, start ?? injected.start)
  return { ...actual, createMobileController: create }
})

const genA = brandString<IdentityGeneration>('generation-a')
const genB = brandString<IdentityGeneration>('generation-b')
const orgA = brandString<OrganizationId>('org-a')
const orgB = brandString<OrganizationId>('org-b')
const wid = (id: string): WorkspaceId => brandString<WorkspaceId>(id)
const eid = (id: string): EnvironmentId => brandString<EnvironmentId>(id)
const provider = 'uwork-ucas'

type Auth = Extract<IdentityState, { status: 'authenticated' }>
type DirResource = { kind: 'dir'; path: string }

function authState(overrides: Partial<Auth> = {}): Auth {
  return {
    status: 'authenticated', orgId: orgA, userId: 'employee', name: 'Employee',
    expiresAt: Date.now() + 60_000, generation: genA, ...overrides,
  }
}

interface Project {
  readonly id: WorkspaceId
  readonly defaultEnvironmentId: EnvironmentId
  readonly title: string
  readonly sessionIds: readonly string[]
}

function project(title: string, environment = 'env-a'): Project {
  return { id: wid('ws'), defaultEnvironmentId: eid(environment), title, sessionIds: [] }
}

interface RelayFixture {
  readonly start: (options: RelayOptions) => Relay
  readonly sent: unknown[]
  readonly stopped: ReturnType<typeof vi.fn<() => Promise<void>>>
  readonly connections: () => number
  readonly options: () => RelayOptions
  readonly setInitial: (status: MobileStatus, detail?: string) => void
  readonly setStop: (stop: () => Promise<void>) => void
}

function relayFixture(): RelayFixture {
  const sent: unknown[] = []
  const stopped = vi.fn<() => Promise<void>>(async () => {})
  let stopImpl: () => Promise<void> = async () => {}
  let options: RelayOptions | undefined
  let initial: { status: MobileStatus; detail?: string } | undefined
  let connections = 0
  const start = (current: RelayOptions): Relay => {
    options = current
    connections++
    if (initial) current.onStatus(initial.status, initial.detail)
    return {
      deviceSid: 'device-1',
      send: (payload: unknown) => { sent.push(payload); return true },
      stop: async () => { void stopped(); await stopImpl() },
    }
  }
  return {
    start, sent, stopped,
    connections: () => connections,
    options: () => {
      if (!options) throw new Error('Missing relay connection')
      return options
    },
    setInitial(status: MobileStatus, detail?: string) {
      initial = detail === undefined ? { status } : { status, detail }
    },
    setStop(stop: () => Promise<void>) { stopImpl = stop },
  }
}

function invocationFor(ctx: Context, principal: PeerScope['principal'], method: string): RemoteInvocation {
  const peer: PeerScope = {
    id: brandString<PeerId>('test-peer'), ctx, principal, interactions: 'answer',
    signal: new AbortController().signal, dispose: async () => {},
  }
  return {
    service: 'uworkMobile', request: { namespace: 'uworkMobile', method, args: {} }, signal: peer.signal, peer,
    uplink() { throw new Error('Mobile control has no uplink') },
  }
}

const cleanups: Context[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers()
  injected.hostname = 'desktop.example'
  injected.start = undefined
})

interface FixtureOptions {
  readonly deviceName?: string
  readonly refreshMs?: number
}

function fixture(options: FixtureOptions = {}) {
  const ctx = new Context()
  cleanups.push(ctx)
  const relay = relayFixture()
  injected.start = relay.start
  const records = new Map<string, Project>([[wid('ws'), project('Work')]])
  const directories = new Map<string, string>([['env-a', '/w/a']])
  const pendingUnavailable = new Set<string>()
  let unavailableFor = async (resources: readonly DirResource[]) =>
    resources.filter(resource => pendingUnavailable.has(resource.path))
  const identity = {
    issuerOrigin: () => 'https://mobile.example.test',
    state: authState() as IdentityState,
    session: {} as Partial<IdentitySession>,
    sessionMode: 'normal' as 'normal' | 'reject' | 'wait-abort',
    getState: (): Promise<IdentityState> => Promise.resolve(identity.state),
    withSession: async (
      run: (session: IdentitySession) => Promise<unknown>, signal?: AbortSignal,
    ): Promise<unknown> => {
      if (identity.sessionMode === 'reject') throw new Error('Identity unavailable')
      if (identity.sessionMode === 'wait-abort') {
        await new Promise<void>((resolve) => {
          if (signal?.aborted) resolve()
          else signal?.addEventListener('abort', () => { resolve() }, { once: true })
        })
        throw new Error('Session aborted')
      }
      const state = identity.state
      const base: IdentitySession = {
        orgId: state.status === 'authenticated' ? state.orgId : orgA,
        userId: state.status === 'authenticated' ? state.userId : 'employee',
        generation: state.status === 'authenticated' ? state.generation : genA,
        token: 'fixture-token', signal: signal ?? new AbortController().signal,
      }
      return await run({ ...base, ...identity.session })
    },
  }
  const registry = {
    list: () => [...records.values()],
    get: (id: WorkspaceId) => records.get(id),
    archivedSessionIds: [] as string[],
    pinnedSessionIds: [] as string[],
    environments: {
      get: (id: EnvironmentId) => {
        const path = directories.get(id)
        if (path !== undefined) return { id, resources: [{ kind: 'dir', path }] }
      },
      mainDirectory: (id: EnvironmentId) => {
        const directory = directories.get(id)
        if (directory === undefined) throw new Error(`unknown environment ${id}`)
        return directory
      },
      unavailable: async (resources: readonly DirResource[]) => await unavailableFor(resources),
    },
  }
  ctx.provide('workspaceRegistry', registry as never)
  ctx.provide('uworkModelProvisioning', {
    getState: async () => ({ status: 'ready', provider, modelIds: [], needsModelSelection: false }),
  } as never)
  ctx.provide('llm', {
    resolveModelInfo: async (route: string, id: string) => ({ provider: route, id, name: 'Flash' }),
    resolveCallConfig: async (config: unknown) => config,
  } as never)
  ctx.provide('sessionController', {
    list: async () => ({ items: [] }),
    projections: async () => undefined,
    events: async () => ({ records: [], hasMore: false }),
    create: async () => ({}),
    resolveAgent: async () => ({}),
    queueText: async () => ({}),
    cancel: () => ({}),
  } as never)
  ctx.provide('uworkExperts', {
    ownsSession: async () => true,
    mobileTask: async () => ({}),
  } as never)
  ctx.provide('agents', { get: () => undefined, turnBoundaryOf: () => ({ openTurnStartSeq: null }) } as never)
  ctx.provide('agentPresets', { composedPreset: () => 'standard' } as never)
  ctx.provide('permissionPresets', {
    resolve: (name: string) => ({ approval: 'ask', sandbox: name }),
    current: () => 'workspace-write',
    defaultPreset: 'workspace-write',
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider, model: 'flash' }) } as never)
  ctx.provide('sessions', { get: () => undefined } as never)
  ctx.provide('uworkIdentity', identity as never)
  const config: Config = {
    ...(options.deviceName === undefined ? {} : { deviceName: options.deviceName }),
    primary: 'standard', refreshMs: options.refreshMs ?? 2_000,
  }
  const control = new MobileControl(ctx, config)
  const emitIdentity = (state: IdentityState) => { ctx.emit('uwork-identity/changed', state) }
  return {
    ctx, control, relay, identity, records, directories, pendingUnavailable, registry, emitIdentity,
    setUnavailable: (fn: (resources: readonly DirResource[]) => Promise<DirResource[]>) => { unavailableFor = fn },
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index++) await Promise.resolve()
}

describe('UWork mobile control', () => {
  test('defaults the device label from the host and admits only the desktop owner', async () => {
    const f = fixture()
    expect(await f.control.getState()).toMatchObject({ deviceName: 'desktop', status: MobileStatus.Off, generation: genA })
    const owner = f.ctx.extend({ invocation: invocationFor(f.ctx, { kind: 'owner' }, 'getState') })
    expect((await owner.uworkMobile.getState()).deviceName).toBe('desktop')
    const guest = f.ctx.extend({ invocation: invocationFor(f.ctx, { kind: 'uwork-mobile-guest' }, 'getState') })
    await expect(guest.uworkMobile.getState()).rejects.toMatchObject({
      code: 'uwork-mobile/unavailable', details: { reason: MobileFailure.Identity },
    })
    const signal = new AbortController().signal
    await expect(guest.uworkMobile.setEnabled(false, genA, signal)).rejects.toMatchObject({
      code: 'uwork-mobile/unavailable', details: { reason: MobileFailure.Identity },
    })
    injected.hostname = ''
    const fallback = fixture()
    expect((await fallback.control.getState()).deviceName).toBe('UWork Next')
    const custom = fixture({ deviceName: 'Phone desk' })
    expect((await custom.control.getState()).deviceName).toBe('Phone desk')
  })

  test('requires an unexpired current enterprise generation and an un-aborted request', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const signal = new AbortController().signal
    f.identity.state = { status: 'signed-out' }
    f.emitIdentity(f.identity.state)
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Off, generation: null })
    await expect(f.control.setEnabled(true, genA, signal)).rejects.toMatchObject({
      code: 'uwork-mobile/unavailable', details: { reason: MobileFailure.Identity },
    })
    f.identity.state = authState({ expiresAt: Date.now() - 1 })
    await expect(f.control.setEnabled(true, genA, signal)).rejects.toMatchObject({
      code: 'uwork-mobile/unavailable', details: { reason: MobileFailure.Identity },
    })
    f.identity.state = authState()
    await expect(f.control.setEnabled(true, genB, signal)).rejects.toMatchObject({
      code: 'uwork-mobile/unavailable', details: { reason: MobileFailure.Identity },
    })
    const aborted = new AbortController()
    aborted.abort()
    await expect(f.control.setEnabled(true, genA, aborted.signal)).rejects.toThrow()
  })

  test('connects through a verified session, refreshes workspaces and stops on disable', async () => {
    const f = fixture({ deviceName: 'Phone desk', refreshMs: 250 })
    const signal = new AbortController().signal
    expect(await f.control.setEnabled(true, genA, signal)).toMatchObject({
      status: MobileStatus.Connecting, enabled: true, generation: genA, deviceName: 'Phone desk',
    })
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Connecting, enabled: true })
    f.emitIdentity(authState())
    f.relay.options().onStatus(MobileStatus.Waiting)
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Waiting, enabled: true })
    f.relay.options().onStatus(MobileStatus.Connected)
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Connected, enabled: true })
    await f.control.setEnabled(true, genA, signal)
    expect(f.relay.connections()).toBe(1)
    f.records.set('ws', project('Renamed'))
    await vi.advanceTimersByTimeAsync(250)
    await flush()
    const updated = () => f.relay.sent.filter(item => JSON.stringify(item).includes('workspace-list-updated')).length
    expect(updated()).toBe(1)
    await vi.advanceTimersByTimeAsync(250)
    await flush()
    expect(updated()).toBe(1)
    const result = await f.control.setEnabled(false, genA, signal)
    expect(result).toMatchObject({ status: MobileStatus.Off, enabled: false, generation: genA })
    expect(f.relay.stopped).toHaveBeenCalled()
  })

  test('reports account mismatches as a safe failure and clears it for a new attempt', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const signal = new AbortController().signal
    for (const session of [
      { generation: genB }, { userId: 'other' }, { orgId: orgB },
    ] satisfies Partial<IdentitySession>[]) {
      f.identity.session = session
      expect(await f.control.setEnabled(true, genA, signal)).toMatchObject({
        status: MobileStatus.Failed, enabled: false, detail: MobileFailure.Session, generation: genA,
      })
      expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Failed, detail: MobileFailure.Session })
    }
    f.identity.session = {}
    expect(await f.control.setEnabled(true, genA, signal)).toMatchObject({
      status: MobileStatus.Connecting, enabled: true,
    })
    await f.control.setEnabled(false, genA, signal)
  })

  test('reports a direct session rejection and drops a session aborted during start', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const signal = new AbortController().signal
    f.identity.sessionMode = 'reject'
    expect(await f.control.setEnabled(true, genA, signal)).toMatchObject({
      status: MobileStatus.Failed, detail: MobileFailure.Session,
    })
    f.identity.sessionMode = 'wait-abort'
    const enabling = f.control.setEnabled(true, genA, signal)
    await flush()
    const disabling = f.control.setEnabled(false, genA, signal)
    expect(await disabling).toMatchObject({ status: MobileStatus.Off, enabled: false })
    expect(await enabling).toMatchObject({ status: MobileStatus.Off, enabled: false })
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Off })
  })

  test('resolves a start that fails before awaiting its lifetime', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    f.relay.setInitial(MobileStatus.Failed, MobileFailure.Relay)
    const result = await f.control.setEnabled(true, genA, new AbortController().signal)
    expect(result).toMatchObject({ status: MobileStatus.Failed, enabled: false, detail: MobileFailure.Relay })
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Failed, detail: MobileFailure.Relay })
  })

  test('ignores a decision superseded while identity is read', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const held = Promise.withResolvers<IdentityState>()
    let calls = 0
    const immediate = f.identity.getState
    f.identity.getState = () => {
      calls++
      return calls === 1 ? held.promise : immediate()
    }
    const signal = new AbortController().signal
    const enabling = f.control.setEnabled(true, genA, signal)
    await flush()
    const disabling = f.control.setEnabled(false, genA, signal)
    expect(await disabling).toMatchObject({ status: MobileStatus.Off, enabled: false, generation: genA })
    held.resolve(authState())
    expect(await enabling).toMatchObject({ status: MobileStatus.Off, enabled: false, generation: genA })
    expect(f.relay.connections()).toBe(0)
  })

  test('cleans up a stale generation and honors the latest decision', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const signal = new AbortController().signal
    await f.control.setEnabled(true, genA, signal)
    f.relay.options().onStatus(MobileStatus.Connected)
    const stopStarted = Promise.withResolvers<undefined>()
    const stopGate = Promise.withResolvers<undefined>()
    f.relay.setStop(async () => { stopStarted.resolve(undefined); await stopGate.promise })
    f.identity.state = authState({ generation: genB })
    const superseded = f.control.setEnabled(true, genB, signal)
    await stopStarted.promise
    const winner = f.control.setEnabled(true, genB, signal)
    await flush()
    stopGate.resolve(undefined)
    expect(await superseded).toMatchObject({ status: MobileStatus.Off, generation: genB, enabled: false })
    expect(await winner).toMatchObject({ status: MobileStatus.Connecting, generation: genB, enabled: true })
    expect(f.relay.connections()).toBe(2)
    await f.control.setEnabled(false, genB, signal)
  })

  test('waits for an aborted current attempt before reconnecting the same generation', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const signal = new AbortController().signal
    await f.control.setEnabled(true, genA, signal)
    f.relay.options().onStatus(MobileStatus.Connected)
    const stopGate = Promise.withResolvers<undefined>()
    f.relay.setStop(async () => { await stopGate.promise })
    f.relay.options().onStatus(MobileStatus.Failed, MobileFailure.Relay)
    const reconnect = f.control.setEnabled(true, genA, signal)
    await flush()
    stopGate.resolve(undefined)
    expect(await reconnect).toMatchObject({ status: MobileStatus.Connecting, generation: genA, enabled: true })
    expect(f.relay.connections()).toBe(2)
    await f.control.setEnabled(false, genA, signal)
  })

  test('clears a stale failure and drops the current attempt after identity changes', async () => {
    const f = fixture({ deviceName: 'Phone desk' })
    const signal = new AbortController().signal
    await f.control.setEnabled(true, genA, signal)
    f.relay.options().onStatus(MobileStatus.Connected)
    f.relay.options().onStatus(MobileStatus.Failed, MobileFailure.Relay)
    f.emitIdentity(authState())
    await flush()
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Failed, detail: MobileFailure.Relay })
    f.identity.state = { status: 'signed-out' }
    f.emitIdentity(f.identity.state)
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Off, generation: null })
    f.identity.state = authState()
    await f.control.setEnabled(true, genA, signal)
    f.identity.state = authState({ generation: genB })
    f.emitIdentity(f.identity.state)
    await flush()
    expect(f.relay.options().signal.aborted).toBe(true)
    expect(await f.control.getState()).toMatchObject({ status: MobileStatus.Off, generation: genB })
  })

  test('reports a refresh failure and drops a refresh that finishes after revocation', async () => {
    const f = fixture({ deviceName: 'Phone desk', refreshMs: 250 })
    const signal = new AbortController().signal
    await f.control.setEnabled(true, genA, signal)
    f.relay.options().onStatus(MobileStatus.Connected)
    f.setUnavailable(async () => { throw new Error('Directory check failed') })
    await vi.advanceTimersByTimeAsync(250)
    await flush()
    expect(await f.control.getState()).toMatchObject({
      status: MobileStatus.Failed, enabled: false, detail: MobileFailure.Session,
    })
    const second = fixture({ deviceName: 'Phone desk', refreshMs: 250 })
    await second.control.setEnabled(true, genA, signal)
    second.relay.options().onStatus(MobileStatus.Waiting)
    const gate = Promise.withResolvers<DirResource[]>()
    second.setUnavailable(async () => await gate.promise)
    await vi.advanceTimersByTimeAsync(250)
    expect(await second.control.setEnabled(false, genA, signal)).toMatchObject({ status: MobileStatus.Off })
    gate.reject(new Error('revoked'))
    await flush()
    expect(await second.control.getState()).toMatchObject({ status: MobileStatus.Off, enabled: false })
  })

  test('ignores a queued refresh after revocation and aborts the lifetime on disposal', async () => {
    const f = fixture({ deviceName: 'Phone desk', refreshMs: 250 })
    const signal = new AbortController().signal
    await f.control.setEnabled(true, genA, signal)
    const disabling = f.control.setEnabled(false, genA, signal)
    vi.advanceTimersByTime(250)
    expect(await disabling).toMatchObject({ status: MobileStatus.Off, enabled: false })
    const second = fixture({ deviceName: 'Phone desk' })
    await second.control.setEnabled(true, genA, signal)
    second.relay.options().onStatus(MobileStatus.Connected)
    await second.ctx.fiber.dispose()
    expect(second.relay.stopped).toHaveBeenCalled()
    expect(second.relay.options().signal.aborted).toBe(true)
    await expect(second.control.getState()).rejects.toThrow()
  })
})
