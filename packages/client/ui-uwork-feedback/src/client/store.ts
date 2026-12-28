/** Form state, one in-flight submission and a stable idempotency key per draft. */
import type { UworkFeedbackCategory, FeedbackDraft, FeedbackFailureReason, FeedbackTicket } from '@deepseek-ai/dsh-uwork-feedback/types'
export type {} from '@deepseek-ai/dsh-uwork-feedback/remote'
import type { RemoteErrorDetailsMap, TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type { ConnectionGeneration } from '@deepseek-ai/dsh-client-connection/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'

/** A draft belongs to one verified organization and user in a single open Settings dialog. */
export interface FeedbackFields {
  readonly category: UworkFeedbackCategory
  readonly content: string
  readonly contact: string
  readonly includeDiagnostics: boolean
  readonly diagnostics: Record<string, string>
  readonly previous?: { payload: string; requestId: string }
}

/** What the panel exposes to the native settings slot. */
export interface FeedbackFace {
  readonly hooks: { readonly feedbackConnection: HostObservable<ConnectionGeneration | undefined> }
  readonly readDraft: (panel: object, owner: string) => FeedbackFields | undefined
  readonly saveDraft: (panel: object, owner: string, fields: FeedbackFields | null) => void
  /** Submit one draft through the Host Remote. Resolves to a ticket or a safe failure reason. */
  readonly submit: (draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome>
}

/** Result of one submission attempt; a failure never discards the draft. */
export type FeedbackSubmitOutcome =
  | { readonly ok: true; readonly ticket: FeedbackTicket }
  | { readonly ok: false; readonly reason: FeedbackFailureReason | 'unavailable' }

/**
 * Read the Host failure reason from an arbitrary thrown value.
 * @param error - Failure returned by or thrown from the Remote.
 * @returns A recognized reason, or unavailable when none is present.
 */
export function failureReasonOf(error: unknown): FeedbackFailureReason | 'unavailable' {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    const details = (error as { details?: unknown }).details
    if ((code === 'uwork-feedback/unavailable' || code === 'uwork-feedback/invalid') && typeof details === 'object' && details !== null) {
      const reason = (details as Partial<RemoteErrorDetailsMap['uwork-feedback/unavailable']>).reason
      if (reason === 'identity' || reason === 'invalid' || reason === 'rate-limited' || reason === 'network'
        || reason === 'timeout' || reason === 'cancelled' || reason === 'server') return reason
    }
  }
  return 'unavailable'
}

/** The generated Remote method, narrowed to the one call this panel makes. */
export type FeedbackRemote = Pick<TypertClientRemote['uworkFeedback'], 'submit'>

/**
 * Build the remote-backed face for the settings section.
 * @param remote - Host feedback submission service.
 * @param connection - Current Host connection for the enterprise account resource.
 * @returns A face that maps Remote failures to displayable reasons.
 */
export function createFeedbackFace(remote: FeedbackRemote, connection: FeedbackFace['hooks']['feedbackConnection']): FeedbackFace {
  const drafts = new WeakMap<object, Map<string, FeedbackFields>>()
  return {
    hooks: { feedbackConnection: connection },
    readDraft: (panel, owner) => drafts.get(panel)?.get(owner),
    saveDraft: (panel, owner, fields) => {
      let saved = drafts.get(panel)
      if (!saved) {
        saved = new Map()
        drafts.set(panel, saved)
      }
      if (fields === null) saved.delete(owner)
      else saved.set(owner, fields)
    },
    submit: async (draft, signal) => {
      try {
        const result = await remote.submit(draft, signal)
        if (result.ok) return { ok: true, ticket: result.value }
        return { ok: false, reason: failureReasonOf(result.error) }
      } catch (error) {
        return { ok: false, reason: failureReasonOf(error) }
      }
    },
  }
}

/** Categories in the order the form shows them. */
export const CATEGORY_ORDER: readonly UworkFeedbackCategory[] = ['bug', 'usage', 'suggestion', 'account', 'model', 'other']

/** Localized message key for each category id. */
export const CATEGORY_KEY: Record<UworkFeedbackCategory, 'categoryBug' | 'categoryUsage' | 'categorySuggestion' | 'categoryAccount' | 'categoryModel' | 'categoryOther'> = {
  bug: 'categoryBug', usage: 'categoryUsage', suggestion: 'categorySuggestion', account: 'categoryAccount', model: 'categoryModel', other: 'categoryOther',
}

/** Limits mirroring the Host validator, used only for the inline counter and disabled state. */
export const CONTENT_MAX = 10_000
/** Maximum contact length accepted by the Host. */
export const CONTACT_MAX = 200

/**
 * Create an idempotency key for a draft; retries reuse it after a network failure.
 * @returns A fresh request identifier.
 */
export function newRequestId(): string {
  return `fb-${randomUUID()}`
}
