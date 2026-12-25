/** Safe, user-previewable context attached to a feedback draft. No credential ever enters this object. */

/** Limits mirror the Host validator. */
export const DIAGNOSTIC_VALUE_MAX = 400

/** Key names dropped from diagnostics before preview and submission. */
const SECRET_KEY = /(token|secret|password|passwd|authorization|api[_-]?key|credential|cookie)/i

/** What the Client can observe about itself without asking the Host for secrets. */
export interface DiagnosticsContext {
  readonly appVersion?: string | undefined
  readonly userAgent?: string | undefined
  readonly platform?: string | undefined
  readonly language?: string | undefined
  readonly now?: string | undefined
  /** Optional session/model identifiers supplied by an owning surface; undefined when unknown. */
  readonly sessionId?: string | undefined
  readonly model?: string | undefined
  readonly requestId?: string | undefined
  /** Most recent error code or message shown to the user, never an HTTP body from an authenticated call. */
  readonly lastError?: string | undefined
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > DIAGNOSTIC_VALUE_MAX ? `${trimmed.slice(0, DIAGNOSTIC_VALUE_MAX)}…` : trimmed
}

/**
 * Build the diagnostics shown in the preview and sent when enabled.
 * @param context - Available diagnostic fields.
 * @returns Nonempty, length-limited diagnostic values.
 */
export function buildDiagnostics(context: DiagnosticsContext = {}): Record<string, string> {
  const entries: Array<[string, unknown]> = [
    ['appVersion', context.appVersion],
    ['platform', context.platform],
    ['language', context.language],
    ['userAgent', context.userAgent],
    ['sessionId', context.sessionId],
    ['model', context.model],
    ['requestId', context.requestId],
    ['lastError', context.lastError],
    ['capturedAt', context.now ?? new Date().toISOString()],
  ]
  const out: Record<string, string> = {}
  for (const [key, value] of entries) {
    if (SECRET_KEY.test(key)) continue
    const safe = text(value)
    if (safe !== undefined) out[key] = safe
  }
  return out
}
