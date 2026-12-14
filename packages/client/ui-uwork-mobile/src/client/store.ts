/** Observe while the settings panel is open. A panel unmount never changes the user's opt-in. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MobileState } from '@deepseek-ai/dsh-uwork-mobile/types'
import type {} from '@deepseek-ai/dsh-uwork-mobile/remote'

interface View {
  readonly value?: MobileState
  readonly pending?: boolean
  readonly unavailable?: boolean
}

/** Browser state and the only actions offered to the panel. */
export interface MobileFace {
  readonly hooks: {
    readonly phone: HostObservable<View>
    readonly phoneConnection: ConnectionHandle['generation']
  }
  readonly watch: () => () => void
  readonly refresh: () => void
  readonly change: (enabled: boolean) => void
}

/** One generation of settings reads, with exclusive writes and bounded observation. */
export class MobileStore {
  private readonly store = createSnapshotStore<View>({})
  private owner: AbortController | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private revision = 0
  /** Functions injected into the native slot. */
  readonly face: MobileFace

  constructor(private readonly ctx: Context) {
    const connection = ctx.get('connection') as ConnectionHandle
    this.face = {
      hooks: { phone: this.store, phoneConnection: connection.generation },
      watch: () => {
        this.dispose()
        this.owner = new AbortController()
        this.store.set({})
        void this.read()
        return () => { this.dispose() }
      },
      refresh: () => { void this.read() },
      change: (enabled) => { void this.read(enabled) },
    }
  }

  private async read(enabled?: boolean): Promise<void> {
    const signal = this.owner?.signal
    const view = this.store.getSnapshot()
    if (!signal || signal.aborted || view.pending) return
    const stale = () => signal.aborted || revision !== this.revision
    const generation = view.value?.generation
    if (enabled !== undefined && !generation) return
    clearTimeout(this.timer)
    const revision = ++this.revision
    if (enabled !== undefined) this.store.set({ ...view, pending: true })
    try {
      const result = enabled !== undefined && generation
        ? await this.ctx.remote.uworkMobile.setEnabled(enabled, generation, signal)
        : await this.ctx.remote.uworkMobile.getState()
      if (stale()) return
      this.store.set(result.ok ? { value: result.value } : { unavailable: true })
    } catch (_error) {
      if (!stale()) this.store.set({ unavailable: true })
    }
    if (!stale()) {
      this.timer = setTimeout(() => { void this.read() }, 2000)
    }
  }

  /** Stop polling or accepting stale results after navigation or reconnection. */
  dispose(): void {
    this.owner?.abort()
    clearTimeout(this.timer)
  }
}
