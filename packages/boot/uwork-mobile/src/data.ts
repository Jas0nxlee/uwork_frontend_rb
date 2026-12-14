import {
  MobileError, AgentId, CoworkSessionSource, CoworkSessionStatusValue, DshPermissionPreset,
  type ModelThinkingLevel, UWORK_PROVIDER_ID, type UworkModel, type CoworkSessionSummary, type CoworkSession,
} from './protocol.ts'
import { isAbsolute } from 'node:path'

/** Display-only authorized project, conversation and model lists. */
export interface MobileData {
  workspaces(this: void): { workspacePath: string; label: string; projectId: string }[]
  sessions(): CoworkSessionSummary[]
  models(): UworkModel[]
  defaultModel(): string
}

interface Permit {
  draftId?: string
  assertCurrent(): void
}

interface Turn {
  submissionId: string
  prompt: string
}

/** Desktop methods that resolve actual ownership before admitting writes. */
export interface MobileDesktop {
  store(): {
    getSession(id: string, limit: number): CoworkSession | null
    listSessions(): CoworkSessionSummary[]
  }
  projects(): ReturnType<MobileData['workspaces']>
  prepare?(this: void, path: string, id: string): Promise<void>
  canView(id: string): boolean
  defaultModel(): string
  permission(id?: string): DshPermissionPreset
  start(input: Turn & {
    cwd: string
    agentId: string
    modelOverride: string
    thinkingLevel?: ModelThinkingLevel | undefined
  }, permit: Permit): Promise<{ success: boolean }>
  resume(input: Turn & { sessionId: string }, permit: Permit): Promise<{ success: boolean }>
  stop(id: string, check: () => void): Promise<boolean> | void
}

const prefix = UWORK_PROVIDER_ID + '/'
const safePermission = (permission: DshPermissionPreset) =>
  permission === DshPermissionPreset.WorkspaceWrite || permission === DshPermissionPreset.ReadOnly
const eligible = (s: CoworkSessionSummary) => s.agentId === AgentId.Main && !!s.cwd && isAbsolute(s.cwd)
  && !s.imPlatform && !s.parentSessionId && !s.scheduledTaskId && (!s.source || s.source === CoworkSessionSource.Desktop)

/**
 * Require approved project paths, managed models and safe permissions for mobile operations.
 * @param desktop - Employee-bound desktop adapter.
 * @param models - Current approved model capabilities.
 * @param changed - Notify the view after accepting a prompt.
 * @returns Guarded mobile operations.
 */
export function createMobileData(desktop: MobileDesktop, models: () => UworkModel[], changed: (id: string) => void): MobileRuntime {
  const sessions = () => {
    const store = desktop.store()
    return store.listSessions().filter(eligible).slice(0, 100)
  }
  const workspaces = () => desktop.projects().filter(item => isAbsolute(item.workspacePath))
  const defaultModel = () => {
    const ref = desktop.defaultModel()
    const available = models()
    return available.find(m => prefix + m.id === ref)?.id ?? available[0]?.id ?? ''
  }
  function session(path: string, id: string, limit = 60) {
    const stored = desktop.canView(id) && desktop.store().getSession(id, limit)
    if (!stored || stored.cwd !== path || !eligible(stored) || !workspaces().some(w => w.workspacePath === path)) throw new MobileError('Task unavailable')
    return stored
  }

  async function submit(path: string, id: string, draft: boolean, turn: Turn, model: string,
    check: () => void, thinkingLevel?: ModelThinkingLevel) {
    const assertCurrent = () => {
      check()
      const available = models().find(m => m.id === model)
      if (!available || !workspaces().some(w => w.workspacePath === path)
        || !safePermission(desktop.permission(id))
        || (thinkingLevel && !available.thinkingConfig?.options.some(o => o.level === thinkingLevel))) {
        throw new MobileError('Turn unavailable')
      }
      if (!draft || desktop.canView(id)) {
        const stored = session(path, id, 0)
        if (stored.modelPresetId || (stored.modelOverride || desktop.defaultModel()) !== prefix + model
          || (thinkingLevel && (stored.thinkingLevel || available.thinkingConfig?.defaultLevel) !== thinkingLevel)) {
          throw new MobileError('Session model changed')
        }
      }
    }
    assertCurrent()
    if (!draft && session(path, id, 0).status === CoworkSessionStatusValue.Running) throw new MobileError('Task busy')
    const result = draft
      ? await desktop.start({ ...turn, cwd: path, agentId: AgentId.Main, modelOverride: prefix + model, thinkingLevel },
        { draftId: id, assertCurrent })
      : await desktop.resume({ ...turn, sessionId: id }, { assertCurrent })
    check()
    if (!result.success) throw new MobileError('Turn unavailable')
    changed(id)
  }
  async function stop(path: string, id: string, expected: string, check: () => void) {
    const assertCurrent = () => {
      check()
      const stored = session(path, id)
      if (stored.status !== CoworkSessionStatusValue.Running ||
        (stored.foregroundExecutionId !== undefined && stored.foregroundExecutionId !== expected) ||
        stored.messages.filter(m => m.type === 'user').at(-1)?.id !== expected) throw new MobileError('Turn changed')
    }
    assertCurrent()
    if (await desktop.stop(id, assertCurrent) === false) throw new MobileError('Stop unavailable')
  }
  return { workspaces, sessions, models, defaultModel, session, submit, stop, prepare: desktop.prepare }
}

/** Read and write operations after workspace, model and permission validation. */
export interface MobileRuntime extends MobileData {
  session(path: string, id: string, limit?: number): CoworkSession
  submit(path: string, id: string, draft: boolean, turn: Turn, model: string,
    check: () => void, thinkingLevel?: ModelThinkingLevel): Promise<void>
  stop(path: string, id: string, expected: string, check: () => void): Promise<void>
  prepare: MobileDesktop['prepare']
}
