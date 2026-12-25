/** Host half of UWork Next feedback: validates the draft and posts it under the signed-in identity. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import {
  FEEDBACK_CONTACT_MAX, FEEDBACK_CONTENT_MAX, FEEDBACK_DIAGNOSTICS_MAX_BYTES, FEEDBACK_SECRET_KEY, UworkFeedbackCategoryIds,
} from './validation.ts'
import type { UworkFeedbackCategory, FeedbackDraft, FeedbackFailureReason, FeedbackTicket } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Submits one feedback ticket under the current enterprise identity. */
    uworkFeedback: FeedbackService
  }
}

/** Deployment choices for the feedback service. The issuer owns the account endpoints. */
export interface Config {
  /** Control-plane origin, e.g. `https://pivot.ucas.com.cn:23090`; the ticket endpoint is `/api/me/feedback`. */
  readonly apiBaseUrl: string
  /** Upper bound for one submission round trip, including response body read. */
  readonly timeoutMs: number
}

const REQUEST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/
const MAX_RESPONSE_BYTES = 64 * 1024

/** Failure raised inside the session callback so the outer catch can keep its category. */
class SubmissionFailure extends HarnessError {
  constructor(readonly reason: FeedbackFailureReason) { super('Feedback submission failed', 'UWORK_FEEDBACK_SUBMISSION_FAILED') }
}

function failure(reason: FeedbackFailureReason): RemoteError<'uwork-feedback/unavailable'> {
  return new RemoteError('uwork-feedback/unavailable', 'The feedback could not be submitted', { reason })
}

/** Keep only plain data the console can store; strip credential-like keys and bound depth, count and length. */
function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 5) return undefined
  if (value === null) return null
  if (typeof value === 'string') return value.slice(0, 1_000)
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 20).map(item => sanitize(item, depth + 1)).filter(item => item !== undefined)
  if (typeof value !== 'object') return undefined
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
    if (FEEDBACK_SECRET_KEY.test(key)) continue
    const safe = sanitize(item, depth + 1)
    if (safe !== undefined) out[key] = safe
  }
  return out
}

interface ValidatedDraft {
  requestId: string
  category: UworkFeedbackCategory
  content: string
  contact?: string
  diagnostics?: Record<string, unknown>
}

/** Validate locally so an obvious mistake never leaves the Host and the user keeps the draft. */
function validate(draft: unknown): ValidatedDraft {
  // The Remote boundary delivers parsed JSON: a caller can send null or omit fields despite the static type.
  const raw: Record<string, unknown> = typeof draft === 'object' && draft !== null ? draft as Record<string, unknown> : {}
  const requestId = raw.requestId
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) throw new RemoteError('uwork-feedback/invalid', 'Invalid request id', { reason: 'invalid' })
  const category = raw.category
  if (typeof category !== 'string' || !(UworkFeedbackCategoryIds as readonly string[]).includes(category)) throw new RemoteError('uwork-feedback/invalid', 'Invalid feedback category', { reason: 'invalid' })
  const rawContent = raw.content
  if (typeof rawContent !== 'string') throw new RemoteError('uwork-feedback/invalid', 'Invalid feedback description', { reason: 'invalid' })
  const content = rawContent.trim()
  if (!content || content.length > FEEDBACK_CONTENT_MAX) throw new RemoteError('uwork-feedback/invalid', 'Feedback description length is out of range', { reason: 'invalid' })
  let contact: string | undefined
  if (raw.contact !== undefined) {
    if (typeof raw.contact !== 'string') throw new RemoteError('uwork-feedback/invalid', 'Invalid contact', { reason: 'invalid' })
    const trimmed = raw.contact.trim()
    if (trimmed.length > FEEDBACK_CONTACT_MAX) throw new RemoteError('uwork-feedback/invalid', 'Contact is too long', { reason: 'invalid' })
    contact = trimmed || undefined
  }
  let diagnostics: Record<string, unknown> | undefined
  if (raw.diagnostics !== undefined) {
    if (typeof raw.diagnostics !== 'object' || raw.diagnostics === null || Array.isArray(raw.diagnostics)) throw new RemoteError('uwork-feedback/invalid', 'Invalid diagnostics', { reason: 'invalid' })
    const safe = sanitize(raw.diagnostics)
    if (safe && typeof safe === 'object' && !Array.isArray(safe)) {
      if (Buffer.byteLength(JSON.stringify(safe), 'utf8') > FEEDBACK_DIAGNOSTICS_MAX_BYTES) throw new RemoteError('uwork-feedback/invalid', 'Diagnostics are too large', { reason: 'invalid' })
      diagnostics = safe as Record<string, unknown>
    }
  }
  return {
    requestId, category: category as UworkFeedbackCategory, content,
    ...(contact === undefined ? {} : { contact }), ...(diagnostics === undefined ? {} : { diagnostics }),
  }
}

/** Parse the ticket summary defensively; a malformed reply becomes a server failure, never a fake ticket. */
function parseTicket(value: unknown): FeedbackTicket {
  const ticket = (value as { ticket?: Record<string, unknown> } | null)?.ticket
  if (!ticket || typeof ticket !== 'object' || typeof ticket.id !== 'number' || typeof ticket.ticketNo !== 'string' || !ticket.ticketNo
    || typeof ticket.status !== 'string' || typeof ticket.createdAt !== 'string') throw new SubmissionFailure('server')
  return { id: ticket.id, ticketNo: ticket.ticketNo, status: ticket.status, category: typeof ticket.category === 'string' ? ticket.category : 'other', createdAt: ticket.createdAt }
}

async function readBoundedText(response: Response): Promise<string> {
  const text = await response.text()
  if (text.length > MAX_RESPONSE_BYTES) throw new SubmissionFailure('server')
  return text
}

/** Submits a feedback ticket under the signed-in enterprise identity; the token never leaves the Host. */
export default class FeedbackService extends TypertRemoteService {
  static inject = ['uworkIdentity']
  static Config = z.object({
    apiBaseUrl: z.string().required(),
    timeoutMs: z.natural().min(1).max(120_000).default(15_000),
  })
  private readonly origin: URL
  private readonly lifetime = new AbortController()

  constructor(ctx: Context, private readonly options: Config) {
    super(ctx, 'uworkFeedback')
    const origin = new URL(options.apiBaseUrl)
    // The token goes to the control-plane origin only; a path, credentials or plain HTTP are refused up front.
    if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) {
      throw new HarnessError('uwork-feedback: apiBaseUrl must be a plain https origin', 'UWORK_FEEDBACK_INVALID_CONFIG')
    }
    this.origin = origin
    ctx.effect(() => () => { this.lifetime.abort() }, 'uwork-feedback.lifetime')
  }

  /**
   * Submit one feedback draft. A retry with the same requestId returns the same ticket.
   * @param draft - User-written description, category and optional safe diagnostics.
   * @param signal - Caller cancellation.
   * @returns The console-assigned ticket number and status.
   */
  @Remote
  async submit(draft: FeedbackDraft, signal: AbortSignal): Promise<FeedbackTicket> {
    const input = validate(draft)
    const active = AbortSignal.any([signal, this.lifetime.signal])
    try {
      return await this.ctx.uworkIdentity.withSession(async (session): Promise<FeedbackTicket> => {
        const deadline = AbortSignal.any([active, session.signal, AbortSignal.timeout(this.options.timeoutMs)])
        let response: Response
        try {
          response = await fetch(new URL('/api/me/feedback', this.origin), {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
            body: JSON.stringify(input),
            signal: deadline,
            redirect: 'error',
          })
        } catch (error) {
          if (active.aborted) throw new SubmissionFailure('cancelled')
          if (session.signal.aborted) throw new SubmissionFailure('identity')
          if (deadline.aborted || (error instanceof Error && error.name === 'TimeoutError')) throw new SubmissionFailure('timeout')
          throw new SubmissionFailure('network')
        }
        let text: string
        try {
          text = await readBoundedText(response)
        } catch (error) {
          if (error instanceof SubmissionFailure) throw error
          if (active.aborted) throw new SubmissionFailure('cancelled')
          if (session.signal.aborted) throw new SubmissionFailure('identity')
          throw new SubmissionFailure(deadline.aborted ? 'timeout' : 'network')
        }
        if (response.status === 401 || response.status === 403) throw new SubmissionFailure('identity')
        if (response.status === 429) throw new SubmissionFailure('rate-limited')
        if (response.status === 400 || response.status === 422) throw new SubmissionFailure('invalid')
        if (response.status !== 200 && response.status !== 201) throw new SubmissionFailure('server')
        let parsed: unknown
        try { parsed = JSON.parse(text) } catch { throw new SubmissionFailure('server') }
        return parseTicket(parsed)
      }, active)
    } catch (error) {
      if (error instanceof RemoteError && error.code === 'uwork-feedback/invalid') throw error
      if (error instanceof SubmissionFailure) throw failure(error.reason)
      if (active.aborted) throw failure('cancelled')
      // withSession rejects when signed out, revoked, expired or unable to verify the saved grant.
      throw failure('identity')
    }
  }
}
