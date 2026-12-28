/** Types shared between the feedback Host service and the Client form. */
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { IdentityGeneration } from '@deepseek-ai/dsh-uwork-enterprise/types'

/** One feedback category id; the console validates the same set. */
export type UworkFeedbackCategory = 'bug' | 'usage' | 'suggestion' | 'account' | 'model' | 'other'

/** Why the Host could not confirm a ticket. */
export type FeedbackFailureReason =
  | 'identity'
  | 'invalid'
  | 'rate-limited'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'server'

/** Optional device and build details shown in the preview. */
export interface FeedbackDiagnostics {
  /** Installed desktop version, or the Web build version outside Desktop. */
  readonly appVersion?: string
  /** DSH build version when the installed application reports its own version. */
  readonly coreVersion?: string
  readonly platform?: string
  readonly language?: string
  readonly userAgent?: string
  /** ISO time the diagnostics were collected. */
  readonly capturedAt?: string
}

/** What the desktop form sends to the Host service. */
export interface FeedbackDraft {
  /** Verified account generation at the time of submission. The Host checks it locally and omits it from the ticket. */
  readonly expectedGeneration: IdentityGeneration
  /** Client-generated idempotency key reused for retries of an unchanged draft. */
  readonly requestId: string
  readonly category: UworkFeedbackCategory
  /** User-written description of the problem. */
  readonly content: string
  /** Optional contact line the user agrees to share. */
  readonly contact?: string
  /** Previewed device and build details, omitted when the user opts out. */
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
    /** The draft remains available. A lost reply can leave ticket creation uncertain. */
    'uwork-feedback/unavailable': { readonly reason: FeedbackFailureReason }
  }
}
