import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'

import { afterEach, describe, expect, test, vi } from 'vitest'
import { type ClientOptions, WebSocket } from 'ws'

import { MobileError, type DirectoryFetch, type VerifiedIdentity } from '../src/protocol.ts'
import { MobileFailure, MobileStatus } from '../src/types.ts'
import { type Relay, type RelayOptions, RelayFrame as Frame, startRelay } from '../src/relay.ts'
import { startDirectory, verifyPhone } from '../src/relayDirectory.ts'
const relayOrigin = 'https://mobile.example.test'

const wsState = vi.hoisted(() => ({
  instances: [] as {
    url: URL
    options: ClientOptions
    socket: EventEmitter & { sent: string[] }
  }[],
}))
vi.mock('ws', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ws')>()
  const { EventEmitter: Emitter } = await import('node:events')
  class MockWebSocket extends Emitter {
    static OPEN = actual.WebSocket.OPEN
    static CLOSING = actual.WebSocket.CLOSING
    readyState = actual.WebSocket.OPEN
    bufferedAmount = 0
    send(raw: string) { this.sent.push(raw) }
    sent: string[] = []
    terminate = vi.fn()
    constructor(url: URL, options: ClientOptions) {
      super()
      wsState.instances.push({ url, options, socket: this })
    }
  }
  return { ...actual, WebSocket: MockWebSocket }
})
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) => new Promise((resolve, reject) => {
    if (options?.signal?.aborted) { reject(new Error('Aborted')); return }
    const timer = setTimeout(() => { resolve(value) }, ms)
    options?.signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }, { once: true })
  }),
}))

class Socket extends EventEmitter {
  readyState: number = WebSocket.OPEN
  bufferedAmount = 0
  outgoing: Record<string, unknown>[] = []
  send = vi.fn((raw: string) => { this.outgoing.push(JSON.parse(raw) as Record<string, unknown>) })
  terminate = vi.fn()
  push(message: unknown) { this.emit('message', Buffer.from(JSON.stringify(message)), false) }
  raw(text: string, binary = false) { this.emit('message', Buffer.from(text), binary) }
  text(raw: string) { this.emit('message', raw, false) }
  match(terminal: unknown) {
    this.push({ type: Frame.Status, pair_status: Frame.Matched, terminal_sid: terminal })
  }
  data(payload: unknown) { this.push({ type: Frame.Data, payload }) }
  identify(token: unknown = 'phone-fixture') { this.data({ zcode_type: Frame.Identity, token }) }
}

const sid = 'device-1'
const employee = { org_id: 'org-a', id: 'employee' }
const directory = '/api/client/remote-devices/' + sid
const pairings = '/api/client/remote-pairings/'
const running = new Set<Relay>()
type DirectoryHandle = ReturnType<typeof startDirectory>
const directories = new Set<DirectoryHandle>()
function makeIdentity(overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity {
  return {
    origin: relayOrigin, userId: employee.id, orgId: employee.org_id, name: 'Employee', token: 'desktop-fixture',
    expiresAt: Date.now() + 100_000, ...overrides,
  }
}
function fixture(overrides: {
  verify?(): Promise<Response>
  registerStatus?: number
  register?(): Promise<Response>
  pairingSid?: string
  expired?: boolean
  expiresIn?: number
  noCurrentIdentity?: boolean
  currentIdentity?(): VerifiedIdentity | null
  aborted?: boolean
} = {}) {
  const sockets: Socket[] = []
  const connect = vi.fn((_url: URL, _options: ClientOptions) => {
    const socket = new Socket()
    sockets.push(socket)
    return socket
  })
  const identity: VerifiedIdentity = makeIdentity({
    expiresAt: Date.now() + (overrides.expired ? -1 : overrides.expiresIn ?? 100_000),
  })
  const owner = { current: identity as VerifiedIdentity | null }
  const controller = new AbortController()
  let polled = false
  const http = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/api/auth/refresh')) {
      return overrides.verify?.() ?? Response.json({ user: employee })
    }
    if (url.includes(pairings + 'next?')) {
      if (!polled) {
        polled = true
        return Response.json({ pairing: { id: 'pair-1', deviceSid: overrides.pairingSid ?? sid } })
      }
      return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => { reject(new Error('Polling cancelled')) }, { once: true }))
    }
    if (init.method === 'PUT' && url === relayOrigin + directory && overrides.register) return overrides.register()
    return new Response(null, { status: init.method === 'PUT' ? overrides.registerStatus ?? 200 : 200 })
  })
  const status = vi.fn()
  const receive = vi.fn()
  const options: RelayOptions = {
    identity,
    ...(overrides.noCurrentIdentity
      ? {}
      : { currentIdentity: () => (overrides.currentIdentity ? overrides.currentIdentity() : owner.current) }),
    deviceName: 'Desk', deviceMid: 'mid-1', appVersion: '1.0',
    onStatus: status, onPayload: receive, signal: controller.signal,
  }
  if (overrides.aborted) controller.abort()
  const relay = startRelay(options, { connect, fetch: http })
  running.add(relay)
  const first = () => {
    const socket = sockets[0]
    if (!socket) throw new Error('Missing relay connection')
    return socket
  }
  const authorize = () => {
    const socket = first()
    socket.emit('open')
    socket.push({ type: Frame.Registered, device_sid: sid })
    socket.push({ type: Frame.Challenge, nonce: 'nonce-1' })
    socket.push({ type: Frame.Authorized, device_sid: sid, pair_status: Frame.Waiting })
  }
  const ready = () => vi.waitFor(() => { expect(status).toHaveBeenLastCalledWith(MobileStatus.Waiting) })
  const connected = async (terminal = 'phone-1') => {
    authorize()
    const socket = first()
    await ready()
    socket.match(terminal)
    socket.identify()
    await vi.waitFor(() => { expect(status).toHaveBeenLastCalledWith(MobileStatus.Connected) })
    return socket
  }
  return {
    sockets, identity, get socket() { return first() }, http, authorize, connect, status, receive, controller, owner, relay,
    ready, connected,
  }
}

function directoryFixture(
  handler: (url: string, init: RequestInit) => Promise<Response>,
  options: { active?(): boolean } = {},
) {
  const ready = vi.fn()
  const failure = vi.fn()
  const fetchImpl = vi.fn((url: string, init: RequestInit) => handler(url, init))
  const entry = startDirectory({
    origin: relayOrigin, deviceSid: sid, deviceMid: 'mid-1', deviceName: 'Desk', passHash: 'hash', token: 'desktop-fixture',
    fetchImpl, active: () => (options.active ? options.active() : true), onReady: ready, onFailure: failure,
  })
  directories.add(entry)
  return { entry, ready, failure, fetchImpl }
}

async function flushMicrotasks() {
  for (let index = 0; index < 50; index += 1) await Promise.resolve()
}

afterEach(async () => {
  await Promise.all([...running].map(r => r.stop()))
  running.clear()
  for (const entry of directories) entry.cancel()
  directories.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('self-hosted UWork mobile relay', () => {
  test('registers and answers only through the deployment, gates both directions and unregisters once', async () => {
    const f = fixture()
    f.authorize()
    const { socket, relay, http } = f
    const call = f.connect.mock.calls[0]
    if (!call) throw new Error('Missing connect call')
    const [url, options] = call
    expect(url.href).toBe(relayOrigin.replace('https:', 'wss:') + '/remote/ws?mid=mid-1')
    expect(options.headers).toEqual({ 'X-Device-ID': 'mid-1' })
    const [registration, auth, proof] = socket.outgoing
    expect(registration).toMatchObject({ type: Frame.Register, device_mid: 'mid-1', meta: { name: 'Desk' } })
    expect(auth).toMatchObject({ type: Frame.Authenticate, device_sid: sid, role: Frame.Device })
    const hash = String(registration?.pass_hash)
    expect(proof).toMatchObject({ type: Frame.Proof, device_sid: sid,
      proof: createHmac('sha256', hash).update('nonce-1|device|device-1').digest('base64url') })
    await vi.waitFor(() => { expect(http.mock.calls.some(([path]) => path.endsWith('/answer'))).toBe(true) })
    const [device, poll, answer] = http.mock.calls
    if (!device || !poll || !answer) throw new Error('Missing directory request')
    expect(device[0]).toBe(relayOrigin + directory)
    expect(device[1]).toMatchObject({ method: 'PUT', redirect: 'error', credentials: 'omit',
      headers: { Authorization: 'Bearer desktop-fixture' } })
    if (typeof device[1].body !== 'string' || typeof answer[1].body !== 'string') throw new Error('Missing body')
    expect(JSON.parse(device[1].body)).toEqual({ deviceMid: 'mid-1', name: 'Desk', platform: process.platform })
    expect(poll[0]).toBe(relayOrigin + pairings + 'next?deviceSid=device-1&wait=25')
    expect(answer[0]).toBe(relayOrigin + pairings + 'pair-1/answer')
    expect(JSON.parse(answer[1].body)).toEqual({ sid, hash })
    expect(relay.deviceSid).toBe(sid)
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Waiting)
    const input = { zcode_type: 'bootstrap-request', requestId: 'request-1' }
    socket.match('phone-1')
    socket.identify()
    socket.data(input)
    expect(f.receive).not.toHaveBeenCalled()
    expect(relay.send(input)).toBe(false)
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connected) })
    const refresh = http.mock.calls.find(([url]) => url === relayOrigin + '/api/auth/refresh')
    expect(refresh?.[1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer phone-fixture' } })
    socket.data(input)
    expect(f.receive).toHaveBeenCalledExactlyOnceWith(input)
    expect(relay.send(input)).toBe(true)
    expect(socket.outgoing.at(-1)).toMatchObject({ type: Frame.Data, payload: input })
    expect(relay.send({ oversize: 'x'.repeat(1024 * 1024) })).toBe(false)
    socket.match('phone-2')
    socket.data(input)
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
    expect(f.receive).toHaveBeenCalledTimes(1)
    expect(relay.send(input)).toBe(false)
    f.controller.abort()
    expect(socket.terminate).toHaveBeenCalledOnce()
    await relay.stop()
    expect(http.mock.calls.filter(([, init]) => init.method === 'DELETE').map(([address]) => address))
      .toEqual([relayOrigin + directory])
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Off, undefined)
  })

  test.each([{ ...employee, id: 'other' }, { ...employee, org_id: 'other' }])(
    'rejects a different account or organization despite successful HMAC pairing', async (user) => {
      const f = fixture({ verify: async () => Response.json({ user }) })
      f.authorize()
      f.socket.match('phone-1')
      f.socket.identify()
      await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Identity) })
      expect(f.relay.send({})).toBe(false)
      expect(f.socket.terminate).toHaveBeenCalledOnce()
    },
  )

  test('a stale verification cannot grant a new phone access, and logout revokes the live grant', async () => {
    const pending = Promise.withResolvers<Response>()
    const f = fixture({ verify: vi.fn().mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json({ user: employee })) })
    f.authorize()
    f.socket.match('phone-1')
    f.socket.identify()
    f.socket.match('phone-2')
    pending.resolve(Response.json({ user: employee }))
    await new Promise(resolve => setImmediate(resolve))
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
    expect(f.relay.send({})).toBe(false)
    f.socket.identify()
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connected) })
    f.owner.current = null
    f.socket.data({ message: 'after logout' })
    expect(f.receive).not.toHaveBeenCalled()
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
  })

  test('does not answer for a different device or accept a missing terminal ID', async () => {
    const f = fixture({ pairingSid: 'another-device' })
    f.authorize()
    await vi.waitFor(() => { expect(f.http).toHaveBeenCalledTimes(2) })
    expect(f.http.mock.calls.some(([url]) => url.endsWith('/answer'))).toBe(false)
    f.socket.match('')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Identity)
  })

  test('refuses expired sessions and fails closed on directory rejection', async () => {
    const expired = fixture({ expired: true })
    expect(expired.connect).not.toHaveBeenCalled()
    const f = fixture({ registerStatus: 401 })
    f.authorize()
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session) })
    expect(f.relay.send({})).toBe(false)
  })

  test('heartbeats, reconnects with the existing SID and ignores late frames from the old socket', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.authorize()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(f.socket.outgoing.at(-1)).toMatchObject({ type: Frame.Query, device_sid: sid })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Reconnecting)
    expect(f.sockets).toHaveLength(2)
    f.sockets[1]?.emit('open')
    expect(f.sockets[1]?.outgoing[0]).toMatchObject({ type: Frame.Authenticate, device_sid: sid })
    f.socket.match('stale')
    f.socket.identify()
    f.socket.data({ message: 'stale' })
    expect(f.receive).not.toHaveBeenCalled()
    await f.relay.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.sockets).toHaveLength(2)
  })
})

describe('relay protocol boundaries', () => {
  test('rejects an untrusted issuer origin before connecting', () => {
    const connect = vi.fn()
    const options = (origin: string): RelayOptions => ({
      identity: makeIdentity({ origin }), deviceName: 'Desk', deviceMid: 'mid-1', signal: new AbortController().signal,
      onStatus: vi.fn(), onPayload: vi.fn(),
    })
    expect(() => startRelay(options('http://mobile.example.test'), { connect, fetch: vi.fn() })).toThrow(MobileError)
    expect(() => startRelay(options('https://mobile.example.test/issuer'), { connect, fetch: vi.fn() })).toThrow(MobileError)
    expect(connect).not.toHaveBeenCalled()
  })

  test('uses the runtime version when no app version is supplied', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process.versions, 'electron')
    Object.defineProperty(process.versions, 'electron', { value: undefined, configurable: true, writable: true })
    try {
      const status = vi.fn()
      const relay = startRelay({
        identity: makeIdentity(), deviceName: 'Desk', deviceMid: 'mid-1', signal: new AbortController().signal,
        onStatus: status, onPayload: vi.fn(),
      })
      running.add(relay)
      const instance = wsState.instances.at(-1)
      expect(instance?.url.href).toBe('wss://mobile.example.test/remote/ws?mid=mid-1')
      expect(instance?.options.headers).toEqual({ 'X-Device-ID': 'mid-1' })
      const socket = instance?.socket
      if (!socket) throw new Error('Missing default WebSocket')
      socket.emit('open')
      expect(relay.deviceSid).toBe('')
      expect(relay.send({ before: true })).toBe(false)
      expect(socket.sent[0]).toBeDefined()
      const frames = socket.sent
      expect(JSON.parse(frames[0] ?? '{}')).toMatchObject({ type: Frame.Register, meta: { version: process.version } })
      await relay.stop()
    } finally {
      if (descriptor) Object.defineProperty(process.versions, 'electron', descriptor)
      else Reflect.deleteProperty(process.versions, 'electron')
    }
  })

  test('stops an already-aborted relay and treats stop as idempotent', async () => {
    const f = fixture({ aborted: true })
    expect(f.connect).not.toHaveBeenCalled()
    expect(f.status).toHaveBeenCalledExactlyOnceWith(MobileStatus.Off, undefined)
    await f.relay.stop()
    await f.relay.stop()
    expect(f.status).toHaveBeenCalledOnce()
    expect(f.http).not.toHaveBeenCalled()
  })

  test('lets stop during a reconnect status prevent the retry timer', async () => {
    const f = fixture()
    await f.connected()
    f.status.mockImplementation((value: MobileStatus) => {
      if (value === MobileStatus.Reconnecting) void f.relay.stop()
    })
    f.socket.emit('error')
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Off, undefined) })
    expect(f.sockets).toHaveLength(1)
  })

  test('stops reconnect when the active capability disappears between checks', async () => {
    let remaining = Infinity
    const identity = makeIdentity()
    const f = fixture({ currentIdentity: () => (remaining-- > 0 ? identity : null) })
    await f.connected()
    remaining = 1
    f.socket.emit('close')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
    expect(f.sockets).toHaveLength(1)
  })

  test('skips scheduling a retry when the capability expires after disconnect', async () => {
    let remaining = Infinity
    const identity = makeIdentity()
    const f = fixture({ currentIdentity: () => (remaining-- > 0 ? identity : null) })
    await f.connected()
    remaining = 2
    f.socket.emit('close')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
    expect(f.sockets).toHaveLength(1)
  })

  test('refuses writes for a closed socket, a full buffer, an inactive capability or an unserializable payload', async () => {
    const f = fixture()
    const socket = await f.connected()
    socket.readyState = WebSocket.CLOSING
    expect(f.relay.send({ blocked: true })).toBe(false)
    socket.readyState = WebSocket.OPEN
    socket.bufferedAmount = 4 * 1024 * 1024 + 1
    expect(f.relay.send({ blocked: true })).toBe(false)
    socket.bufferedAmount = 0
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(f.relay.send(cyclic)).toBe(false)
    expect(f.relay.send({ ok: true })).toBe(true)
    f.owner.current = null
    expect(f.relay.send({ after: true })).toBe(false)
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
  })

  test('uses the initial identity when no currentIdentity capability is supplied', async () => {
    const f = fixture({ noCurrentIdentity: true })
    const socket = await f.connected()
    socket.data({ message: 'hello' })
    expect(f.receive).toHaveBeenCalledWith({ message: 'hello' })
  })

  test('treats a second identity frame as already verified', async () => {
    const f = fixture()
    const socket = await f.connected()
    socket.identify()
    await flushMicrotasks()
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connected)
  })

  test('rejects an identity whose verification lookup fails', async () => {
    const f = fixture({ verify: () => Promise.reject(new Error('offline')) })
    f.authorize()
    await f.ready()
    f.socket.match('phone-1')
    f.socket.identify()
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Identity) })
    expect(f.socket.outgoing.at(-1)).toMatchObject({ type: Frame.Data, payload: { zcode_type: Frame.AppError } })
  })

  test.each([{ token: '' }, { token: '   ' }, { token: 'x'.repeat(16385) }, { token: 42 }])(
    'rejects an invalid identity token payload: $token', async ({ token }) => {
      const f = fixture()
      f.authorize()
      await f.ready()
      f.socket.match('phone-1')
      f.socket.identify(token)
      await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Identity) })
    },
  )

  test('rejects non-record payloads and Data frames before the expected status', async () => {
    const f = fixture()
    f.authorize()
    await f.ready()
    const socket = f.socket
    socket.push({ type: Frame.Data, payload: 'ignored-before-terminal' })
    socket.match('phone-1')
    socket.push({ type: Frame.Data, payload: 'not-a-record' })
    socket.data({ message: 'kept' })
    expect(f.receive).not.toHaveBeenCalled()
  })

  test('verifies identity after the directory becomes ready and reports connected', async () => {
    const pending = Promise.withResolvers<Response>()
    const f = fixture({ register: () => pending.promise })
    f.authorize()
    f.socket.match('phone-1')
    f.socket.identify()
    await vi.waitFor(() => { expect(f.http.mock.calls.some(([url]) => url.endsWith('/api/auth/refresh'))).toBe(true) })
    await flushMicrotasks()
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
    f.socket.data({ message: 'blocked-before-ready' })
    expect(f.receive).not.toHaveBeenCalled()
    pending.resolve(new Response(null, { status: 200 }))
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connected) })
  })

  test('keeps waiting for identity when the directory becomes ready after a terminal matched', async () => {
    const pending = Promise.withResolvers<Response>()
    const f = fixture({ register: () => pending.promise })
    f.authorize()
    f.socket.match('phone-1')
    pending.resolve(new Response(null, { status: 200 }))
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying) })
    await flushMicrotasks()
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
  })

  test('reports connecting when a waiting frame cancels a terminal before registration completes', async () => {
    const pending = Promise.withResolvers<Response>()
    const f = fixture({ register: () => pending.promise })
    f.authorize()
    f.socket.match('phone-1')
    f.socket.push({ type: Frame.Status, pair_status: Frame.Waiting })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connecting)
    pending.resolve(new Response(null, { status: 200 }))
  })

  test('reports waiting when a waiting frame cancels a terminal after registration', async () => {
    const f = fixture()
    f.authorize()
    await f.ready()
    f.socket.match('phone-1')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
    f.socket.match('phone-1')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
    f.socket.push({ type: Frame.Status, pair_status: Frame.Waiting })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Waiting)
  })

  test('rejects unknown match statuses and times out an unanswered terminal admission', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.authorize()
    await vi.advanceTimersByTimeAsync(0)
    f.socket.push({ type: Frame.Status, pair_status: 'unexpected' })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Identity)
    const g = fixture()
    g.authorize()
    await vi.advanceTimersByTimeAsync(0)
    g.socket.match('phone-1')
    expect(g.status).toHaveBeenLastCalledWith(MobileStatus.Verifying)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(g.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Identity)
    expect(g.socket.outgoing.at(-1)).toMatchObject({ type: Frame.Data, payload: { zcode_type: Frame.AppError } })
  })

  test('rejects invalid registration, challenge and authorization frames', async () => {
    const cases: ((socket: Socket) => void)[] = [
      (socket) => { socket.push({ type: Frame.Registered, device_sid: 'bad sid' }) },
      (socket) => {
        socket.push({ type: Frame.Registered, device_sid: sid })
        socket.push({ type: Frame.Challenge })
      },
      (socket) => {
        socket.push({ type: Frame.Registered, device_sid: sid })
        socket.push({ type: Frame.Challenge, nonce: '' })
      },
      (socket) => {
        socket.push({ type: Frame.Registered, device_sid: sid })
        socket.push({ type: Frame.Challenge, nonce: 'x'.repeat(1025) })
      },
      (socket) => {
        socket.push({ type: Frame.Registered, device_sid: sid })
        socket.push({ type: Frame.Challenge, nonce: 'nonce-1' })
        socket.push({ type: Frame.Authorized, device_sid: 'other-device' })
      },
    ]
    for (const drive of cases) {
      const f = fixture()
      const socket = f.socket
      socket.emit('open')
      drive(socket)
      expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Relay)
      await f.relay.stop()
      expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Relay)
    }
  })

  test('ignores malformed, binary, non-buffer and unexpected frames', async () => {
    const f = fixture()
    const socket = await f.connected()
    socket.raw('not json')
    socket.raw('[]')
    socket.raw(JSON.stringify({ type: Frame.Status, pair_status: Frame.Waiting }), true)
    socket.text(JSON.stringify({ type: Frame.Status, pair_status: Frame.Waiting }))
    socket.push({ type: 'unrelated' })
    socket.push({ type: Frame.Data })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connected)
  })

  test('ignores a frame whose type does not match the expected handshake step', async () => {
    const f = fixture()
    const socket = f.socket
    socket.emit('open')
    socket.push({ type: Frame.Challenge, nonce: 'early' })
    socket.push({ type: Frame.Authorized, device_sid: sid })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Connecting)
    expect(socket.outgoing).toHaveLength(1)
  })

  test('fails the relay on an invalid request error', async () => {
    const f = fixture()
    const socket = await f.connected()
    socket.push({ type: Frame.Error, code: Frame.InvalidRequest })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Relay)
    expect(socket.terminate).toHaveBeenCalled()
  })

  test('reconnects on an unrelated relay error', async () => {
    const f = fixture()
    const socket = await f.connected()
    socket.push({ type: Frame.Error, code: 'OTHER' })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Reconnecting)
    expect(socket.terminate).toHaveBeenCalled()
  })

  test('fails on an invalid device error before any device SID exists', async () => {
    const f = fixture()
    f.socket.push({ type: Frame.Error, code: Frame.InvalidDevice })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Relay)
  })

  test('resets the registered device on an invalid device error and fails on a repeated one', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.authorize()
    await vi.advanceTimersByTimeAsync(0)
    expect(f.relay.deviceSid).toBe(sid)
    f.socket.push({ type: Frame.Error, code: Frame.InvalidDevice })
    expect(f.relay.deviceSid).toBe('')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Reconnecting)
    expect(f.http.mock.calls.some(([, init]) => init.method === 'DELETE')).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.sockets).toHaveLength(2)
    const socket = f.sockets[1]
    if (!socket) throw new Error('Missing reconnected socket')
    socket.emit('open')
    expect(socket.outgoing[0]).toMatchObject({ type: Frame.Register })
    socket.push({ type: Frame.Registered, device_sid: sid })
    socket.push({ type: Frame.Challenge, nonce: 'nonce-2' })
    socket.push({ type: Frame.Authorized, device_sid: sid, pair_status: Frame.Waiting })
    expect(f.relay.deviceSid).toBe(sid)
    socket.push({ type: Frame.Error, code: Frame.InvalidDevice })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Relay)
  })

  test('ignores close, error and open on a replaced socket', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.authorize()
    await vi.advanceTimersByTimeAsync(0)
    const first = f.socket
    first.emit('close')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.sockets).toHaveLength(2)
    const statusCalls = f.status.mock.calls.length
    const outgoing = first.outgoing.length
    first.emit('open')
    first.emit('close')
    first.emit('error')
    expect(f.sockets).toHaveLength(2)
    expect(f.status.mock.calls.length).toBe(statusCalls)
    expect(first.outgoing).toHaveLength(outgoing)
  })

  test('reconnects on close and error from the current socket', async () => {
    const closing = fixture()
    await closing.connected()
    closing.socket.emit('close')
    expect(closing.status).toHaveBeenLastCalledWith(MobileStatus.Reconnecting)
    expect(closing.socket.terminate).toHaveBeenCalledOnce()
    const failing = fixture()
    await failing.connected()
    failing.socket.emit('error')
    expect(failing.status).toHaveBeenLastCalledWith(MobileStatus.Reconnecting)
    expect(failing.socket.terminate).toHaveBeenCalledOnce()
  })

  test('reconnects when a heartbeat cannot be written', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.authorize()
    await vi.advanceTimersByTimeAsync(0)
    f.socket.bufferedAmount = 4 * 1024 * 1024 + 1
    await vi.advanceTimersByTimeAsync(13_000)
    expect(f.status).toHaveBeenCalledWith(MobileStatus.Reconnecting)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.sockets).toHaveLength(2)
  })

  test('fails a retrying connect after the capability becomes invalid', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.authorize()
    await vi.advanceTimersByTimeAsync(0)
    f.socket.emit('error')
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Reconnecting)
    f.owner.current = null
    await vi.advanceTimersByTimeAsync(2_000)
    expect(f.sockets).toHaveLength(1)
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
  })

  test('expires the relay when the identity capability lifetime ends', async () => {
    vi.useFakeTimers()
    const f = fixture({ expiresIn: 5_000 })
    expect(f.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
    expect(f.socket.terminate).toHaveBeenCalledOnce()
  })

  test.each([
    { label: 'expired current identity', patch: { expiresAt: Date.now() - 1 } },
    { label: 'another organization', patch: { orgId: 'other' } },
    { label: 'another user', patch: { userId: 'other' } },
    { label: 'another token', patch: { token: 'other' } },
  ])('fails closed when the current identity changes: $label', async ({ patch }) => {
    const f = fixture()
    const socket = await f.connected()
    f.owner.current = { ...f.identity, ...patch }
    socket.data({ message: 'after change' })
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Session)
  })

  test('maps directory request failures and finishes the relay from directory onFailure', async () => {
    const f = fixture({ registerStatus: 500 })
    f.authorize()
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Directory) })
  })

  test('finishes the relay when an asynchronous payload callback throws', async () => {
    const f = fixture()
    const socket = await f.connected()
    f.receive.mockImplementationOnce(() => { throw new Error('payload failed') })
    socket.data({ message: 'boom' })
    await vi.waitFor(() => { expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Failed, MobileFailure.Relay) })
  })

  test('ignores a payload callback failure after shutdown', async () => {
    const f = fixture()
    const socket = await f.connected()
    f.receive.mockImplementationOnce(() => {
      f.controller.abort()
      throw new Error('late failure')
    })
    socket.data({ message: 'boom' })
    await flushMicrotasks()
    expect(f.status).toHaveBeenLastCalledWith(MobileStatus.Off, undefined)
  })
})

describe('relay directory and phone verification', () => {
  test.each([
    { label: 'a trimmed issuer user id', user: { ...employee, id: ' employee ' }, expected: true },
    { label: 'a numeric issuer user id', user: { ...employee, id: 42 }, expected: false },
    { label: 'another organization', user: { ...employee, org_id: 'other' }, expected: false },
  ])('verifyPhone compares issuer ids: $label', async ({ user, expected }) => {
    const fetchImpl: DirectoryFetch = vi.fn(async () => Response.json({ user }))
    const signal = new AbortController().signal
    const identity = makeIdentity({ userId: 'employee', orgId: 'org-a' })
    await expect(verifyPhone(identity, 'phone-token', signal, fetchImpl)).resolves.toBe(expected)
  })

  test('verifyPhone trims a numeric issuer user id against the identity', async () => {
    const fetchImpl: DirectoryFetch = vi.fn(async () => Response.json({ user: { ...employee, id: 42 } }))
    const identity = makeIdentity({ userId: '42' })
    await expect(verifyPhone(identity, 'phone-token', new AbortController().signal, fetchImpl)).resolves.toBe(true)
  })

  test('readJson rejects a response without a body, an oversized body and a stream that fails', async () => {
    const noBody: DirectoryFetch = vi.fn(async () => new Response(null, { status: 200 }))
    await expect(verifyPhone(makeIdentity(), 'token', new AbortController().signal, noBody))
      .rejects.toThrow(MobileError)
    const oversized: DirectoryFetch = vi.fn(async () => Response.json({
      user: employee, padding: 'x'.repeat(70_000),
    }))
    await expect(verifyPhone(makeIdentity(), 'token', new AbortController().signal, oversized))
      .rejects.toThrow(MobileError)
    const failing: DirectoryFetch = vi.fn(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error('stream failed')) },
    }), { status: 200 }))
    await expect(verifyPhone(makeIdentity(), 'token', new AbortController().signal, failing))
      .rejects.toThrow('stream failed')
  })

  test('readJson swallows a failing stream cancellation after reading', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ user: employee })))
        controller.close()
      },
      cancel() { throw new Error('cancel failed') },
    })
    const fetchImpl: DirectoryFetch = vi.fn(async () => new Response(body, { status: 200 }))
    await expect(verifyPhone(makeIdentity(), 'token', new AbortController().signal, fetchImpl)).resolves.toBe(true)
  })

  test('request cancels a streaming error body and ignores its cancellation failure', async () => {
    const directory = directoryFixture((_url, init) => {
      if (init.method === 'PUT') {
        return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new Uint8Array(16)) },
          cancel() { throw new Error('cancel failed') },
        }), { status: 500 }))
      }
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
      })
    })
    await vi.waitFor(() => { expect(directory.failure).toHaveBeenCalledWith(MobileFailure.Directory) })
  })

  test('delays repeated empty directory polls', async () => {
    vi.useFakeTimers()
    let polls = 0
    const directory = directoryFixture((url, init) => {
      if (init.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }))
      if (url.includes(pairings + 'next?')) {
        polls += 1
        if (polls === 1) return Promise.resolve(Response.json({ pairing: null }))
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
        })
      }
      if (url.includes('/answer')) return Promise.resolve(new Response(null, { status: 200 }))
      return Promise.resolve(new Response(null, { status: 200 }))
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(directory.ready).toHaveBeenCalledOnce()
    expect(polls).toBe(1)
    await vi.advanceTimersByTimeAsync(250)
    expect(polls).toBe(2)
    directory.entry.cancel()
  })

  test('ignores a pairing response that arrives after cancellation', async () => {
    const directory = directoryFixture((url, init) => {
      if (init.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }))
      if (url.includes(pairings + 'next?')) {
        directory.entry.cancel()
        return Promise.resolve(Response.json({ pairing: { id: 'pair-1', deviceSid: sid } }))
      }
      return Promise.resolve(new Response(null, { status: 200 }))
    })
    await flushMicrotasks()
    expect(directory.failure).not.toHaveBeenCalled()
    expect(directory.fetchImpl.mock.calls.some(([url]) => url.includes('/answer'))).toBe(false)
  })

  test('fails immediately when a poll request is rejected as a session error', async () => {
    const directory = directoryFixture((url, init) => {
      if (init.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }))
      if (url.includes(pairings + 'next?')) return Promise.resolve(new Response(null, { status: 401 }))
      return Promise.resolve(new Response(null, { status: 200 }))
    })
    await vi.waitFor(() => { expect(directory.failure).toHaveBeenCalledWith(MobileFailure.Session) })
  })

  test('fails after three consecutive polling failures', async () => {
    vi.useFakeTimers()
    let polls = 0
    const directory = directoryFixture((url, init) => {
      if (init.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }))
      if (url.includes(pairings + 'next?')) {
        polls += 1
        return Promise.resolve(new Response(null, { status: 500 }))
      }
      return Promise.resolve(new Response(null, { status: 200 }))
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(polls).toBe(1)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(polls).toBe(2)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(polls).toBe(3)
    expect(directory.failure).toHaveBeenCalledWith(MobileFailure.Directory)
  })

  test('renews the directory lease every forty seconds until cancelled', async () => {
    vi.useFakeTimers()
    let active = true
    const directory = directoryFixture((url, init) => {
      if (init.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }))
      if (url.includes(pairings + 'next?')) {
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
        })
      }
      return Promise.resolve(new Response(null, { status: 200 }))
    }, { active: () => active })
    await vi.advanceTimersByTimeAsync(0)
    expect(directory.fetchImpl.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(40_000)
    expect(directory.fetchImpl.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(2)
    active = false
    await vi.advanceTimersByTimeAsync(40_000)
    expect(directory.fetchImpl.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(2)
    directory.entry.cancel()
  })

  test('skips lease renewal when the directory becomes inactive during register', async () => {
    let active = true
    const directory = directoryFixture((_url, init) => {
      if (init.method === 'PUT') {
        active = false
        return Promise.resolve(new Response(null, { status: 200 }))
      }
      return Promise.resolve(new Response(null, { status: 200 }))
    }, { active: () => active })
    await flushMicrotasks()
    expect(directory.ready).not.toHaveBeenCalled()
    expect(directory.failure).not.toHaveBeenCalled()
    expect(directory.fetchImpl.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
    directory.entry.cancel()
  })

  test('unregister swallows directory failures and cancel is idempotent', async () => {
    const directory = directoryFixture((_url, init) => {
      if (init.method === 'DELETE') return Promise.reject(new Error('offline'))
      if (init.method === 'PUT') return Promise.resolve(new Response(null, { status: 200 }))
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
      })
    })
    directory.entry.cancel()
    directory.entry.cancel()
    await expect(directory.entry.unregister()).resolves.toBeUndefined()
    expect(directory.fetchImpl.mock.calls.some(([, init]) => init.method === 'DELETE')).toBe(true)
    expect(directory.failure).not.toHaveBeenCalled()
  })
})
