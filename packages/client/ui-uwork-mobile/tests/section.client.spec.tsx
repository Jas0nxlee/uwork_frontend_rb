// @vitest-environment jsdom
/** Mobile control settings render live opt-in state and reconnect when the connection changes. */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConnectionGeneration } from '@deepseek-ai/dsh-client-connection/client'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { MobileState } from '@deepseek-ai/dsh-uwork-mobile/types'
import { MobileSection } from '../src/client/Section.tsx'
import { dictionaries } from '../src/client/locales.ts'

afterEach(cleanup)
const en = dictionaries.en
type MobileSectionProps = Parameters<typeof MobileSection>[0]

interface View {
  readonly value?: MobileState
  readonly pending?: boolean
  readonly unavailable?: boolean
}

const connected: MobileState = { deviceName: 'Desktop', generation: 'gen-a', status: 'connected', enabled: true }

function setup(view: View = { value: connected }) {
  const phone = createSnapshotStore<View>(view)
  const generation = createSnapshotStore<ConnectionGeneration | undefined>({ id: 1, host: { home: '/home/test' } })
  const watch = vi.fn(() => vi.fn())
  const refresh = vi.fn()
  const change = vi.fn()
  const props = {
    t: makeTranslate(en), close: vi.fn(),
    usePhone: bindSnapshotSelector(phone), usePhoneConnection: bindSnapshotSelector(generation),
    watch, refresh, change,
  } as MobileSectionProps
  const result = render(<MobileSection {...props} />)
  return { ...result, phone, generation, watch, refresh, change, props }
}

it('shows the current connection and forwards switch changes', () => {
  const h = setup()
  expect(h.getByRole('status').textContent).toBe('Connected')
  expect(h.getByText('Desktop')).toBeTruthy()
  const toggle = h.getByRole('switch', { name: 'Allow access from WeCom' })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(toggle.hasAttribute('disabled')).toBe(false)
  fireEvent.click(toggle)
  expect(h.change).toHaveBeenCalledExactlyOnceWith(false)
})

it('re-runs the watcher when the connection generation changes', () => {
  const h = setup()
  expect(h.watch).toHaveBeenCalledTimes(1)
  act(() => { h.generation.set({ id: 2, host: { home: '/home/test' } }) })
  expect(h.watch).toHaveBeenCalledTimes(2)
})

it('shows loading while no state has arrived and disables the switch until an account generation exists', () => {
  const h = setup({})
  expect(h.getByText('Checking connection…')).toBeTruthy()
  expect(h.getByRole('switch', { name: 'Allow access from WeCom' }).hasAttribute('disabled')).toBe(true)
  act(() => { h.phone.set({ value: { deviceName: 'Desktop', generation: null, status: 'off', enabled: false } }) })
  expect(h.getByRole('status').textContent).toBe('Off')
  expect(h.getByText(en.signIn)).toBeTruthy()
  expect(h.getByRole('switch', { name: 'Allow access from WeCom' }).hasAttribute('disabled')).toBe(true)
})

it('disables the switch while a write is pending', () => {
  const h = setup({ value: connected, pending: true })
  expect(h.getByRole('switch', { name: 'Allow access from WeCom' }).hasAttribute('disabled')).toBe(true)
})

it('reports a safe failure detail and offers refresh when the state is unavailable', () => {
  const withDetail = setup({ value: { ...connected, status: 'failed', detail: 'relay' } })
  expect(withDetail.getByRole('alert').textContent).toBe(en.relay)

  act(() => { withDetail.phone.set({ unavailable: true }) })
  expect(withDetail.getByRole('alert').textContent).toBe(en.unavailable)
  expect(withDetail.queryByRole('status')).toBeNull()
  fireEvent.click(withDetail.getByRole('button', { name: en.retry }))
  expect(withDetail.refresh).toHaveBeenCalledOnce()
})
