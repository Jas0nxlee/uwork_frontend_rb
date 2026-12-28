import { MobileError } from './protocol.ts'
import { createHash, randomUUID } from 'node:crypto'

import { z } from 'zod'

import { checkTarget } from './catalogViews.ts'
import type { MobileCommands } from './commands.ts'
import type { MobileData } from './data.ts'
import { DeliveryKind, packFrame } from './frame.ts'
import { conversationSnapshot } from './projection.ts'

/** Allowlisted V4 conversation requests and subscription events. */
export const Conversation = {
  Initialize: 'initialize', Hello: 'helloConversationV4', Connect: 'initializeConversationV4',
  Send: 'sendConversationCommandV4', Query: 'queryConversationCommandsV4',
  Subscribe: 'subscribeConversationV4', Unsubscribe: 'unsubscribeConversationV4', Resync: 'resyncConversationV4',
  Event: 'onDynamicConversationFrame', Rows: 'conversationRowsRangeV4', Plans: 'conversationPlansV4',
} as const
const protocolVersion = 3
const id = z.string().min(1).max(256)
const target = z.object({ sessionId: id })
const subscribe = z.object({ subscriptionId: id })
const client = z.object({ kind: z.literal('clientHello'), protocolVersion: z.literal(protocolVersion), clientId: id })
const range = target.extend({ beforeRowId: z.number().int().optional(), limit: z.number().int().positive().max(1000) })
const send = z.object({ envelope: z.unknown(), projectId: id.nullable().optional() })

interface Subscription {
  path: string
  sessionId: string
  seq: number
  ordinal: number
  digest?: string
  delivery: DeliveryKind
  logEpoch: string
}
type Listener = (data: unknown) => void

/**
 * Open V4 text conversations with one client id per terminal.
 * @param data - Authorized, in-memory desktop views.
 * @param commands - Shared command decisions.
 * @param assertCurrent - Reject a stale terminal or expired identity.
 * @returns Conversation handlers and terminal cleanup.
 */
export function createConversation(data: MobileData, commands: MobileCommands, assertCurrent: () => void): {
  call(path: string, method: string, args: unknown[], signal: AbortSignal): unknown
  listen(path: string, event: string, arg: unknown, emit: Listener): () => void
  dispose(): void
} {
  const connectionId = randomUUID()
  const subscriptions = new Map<string, Subscription>()
  const listeners = new Map<Listener, string>()
  let clientId: string | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let immediate: ReturnType<typeof setTimeout> | undefined

  function snapshot(path: string, sessionId: string, logEpoch: string, seq: number) {
    const view = commands.read(path, sessionId)
    return conversationSnapshot(view.session, view.model, logEpoch, seq, view.draft, data.models().find(m => m.id === view.model))
  }
  function poll() {
    for (const [subscriptionId, sub] of subscriptions) {
      try {
        assertCurrent()
        const sinks = [...listeners].filter(([, path]) => path === sub.path)
        if (!sinks.length) continue
        const current = snapshot(sub.path, sub.sessionId, sub.logEpoch, 0)
        const digest = createHash('sha256').update(JSON.stringify(current)).digest('hex')
        if (sub.delivery === DeliveryKind.Online && digest === sub.digest) continue
        if (sub.digest !== digest) sub.seq++
        const frame = packFrame('conversation/' + sub.sessionId, subscriptionId, ++sub.ordinal,
          sub.delivery, { ...current, seq: sub.seq, revision: sub.seq }, sub.seq)
        sub.digest = digest
        sub.delivery = DeliveryKind.Online
        for (const [emit] of sinks) emit(frame)
      } catch (_error) {
        subscriptions.delete(subscriptionId)
      }
    }
    if (!subscriptions.size || !listeners.size) stopTimer()
  }
  function stopTimer() {
    clearInterval(timer)
    clearTimeout(immediate)
    timer = immediate = undefined
  }
  function schedule() {
    if (!subscriptions.size || !listeners.size) return
    timer ??= setInterval(poll, 750)
    // ACKs must become observable before the first projection or recovery frame.
    immediate ??= setTimeout(() => { immediate = undefined; poll() }, 0)
  }

  function listen(path: string, event: string, arg: unknown, emit: Listener) {
    assertCurrent()
    checkTarget(arg, path)
    if (event !== Conversation.Event) throw new MobileError('Unsupported event')
    listeners.set(emit, path)
    schedule()
    return () => {
      listeners.delete(emit)
      if (![...listeners.values()].includes(path)) {
        for (const [key, sub] of subscriptions) if (sub.path === path) subscriptions.delete(key)
      }
      if (!listeners.size) stopTimer()
    }
  }

  function call(path: string, method: string, args: unknown[], signal: AbortSignal) {
    const check = () => {
      signal.throwIfAborted()
      assertCurrent()
    }
    // A lost connection blocks delivery without changing a committed command's receipt.
    const deliver = <T>(receipt: T) => {
      check()
      return receipt
    }
    check()
    const [params] = args
    if (method === Conversation.Hello) return {
      kind: 'hello', protocolVersion, connectionId, clientMode: 'web-remote-replayable',
      deliveryProfile: 'replayable', serverTime: Date.now(), auth: {},
      capabilities: { nativeDialogs: false, localTerminal: false, binaryFrames: false, compression: 'none' },
    }
    if (method === Conversation.Connect) {
      const next = client.parse(params).clientId
      if (clientId && clientId !== next) throw new MobileError('Client changed')
      clientId = next
      return
    }
    checkTarget(params, path)
    if (method === Conversation.Initialize) return { available: true, workspaceKey: path }
    if (!clientId) throw new MobileError('Handshake required')
    switch (method) {
      case Conversation.Send: {
        const { projectId, envelope } = send.parse(params)
        if (projectId && !data.workspaces().some(w => w.workspacePath === path && w.projectId === projectId)) {
          throw new MobileError('Project unavailable')
        }
        return commands.send(path, clientId, envelope, check).finally(schedule).then(deliver)
      }
      case Conversation.Query: return commands.query(path, clientId, params).then(deliver)
      case Conversation.Subscribe: {
        const { sessionId } = target.parse(params)
        commands.read(path, sessionId)
        for (const [key, prior] of subscriptions) {
          if (prior.sessionId === sessionId && prior.path === path) subscriptions.delete(key)
        }
        if (subscriptions.size >= 12) throw new MobileError('Subscription limit')
        const subscriptionId = randomUUID()
        const logEpoch = randomUUID()
        subscriptions.set(subscriptionId, { path, sessionId, seq: 0, ordinal: 0, delivery: DeliveryKind.Initial, logEpoch })
        schedule()
        return { ack: { subscriptionId, logEpoch, mode: 'snapshot' } }
      }
      case Conversation.Resync:
      case Conversation.Unsubscribe: {
        const { subscriptionId } = subscribe.parse(params)
        const sub = subscriptions.get(subscriptionId)
        if (!sub || sub.path !== path) throw new MobileError('Subscription unavailable')
        if (method === Conversation.Unsubscribe) {
          subscriptions.delete(subscriptionId)
          if (!subscriptions.size) stopTimer()
          return
        }
        sub.delivery = DeliveryKind.Recovery
        schedule()
        return { ack: { subscriptionId, logEpoch: sub.logEpoch, mode: 'snapshot' } }
      }
      case Conversation.Rows:
      case Conversation.Plans: {
        const { sessionId } = target.parse(params)
        const sub = [...subscriptions.values()].find(s => s.path === path && s.sessionId === sessionId)
        if (!sub) throw new MobileError('Subscription unavailable')
        const { seq: atSeq, logEpoch: atLogEpoch } = sub
        const current = snapshot(path, sessionId, atLogEpoch, atSeq)
        if (method === Conversation.Plans) return { plans: [] as never[], atSeq, atLogEpoch }
        const { beforeRowId, limit } = range.parse(params)
        const visible = current.rows.window.filter(row => beforeRowId === undefined || row.rowId < beforeRowId)
        return { rows: visible.slice(-limit), atSeq, atRevision: atSeq, atLogEpoch, hasMore: visible.length > limit }
      }
      default: throw new MobileError('Unsupported method')
    }
  }

  return {
    call, listen,
    dispose() {
      stopTimer()
      listeners.clear()
      subscriptions.clear()
    },
  }
}
