/**
 * Plugins can block sending independently while allowing drafts. Disabling input is a visual cue.
 * The Host must still reject unroutable prompts.
 * @see [Shell and standard props](../../../README.md#shell-and-standard-props)
 */

import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComposerBlock, ComposerBlocks } from '../contract/composer-blocks.ts'

interface SessionBlocks {
  readonly owners: Map<symbol | undefined, ComposerBlock>
  readonly store: SnapshotStore<ComposerBlock | undefined>
}

/** The per-session composer-block registry (one instance per plugin fiber). */
export class ComposerBlockRegistry implements ComposerBlocks {
  private readonly sessions = new Map<SessionId, SessionBlocks>()

  /** @inheritdoc */
  set(sessionId: SessionId, block: ComposerBlock | undefined, owner?: symbol): void {
    const { owners, store } = this.session(sessionId)
    if (block === undefined) owners.delete(owner)
    else owners.set(owner, block)
    const active = [...owners.values()]
    const next = active.find(candidate => !candidate.allowDraft) ?? active[0]
    const current = store.getSnapshot()
    if (current?.reason === next?.reason && Boolean(current?.allowDraft) === Boolean(next?.allowDraft)) return
    store.set(next)
  }

  /** @inheritdoc */
  storeFor(sessionId: SessionId): SnapshotStore<ComposerBlock | undefined> {
    return this.session(sessionId).store
  }

  private session(sessionId: SessionId): SessionBlocks {
    const existing = this.sessions.get(sessionId)
    if (existing !== undefined) return existing
    const created: SessionBlocks = { owners: new Map(), store: createSnapshotStore<ComposerBlock | undefined>(undefined) }
    this.sessions.set(sessionId, created)
    return created
  }

  /** @inheritdoc */
  forget(sessionId: SessionId): void {
    this.sessions.delete(sessionId)
  }
}
