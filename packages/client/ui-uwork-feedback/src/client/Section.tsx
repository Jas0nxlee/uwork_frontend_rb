/** Help and feedback settings: one draft, idempotent retry, safe diagnostics preview. */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'
import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { UworkFeedbackCategory, FeedbackTicket } from '@deepseek-ai/dsh-uwork-feedback/types'
import type {} from './locales.ts'
import { buildDiagnostics } from './diagnostics.ts'
import { CATEGORY_KEY, CATEGORY_ORDER, CONTACT_MAX, CONTENT_MAX, newRequestId, type FeedbackFace, type FeedbackSubmitOutcome } from './store.ts'
import css from './Section.module.css'

type Props = PropsRuntime<'settings.section'> & PropsLocale<'uworkFeedback'> & InjectFace<FeedbackFace>
type FailureKey = 'failedIdentity' | 'failedInvalid' | 'failedRateLimited' | 'failedNetwork' | 'failedTimeout' | 'failedServer' | 'failedUnavailable'

const FAILURE_KEY: Record<string, FailureKey> = {
  identity: 'failedIdentity', invalid: 'failedInvalid', 'rate-limited': 'failedRateLimited', network: 'failedNetwork',
  timeout: 'failedTimeout', server: 'failedServer', unavailable: 'failedUnavailable', cancelled: 'failedNetwork',
}

function initialAccount(): Record<string, string> {
  // Static read of a public build variable: the client bundle replaces it at build time.
  const version = process.env.DSH_CLIENT_VERSION
  if (typeof navigator === 'undefined') return buildDiagnostics({ ...(version === undefined ? {} : { appVersion: version }) })
  return buildDiagnostics({
    ...(version === undefined ? {} : { appVersion: version }),
    // jsdom and some embedded webviews leave navigator.platform empty; keep the field present for the console.
    platform: navigator.platform || 'unknown',
    language: navigator.language,
    userAgent: navigator.userAgent,
  })
}

/**
 * Render the feedback form. The Host owns the network request and the account token; this panel never sees it.
 * @param props - Localized labels and the Host submission action.
 * @returns The settings section for help and feedback.
 */
export function FeedbackSection({ t, submit }: Props): ReactNode {
  const [category, setCategory] = useState<UworkFeedbackCategory>('bug')
  const [content, setContent] = useState('')
  const [contact, setContact] = useState('')
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true)
  const [pending, setPending] = useState(false)
  const [ticket, setTicket] = useState<FeedbackTicket | null>(null)
  const [failure, setFailure] = useState<FailureKey | null>(null)
  const requestId = useRef(newRequestId())
  const controller = useRef<AbortController | null>(null)
  const diagnostics = useMemo(initialAccount, [])
  const trimmed = content.trim()
  const tooLong = content.length > CONTENT_MAX
  const tooLongContact = contact.length > CONTACT_MAX

  useEffect(() => () => { controller.current?.abort() }, [])

  const categoryGroup = useRef<HTMLDivElement>(null)
  // One-of-six choice: arrows, Home and End move the selection and the roving tab stop with it.
  const onCategoryKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (pending) return
    const at = CATEGORY_ORDER.indexOf(category)
    let index: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowUp': index = (at - 1 + CATEGORY_ORDER.length) % CATEGORY_ORDER.length; break
      case 'ArrowRight': case 'ArrowDown': index = (at + 1) % CATEGORY_ORDER.length; break
      case 'Home': index = 0; break
      case 'End': index = CATEGORY_ORDER.length - 1; break
      default: return
    }
    event.preventDefault()
    const next = CATEGORY_ORDER[index]
    if (next === undefined || next === category) return
    setCategory(next)
    categoryGroup.current?.querySelector<HTMLButtonElement>(`[data-category="${next}"]`)?.focus()
  }
  const onContentChange = useCallback((event: { target: { value: string } }) => { setContent(event.target.value) }, [])
  const onContactChange = useCallback((event: { target: { value: string } }) => { setContact(event.target.value) }, [])
  const onSubmit = useCallback(async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (pending) return
    if (!trimmed) { setFailure('failedInvalid'); return }
    if (tooLong || tooLongContact) { setTicket(null); setFailure('failedInvalid'); return }
    setPending(true)
    setFailure(null)
    setTicket(null)
    controller.current?.abort()
    const active = new AbortController()
    controller.current = active
    const draft = {
      requestId: requestId.current,
      category,
      content: trimmed,
      ...(contact.trim() ? { contact: contact.trim() } : {}),
      ...(includeDiagnostics ? { diagnostics } : {}),
    }
    const outcome: FeedbackSubmitOutcome = await submit(draft, active.signal)
    if (active.signal.aborted) return
    setPending(false)
    if (outcome.ok) {
      setTicket(outcome.ticket)
      setContent('')
      setContact('')
      // The next report is a new ticket; a resubmission of this draft would have reused the old key.
      requestId.current = newRequestId()
      return
    }
    // Keep the draft and the same requestId so a retry after a lost reply cannot create a second ticket.
    setFailure(FAILURE_KEY[outcome.reason] ?? 'failedUnavailable')
  }, [pending, trimmed, tooLong, tooLongContact, category, contact, includeDiagnostics, diagnostics, submit])
  const onFormSubmit = useCallback((event: SyntheticEvent<HTMLFormElement>) => { void onSubmit(event) }, [onSubmit])

  return <section className={css.section} aria-label={t('title')}>
    <p className={css.body}>{t('intro')}</p>
    <form className={css.card} onSubmit={onFormSubmit}>
      <div className={css.field}>
        <span className={css.label} id="uwork-feedback-category-label">{t('category')}</span>
        {/* Labels differ in width, so the choices wrap as chips rather than sharing one single-line track. */}
        <div ref={categoryGroup} className={css.categories} role="radiogroup" aria-labelledby="uwork-feedback-category-label">
          {CATEGORY_ORDER.map(value => <button key={value} type="button" role="radio" data-category={value}
            aria-checked={category === value} tabIndex={category === value ? 0 : -1} disabled={pending}
            className={category === value ? `${css.category} ${css.categoryActive}` : css.category}
            onClick={() => { setCategory(value) }} onKeyDown={onCategoryKeyDown}>{t(CATEGORY_KEY[value])}</button>)}
        </div>
      </div>
      <div className={css.field}>
        <label className={css.label} htmlFor="uwork-feedback-content">{t('description')}</label>
        <textarea id="uwork-feedback-content" className={css.textarea} name="feedback-content" rows={7} value={content}
          maxLength={CONTENT_MAX + 100} placeholder={t('descriptionPlaceholder')} disabled={pending}
          onChange={onContentChange} required />
        <small className={css.hint} aria-live="polite">{t('tooLong', { count: content.length, max: CONTENT_MAX })}</small>
      </div>
      <div className={css.field}>
        <label className={css.label} htmlFor="uwork-feedback-contact">{t('contact')}</label>
        <Input id="uwork-feedback-contact" name="feedback-contact" value={contact} maxLength={CONTACT_MAX}
          placeholder={t('contactPlaceholder')} disabled={pending} onChange={onContactChange} />
      </div>
      <div className={css.diagnostics}>
        <Checkbox label={t('diagnostics')} checked={includeDiagnostics} disabled={pending}
          onChange={setIncludeDiagnostics} />
        <p className={css.hint}>{t('diagnosticsHint')}</p>
        <details className={css.preview}>
          <summary>{t('diagnosticsPreview')}</summary>
          <pre className={css.previewBody}>{JSON.stringify(diagnostics, null, 2)}</pre>
        </details>
      </div>
      {failure && <p role="alert" className={css.failure}>{t(failure)}</p>}
      {ticket && <p role="status" className={css.success}>{t('sent', { ticket: ticket.ticketNo })}</p>}
      <div className={css.actions}>
        <Button type="submit" variant="primary" size="md" disabled={pending || !trimmed || tooLong || tooLongContact}>
          {pending ? t('sending') : t('submit')}
        </Button>
        {!trimmed && <span className={css.hint}>{t('descriptionRequired')}</span>}
      </div>
    </form>
  </section>
}
