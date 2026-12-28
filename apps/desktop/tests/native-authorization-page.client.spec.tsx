// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeAuthorizationPage } from '../src/client/NativeAuthorizationPage.tsx'
import type { NativeAuthorizationState, NativeAuthorizationAttemptId } from '@deepseek-ai/dsh-native-authorization/types'
import type { NativeAuthorizationApi } from '../src/native-authorization-api.ts'
import type { WelcomeNotice } from '../src/welcome-api.ts'
import { resolveDesktopLocale } from '../src/locale.ts'
afterEach(() => { cleanup(); vi.useRealTimers() })
const id = 'owned' as NativeAuthorizationAttemptId
const initial: NativeAuthorizationState = { status: 'signed-out', choices: [{ id: 'first', label: 'First organization' }, { id: 'second', label: 'A long organization name for wrapping and selection' }], selectedChoiceId: 'first' }
function setup(locale = 'en', takeNotice = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined)) {
  const pending: NativeAuthorizationState = { ...initial, status: 'pending', attempt: { id, expiresAt: Date.now() + 10_000 } }
  const api: NativeAuthorizationApi = {
    state: vi.fn(async () => initial), start: vi.fn(async () => pending), poll: vi.fn(async () => pending),
    cancel: vi.fn(async () => initial),
  }
  const skip = vi.fn(async () => {})
  const { messages, id: language } = resolveDesktopLocale(locale)
  const welcome = { id: language, skip, takeNotice, messages: { ...messages, welcomeContinueFailed: 'Workspace unavailable' } }
  render(<NativeAuthorizationPage welcome={welcome} api={api} initial={initial} />)
  return { api, pending, skip }
}
it('shows a credentials reset once on the enterprise sign-in page without asking for a key', async () => {
  const read = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValue(undefined).mockResolvedValueOnce('credentials-reset')
  setup('zh-CN', read)
  expect(await screen.findByText('凭据已重置，请重新登录企业账号。')).toBeTruthy()
  expect(read).toHaveBeenCalledOnce()
  cleanup()
  await act(async () => { setup('zh-CN', read) })
  expect(screen.queryByText(/凭据已重置/)).toBeNull()
})

it('asks the employee to sign in again when the session expires', async () => {
  const read = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockResolvedValueOnce('session-expired')
  setup('en', read)
  expect(await screen.findByText(resolveDesktopLocale('en').messages.welcomeSessionExpired)).toBeTruthy()
})

it('allows enterprise sign-in when the notice channel has closed', async () => {
  const read = vi.fn<() => Promise<WelcomeNotice | undefined>>().mockRejectedValue(new Error('closed'))
  await act(async () => { setup('en', read) })
  expect(read).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'Scan to sign in' })).toHaveProperty('disabled', false)
})

it.each(['en', 'zh-CN'])('renders %s choices and safe pending/cancelled status', async (locale) => {
  const { api } = setup(locale)
  const selection = screen.getByRole('combobox')
  fireEvent.change(selection, { target: { value: 'second' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: locale === 'en' ? 'Scan to sign in' : '扫码登录' })) })
  expect(api.start).toHaveBeenCalledWith('second', { x: 0, y: 0, width: 0, height: 0 })
  expect(selection).toHaveProperty('disabled', true)
  expect(screen.getByRole('status').textContent).toBe(locale === 'en' ? 'Scan the QR code to continue' : '请扫码继续登录')
  await expect(document.body.textContent.replace(/\u00a0/g, '').trim()).toMatchFileSnapshot(`./expected/native-authorization/${locale}-pending.expected.txt`)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: locale === 'en' ? 'Cancel' : '取消' })) })
  expect(api.cancel).toHaveBeenCalledWith(id)
  expect(selection).toHaveProperty('disabled', false)
})
it('shows expired attempts and allows a fresh attempt without exposing navigation', async () => {
  vi.useFakeTimers()
  const { api } = setup()
  vi.mocked(api.poll).mockResolvedValue({ ...initial, error: 'expired' })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan to sign in' })) })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(screen.getByRole('alert').textContent).toContain('timed out')
  expect(screen.getByRole('button', { name: 'Scan to sign in' })).toHaveProperty('disabled', false)
  expect(document.body.innerHTML).not.toContain('https://')
})
it('reports failures without displaying provider diagnostics and releases polling on unmount', async () => {
  const { api } = setup()
  vi.mocked(api.start).mockRejectedValue(new Error('private diagnostic'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan to sign in' })) })
  expect(screen.getByRole('alert').textContent).toBe('Sign-in is unavailable. Please try again.')
  expect(document.body.textContent).not.toContain('private diagnostic')
})

it('recovers a withdrawn document-load failure to a retryable entry', async () => {
  vi.useFakeTimers()
  const { api } = setup()
  vi.mocked(api.poll).mockRejectedValue(new Error('attempt withdrawn'))
  vi.mocked(api.state).mockResolvedValue(initial)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan to sign in' })) })
  await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
  expect(screen.getByRole('button', { name: 'Scan to sign in' })).toHaveProperty('disabled', false)
  expect(screen.getByRole('combobox')).toHaveProperty('disabled', false)
  expect(document.body.textContent).not.toContain('attempt withdrawn')
})

it('returns to both choices at ten seconds even during a stalled poll and ignores late results', async () => {
  vi.useFakeTimers()
  const { api, skip } = setup('zh-CN')
  const pending = Promise.withResolvers<NativeAuthorizationState>()
  vi.mocked(api.poll).mockReturnValueOnce(pending.promise)
  vi.mocked(api.cancel).mockRejectedValueOnce(new Error('private plugin error'))
  const selection = screen.getByRole('combobox')
  fireEvent.change(selection, { target: { value: 'second' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '扫码登录' })) })
  await act(async () => { await vi.advanceTimersByTimeAsync(9999) })
  expect(api.cancel).not.toHaveBeenCalled()
  expect(selection).toHaveProperty('disabled', true)
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(api.cancel).toHaveBeenCalledExactlyOnceWith(id)
  expect(selection).toHaveProperty('value', 'second')
  expect(selection).toHaveProperty('disabled', false)
  expect(screen.getByRole('alert').textContent).toContain('扫码登录失败')
  const text = document.body.textContent.replace(/\u00a0/g, '').trim()
  await expect(text + '\n').toMatchFileSnapshot('./expected/native-authorization/zh-CN-timeout.expected.txt')
  await act(async () => { pending.resolve({ ...initial, status: 'signed-in' }) })
  expect(screen.getByRole('alert').textContent).toContain('验证超时')
  expect(skip).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '不登录，直接进入' })) })
  expect(skip).toHaveBeenCalledOnce()
})

it('starts a fresh scan after expiry and clears the deadline on verification', async () => {
  vi.useFakeTimers()
  const { api, pending } = setup()
  const scan = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan to sign in' })) })
  await scan()
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  vi.mocked(api.start).mockResolvedValueOnce({ ...pending, attempt: { id, expiresAt: Date.now() + 10_000 } })
  vi.mocked(api.poll).mockResolvedValueOnce({ ...initial, status: 'signed-in' })
  await scan()
  expect(screen.getByRole('alert').textContent.trim()).toBe('')
  await act(async () => { await vi.advanceTimersByTimeAsync(11_000) })
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent.trim()).toBe('')
})

it('keeps both choices available when workspace entry fails without signing in', async () => {
  const { api, skip } = setup()
  skip.mockRejectedValueOnce(new Error('private workspace error'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue without signing in' })) })
  expect(api.start).not.toHaveBeenCalled()
  expect(screen.getByRole('alert').textContent).toBe('Workspace unavailable')
  expect(screen.getByRole('button', { name: 'Scan to sign in' })).toHaveProperty('disabled', false)
})

it('withdraws a pending scan on a failed poll without displaying plugin diagnostics', async () => {
  vi.useFakeTimers()
  const { api, pending } = setup()
  vi.mocked(api.poll).mockRejectedValueOnce(new Error('plugin error'))
  vi.mocked(api.state).mockResolvedValueOnce(pending)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Scan to sign in' })) })
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
  expect(api.cancel).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toBe('Sign-in is unavailable. Please try again.')
  expect(screen.getByRole('button', { name: 'Continue without signing in' })).toHaveProperty('disabled', false)
})
