import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** A restriction on submitting from one Session's composer. */
export interface ComposerBlock {
  /** Localized placeholder owned by the plugin that raised the block. */
  readonly reason: string
  /** Permit editing the draft while submissions remain blocked. Defaults to false. */
  readonly allowDraft?: boolean
}

/** The registry face other plugins reach through `ctx.conversation.blocks`. */
export interface ComposerBlocks {
  /**
   * Raise or clear one owner's block. A block that prevents editing takes precedence.
   * @param sessionId - Session whose composer is affected.
   * @param block - Block to raise, or undefined to clear this owner's block.
   * @param owner - Stable symbol for an independent owner. Omission addresses the default owner.
   */
  set(sessionId: SessionId, block: ComposerBlock | undefined, owner?: symbol): void
  /**
   * Resolve the observable block state for one Session.
   * @param sessionId - Session to observe.
   * @returns Identity-stable block store.
   */
  storeFor(sessionId: SessionId): SnapshotStore<ComposerBlock | undefined>
  /**
   * Drop one Session's store.
   * @param sessionId - Session being released.
   */
  forget(sessionId: SessionId): void
}
