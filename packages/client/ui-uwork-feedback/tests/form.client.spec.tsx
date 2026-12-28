// @vitest-environment jsdom
/** The help and feedback form: validation, idempotent retry, diagnostics preview and ticket display. */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { FeedbackDraft } from '@deepseek-ai/dsh-uwork-feedback/types'
import { FeedbackSection } from '../src/client/Section.tsx'
import { en } from '../src/client/locales.ts'
import { createFeedbackFace, newRequestId, type FeedbackFace, type FeedbackSubmitOutcome } from '../src/client/store.ts'

afterEach(cleanup)
const ticket = { id: 7, ticketNo: 'FB-20261221-000007', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z' }
type SectionProps = ComponentProps<typeof FeedbackSection>
type SubmitMock = ReturnType<typeof vi.fn<(draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome>>>
const mockSubmit = (
  impl: (draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome> = async () => ({ ok: true, ticket }),
): SubmitMock =>
  vi.fn<(draft: FeedbackDraft, signal: AbortSignal) => Promise<FeedbackSubmitOutcome>>(impl)
const props = (submit: FeedbackFace['submit']): SectionProps => ({ t: makeTranslate(en), submit } as SectionProps)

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
  const face = createFeedbackFace({ submit: remote })
  expect(await face.submit({ requestId: 'req-feedback-0001', category: 'bug', content: 'x' }, new AbortController().signal)).toEqual({ ok: false, reason: 'rate-limited' })
  const unknown = createFeedbackFace({ submit: async () => { throw new Error('synthetic-private-detail') } })
  const outcome = await unknown.submit({ requestId: 'req-feedback-0001', category: 'bug', content: 'x' }, new AbortController().signal)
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
