import { phoneCopy } from './protocol.ts'

const field = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|(?:proxy[_-]?)?authorization|password|passwd|secret|token)/u
const additionalField = /(?:client[_-]?secret|cookie|set[_-]?cookie|access[_-]?key[_-]?secret|private[_-]?key)/u
const name = '(?:' + field.source + '|' + additionalField.source + ')'
const secretFieldName = new RegExp('\\b' + name + '$', 'iu')
const quoted = /(?:"(?:\\[^\r\n]|[^"\\\r\n])*"?|'(?:\\[^\r\n]|[^'\\\r\n])*'?|[^\r\n]*)/u
const credentialAssignment = new RegExp('(\\b' + name + '\\b["\\x27]?[ \\t]*[:=][ \\t]*)' + quoted.source, 'giu')
const bearerToken = /\bBearer[ \t]+[a-z0-9._~+/=-]+/giu
const bearerTokenTest = new RegExp(bearerToken.source, 'iu')
const hidden = '[redacted]'
const MAX_INSPECTION_DEPTH = 48

function redactReplyText(text: string): string {
  return text.replace(credentialAssignment, (value, prefix: string) => {
    const assigned = value.slice(prefix.length)
    if (assigned.startsWith('"')) return `${prefix}"${hidden}"`
    if (assigned.startsWith("'")) return `${prefix}'${hidden}'`
    return prefix + hidden
  }).replace(bearerToken, `Bearer ${hidden}`)
}

function hasUnmaskedPlainText(value: string): boolean {
  for (const match of value.matchAll(credentialAssignment)) {
    const assigned = match[0].slice(match[1]?.length ?? 0)
    if (assigned && assigned !== hidden && assigned !== JSON.stringify(hidden) && assigned !== `'${hidden}'`) return true
  }
  return bearerTokenTest.test(value)
}

function hasUnmaskedStructured(value: unknown, depth: number): boolean {
  if (depth > MAX_INSPECTION_DEPTH) return true
  if (typeof value === 'string') return hasUnmaskedReplyTextAtDepth(value, depth + 1)
  if (Array.isArray(value)) return value.some(item => hasUnmaskedStructured(item, depth + 1))
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (hasUnmaskedPlainText(key)) return true
      if (secretFieldName.test(key)) {
        if (item !== hidden) return true
      } else if (hasUnmaskedStructured(item, depth + 1)) {
        return true
      }
    }
  }
  return false
}

function hasUnmaskedReplyTextAtDepth(value: unknown, depth: number): boolean {
  if (typeof value !== 'string') return false
  if (depth <= MAX_INSPECTION_DEPTH) {
    const trimmed = value.trim()
    if ((trimmed.startsWith('{') && trimmed.endsWith('}'))
      || (trimmed.startsWith('[') && trimmed.endsWith(']'))
      || (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) {
      try {
        return hasUnmaskedStructured(JSON.parse(trimmed), depth + 1)
      } catch (_error) {
        // Non-JSON text falls back to plain-text credential inspection.
      }
    }
  }
  return hasUnmaskedPlainText(value)
}

/** Inspect immutable display bytes without changing the representation or its hash. */
function hasUnmaskedReplyText(value: unknown): boolean {
  return hasUnmaskedReplyTextAtDepth(value, 0)
}

function earliestUnsafeOffset(value: string): number {
  let earliest = -1
  for (const match of value.matchAll(credentialAssignment)) {
    const assigned = match[0].slice(match[1]?.length ?? 0)
    if (assigned && assigned !== hidden && assigned !== JSON.stringify(hidden) && assigned !== `'${hidden}'`) {
      if (earliest === -1 || match.index < earliest) earliest = match.index
      break
    }
  }
  const bearer = bearerTokenTest.exec(value)
  if (bearer && (earliest === -1 || bearer.index < earliest)) earliest = bearer.index
  return earliest
}

/** Drop any trailing fragment cut mid-redaction so truncated previews remain publication-safe. */
function trimTrailingUnsafeReplyText(value: string): string {
  let current = value.replace(/[\uD800-\uDBFF]$/u, '')
  while (current && hasUnmaskedReplyText(current)) {
    const offset = earliestUnsafeOffset(current)
    if (offset < 0 || offset >= current.length) return ''
    current = current.slice(0, offset).replace(/[\uD800-\uDBFF]$/u, '')
  }
  return current
}

/**
 * Remove credentials before truncating and avoid leaking truncated assignments.
 * @param text - Visible user or model text.
 * @param maxChars - Maximum UTF-16 length.
 * @returns A sanitized display string.
 */
export function truncateRedactedChars(text: string, maxChars: number): string {
  const redacted = redactReplyText(text)
  if (redacted.length <= maxChars) return redacted.replace(/[\uD800-\uDBFF]$/u, '')
  return trimTrailingUnsafeReplyText(redacted.slice(0, maxChars))
}

/**
 * Remove thoughts and credentials from the whole reply before selecting a suffix.
 * @param text - Joined model text, including any automatic continuations.
 * @param maxChars - UTF-16 limit for the preview including the omission notice.
 * @returns Visible text or an empty string when a safe preview cannot fit.
 */
export function phoneReplyText(text: string, maxChars: number): string {
  const visible = text.replace(/<think(?:ing)?\b[^>]*>[\s\S]*?(?:<\/think(?:ing)?>|$)/giu, '')
  if (!visible.trim() || visible.trim() === 'NO_REPLY') return ''
  const redacted = redactReplyText(visible).replace(/[\uD800-\uDBFF]$/u, '')
  if (redacted.length <= maxChars) return redacted
  const notice = phoneCopy.partialReply
  if (maxChars < notice.length) return ''
  // A suffix can lose the JSON key or assignment that identifies an unsafe value.
  if (hasUnmaskedReplyText(redacted) || maxChars <= notice.length + 2) return notice
  const tail = redacted.slice(notice.length + 2 - maxChars).replace(/^[\uDC00-\uDFFF]/u, '')
  return notice + '\n\n' + trimTrailingUnsafeReplyText(tail)
}
