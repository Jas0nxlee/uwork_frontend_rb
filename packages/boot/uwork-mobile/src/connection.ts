import { CatalogChannel, createCatalog, isCatalogAgentMethod } from './catalog.ts'
import type { MobileCommands } from './commands.ts'
import { Conversation, createConversation } from './conversation.ts'
import type { MobileRuntime } from './data.ts'
import type { Relay } from './relay.ts'
import { createMobileWire, type MobileWire } from './wire.ts'

/**
 * Route only approved RPC channels from an authenticated terminal.
 * @param relay - Authenticated transport.
 * @param assertCurrent - Reject a stale terminal or expired identity.
 * @param data - Authorized, in-memory desktop views.
 * @param commands - Command history for this opt-in.
 * @returns Terminal-specific subscriptions and lifetime controls.
 */
export function connectMobile(relay: Relay, assertCurrent: () => void, data: MobileRuntime, commands: MobileCommands): MobileWire {
  const catalog = createCatalog(data)
  const conversation = createConversation(data, commands, assertCurrent)
  const isConversation = (channel: string, method: string) =>
    channel === CatalogChannel.Agent && !isCatalogAgentMethod(method)
  const wire = createMobileWire({
    deviceSid: relay.deviceSid,
    send: payload => relay.send(payload),
    workspaces: data.workspaces,
    taskWorkspace: id => data.sessions().find(s => s.id === id)?.cwd,
    async call(path, channel, method, args, signal) {
      assertCurrent()
      const request = args[0]
      if (channel === CatalogChannel.Agent && method === Conversation.Subscribe && request
        && typeof request === 'object' && 'sessionId' in request && typeof request.sessionId === 'string') {
        await data.prepare?.(path, request.sessionId)
        assertCurrent()
      }
      return isConversation(channel, method)
        ? conversation.call(path, method, args, signal)
        : catalog.call(path, channel, method, args)
    },
    listen(path, channel, event, arg, emit) {
      assertCurrent()
      return isConversation(channel, event)
        ? conversation.listen(path, event, arg, emit)
        : catalog.listen(path, channel, event, arg, emit)
    },
  })
  return {
    receive: wire.receive,
    updateWorkspaces: wire.updateWorkspaces,
    dispose() {
      wire.dispose()
      conversation.dispose()
      catalog.dispose()
    },
  }
}
