// @vitest-environment jsdom
/** The help and feedback form: validation, idempotent retry, diagnostics preview and ticket display. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { FeedbackDraft } from '@deepseek-ai/dsh-uwork-feedback/types'
import { FeedbackSection } from '../src/client/Section.tsx'
import { en, dictionaries } from '../src/client/locales.ts'
import { buildDiagnostics } from '../src/client/diagnostics.ts'
import { createFeedbackFace, failureReasonOf, newRequestId, type FeedbackFace, type FeedbackSubmitOutcome } from '../src/client/store.ts'

afterEach(cleanup)
const ticket = { id: 7, ticketNo: 'FB-20261221-000007', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z' }
type SectionProps = ComponentProps<typeof FeedbackSection>
type SubmitMock = ReturnType<typeof vi.fn<(draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome>>>
const mockSubmit = (
  impl: (draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome> = async () => ({ ok: true, ticket }),
): SubmitMock =>
  vi.fn<(draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome>>(impl)
const generation = 'test-generation' as FeedbackDraft['expectedGeneration']
const user = { status: 'authenticated', orgId: 'org-a', userId: 'employee-a', generation }
const connection = createSnapshotStore(undefined)
function accountResource(identity: object, status = 'live'): SectionProps['useResource'] {
  return (() => ({ status, failure: undefined, value: { identity, organizations: [] } })) as SectionProps['useResource']
}
function props(submit: FeedbackFace['submit']): SectionProps {
  const { readDraft, saveDraft } = createFeedbackFace({ submit: async () => ({ ok: true, value: ticket }) }, connection)
  return {
    t: makeTranslate(en), submit, readDraft, saveDraft, panelKey: {},
    useFeedbackConnection: selector => selector({ id: 1, host: { home: '/home/test' } }),
    useResource: accountResource(user),
  } as SectionProps
}

it('sends the category, trimmed description, contact and diagnostics through the Host action, then shows the ticket', async () => {
  const submit = mockSubmit()
  const view = render(<FeedbackSection {...props(submit)} />)
  const send = view.getByRole('button', { name: en.submit }) as HTMLButtonElement
  expect(send.disabled).toBe(true)
  fireEvent.click(view.getByRole('radio', { name: en.categorySuggestion }))
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: '  会话列表里看不到新会话  ' } })
  fireEvent.change(view.getByRole('textbox', { name: en.contact }), { target: { value: ' wx: feedback.staff ' } })
  expect(send.disabled).toBe(false)
  fireEvent.click(send)
  await waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
  const [draft, signal] = submit.mock.calls[0]!
  expect(signal).toBeInstanceOf(AbortSignal)
  expect(draft).toMatchObject({ category: 'suggestion', content: '会话列表里看不到新会话', contact: 'wx: feedback.staff' })
  expect(draft.requestId).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/)
  expect(typeof draft.diagnostics?.platform).toBe('string')
  expect(typeof draft.diagnostics?.language).toBe('string')
  expect((view.getByRole('textbox', { name: en.description }) as HTMLTextAreaElement).value).toBe('')
  expect(view.getByRole('status').textContent).toContain('FB-20261221-000007')
})

it('cancels a pending submission when the settings panel closes', async () => {
  const cancelled = Promise.withResolvers<FeedbackSubmitOutcome>()
  const submit = mockSubmit(async (_draft, signal) => {
    signal.addEventListener('abort', () => { cancelled.resolve({ ok: false, reason: 'cancelled' }) }, { once: true })
    return cancelled.promise
  })
  const view = render(<FeedbackSection {...props(submit)} />)
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Example' } })
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  expect(submit).toHaveBeenCalledOnce()
  view.unmount()
  await expect(cancelled.promise).resolves.toEqual({ ok: false, reason: 'cancelled' })
})

it('accepts only one submit in the same event loop turn and allows a retry after failure', async () => {
  const submit = mockSubmit(async () => ({ ok: false, reason: 'timeout' }))
  const view = render(<FeedbackSection {...props(submit)} />)
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Single report' } })
  const form = view.container.querySelector('form')!
  act(() => {
    form.requestSubmit()
    form.requestSubmit()
  })
  await view.findByRole('alert')
  expect(submit).toHaveBeenCalledOnce()
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await view.findByRole('alert')
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]![0]).toEqual(submit.mock.calls[0]![0])
})

it('offers the six categories as one radio group with a roving tab stop and arrow, Home and End keys', () => {
  const view = render(<FeedbackSection {...props(mockSubmit())} />)
  expect(view.getByRole('radiogroup', { name: en.category })).toBeTruthy()
  const radios = view.getAllByRole('radio')
  expect(radios.map(radio => radio.textContent)).toEqual([
    en.categoryBug, en.categoryUsage, en.categorySuggestion, en.categoryAccount, en.categoryModel, en.categoryOther,
  ])
  const state = (): string[] => radios.map(radio => `${radio.getAttribute('aria-checked')}:${String(radio.tabIndex)}`)
  expect(state()).toEqual(['true:0', 'false:-1', 'false:-1', 'false:-1', 'false:-1', 'false:-1'])
  fireEvent.keyDown(radios[0]!, { key: 'ArrowRight' })
  expect(state()).toEqual(['false:-1', 'true:0', 'false:-1', 'false:-1', 'false:-1', 'false:-1'])
  expect(document.activeElement).toBe(radios[1])
  fireEvent.keyDown(radios[1]!, { key: 'End' })
  expect(state()).toEqual(['false:-1', 'false:-1', 'false:-1', 'false:-1', 'false:-1', 'true:0'])
  fireEvent.keyDown(radios[5]!, { key: 'ArrowRight' })
  expect(state()).toEqual(['true:0', 'false:-1', 'false:-1', 'false:-1', 'false:-1', 'false:-1'])
  fireEvent.keyDown(radios[0]!, { key: 'ArrowLeft' })
  expect(state()).toEqual(['false:-1', 'false:-1', 'false:-1', 'false:-1', 'false:-1', 'true:0'])
  fireEvent.keyDown(radios[5]!, { key: 'Home' })
  expect(state()).toEqual(['true:0', 'false:-1', 'false:-1', 'false:-1', 'false:-1', 'false:-1'])
  fireEvent.keyDown(radios[0]!, { key: 'Home' })
  fireEvent.keyDown(radios[0]!, { key: 'a' })
  expect(state()).toEqual(['true:0', 'false:-1', 'false:-1', 'false:-1', 'false:-1', 'false:-1'])
  fireEvent.click(radios[4]!)
  expect(state()).toEqual(['false:-1', 'false:-1', 'false:-1', 'false:-1', 'true:0', 'false:-1'])
})

it('keeps the draft and reuses the requestId when the submission fails', async () => {
  const submit = mockSubmit(async () => ({ ok: false, reason: 'network' }))
  const view = render(<FeedbackSection {...props(submit)} />)
  const textarea = view.getByRole('textbox', { name: en.description }) as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: '点发送后界面卡住' } })
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en.failedNetwork) })
  expect(textarea.value).toBe('点发送后界面卡住')
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await waitFor(() => { expect(submit).toHaveBeenCalledTimes(2) })
  expect(submit.mock.calls[0]![0].requestId).toBe(submit.mock.calls[1]![0].requestId)
  submit.mockImplementationOnce(async () => ({ ok: true, ticket }))
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await waitFor(() => { expect(view.getByRole('status').textContent).toContain('FB-20261221-000007') })
  expect(view.queryByRole('alert')).toBeNull()
})

it('reuses the timestamp and key only for the same submitted fields', async () => {
  const submit = mockSubmit(async () => ({ ok: false, reason: 'timeout' }))
  const view = render(<FeedbackSection {...props(submit)} />)
  const description = view.getByRole('textbox', { name: en.description })
  const send = view.getByRole('button', { name: en.submit })
  const attempt = async () => {
    fireEvent.click(send)
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(en.failedTimeout) })
    return submit.mock.calls.at(-1)![0]
  }
  fireEvent.change(description, { target: { value: 'Example' } })
  const first = await attempt()
  fireEvent.change(description, { target: { value: ' Example ' } })
  expect(await attempt()).toEqual(first)
  fireEvent.change(description, { target: { value: 'Edited' } })
  const edited = await attempt()
  expect(edited.requestId).not.toBe(first.requestId)
  fireEvent.change(view.getByRole('textbox', { name: en.contact }), { target: { value: 'user@example.com' } })
  const withContact = await attempt()
  expect(withContact.requestId).not.toBe(edited.requestId)
  fireEvent.click(view.getByRole('radio', { name: en.categorySuggestion }))
  const reclassified = await attempt()
  expect(reclassified.requestId).not.toBe(withContact.requestId)
  fireEvent.click(view.getByRole('checkbox', { name: en.diagnostics }))
  const withoutDiagnostics = await attempt()
  expect(withoutDiagnostics.requestId).not.toBe(reclassified.requestId)
  expect(withoutDiagnostics.diagnostics).toBeUndefined()
})

it('omits diagnostics when the user unchecks the box and previews them without credentials', async () => {
  const submit = mockSubmit()
  const view = render(<FeedbackSection {...props(submit)} />)
  const preview = view.getByText(en.diagnosticsPreview)
  fireEvent.click(preview)
  const shown = view.container.querySelector('pre')!.textContent ?? ''
  expect(shown).toContain('"language"')
  expect(shown).toContain('"capturedAt"')
  expect(shown).not.toMatch(/token|password|apiKey|authorization/i)
  fireEvent.click(view.getByRole('checkbox', { name: en.diagnostics }))
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: '模型回答到一半停了' } })
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
  expect(submit.mock.calls[0]![0].diagnostics).toBeUndefined()
  expect(submit.mock.calls[0]![0].contact).toBeUndefined()
})

it('counts characters and blocks an over-limit description', () => {
  const submit = mockSubmit()
  const view = render(<FeedbackSection {...props(submit)} />)
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'x'.repeat(10_001) } })
  expect(view.getByText(en.tooLong.replace('{count}', '10001').replace('{max}', '10000'))).toBeTruthy()
  expect((view.getByRole('button', { name: en.submit }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  expect(submit).not.toHaveBeenCalled()
})

it('maps Host failure reasons to localized guidance', async () => {
  for (const [reason, message] of [['identity', en.failedIdentity], ['rate-limited', en.failedRateLimited], ['timeout', en.failedTimeout], ['server', en.failedServer], ['invalid', en.failedInvalid], ['unavailable', en.failedUnavailable]] as const) {
    cleanup()
    const submit = mockSubmit(async () => ({ ok: false, reason }))
    const view = render(<FeedbackSection {...props(submit)} />)
    fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: '描述' } })
    fireEvent.click(view.getByRole('button', { name: en.submit }))
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe(message) })
  }
})

it('turns a Remote failure into a safe reason and never leaks its message', async () => {
  const error = new RemoteError('uwork-feedback/unavailable', 'synthetic-private-detail', { reason: 'rate-limited' })
  const remote = vi.fn(async () => ({ ok: false as const, error }))
  const face = createFeedbackFace({ submit: remote }, connection)
  expect(await face.submit({ expectedGeneration: generation, requestId: 'req-feedback-0001', category: 'bug', content: 'x' }, new AbortController().signal)).toEqual({ ok: false, reason: 'rate-limited' })
  const unknown = createFeedbackFace({ submit: async () => { throw new Error('synthetic-private-detail') } }, connection)
  const outcome = await unknown.submit({ expectedGeneration: generation, requestId: 'req-feedback-0001', category: 'bug', content: 'x' }, new AbortController().signal)
  expect(outcome).toEqual({ ok: false, reason: 'unavailable' })
  expect(JSON.stringify(outcome)).not.toContain('synthetic-private-detail')
})

it('mints request ids that satisfy the Host format', () => {
  for (let index = 0; index < 20; index += 1) {
    const id = newRequestId()
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,119}$/)
    expect(newRequestId()).not.toBe(id)
  }
})

it('retains the preview and retry key across Settings navigation and a new login by the same employee', async () => {
  const submit = mockSubmit(async () => ({ ok: false, reason: 'network' }))
  const p = props(submit)
  const view = render(<FeedbackSection {...p} />)
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Draft' } })
  fireEvent.change(view.getByRole('textbox', { name: en.contact }), { target: { value: 'test@example.com' } })
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await view.findByRole('alert')
  view.unmount()
  const next = { ...user, generation: 'test-next' }
  const reopened = render(<FeedbackSection {...p} useResource={accountResource(next)} />)
  expect(reopened.getByDisplayValue('Draft')).toBeTruthy()
  expect(reopened.getByDisplayValue('test@example.com')).toBeTruthy()
  fireEvent.click(reopened.getByRole('button', { name: en.submit }))
  await reopened.findByRole('alert')
  expect(submit.mock.calls[1]![0]).toEqual({ ...submit.mock.calls[0]![0], expectedGeneration: next.generation })
  reopened.unmount()
  const anotherDialog = render(<FeedbackSection {...p} panelKey={{}} />)
  expect(anotherDialog.queryByDisplayValue('Draft')).toBeNull()
})

it.each(Object.values(dictionaries))('keeps drafts hidden while signed out, recovering or offline in $title', (dictionary) => {
  const submit = mockSubmit()
  const p = { ...props(submit), t: makeTranslate(dictionary) }
  const view = render(<FeedbackSection {...p} />)
  fireEvent.change(view.getByRole('textbox', { name: dictionary.description }), { target: { value: 'Private draft' } })
  for (const [status, message] of [['signed-out', dictionary.signIn], ['offline', dictionary.offline]] as const) {
    const useResource = accountResource({ status })
    view.rerender(<FeedbackSection {...p} useResource={useResource} />)
    expect(view.queryByRole('textbox')).toBeNull()
    expect(view.getByRole('status').textContent).toBe(message)
  }
  for (const status of ['loading', 'live', 'failed']) {
    const useResource = accountResource({ status: 'restoring' }, status)
    view.rerender(<FeedbackSection {...p} useResource={useResource} />)
    expect(view.queryByRole('textbox')).toBeNull()
    if (status === 'failed') expect(view.getByRole('status').textContent).toBe(dictionary.checkFailed)
    else expect(view.getByRole('status', { name: dictionary.checking })).toBeTruthy()
  }
  view.rerender(<FeedbackSection {...p} />)
  expect(view.getByDisplayValue('Private draft')).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
})

it.each([{ userId: 'employee-b' }, { orgId: 'org-b' }])('keeps independent retry keys when alternating between accounts %j', async (other) => {
  const submit = mockSubmit(async () => ({ ok: false, reason: 'network' }))
  const p = props(submit)
  const view = render(<FeedbackSection {...p} />)
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Do not forward' } })
  fireEvent.change(view.getByRole('textbox', { name: en.contact }), { target: { value: 'test@example.com' } })
  const send = () => { fireEvent.click(view.getByRole('button', { name: en.submit })) }
  send()
  await view.findByRole('alert')
  const useResource = accountResource({ ...user, ...other })
  view.rerender(<FeedbackSection {...p} useResource={useResource} />)
  expect(view.queryByRole('alert')).toBeNull()
  expect(view.queryByDisplayValue('Do not forward')).toBeNull()
  expect(view.queryByDisplayValue('test@example.com')).toBeNull()
  fireEvent.submit(view.container.querySelector('form')!)
  expect(submit).toHaveBeenCalledOnce()
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Another draft' } })
  send()
  await view.findByRole('alert')
  const [first, second] = submit.mock.calls.map(([draft]) => draft)
  expect(first!.requestId).not.toBe(second!.requestId)
  view.rerender(<FeedbackSection {...p} />)
  expect(view.getByDisplayValue('Do not forward')).toBeTruthy()
  expect(view.getByDisplayValue('test@example.com')).toBeTruthy()
  submit.mockImplementationOnce(async () => ({ ok: true, ticket }))
  send()
  await view.findByRole('status')
  expect(submit.mock.calls[2]![0]).toEqual(first)
  view.rerender(<FeedbackSection {...p} useResource={useResource} />)
  expect(view.getByDisplayValue('Another draft')).toBeTruthy()
  expect(view.queryByRole('status')).toBeNull()
  send()
  await view.findByRole('alert')
  expect(submit.mock.calls[3]![0]).toEqual(second)
  view.rerender(<FeedbackSection {...p} />)
  expect(view.queryByDisplayValue('Do not forward')).toBeNull()
})

it('cancels an old login attempt and restores its draft on a new generation of the same account', async () => {
  const pending = Promise.withResolvers<FeedbackSubmitOutcome>()
  const submit = mockSubmit(async () => pending.promise)
  const p = props(submit)
  const view = render(<FeedbackSection {...p} />)
  fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Draft' } })
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  const [first, signal] = submit.mock.calls[0]!
  const next = { ...user, generation: 'test-next' }
  view.rerender(<FeedbackSection {...p} useResource={accountResource(next)} />)
  expect(signal.aborted).toBe(true)
  pending.resolve({ ok: true, ticket })
  await pending.promise
  expect(view.queryByRole('status')).toBeNull()
  expect(view.getByDisplayValue('Draft')).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: en.submit }))
  await view.findByRole('status')
  expect(submit.mock.calls[1]![0]).toEqual({ ...first, expectedGeneration: next.generation })
})

it('previews and sends the installed desktop version in preference to the Web build version', async () => {
  const meta = document.createElement('meta')
  meta.name = 'application-version'
  meta.content = '1.2.3-preview.5'
  document.head.append(meta)
  try {
    vi.stubEnv('DSH_CLIENT_VERSION', '1.2.3')
    const submit = mockSubmit()
    const { panelKey: _panelKey, ...p } = props(submit)
    const view = render(<FeedbackSection {...p} />)
    const preview: unknown = JSON.parse(view.container.querySelector('pre')!.textContent)
    expect(preview).toMatchObject({ appVersion: meta.content, coreVersion: '1.2.3' })
    fireEvent.change(view.getByRole('textbox', { name: en.description }), { target: { value: 'Test version' } })
    fireEvent.click(view.getByRole('button', { name: en.submit }))
    await view.findByRole('status')
    expect(submit.mock.calls[0]![0].diagnostics).toEqual(preview)
  } finally { meta.remove(); vi.unstubAllEnvs() }
})

it('omits empty diagnostics and clips long fields to the Host limit', () => {
  expect(buildDiagnostics({ platform: ' ', appVersion: 'x'.repeat(401), now: 'now' })).toEqual({
    appVersion: 'x'.repeat(399) + '…', capturedAt: 'now',
  })
  expect(buildDiagnostics().capturedAt).toBeTruthy()
})

it('recognizes only declared Remote failures', () => {
  for (const reason of ['identity', 'invalid', 'network', 'timeout', 'server', 'cancelled']) {
    expect(failureReasonOf({ code: 'uwork-feedback/invalid', details: { reason } })).toBe(reason)
  }
  for (const error of [null, 'offline', { code: 'unrelated' }, { code: 'uwork-feedback/unavailable', details: null },
    { code: 'uwork-feedback/invalid', details: { reason: 'unknown' } }]) expect(failureReasonOf(error)).toBe('unavailable')
})

it('uses the Web build version without duplicating it as the core version', () => {
  vi.stubEnv('DSH_CLIENT_VERSION', '2.0.0')
  try {
    const view = render(<FeedbackSection {...props(mockSubmit())} />)
    const text = view.container.querySelector('pre')!.textContent
    expect(text).toContain('2.0.0')
    expect(text).not.toContain('coreVersion')
  } finally { vi.unstubAllEnvs() }
})
