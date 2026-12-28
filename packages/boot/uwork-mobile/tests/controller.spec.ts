import { randomUUID } from 'node:crypto'

import { describe, expect, test, vi } from 'vitest'

import { MobileFailure, MobileStatus } from '../src/types.ts'
import { createMobileController } from '../src/controller.ts'
import type { Relay, RelayOptions } from '../src/relay.ts'

function fixture() {
  const owner = new AbortController()
  const session = {
    identity: { origin: 'https://mobile.example.test', orgId: 'one', userId: 'employee', token: 'fixture-token', expiresAt: Date.now() + 60_000, name: 'User' },
    signal: owner.signal, generation: randomUUID(),
  }
  const changed = vi.fn()
  const account = { mobileSession: vi.fn((): typeof session | null => session) }
  const blocked = vi.fn(() => false)
  const stop = vi.fn(async () => {})
  const send = vi.fn(() => true)
  const start = vi.fn((options: RelayOptions) => {
    options.onStatus(MobileStatus.Connecting)
    return { send, stop, deviceSid: 'internal-device' }
  })
  const connection = () => ({ dispose: vi.fn(), receive: vi.fn() })
  const wires: ReturnType<typeof connection>[] = []
  const proxies: Parameters<Parameters<typeof createMobileController>[0]['connect']>[0][] = []
  const connect = vi.fn((relay: Relay, assertCurrent: () => void) => {
    assertCurrent()
    relay.send({ view: true })
    proxies.push(relay)
    const wire = connection()
    wires.push(wire)
    return wire
  })
  const controller = createMobileController({
    account, changed, blocked, deviceName: 'Desktop', appVersion: 'test', connect,
  }, start)
  const enable = () => {
    controller.setEnabled(true, session.generation)
    return start.mock.calls.at(-1)![0]
  }
  function wire(index: number) {
    const value = wires[index]
    if (!value) throw new Error('Missing wire')
    return value
  }
  return { controller, session, owner, account, blocked, start, stop, send, connect, enable, wire, proxies }
}

describe('UWork mobile controller', () => {
  test('requires explicit enable with the current employee generation and returns only public state', () => {
    const f = fixture()
    const { generation } = f.session
    expect(f.controller.state()).toEqual({ status: MobileStatus.Off, enabled: false, generation, deviceName: 'Desktop' })
    expect(() => f.controller.setEnabled(true, 'stale')).toThrow()
    f.blocked.mockReturnValue(true)
    expect(() => f.enable()).toThrow()
    expect(f.controller.state().generation).toBeNull()
    expect(f.start).not.toHaveBeenCalled()
    f.blocked.mockReturnValue(false)
    const relay = f.enable()
    f.enable()
    expect(f.start).toHaveBeenCalledOnce()
    relay.onStatus(MobileStatus.Waiting)
    expect(f.controller.state()).toEqual({ status: MobileStatus.Waiting, enabled: true, generation, deviceName: 'Desktop' })
    expect(() => f.controller.setEnabled(false, 'previous')).toThrow()
    expect(relay.signal.aborted).toBe(false)
    f.owner.abort()
    expect(relay.signal.aborted).toBe(true)
    expect(f.controller.state()).toEqual({ status: MobileStatus.Off, enabled: false, generation: null, deviceName: 'Desktop' })
  })

  test('admits payloads only after authentication and never sends a stale reply to a replacement phone', async () => {
    const f = fixture()
    const relay = f.enable()
    relay.onStatus(MobileStatus.Verifying)
    relay.onPayload({ ignored: true })
    expect(f.connect).not.toHaveBeenCalled()
    relay.onStatus(MobileStatus.Connected)
    relay.onStatus(MobileStatus.Connected)
    expect(f.connect).toHaveBeenCalledOnce()
    const firstCall = f.connect.mock.calls[0]
    if (!firstCall) throw new Error('Missing connection')
    const [oldProxy, oldGuard] = firstCall
    const first = f.wire(0)
    relay.onPayload({ request: 1 })
    expect(first.receive).toHaveBeenCalledExactlyOnceWith({ request: 1 })
    relay.onStatus(MobileStatus.Verifying)
    expect(first.dispose).toHaveBeenCalledOnce()
    relay.onStatus(MobileStatus.Connected)
    expect(f.connect).toHaveBeenCalledTimes(2)
    expect(oldGuard).toThrow()
    expect(oldProxy.send({ stale: true })).toBe(false)
    await oldProxy.stop()
    expect(f.controller.state().status).toBe(MobileStatus.Connected)
    expect(f.send).toHaveBeenCalledTimes(2)
    relay.onStatus(MobileStatus.Reconnecting)
    expect(f.wire(1).dispose).toHaveBeenCalledOnce()
    await f.controller.stop()
  })

  test('disabling takes effect synchronously even if directory deletion is still pending', async () => {
    const f = fixture()
    const pending = Promise.withResolvers<undefined>()
    f.stop.mockReturnValueOnce(pending.promise)
    const old = f.enable()
    old.onStatus(MobileStatus.Connected)
    const snapshot = f.controller.setEnabled(false, f.session.generation)
    expect(snapshot.status).toBe(MobileStatus.Off)
    expect(old.signal.aborted).toBe(true)
    const next = f.enable()
    next.onStatus(MobileStatus.Connected)
    old.onStatus(MobileStatus.Failed, MobileFailure.Directory)
    old.onPayload({ stale: true })
    expect(f.controller.state().status).toBe(MobileStatus.Connected)
    expect(f.wire(1).receive).not.toHaveBeenCalled()
    pending.resolve(undefined)
    await f.controller.stop()
    expect(f.stop).toHaveBeenCalledTimes(2)
  })

  test('fails closed when an account changes without an intervening UI event', () => {
    const f = fixture()
    const relay = f.enable()
    relay.onStatus(MobileStatus.Connected)
    f.account.mobileSession.mockReturnValue({ ...f.session, generation: randomUUID() })
    relay.onPayload({ stale: true })
    expect(f.wire(0).receive).not.toHaveBeenCalled()
    expect(f.connect.mock.calls[0]?.[1]).toThrow()
    expect(f.controller.state().enabled).toBe(false)
    expect(relay.currentIdentity?.()).toBeNull()
  })

  test('sanitizes errors, supports retry and never reuses a failed wire', async () => {
    const f = fixture()
    f.enable().onStatus(MobileStatus.Failed, 'untrusted error')
    expect(f.controller.state()).toMatchObject({ enabled: false, status: MobileStatus.Failed, detail: MobileFailure.Relay })
    f.connect.mockImplementationOnce(() => { throw new Error('private') })
    f.enable().onStatus(MobileStatus.Connected)
    expect(f.controller.state().detail).toBe(MobileFailure.Relay)
    const final = f.enable()
    final.onStatus(MobileStatus.Connected)
    expect(f.controller.state()).toMatchObject({ enabled: true, status: MobileStatus.Connected })
    await f.controller.stop()
  })

  test('reports the live identity and adopts a non-connecting status published during start', () => {
    const f = fixture()
    f.start.mockImplementationOnce((options: RelayOptions) => {
      options.onStatus(MobileStatus.Waiting)
      return { send: f.send, stop: f.stop, deviceSid: 'internal-device' }
    })
    const relay = f.enable()
    expect(relay.currentIdentity?.()).toEqual(f.session.identity)
    expect(f.controller.state()).toEqual({
      status: MobileStatus.Waiting, enabled: true, generation: f.session.generation, deviceName: 'Desktop',
    })
    relay.onStatus(MobileStatus.Off)
    expect(f.controller.state()).toEqual({
      status: MobileStatus.Off, enabled: false, generation: f.session.generation, deviceName: 'Desktop',
    })
  })

  test('fails closed when the transport never publishes a device id after connecting', () => {
    const f = fixture()
    f.start.mockImplementationOnce((options: RelayOptions) => {
      options.onStatus(MobileStatus.Connecting)
      return { send: f.send, stop: f.stop, deviceSid: '' }
    })
    const relay = f.enable()
    relay.onStatus(MobileStatus.Connected)
    expect(f.controller.state()).toMatchObject({
      status: MobileStatus.Failed, detail: MobileFailure.Relay, enabled: false,
    })
    expect(f.connect).not.toHaveBeenCalled()
  })

  test('shuts the controller down when a live wire requests transport stop', async () => {
    const f = fixture()
    const relay = f.enable()
    relay.onStatus(MobileStatus.Connected)
    const proxy = f.proxies[0]
    if (!proxy) throw new Error('Missing relay proxy')
    await proxy.stop()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(relay.signal.aborted).toBe(true)
    expect(f.wire(0).dispose).toHaveBeenCalledOnce()
    expect(f.controller.state()).toEqual({
      status: MobileStatus.Off, enabled: false, generation: f.session.generation, deviceName: 'Desktop',
    })
  })

  test('disposes a wire returned after the run is invalidated during connect', () => {
    const f = fixture()
    const invalidated = { dispose: vi.fn(), receive: vi.fn() }
    f.connect.mockImplementationOnce(() => {
      f.owner.abort()
      return invalidated
    })
    f.enable().onStatus(MobileStatus.Connected)
    expect(invalidated.dispose).toHaveBeenCalledOnce()
    expect(invalidated.receive).not.toHaveBeenCalled()
    expect(f.controller.state()).toMatchObject({ status: MobileStatus.Off, enabled: false })
  })

  test('ends a failed connect run only once when the session ends during connect', async () => {
    const f = fixture()
    const relay = f.enable()
    f.connect.mockImplementationOnce(() => {
      f.owner.abort()
      throw new Error('stale')
    })
    relay.onStatus(MobileStatus.Connected)
    expect(f.controller.state()).toMatchObject({ status: MobileStatus.Off, enabled: false })
    expect(f.stop).toHaveBeenCalledOnce()
    expect(relay.currentIdentity?.()).toBeNull()
    await f.controller.stop()
  })

  test('clears a retained failure when the account moves to another generation', () => {
    const f = fixture()
    f.enable().onStatus(MobileStatus.Failed, MobileFailure.Session)
    expect(f.controller.state()).toMatchObject({ status: MobileStatus.Failed, detail: MobileFailure.Session })
    const next = randomUUID()
    f.account.mobileSession.mockReturnValue({ ...f.session, generation: next })
    expect(f.controller.state()).toEqual({
      status: MobileStatus.Off, enabled: false, generation: next, deviceName: 'Desktop',
    })
  })

  test('reports a failing transport start and clears the failure on stop', async () => {
    const f = fixture()
    f.start.mockImplementationOnce(() => { throw new Error('private') })
    expect(f.controller.setEnabled(true, f.session.generation)).toEqual({
      status: MobileStatus.Failed, enabled: false, generation: f.session.generation,
      deviceName: 'Desktop', detail: MobileFailure.Relay,
    })
    expect(f.start).toHaveBeenCalledOnce()
    await f.controller.stop()
    expect(f.controller.state()).toEqual({
      status: MobileStatus.Off, enabled: false, generation: f.session.generation, deviceName: 'Desktop',
    })
  })

  test('swallows a relay shutdown rejection and clears the recorded failure', async () => {
    const f = fixture()
    f.stop.mockRejectedValueOnce(new Error('private'))
    const relay = f.enable()
    relay.onStatus(MobileStatus.Failed, MobileFailure.Directory)
    expect(f.controller.state()).toMatchObject({ status: MobileStatus.Failed, detail: MobileFailure.Directory })
    await expect(f.controller.stop()).resolves.toBeUndefined()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.controller.state()).toEqual({
      status: MobileStatus.Off, enabled: false, generation: f.session.generation, deviceName: 'Desktop',
    })
  })
})
