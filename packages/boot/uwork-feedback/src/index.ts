/** Host half of UWork Next feedback: validates the draft and posts it under the signed-in identity. */
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { IdentityError } from '@deepseek-ai/dsh-uwork-enterprise'
import {
  FEEDBACK_CONTACT_MAX, FEEDBACK_CONTENT_MAX, DIAGNOSTIC_VALUE_MAX, UworkFeedbackCategoryIds,
} from './validation.ts'
import type { FeedbackDraft, FeedbackFailureReason, FeedbackTicket, FeedbackDiagnostics } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Submits one feedback ticket under the current enterprise identity. */
    uworkFeedback: FeedbackService
  }
}

/** Deployment choices for the feedback service. The issuer owns the account endpoints. */
export interface Config {
  /** HTTPS origin of the configured enterprise identity issuer. */
  readonly apiBaseUrl: string
  /** HTTP deadline in milliseconds, including the response body and excluding account verification. */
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

function invalid(): RemoteError<'uwork-feedback/invalid'> {
  return new RemoteError('uwork-feedback/invalid', 'Invalid feedback draft', { reason: 'invalid' })
}

const previewFields: readonly (keyof FeedbackDiagnostics)[] = ['appVersion', 'coreVersion', 'platform', 'language', 'userAgent', 'capturedAt']

function preview(value: unknown): FeedbackDiagnostics {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid()
  const fields: Record<string, string> = {}
  for (const key of previewFields) {
    const field = (value as Record<string, unknown>)[key]
    if (field === undefined) continue
    if (typeof field !== 'string' || field.length > DIAGNOSTIC_VALUE_MAX) throw invalid()
    fields[key] = field
  }
  return fields
}

/** Validate locally so an obvious mistake never leaves the Host and the user keeps the draft. */
function validate(draft: unknown): Omit<FeedbackDraft, 'expectedGeneration'> {
  if (draft === null || typeof draft !== 'object' || Array.isArray(draft)) throw invalid()
  const { requestId, category, content, contact, diagnostics } = draft as Record<string, unknown>
  if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) throw invalid()
  const selected = UworkFeedbackCategoryIds.find(id => id === category)
  if (selected === undefined) throw invalid()
  if (typeof content !== 'string' || !content.trim() || content.trim().length > FEEDBACK_CONTENT_MAX) throw invalid()
  if (contact !== undefined && (typeof contact !== 'string' || contact.trim().length > FEEDBACK_CONTACT_MAX)) throw invalid()
  return {
    requestId, category: selected, content: content.trim(),
    ...(contact?.trim() ? { contact: contact.trim() } : {}),
    ...(diagnostics === undefined ? {} : { diagnostics: preview(diagnostics) }),
  }
}

/** Parse the ticket summary defensively; a malformed reply becomes a server failure, never a fake ticket. */
function parseTicket(value: unknown): FeedbackTicket {
  const ticket = (value as { ticket?: Record<string, unknown> } | null)?.ticket
  if (!ticket || typeof ticket !== 'object' || typeof ticket.id !== 'number' || typeof ticket.ticketNo !== 'string' || !ticket.ticketNo
    || typeof ticket.status !== 'string' || typeof ticket.createdAt !== 'string') throw new SubmissionFailure('server')
  return {
    id: ticket.id, ticketNo: ticket.ticketNo, status: ticket.status,
    category: typeof ticket.category === 'string' ? ticket.category : 'other', createdAt: ticket.createdAt,
  }
}

async function readBoundedText(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) throw new SubmissionFailure('server')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size).toString('utf8')
      size += value.byteLength
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => { /* The oversized response is already rejected. */ })
        throw new SubmissionFailure('server')
      }
      if (value.byteLength) chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

/** Posts feedback to the enterprise identity issuer without exposing its token to the Client. */
export default class FeedbackService extends TypertRemoteService {
  static inject = ['uworkIdentity']
  static Config = z.object({
    apiBaseUrl: z.string().required(),
    timeoutMs: z.natural().min(1).max(120_000).default(15_000),
  })
  private readonly origin: URL
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<FeedbackTicket>>()

  constructor(ctx: Context, private readonly options: Config) {
    super(ctx, 'uworkFeedback')
    const origin = URL.parse(options.apiBaseUrl)
    if (!origin || origin.protocol !== 'https:' || origin.href !== `${origin.origin}/` || origin.origin !== ctx.uworkIdentity.issuerOrigin()) {
      throw new HarnessError('Feedback must use the enterprise sign-in issuer origin', 'UWORK_FEEDBACK_INVALID_CONFIG')
    }
    this.origin = origin
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await Promise.allSettled(this.pending)
    }, 'uwork-feedback.lifetime')
  }

  /**
   * Submit feedback to the issuer. Retry an unchanged draft with the same requestId for server-side deduplication.
   * @param draft - Description, category, optional diagnostics and the account generation that submitted them.
   * @param signal - Caller cancellation.
   * @returns The console-assigned ticket number and status.
   */
  @Remote
  async submit(draft: FeedbackDraft, signal: AbortSignal): Promise<FeedbackTicket> {
    if (signal.aborted || this.lifetime.signal.aborted) throw failure('cancelled')
    const input = validate(draft)
    const { expectedGeneration } = draft
    const active = AbortSignal.any([signal, this.lifetime.signal])
    try {
      const operation = this.ctx.uworkIdentity.withSession(async (session): Promise<FeedbackTicket> => {
        if (session.generation !== expectedGeneration) throw new SubmissionFailure('identity')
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
      this.pending.add(operation)
      try { return await operation } finally { this.pending.delete(operation) }
    } catch (error) {
      if (error instanceof SubmissionFailure) throw failure(error.reason)
      if (active.aborted) throw failure('cancelled')
      if (error instanceof IdentityError && error.reason === 'NETWORK') throw failure('network')
      throw failure('identity')
    }
  }
}
