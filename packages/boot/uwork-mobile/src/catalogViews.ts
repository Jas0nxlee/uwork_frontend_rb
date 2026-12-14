import { MobileError, CoworkSessionStatusValue as Status, UWORK_PROVIDER_ID } from './protocol.ts'
import { z } from 'zod'

import { truncateRedactedChars } from './redact.ts'
import type { MobileData } from './data.ts'

const Availability = 'online'
const ListKind = { Pinned: 'pinned', Active: 'active', Timeline: 'timeline', Archived: 'archived' } as const
const Sort = { Created: 'created', Updated: 'updated' } as const
const NoReasoning = 'none'
/** The only supported target is the paired desktop. */
export const Local = 'local'
const localTarget = z.object({
  hostId: z.literal(Local).optional(),
  sourceServerId: z.never().optional(),
  remoteSessionId: z.never().optional(),
  workspaceIdentity: z.never().optional(),
  workspacePath: z.string().min(1).optional(),
})
const address = localTarget.extend({ taskId: z.string().min(1) })
const query = z.object({
  kind: z.enum(ListKind),
  workspaceScopes: z.array(localTarget.extend({ workspacePath: z.string().min(1) })).optional(),
  sortBy: z.enum(Sort).default(Sort.Updated),
  search: z.string().optional(),
  limit: z.number().int().nonnegative().optional(),
})

/**
 * Reject foreign hosts and workspaces before reading task data.
 * @param arg - Untrusted request fields.
 * @param path - Canonical workspace path selected on the desktop.
 */
export function checkTarget(arg: unknown, path: string): void {
  const { workspacePath } = localTarget.parse(arg ?? {})
  if (workspacePath && workspacePath !== path) throw new MobileError('Workspace unavailable')
}

type Workspaces = ReturnType<MobileData['workspaces']>
/**
 * List each authorized project with only its local root.
 * @param workspaces - Authorized local projects.
 * @returns Ordered mobile project records.
 */
export function projects(workspaces: Workspaces): object[] {
  return workspaces.map(({ projectId, label, workspacePath }, position) => ({
    id: projectId, hostId: Local, name: label, nameOverridden: false, position,
    roots: [{ rootPath: workspacePath, position: 0, isPrimary: true }],
    pinned: false, deleted: false, createdAt: 0, updatedAt: 0, primaryRootStatus: 'available',
  }))
}

/**
 * Report availability for authorized local projects.
 * @param workspaces - Authorized local projects.
 * @returns Mobile workspace connection records.
 */
export function workspaceFacts(workspaces: Workspaces): object[] {
  return workspaces.map(({ workspacePath }) => ({
    workspacePath, sourceAvailability: Availability, connectionState: Availability,
  }))
}

// Project only the fields the mobile UI needs. Keep agent IDs, goals and task contents local.
/**
 * Select direct desktop tasks and redact their titles.
 * @param data - Authorized, in-memory desktop views.
 * @param workspaces - Authorized local projects.
 * @returns Mobile task rows for the selected projects.
 */
export function taskRows(data: MobileData, workspaces: Workspaces): Rows {
  const allowed = new Set(workspaces.map(w => w.workspacePath))
  return data.sessions().flatMap(({ id, title, cwd, createdAt, updatedAt, status, pinned }) => {
    if (!cwd || !allowed.has(cwd)) return []
    const address = { workspacePath: cwd, taskId: id }
    return [{
      address,
      meta: {
        ...address, traceId: id, title: truncateRedactedChars(title, 512), createdAt, updatedAt, mode: 'build',
        ...(status === Status.Idle ? {} : { status }),
      },
      membership: { pinned, archived: false, active: true },
      sourceAvailability: Availability, liveStatus: status,
      ...(status === Status.Running
        ? { activity: { phase: status, lastActivityAt: updatedAt, hasBackgroundWork: false } } : {}),
    }]
  })
}

type Address = { taskId: string; workspacePath: string }
type Rows = {
  address: Address
  meta: Address & { traceId: string; title: string; createdAt: number; updatedAt: number; mode: string; status?: string }
  membership: { pinned: boolean; archived: boolean; active: boolean }
  sourceAvailability: string
  liveStatus: string
  activity?: { phase: string; lastActivityAt: number; hasBackgroundWork: boolean }
}[]
/**
 * Project the current session index for one mobile workspace.
 * @param rows - Visible task summaries.
 * @param workspaceId - Canonical workspace path selected on the desktop.
 * @returns An index containing the workspace id and session summaries.
 */
export function sessionIndex(rows: Rows, workspaceId: string): object {
  const sessions = rows.map(({ meta, liveStatus }) => ({
    workspaceId, sessionId: meta.taskId, title: meta.title, createdAt: meta.createdAt,
    lastActivityAt: meta.updatedAt, sessionEnded: liveStatus === Status.Completed, hasBackgroundWork: false,
    phase: liveStatus === Status.Idle || liveStatus === Status.Completed ? 'completedSuccess' : liveStatus,
  }))
  return { workspaceId, sessions }
}

/**
 * Resolve task metadata by both id and directory.
 * @param rows - Visible task summaries.
 * @param input - Untrusted task address.
 * @param path - Canonical workspace path selected on the desktop.
 * @returns Metadata, or null for an unknown address.
 */
export function taskMeta(rows: Rows, input: unknown, path: string): Rows[number]['meta'] | null {
  const { taskId, workspacePath } = address.parse(input)
  return rows.find(({ meta }) => meta.taskId === taskId && meta.workspacePath === (workspacePath ?? path))?.meta ?? null
}

/**
 * Apply requested filters, order and pagination to the authorized list.
 * @param rows - Visible task summaries.
 * @param input - Mobile task query.
 * @param controller - Include live availability for the controller channel.
 * @returns Paged matches and counts.
 */
export function taskList(rows: Rows, input: unknown, controller: boolean): { items: object[]; total: number; hasMore: boolean } {
  const { workspaceScopes, sortBy, kind, search, limit } = query.parse(input)
  const allowed = workspaceScopes && new Set(workspaceScopes.map(w => w.workspacePath))
  const needle = search?.trim().toLowerCase()
  const field = sortBy === Sort.Created ? 'createdAt' : 'updatedAt'
  const matches = rows.filter(({ meta, membership }) => {
    if (allowed && !allowed.has(meta.workspacePath)) return false
    if (needle && !meta.title.toLowerCase().includes(needle)) return false
    return kind === ListKind.Active || (membership.pinned ? kind === ListKind.Pinned : kind === ListKind.Timeline)
  }).sort((a, b) => b.meta[field] - a.meta[field])
  const items = matches.slice(0, limit).map(({ meta, sourceAvailability, liveStatus, activity }) =>
    controller ? { ...meta, sourceAvailability, liveStatus, activity } : meta)
  return { items, total: matches.length, hasMore: items.length < matches.length }
}

/**
 * Associate visible tasks with their owning workspaces.
 * @param data - Authorized, in-memory desktop views.
 * @param workspaces - Authorized local projects.
 * @returns The local project tree.
 */
export function projectTree(data: MobileData, workspaces: Workspaces): object {
  const byPath = new Map(workspaces.map(w => [w.workspacePath, w.projectId]))
  const tasks = taskRows(data, workspaces).map(({ meta, membership }) => ({
    ...meta, hostId: Local, projectId: byPath.get(meta.workspacePath), pinned: membership.pinned, archived: false,
  }))
  return { projects: projects(workspaces), tasks, deletedTasks: [] as const }
}

const requestedView = z.object({
  selection: z.object({
    providerId: z.string(), modelId: z.string(),
    options: z.object({ reasoningLevel: z.string().optional() }).optional(),
  }).nullable().optional(),
})

/**
 * Expose managed model capabilities and validate the requested reasoning level.
 * @param data - Authorized, in-memory desktop views.
 * @param input - Optional mobile model selection.
 * @returns Managed provider and selection details.
 */
export function modelView(data: MobileData, input?: unknown): {
  providers: object[]
  preferredSelection: object | null
  effectiveSelection?: object | null
  selectionIssue?: string
} {
  const { selection } = requestedView.parse(input ?? {})
  const providerId = UWORK_PROVIDER_ID
  const allowed = data.models()
  const preferredId = data.defaultModel()
  const preferred = allowed.find(m => m.id === preferredId) ?? allowed[0]
  const preferredSelection = preferred ? {
    providerId, modelId: preferred.id, options: { reasoningLevel: preferred.thinkingConfig?.defaultLevel ?? NoReasoning },
  } : null
  const models = allowed.map(m => ({
    modelId: m.id,
    config: {
      properties: {
        contextWindow: m.contextWindow, supportsToolCall: true,
        inputFormat: {
          supportsText: true, supportsImage: !!m.supportsImage,
          supportsAudio: false, supportsVideo: false, supportsPdf: false,
        },
        outputFormat: { supportsText: true },
      },
      optionSpecs: {
        maxOutputTokens: { max: m.maxTokens },
        reasoningLevel: { values: m.thinkingConfig?.options.map(o => o.level) ?? [NoReasoning] },
      },
    },
  }))
  const providers = models.length ? [{
    providerId, providerName: 'UCAS', templateId: 'ucas', config: { api: { type: 'openai-chat-completions' } }, models,
  }] : []
  const view = { providers, preferredSelection }
  if (selection === undefined) return view
  const issue = (selectionIssue: string): typeof view & { effectiveSelection: null; selectionIssue: string } =>
    ({ ...view, effectiveSelection: null, selectionIssue })
  if (!selection) return issue('selection-missing')
  if (selection.providerId !== providerId) return issue('provider-not-found')
  const model = models.find(m => m.modelId === selection.modelId)
  if (!model) return issue('model-not-found')
  const level = selection.options?.reasoningLevel
  if (!level) return issue('reasoning-level-missing')
  if (!model.config.optionSpecs.reasoningLevel.values.some(value => value === level)) return issue('reasoning-level-not-supported')
  return { ...view, effectiveSelection: selection }
}
