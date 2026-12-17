/** Expert catalog, account-specific activation and shared recall confirmation. */
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ExpertOffer, ExpertProblem } from '@deepseek-ai/dsh-uwork-experts/types'
import type {} from '@deepseek-ai/dsh-uwork-experts/remote'

interface State {
  readonly online: boolean
  readonly items: readonly ExpertOffer[]
  readonly defaultWorkspaceId?: WorkspaceId | undefined
  readonly pending?: string
  readonly failure?: ExpertProblem | 'workspace'
}

type RecallState =
  | { phase: 'closed' | 'loading' }
  | { phase: 'confirm' | 'saving'; offer: ExpertOffer }
  | { phase: 'error'; reason: ExpertProblem | 'recallUnknown' | 'recalledNavigation' }

/** One confirmation for both the library and the conversation picker. */
export interface RecallFace {
  readonly hooks: { readonly recallState: HostObservable<RecallState> }
  readonly close: () => void
  readonly confirm: () => void
  readonly chinese: () => boolean
}

/** Observable workspace and catalog data with narrow navigation actions. */
export interface ExpertFace {
  readonly hooks: {
    readonly experts: HostObservable<State>
    readonly projects: HostObservable<WorkspaceSnapshot>
    readonly history: HostObservable<SessionListState>
  }
  readonly load: (online: boolean) => void
  readonly recall: (offer: ExpertOffer) => void
  readonly install: (offer: ExpertOffer) => void
  readonly start: (offer: ExpertOffer, workspace: WorkspaceId, prompt?: string) => void
  readonly resume: (session: SessionId) => void
  readonly chinese: () => boolean
}

/** Suppress stale results when a new query or connection supersedes the previous one. */
export class ExpertController {
  private readonly store = createSnapshotStore<State>({ online: false, items: [] })
  private request?: AbortController
  private recallRequest?: AbortController
  private readonly recallState = createSnapshotStore<RecallState>({ phase: 'closed' })
  /** Confirmation state shared by the two entry points. */
  readonly dialog: RecallFace
  /** State and actions injected into the native panel. */
  readonly face: ExpertFace

  constructor(private readonly ctx: Context) {
    this.face = {
      hooks: { experts: this.store, projects: ctx.workspaces.list, history: ctx.sessions.list },
      load: (online) => { this.read(online) },
      recall: (offer) => {
        if (offer.preset && this.recallState.getSnapshot().phase === 'closed') {
          this.recallState.set({ phase: 'confirm', offer })
        }
      },
      install: (offer) => { this.install(offer) },
      start: (offer, workspace, prompt) => {
        if (!offer.preset || this.store.getSnapshot().pending) return
        ctx.uiWorkspace.startSession(workspace, {
          agentPreset: offer.preset, ...(prompt ? { prompt, whenDraftExists: 'keep' } : {}),
        })
      },
      resume: (id) => { ctx.uiWorkspace.openSession(id) },
      chinese: () => ctx.locale.getSnapshot().active === 'zh',
    }
    this.dialog = {
      hooks: { recallState: this.recallState },
      chinese: this.face.chinese,
      close: () => {
        if (this.recallState.getSnapshot().phase === 'saving') return
        this.recallRequest?.abort()
        this.recallState.set({ phase: 'closed' })
      },
      confirm: () => { void this.confirmRecall() },
    }
  }

  /**
   * Resolve the installed revision without switching conversations or fetching online offers.
   * @param preset - Account-scoped id selected in the picker.
   */
  async requestRecall(preset: string): Promise<void> {
    if (this.recallState.getSnapshot().phase !== 'closed') return
    const { signal } = this.recallRequest = new AbortController()
    this.recallState.set({ phase: 'loading' })
    const result = await this.ctx.remote.uworkExperts.list(false, signal).catch(() => undefined)
    if (signal.aborted) return
    const offer = result?.ok && result.value.experts.find(item => item.preset === preset)
    if (offer) this.recallState.set({ phase: 'confirm', offer })
    else {
      this.recallState.set({ phase: 'error', reason: result?.ok ? 'changed' : 'recallUnknown' })
      this.ctx.emit('agent-preset/roster-changed')
    }
  }

  private async confirmRecall(): Promise<void> {
    const state = this.recallState.getSnapshot()
    if (state.phase !== 'confirm') return
    const { preset, installedRevision } = state.offer
    if (!preset || installedRevision === undefined) {
      this.recallState.set({ phase: 'error', reason: 'changed' })
      return
    }
    const { signal } = this.recallRequest = new AbortController()
    const finish = (next: RecallState) => { if (!signal.aborted) this.recallState.set(next) }
    this.recallState.set({ phase: 'saving', offer: state.offer })
    const result = await this.ctx.remote.uworkExperts.recall(preset, installedRevision, signal).catch(() => undefined)
    if (signal.aborted) return
    if (!result?.ok) {
      const reason = result?.error.code === 'uwork-experts/failed' ? result.error.details.reason : 'recallUnknown'
      this.recallState.set({ phase: 'error', reason })
      if (reason === 'changed' || reason === 'recallUnknown') this.ctx.emit('agent-preset/roster-changed')
      return
    }
    const current = this.store.getSnapshot()
    this.request?.abort()
    const items = current.online ? current.items.map((item) => {
      if (item.preset !== preset) return item
      const { preset: _preset, installedRevision: _revision, ...card } = item
      return card
    }) : result.value.experts
    this.store.set({ online: current.online, items, defaultWorkspaceId: current.defaultWorkspaceId })
    this.ctx.emit('agent-preset/roster-changed')
    const selected = Object.values(this.ctx.sessions.list.getSnapshot().byId).find(row =>
      (row.retainedBy.mainView ?? 0) > 0 && row.projectionValues?.agentPreset === preset)
    if (selected) {
      try { await this.ctx.uiWorkspace.switchPreset(selected.id, 'standard') }
      catch (_error) {
        finish({ phase: 'error', reason: 'recalledNavigation' })
        return
      }
    }
    finish({ phase: 'closed' })
  }

  private read(online: boolean): void {
    if (this.recallState.getSnapshot().phase === 'saving') return
    if (this.store.getSnapshot().pending && this.store.getSnapshot().pending !== 'loading') return
    this.request?.abort()
    const { signal } = this.request = new AbortController()
    this.store.set({ online, items: [], pending: 'loading' })
    const failed = (failure: ExpertProblem) => { if (!signal.aborted) this.store.set({ online, items: [], failure }) }
    void Promise.all([
      this.ctx.remote.uworkExperts.list(online, signal),
      this.ctx.workspaces.initializeDefault(signal).catch(() => null),
    ]).then(([result, workspace]) => {
      if (signal.aborted) return
      if (result.ok) this.store.set({
        online, items: result.value.experts, defaultWorkspaceId: workspace?.workspaceId,
        ...(workspace === null ? { failure: 'workspace' } : {}),
      })
      else failed(result.error.code === 'uwork-experts/failed' ? result.error.details.reason : 'unavailable')
    }, () => { failed('unavailable') })
  }

  private install(offer: ExpertOffer): void {
    const current = this.store.getSnapshot()
    if (this.recallState.getSnapshot().phase !== 'closed' || current.pending || !current.items.some(row => row.id === offer.id && row.revision === offer.revision)) return
    const { online, items, defaultWorkspaceId } = current
    this.request?.abort()
    const { signal } = this.request = new AbortController()
    this.store.set({ online, items, defaultWorkspaceId, pending: offer.id })
    const failed = (failure: ExpertProblem) => { if (!signal.aborted) this.store.set({ online, items, defaultWorkspaceId, failure }) }
    void this.ctx.remote.uworkExperts.summon({ id: offer.id, revision: offer.revision, online }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) {
        this.store.set({ online, defaultWorkspaceId, items: items.map(row => row.id === offer.id ? result.value : row) })
        this.ctx.emit('agent-preset/roster-changed')
      } else failed(result.error.code === 'uwork-experts/failed' ? result.error.details.reason : 'unavailable')
    }, () => { failed('unavailable') })
  }

  /** Cancel any in-flight request on unload. */
  dispose(): void {
    this.request?.abort()
    this.recallRequest?.abort()
  }
}
