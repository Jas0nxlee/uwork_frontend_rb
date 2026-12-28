/** Safe, user-previewable context attached to a feedback draft. No credential ever enters this object. */

/** Limits mirror the Host validator. */
export const DIAGNOSTIC_VALUE_MAX = 400

/** What the Client can observe about itself without asking the Host for secrets. */
export interface DiagnosticsContext {
  readonly appVersion?: string | undefined
  readonly coreVersion?: string | undefined
  readonly userAgent?: string | undefined
  readonly platform?: string | undefined
  readonly language?: string | undefined
  readonly now?: string | undefined
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > DIAGNOSTIC_VALUE_MAX ? `${trimmed.slice(0, DIAGNOSTIC_VALUE_MAX - 1)}…` : trimmed
}

/**
 * Build the diagnostics shown in the preview and sent when enabled.
 * @param context - Available diagnostic fields.
 * @returns Nonempty, length-limited diagnostic values.
 */
export function buildDiagnostics(context: DiagnosticsContext = {}): Record<string, string> {
  const entries: Array<[string, unknown]> = [
    ['appVersion', context.appVersion],
    ['coreVersion', context.coreVersion],
    ['platform', context.platform],
    ['language', context.language],
    ['userAgent', context.userAgent],
    ['capturedAt', context.now ?? new Date().toISOString()],
  ]
  const out: Record<string, string> = {}
  for (const [key, value] of entries) {
    const safe = text(value)
    if (safe !== undefined) out[key] = safe
  }
  return out
}
