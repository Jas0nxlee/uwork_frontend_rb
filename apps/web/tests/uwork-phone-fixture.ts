/** Loopback WeCom relay and a minimal V4 terminal. Only the test worker trusts this disposable TLS certificate. */
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { WebSocketServer, type WebSocket } from 'ws'
import { expect, onTestFinished } from 'vitest'
import { materializeTlsFixture } from '../../../packages/host/webserver/tests/tls-fixture.ts'
import { createFrames } from '../../../packages/boot/uwork-mobile/src/wireFrames.ts'
import { decodeMessage, encodeMessage } from '../../../packages/boot/uwork-mobile/src/wireCodec.ts'

/**
 * Start an ephemeral TLS relay, requiring the normal desktop handshake and terminal identity exchange.
 * @returns Actor for mobile commands, reconnections, task snapshots and cleanup assertions.
 */
export async function phoneFixture() {
  const root = await mkdtemp(join(tmpdir(), 'next-mobile-'))
  const tls = await materializeTlsFixture(root)
  const trusted = getCACertificates()
  const server = createServer({ cert: tls.ca, key: await readFile(tls.keyFile) })
  const ws = new WebSocketServer({ server, path: '/remote/ws' })
  setDefaultCACertificates([...trusted, tls.ca])
  let socket: WebSocket | undefined
  let frames: ReturnType<typeof createFrames> | undefined
  const queue: ReturnType<typeof decodeMessage>[] = []
  const status: string[] = []
  let serial = 0
  let callId = 0
  const errors: string[] = []
  onTestFinished(async () => {
    setDefaultCACertificates(trusted)
    frames?.dispose()
    for (const peer of ws.clients) peer.terminate()
    ws.close()
    await new Promise<void>(resolve => server.close(() => { resolve() }))
    await rm(root, { recursive: true, force: true })
  })
  const send = (value: object) => { socket?.send(JSON.stringify(value)) }
  const data = (payload: object) => { send({ type: 'data', payload }) }
  ws.on('connection', (peer) => {
    socket = peer
    peer.on('message', (bytes) => {
      if (!Buffer.isBuffer(bytes)) throw new Error('Expected a WebSocket buffer')
      const { type, payload } = JSON.parse(bytes.toString()) as { type: string; payload?: Record<string, unknown> }
      if (type === 'device_register_init') send({ type: 'device_register_ack', device_sid: 'desk-1' })
      if (type === 'auth_init') send({ type: 'auth_challenge', nonce: 'test' })
      if (type === 'auth_response') send({ type: 'auth_ack', device_sid: 'desk-1', pair_status: 'waiting' })
      if (!payload) return
      const kind = String(payload.zcode_type)
      status.push(kind)
      if (kind === 'rpc-frame' || kind === 'rpc-frame-ack') {
        const message = frames?.receive(payload)
        if (message) queue.push(decodeMessage(message))
      }
    })
    peer.on('error', (error) => { errors.push(error.message) })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing loopback port')
  const issuer = 'https://127.0.0.1:' + String(address.port)
  async function rpc(channel: string, name: string, arg: object, listen = false) {
    const id = ++callId
    frames?.sendMessage(encodeMessage([listen ? 102 : 100, id, channel, name], listen ? arg : [arg]))
    if (listen) return
    await expect.poll(() => queue.some(item => item.header[1] === id), { timeout: 8000, message: name }).toBe(true)
    const reply = queue.find(item => item.header[1] === id)
    expect(reply?.header[0], name + ' ' + JSON.stringify(reply?.value)).toBe(201)
    return reply?.value
  }
  async function pair(workspace: string) {
    serial++
    const bridge = { bridgeSessionId: 'phone-' + String(serial), bridgeGeneration: serial, recoveryId: 'test' }
    frames?.dispose()
    frames = createFrames(bridge, data, () => { errors.push('frame fault') })
    status.length = 0
    queue.length = 0
    send({ type: 'pair_status_ack', pair_status: 'matched', terminal_sid: 'phone-' + String(serial) })
    data({ zcode_type: 'enterprise-identity', token: 'synthetic-phone' })
    await expect.poll(() => status.includes('mobile-task-view-request'), { timeout: 4000 }).toBe(true)
    data({ ...bridge, zcode_type: 'workspace-bridge-open', requestId: randomUUID(), workspaceKey: workspace })
    await expect.poll(() => status.at(-1), { timeout: 4000 }).toBe('rpc-frame')
    await rpc('zcode-agent', 'helloConversationV4', {})
    await rpc('zcode-agent', 'initializeConversationV4', { kind: 'clientHello', protocolVersion: 3, clientId: 'phone-a' })
    await rpc('zcode-agent', 'onDynamicConversationFrame', { workspacePath: workspace }, true)
  }
  return {
    issuer, pair, errors, rpc,
    pending: () => ws.clients.size,
    messages: () => queue.filter(item => item.header[0] === 204).map(item => item.value),
    send: (type: string, sessionId: string | null, payload: object, commandId: string = randomUUID()) =>
      rpc('zcode-agent', 'sendConversationCommandV4', { envelope: { commandId, type, clientId: 'phone-a', sessionId, payload } }),
  }
}
