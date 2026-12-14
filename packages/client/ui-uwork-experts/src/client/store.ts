/** One cancellable catalog read and at most one explicitly confirmed installation per panel. */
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
  readonly pending?: string
  readonly failure?: ExpertProblem | 'workspace'
}

/** Observable workspace and catalog data with narrow navigation actions. */
export interface ExpertFace {
  readonly hooks: {
    readonly experts: HostObservable<State>
    readonly projects: HostObservable<WorkspaceSnapshot>
    readonly history: HostObservable<SessionListState>
  }
  readonly load: (online: boolean) => void
  readonly install: (offer: ExpertOffer) => void
  readonly start: (offer: ExpertOffer, workspace?: WorkspaceId, prompt?: string) => void
  readonly resume: (session: SessionId) => void
  readonly chinese: () => boolean
}

/** Suppress stale results when a new query or connection supersedes the previous one. */
export class ExpertController {
  private readonly store = createSnapshotStore<State>({ online: false, items: [] })
  private request?: AbortController
  /** State and actions injected into the native panel. */
  readonly face: ExpertFace

  constructor(private readonly ctx: Context) {
    this.face = {
      hooks: { experts: this.store, projects: ctx.workspaces.list, history: ctx.sessions.list },
      load: (online) => { this.read(online) },
      install: (offer) => { this.install(offer) },
      start: (offer, workspace, prompt) => { void this.open(offer, workspace, prompt) },
      resume: (id) => { ctx.uiWorkspace.openSession(id) },
      chinese: () => ctx.locale.getSnapshot().active === 'zh',
    }
  }

  private read(online: boolean): void {
    if (this.store.getSnapshot().pending && this.store.getSnapshot().pending !== 'loading') return
    this.request?.abort()
    const { signal } = this.request = new AbortController()
    this.store.set({ online, items: [], pending: 'loading' })
    const failed = (failure: ExpertProblem) => { if (!signal.aborted) this.store.set({ online, items: [], failure }) }
    void this.ctx.remote.uworkExperts.list(online, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) this.store.set({ online, items: result.value.experts })
      else failed(result.error.code === 'uwork-experts/failed' ? result.error.details.reason : 'unavailable')
    }, () => { failed('unavailable') })
  }

  private install(offer: ExpertOffer): void {
    const current = this.store.getSnapshot()
    if (current.pending || !current.items.some(row => row.id === offer.id && row.revision === offer.revision)) return
    const { online, items } = current
    this.request?.abort()
    const { signal } = this.request = new AbortController()
    this.store.set({ online, items, pending: offer.id })
    const failed = (failure: ExpertProblem) => { if (!signal.aborted) this.store.set({ online, items, failure }) }
    void this.ctx.remote.uworkExperts.summon({ id: offer.id, revision: offer.revision, online }, signal).then((result) => {
      if (signal.aborted) return
      if (result.ok) this.store.set({ online, items: items.map(row => row.id === offer.id ? result.value : row) })
      else failed(result.error.code === 'uwork-experts/failed' ? result.error.details.reason : 'unavailable')
    }, () => { failed('unavailable') })
  }

  private async open(offer: ExpertOffer, project?: WorkspaceId, prompt?: string): Promise<void> {
    const current = this.store.getSnapshot()
    if (!offer.preset || current.pending) return
    try {
      const target = project ?? this.ctx.workspaces.list.getSnapshot().items[0]?.workspaceId
        ?? (await this.ctx.workspaces.initializeDefault())?.workspaceId
      if (!target) { this.store.set({ ...current, failure: 'workspace' }); return }
      if (this.request?.signal.aborted || this.store.getSnapshot() !== current) return
      this.ctx.uiWorkspace.startSession(target, {
        agentPreset: offer.preset, ...(prompt ? { prompt, whenDraftExists: 'keep' } : {}),
      })
    } catch (_error) {
      if (this.store.getSnapshot() === current) this.store.set({ ...current, failure: 'workspace' })
    }
  }

  /** Cancel any in-flight request on unload. */
  dispose(): void { this.request?.abort() }
}
