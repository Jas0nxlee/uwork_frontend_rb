/** Limits, category ids and sanitization shared by the feedback Host service and its tests. */
import type { UworkFeedbackCategory } from './types.ts'

/** Categories offered by the desktop feedback form; the console validates the same ids. */
export const UworkFeedbackCategoryIds: readonly UworkFeedbackCategory[] = ['bug', 'usage', 'suggestion', 'account', 'model', 'other']

/** Maximum length of the user-written description, in characters. */
export const FEEDBACK_CONTENT_MAX = 10_000
/** Maximum length of the optional contact line, in characters. */
export const FEEDBACK_CONTACT_MAX = 200
/** Maximum serialized size of the optional diagnostics object. */
export const FEEDBACK_DIAGNOSTICS_MAX_BYTES = 24 * 1024
/** Key names that never leave the Client even if a caller puts them in diagnostics. */
export const FEEDBACK_SECRET_KEY = /(token|secret|password|passwd|authorization|api[_-]?key|credential|cookie)/i
