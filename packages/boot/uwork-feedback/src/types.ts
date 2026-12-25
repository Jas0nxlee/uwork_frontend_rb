/** Types shared between the feedback Host service and the Client form. */
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** One feedback category id; the console validates the same set. */
export type UworkFeedbackCategory = 'bug' | 'usage' | 'suggestion' | 'account' | 'model' | 'other'

/** Why a submission did not become a ticket. */
export type FeedbackFailureReason =
  | 'identity'
  | 'invalid'
  | 'rate-limited'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'server'

/** Version, platform and recent-error context the user can preview and choose to attach. Never credentials. */
export interface FeedbackDiagnostics {
  /** Desktop client version from the build. */
  readonly appVersion?: string
  readonly platform?: string
  readonly language?: string
  readonly userAgent?: string
  /** Opaque id of the conversation the problem happened in, when known. */
  readonly sessionId?: string
  /** Model id shown to the user, when known. */
  readonly model?: string
  /** Request id of the failing call, when known. */
  readonly requestId?: string
  /** Short error code or message the user saw; never a response body from an authenticated call. */
  readonly lastError?: string
  /** ISO time the diagnostics were collected. */
  readonly capturedAt?: string
}

/** What the desktop form sends to the Host service. */
export interface FeedbackDraft {
  /** Client-generated idempotency key; a retry with the same key returns the same ticket. */
  readonly requestId: string
  readonly category: UworkFeedbackCategory
  /** User-written description of the problem. */
  readonly content: string
  /** Optional contact line the user agrees to share. */
  readonly contact?: string
  /** Version, platform, session and recent error fields assembled by the Client; never credentials. */
  readonly diagnostics?: FeedbackDiagnostics
}

/** Ticket summary returned after a successful submission. */
export interface FeedbackTicket {
  readonly id: number
  /** Human-readable ticket number shown in the form. */
  readonly ticketNo: string
  readonly status: string
  readonly category: string
  /** ISO time assigned by the console. */
  readonly createdAt: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The draft was rejected locally before any request left the Host. */
    'uwork-feedback/invalid': { readonly reason: 'invalid' }
    /** No ticket was created; the draft is still in the form. */
    'uwork-feedback/unavailable': { readonly reason: FeedbackFailureReason }
  }
}
