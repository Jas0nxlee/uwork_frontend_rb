/** Submission limits and category ids for feedback drafts. */
import type { UworkFeedbackCategory } from './types.ts'

/** Categories offered by the desktop feedback form; the console validates the same ids. */
export const UworkFeedbackCategoryIds: readonly UworkFeedbackCategory[] = ['bug', 'usage', 'suggestion', 'account', 'model', 'other']

/** Maximum length of the user-written description, in characters. */
export const FEEDBACK_CONTENT_MAX = 10_000
/** Maximum length of the optional contact line, in characters. */
export const FEEDBACK_CONTACT_MAX = 200
/** Maximum number of UTF-16 code units per preview field, including any truncation mark. */
export const DIAGNOSTIC_VALUE_MAX = 400
