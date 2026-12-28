import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { ChannelType, decodeMessage, encodeMessage } from './wireCodec.ts'
import { type BridgeId, bridgeId, createFrames, FrameKind, matchesBridge } from './wireFrames.ts'

// UWork_frontend 33cede2c, packages/shared/src/web-remote-control.ts.
// Only verified, paired devices reach this adapter. No Electron channel is exposed.
/** One project this employee may address on the paired computer. */
export interface MobileWorkspace {
  workspacePath: string
  label: string
  projectId?: string
}

/** Bounded operations scoped to one verified terminal and one open project. */
export interface MobileWireHost {
  deviceSid: string
  send(payload: Record<string, unknown>): boolean | void
  workspaces(): MobileWorkspace[]
  taskWorkspace(taskId: string): string | undefined
  call(this: void, workspacePath: string, channel: string, method: string, args: unknown[], signal: AbortSignal): unknown
  listen?(workspacePath: string, channel: string, event: string, arg: unknown, emit: (data: unknown) => void): () => void
}

/** Control frames supported by the deployed mobile workbench. */
export const MobilePayload = {
  Bootstrap: 'bootstrap-request', Bootstrapped: 'bootstrap-response',
  List: 'workspace-list-request', Listed: 'workspace-list-response', Updated: 'workspace-list-updated',
  Open: 'workspace-bridge-open', Ready: 'workspace-bridge-ready', Failed: 'workspace-bridge-error',
  Degraded: 'bridge-degraded', Platform: 'platform-request', PlatformResult: 'platform-response',
  Reconnect: 'workspace-reconnect-request', Reconnected: 'workspace-reconnect-response',
  RequestView: 'mobile-task-view-request', View: 'mobile-view-state-update',
} as const
const local = 'local'
const requestId = z.string().trim().min(1).max(256)
const workspaceKey = z.string().min(1).max(32768)
const openRequest = bridgeId.extend({
  requestId, workspaceKey,
  taskId: requestId.optional(), taskHostId: requestId.optional(), fileTreeTaskId: requestId.optional(),
  project: z.object({
    projectId: requestId.nullable(), hostId: requestId.optional(),
    draftId: z.uuid().optional(), reuseDraft: z.boolean().optional(),
  }).strict().optional(),
})
type OpenRequest = z.infer<typeof openRequest>

// The phone page defines these empty capabilities when native features are absent.
// Never forward MCP configuration, local filesystem writes or terminal access.
const platformResults = new Map<string, unknown>([
  ['isDockerAvailable', false], ['listWSLDistros', []], ['listDockerContainers', []],
  ['listSSHConfigAliases', []], ['loadMcpFromUserDirectory', { servers: [] }],
  ['migrateLegacyCommonMcp', { servers: {}, totalCount: 0, importedCount: 0, skippedCount: 0 }],
])

function resolveWorkspace(host: MobileWireHost, request: OpenRequest) {
  const { taskId, fileTreeTaskId, project, taskHostId } = request
  const task = taskId ?? fileTreeTaskId
  if ((taskId && fileTreeTaskId) || (fileTreeTaskId && !taskHostId)
    || (taskHostId && (!task || taskHostId !== local))) return
  const workspaces = host.workspaces()
  if (project) {
    if (task || (project.hostId && project.hostId !== local)
      || (project.draftId && project.projectId !== null) || (project.reuseDraft && !project.draftId)) return
    return project.projectId === null ? workspaces[0] : workspaces.find(w => w.projectId === project.projectId)
  }
  const path = task ? host.taskWorkspace(task) : request.workspaceKey
  if (!taskHostId && path !== request.workspaceKey) return
  return workspaces.find(w => w.workspacePath === path)
}

function openBridge(host: MobileWireHost, identity: BridgeId, { workspacePath: path, projectId }: MobileWorkspace, initialTaskId?: string) {
  let closed = false
  const live = () => !closed
  const matches = (workspace: MobileWorkspace) => workspace.workspacePath === path && workspace.projectId === projectId
  let initialized = false
  let readyRetry: NodeJS.Timeout | undefined
  const active = new Map<number, () => void>()
  const frames = createFrames(identity, packet => host.send(packet), degrade)
  function dispose() {
    if (closed) return
    closed = true
    clearTimeout(readyRetry)
    frames.dispose()
    for (const stop of active.values()) {
      try { stop() } catch (_error) { /* Also detach the remaining subscriptions. */ }
    }
    active.clear()
  }
  function degrade() {
    if (closed) return
    dispose()
    host.send({ ...identity, zcode_type: MobilePayload.Degraded, reason: 'rpc-transport-fault' })
  }
  function respond(header: number[], value?: unknown) {
    if (closed) return
    try { frames.sendMessage(encodeMessage(header, value)) } catch (_error) { degrade() }
  }
  function dispatch(message: Buffer) {
    // A first input can arrive without a project id before the next catalog refresh.
    if (!host.workspaces().some(matches)) { degrade(); return }
    const { header, value } = decodeMessage(message)
    const [type, id, channel, method] = header
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) { degrade(); return }
    if (type === ChannelType.Cancel || type === ChannelType.Unlisten) {
      const stop = active.get(id)
      active.delete(id)
      stop?.()
      return
    }
    if (header.length !== 4 || active.has(id) || active.size >= 512
      || typeof channel !== 'string' || !channel || channel.length > 128
      || typeof method !== 'string' || !method || method.length > 256) { degrade(); return }
    if (type === ChannelType.Listen) {
      let unsubscribe: (() => void) | undefined
      const stop = () => unsubscribe?.()
      active.set(id, stop)
      try {
        unsubscribe = host.listen?.(path, channel, method, value, (data) => {
          if (active.get(id) === stop) respond([ChannelType.Event, id], data)
        })
        if (!unsubscribe) active.delete(id)
        else if (active.get(id) !== stop) unsubscribe()
      } catch (_error) {
        // EventListen has no result. A missing optional event must not break other channels.
        active.delete(id)
      }
      return
    }
    if (type !== ChannelType.Call || (value !== undefined && !Array.isArray(value))) { degrade(); return }
    const controller = new AbortController()
    active.set(id, () => { controller.abort() })
    // Start the handler synchronously to preserve order relative to cancellation and event subscriptions.
    void (async () => {
      try {
        const result = await host.call(path, channel, method, Array.isArray(value) ? value : [], controller.signal)
        if (!controller.signal.aborted) respond([ChannelType.Success, id], result)
      } catch (_error) {
        if (!controller.signal.aborted) {
          respond([ChannelType.Error, id], { name: 'Error', message: 'Desktop request unavailable' })
        }
      } finally {
        if (!controller.signal.aborted) active.delete(id)
      }
    })()
  }

  function ready(request: OpenRequest, attempts = 0): boolean {
    if (closed) return false
    clearTimeout(readyRetry)
    const sent = host.send({ ...identity, zcode_type: MobilePayload.Ready, requestId: request.requestId,
      bridge: { ...identity, kind: local, workspaceKey: path, workspacePath: path, initialTaskId } })
    // The web app installs its ChannelClient only after accepting bridge-ready.
    // A busy relay must never release the initialization frame ahead of it.
    if (sent === false) {
      if (attempts >= 100) degrade()
      else if (live()) readyRetry = setTimeout(() => ready(request, attempts + 1), 100)
    } else if (initialized) frames.replay()
    else {
      initialized = true
      respond([ChannelType.Initialize])
    }
    return true
  }
  return {
    identity, path, matches, initialTaskId, dispose, degrade, ready,
    receive(payload: Record<string, unknown>) {
      if (closed || !initialized) return
      try {
        const message = frames.receive(payload)
        if (message && live()) dispatch(message)
      } catch (_error) { degrade() }
    },
  }
}

/** Connection lifetime, inbound frames and authorized workspace updates. */
export interface MobileWire {
  receive(this: void, payload: unknown): void
  updateWorkspaces(this: void): void
  dispose(): void
}

/**
 * Handle desktop discovery and one selected local workspace bridge.
 * @param host - Capabilities for the current terminal.
 * @returns Bridge routing and cleanup.
 */
export function createMobileWire(host: MobileWireHost): MobileWire {
  let disposed = false
  let current: ReturnType<typeof openBridge> | undefined
  let view: { activeWorkspaceKey: string; activeTaskId: string | undefined; updatedAt: number } | undefined
  const epoch = randomUUID()
  const list = () => {
    const available = host.workspaces()
    if (current && !available.some(current.matches)) {
      view = undefined
      current.degrade()
    }
    const workspaces = available.map(({ label, workspacePath }) => ({ label, workspacePath, kind: local }))
    return {
      workspaces,
      activeWorkspaceKey: view?.activeWorkspaceKey ?? workspaces[0]?.workspacePath,
      activeTaskId: view?.activeTaskId,
    }
  }

  function open(payload: Record<string, unknown>) {
    const result = openRequest.safeParse(payload)
    const identity = bridgeId.safeParse(payload)
    if (!identity.success) return
    const fail = () => host.send({ ...identity.data, zcode_type: MobilePayload.Failed,
      requestId: payload.requestId, reason: 'workspace-closed', error: 'Workspace unavailable' })
    if (!result.success) return fail()
    const request = result.data
    const target = resolveWorkspace(host, request)
    if (!target) return fail()
    if (current && matchesBridge(current.identity, payload)) {
      if (!current.matches(target) || current.initialTaskId !== request.taskId
        || !current.ready(request)) fail()
      return
    }
    if (current?.identity.bridgeGeneration !== undefined
      && (request.bridgeGeneration ?? -1) <= current.identity.bridgeGeneration) return fail()
    current?.dispose()
    view = { activeWorkspaceKey: target.workspacePath, activeTaskId: request.taskId, updatedAt: Date.now() }
    current = openBridge(host, identity.data, target, request.taskId)
    current.ready(request)
  }

  host.send({ zcode_type: MobilePayload.RequestView, epoch })
  return {
    receive(input) {
      if (disposed || !input || typeof input !== 'object') return
      const payload = input as Record<string, unknown>
      const { zcode_type: type, requestId: id, method } = payload
      if (type === FrameKind.Data || type === FrameKind.Ack) {
        current?.receive(payload)
        return
      }
      if (type === MobilePayload.View) {
        const state = z.object({ activeWorkspaceKey: workspaceKey, activeTaskId: requestId.optional() })
          .safeParse(payload.viewState)
        if (state.success && state.data.activeWorkspaceKey === current?.path
          && (!state.data.activeTaskId || host.taskWorkspace(state.data.activeTaskId) === current.path)) {
          view = { activeWorkspaceKey: current.path, activeTaskId: state.data.activeTaskId, updatedAt: Date.now() }
        }
        return
      }
      if (!requestId.safeParse(id).success) return
      switch (type) {
        case MobilePayload.Bootstrap: {
          const { workspaces, activeWorkspaceKey } = list()
          host.send({ zcode_type: MobilePayload.Bootstrapped, requestId: id, success: true, result: {
            windowControlSessionId: host.deviceSid, mobileTaskViewEpoch: epoch, workspaces,
            initialViewState: activeWorkspaceKey ? { activeWorkspaceKey, updatedAt: Date.now() } : undefined,
            mobileViewState: activeWorkspaceKey === view?.activeWorkspaceKey ? view : undefined,
          } })
          break
        }
        case MobilePayload.List:
          host.send({ zcode_type: MobilePayload.Listed, requestId: id, success: true, result: list() })
          break
        case MobilePayload.Open:
          open(payload)
          break
        case MobilePayload.Platform:
          if (typeof method === 'string') {
            host.send({ zcode_type: MobilePayload.PlatformResult, requestId: id, method,
              ...(platformResults.has(method) ? { success: true, result: platformResults.get(method) }
                : { success: false, error: 'Desktop capability unavailable' }) })
          }
          break
        case MobilePayload.Reconnect:
          host.send({ zcode_type: MobilePayload.Reconnected, requestId: id, workspaceKey: payload.workspaceKey,
            success: false, error: 'Remote workspace unavailable' })
          break
      }
    },
    updateWorkspaces() {
      if (disposed) return
      const result = list()
      host.send({ zcode_type: MobilePayload.Updated, result })
    },
    dispose() {
      disposed = true
      current?.dispose()
      current = undefined
      view = undefined
    },
  }
}
