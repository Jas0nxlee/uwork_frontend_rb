/** Help and feedback settings: employee drafts, idempotent retry, safe diagnostics preview. */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react'
import { Button, Checkbox, Input, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { EnterpriseData } from '@deepseek-ai/dsh-client-ui-uwork-enterprise/client'
import type { FeedbackDraft, FeedbackTicket } from '@deepseek-ai/dsh-uwork-feedback/types'
import type {} from './locales.ts'
import { buildDiagnostics } from './diagnostics.ts'
import {
  CATEGORY_KEY, CATEGORY_ORDER, CONTACT_MAX, CONTENT_MAX, newRequestId, type FeedbackFace, type FeedbackFields, type FeedbackSubmitOutcome,
} from './store.ts'
import css from './Section.module.css'

type Props = PropsRuntime<'settings.section'> & PropsLocale<'uworkFeedback'> & InjectFace<FeedbackFace>
type FailureKey = 'failedIdentity' | 'failedInvalid' | 'failedRateLimited' | 'failedNetwork' | 'failedTimeout' | 'failedServer' | 'failedUnavailable'

const FAILURE_KEY: Record<Extract<FeedbackSubmitOutcome, { ok: false }>['reason'], FailureKey> = {
  identity: 'failedIdentity', invalid: 'failedInvalid', 'rate-limited': 'failedRateLimited', network: 'failedNetwork',
  timeout: 'failedTimeout', server: 'failedServer', unavailable: 'failedUnavailable', cancelled: 'failedNetwork',
}

function collectDiagnostics(): Record<string, string> {
  const installed = document.head.querySelector<HTMLMetaElement>('meta[name="application-version"]')?.content.trim()
  const build = process.env.DSH_CLIENT_VERSION
  return buildDiagnostics({
    appVersion: installed || build,
    coreVersion: installed ? build : undefined,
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
export function FeedbackSection({ t, useResource, useFeedbackConnection, panelKey, submit, readDraft, saveDraft }: Props): ReactNode {
  const connection = useFeedbackConnection(value => value?.id)
  const resource = useResource<'uwork-enterprise'>(`dsh-resource://uwork-enterprise/account?connection=${connection}&revision=0`)
  const [standalone] = useState(() => ({}))
  const account: EnterpriseData['identity'] | undefined = resource.status === 'live' ? resource.value?.identity : undefined
  if (resource.status === 'loading' || account?.status === 'restoring') {
    return <div role="status" aria-label={t('checking')}><StateDot state="ongoing" size={20} /></div>
  }
  if (account?.status !== 'authenticated') {
    let message = t('checkFailed')
    if (account?.status === 'offline') message = t('offline')
    if (account?.status === 'signed-out') message = t('signIn')
    return <p role="status" className={css.body}>{message}</p>
  }
  const owner = JSON.stringify([account.orgId, account.userId])
  const panel = panelKey ?? standalone
  return <FeedbackForm key={JSON.stringify([owner, account.generation])} t={t} submit={submit} expectedGeneration={account.generation}
    initial={readDraft(panel, owner)} saveDraft={saveDraft} panel={panel} owner={owner} />
}

type FormProps = PropsLocale<'uworkFeedback'> & Pick<FeedbackFace, 'submit' | 'saveDraft'> & {
  expectedGeneration: FeedbackDraft['expectedGeneration']
  initial: FeedbackFields | undefined
  panel: object
  owner: string
}

function FeedbackForm({ t, submit, expectedGeneration, initial, saveDraft, panel, owner }: FormProps): ReactNode {
  const [draft, setDraft] = useState<FeedbackFields>(() => initial ?? {
    category: 'bug', content: '', contact: '', includeDiagnostics: true, diagnostics: collectDiagnostics(),
  })
  const edit = useCallback((change: Partial<FeedbackFields>) => {
    const next = { ...draft, ...change }
    setDraft(next)
    saveDraft(panel, owner, next)
  }, [draft, saveDraft, panel, owner])
  const onContactChange = useCallback((event: { target: { value: string } }) => { edit({ contact: event.target.value }) }, [edit])
  const onDiagnosticsChange = useCallback((checked: boolean) => { edit({ includeDiagnostics: checked }) }, [edit])
  const { category, content, contact, includeDiagnostics, diagnostics, previous } = draft
  const [pending, setPending] = useState(false)
  const [ticket, setTicket] = useState<FeedbackTicket | null>(null)
  const [failure, setFailure] = useState<FailureKey | null>(null)
  const controller = useRef<AbortController | null>(null)
  const trimmed = content.trim()
  const tooLong = content.length > CONTENT_MAX
  const tooLongContact = contact.length > CONTACT_MAX

  useEffect(() => () => { controller.current?.abort() }, [])

  const categoryGroup = useRef<HTMLDivElement>(null)
  // One-of-six choice: arrows, Home and End move the selection and the roving tab stop with it.
  const onCategoryKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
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
    edit({ category: next })
    categoryGroup.current?.querySelector<HTMLButtonElement>(`[data-category="${next}"]`)?.focus()
  }
  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (controller.current || pending || !trimmed || tooLong || tooLongContact) return
    setPending(true)
    setFailure(null)
    setTicket(null)
    const active = new AbortController()
    controller.current = active
    const fields = {
      category,
      content: trimmed,
      ...(contact.trim() ? { contact: contact.trim() } : {}),
      ...(includeDiagnostics ? { diagnostics } : {}),
    }
    const payload = JSON.stringify(fields)
    const requestId = previous?.payload === payload ? previous.requestId : newRequestId()
    edit({ previous: { payload, requestId } })
    const outcome: FeedbackSubmitOutcome = await submit({ ...fields, requestId, expectedGeneration }, active.signal)
    if (active.signal.aborted) return
    controller.current = null
    setPending(false)
    if (outcome.ok) {
      setTicket(outcome.ticket)
      saveDraft(panel, owner, null)
      setDraft({ category, content: '', contact: '', includeDiagnostics, diagnostics: collectDiagnostics() })
      return
    }
    setFailure(FAILURE_KEY[outcome.reason])
  }

  return <section className={css.section} aria-label={t('title')}>
    <p className={css.body}>{t('intro')}</p>
    <form className={css.card} onSubmit={(event) => { void onSubmit(event) }}>
      <div className={css.field}>
        <span className={css.label} id="uwork-feedback-category-label">{t('category')}</span>
        {/* Labels differ in width, so the choices wrap as chips rather than sharing one single-line track. */}
        <div ref={categoryGroup} className={css.categories} role="radiogroup" aria-labelledby="uwork-feedback-category-label">
          {CATEGORY_ORDER.map(value => <button key={value} type="button" role="radio" data-category={value}
            aria-checked={category === value} tabIndex={category === value ? 0 : -1} disabled={pending}
            className={category === value ? `${css.category} ${css.categoryActive}` : css.category}
            onClick={() => { edit({ category: value }) }} onKeyDown={onCategoryKeyDown}>{t(CATEGORY_KEY[value])}</button>)}
        </div>
      </div>
      <div className={css.field}>
        <label className={css.label} htmlFor="uwork-feedback-content">{t('description')}</label>
        <textarea id="uwork-feedback-content" className={css.textarea} name="feedback-content" rows={7} value={content}
          maxLength={CONTENT_MAX + 100} placeholder={t('descriptionPlaceholder')} disabled={pending}
          onChange={(event) => { edit({ content: event.target.value }) }} required />
        <small className={css.hint} aria-live="polite">{t('tooLong', { count: content.length, max: CONTENT_MAX })}</small>
      </div>
      <div className={css.field}>
        <label className={css.label} htmlFor="uwork-feedback-contact">{t('contact')}</label>
        <Input id="uwork-feedback-contact" name="feedback-contact" value={contact} maxLength={CONTACT_MAX}
          placeholder={t('contactPlaceholder')} disabled={pending} onChange={onContactChange} />
      </div>
      <div className={css.diagnostics}>
        <Checkbox label={t('diagnostics')} checked={includeDiagnostics} disabled={pending}
          onChange={onDiagnosticsChange} />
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
