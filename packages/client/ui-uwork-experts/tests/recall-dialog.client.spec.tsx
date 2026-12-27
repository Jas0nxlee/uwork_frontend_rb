// @vitest-environment jsdom
/** The recall confirmation offers one localized expert name and one description per recall phase. */
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ExpertId, ExpertOffer } from '@deepseek-ai/dsh-uwork-experts/types'
import { RecallDialog } from '../src/client/RecallDialog.tsx'
import { dictionaries } from '../src/client/locales.ts'

const en = dictionaries.en
const zh = dictionaries.zh

afterEach(cleanup)

const offer: ExpertOffer = {
  id: brandString<ExpertId>('app-builder'), revision: 1, category: 'development', name: '开发', nameEn: 'Developer',
  description: '开发工具', descriptionEn: 'Build a tool', tags: [], skillIds: [],
  starterPrompts: [], preset: 'expert-app-builder', installedRevision: 1,
}

/** The controller's shared recall phases, mirroring `store.ts`. */
type RecallState =
  | { phase: 'closed' | 'loading' }
  | { phase: 'confirm' | 'saving'; offer: ExpertOffer }
  | { phase: 'error'; reason: 'recallUnknown' | 'changed' | 'recalledNavigation' }

function dialog(initial: RecallState, chinese = false) {
  const store = createSnapshotStore<RecallState>(initial)
  const close = vi.fn()
  const confirm = vi.fn()
  const props = {
    useRecallState: bindSnapshotSelector(store),
    close, confirm, chinese: () => chinese, t: makeTranslate(chinese ? zh : en),
  } as ComponentProps<typeof RecallDialog>
  return { store, close, confirm, props }
}

it('renders nothing while the confirmation is closed', () => {
  const { props } = dialog({ phase: 'closed' })
  const view = render(<RecallDialog {...props} />)
  expect(view.container.childElementCount).toBe(0)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it.each([false, true])('names the expert in the requested language (chinese=%s)', (chinese) => {
  const { props } = dialog({ phase: 'confirm', offer }, chinese)
  const copy = chinese ? zh : en
  render(<RecallDialog {...props} />)
  const name = chinese ? offer.name : offer.nameEn
  expect(screen.getByRole('dialog', { name: copy.recallTitle.replace('{name}', name) })).toBeTruthy()
  expect(screen.getByRole('button', { name: copy.keepSummoned })).toBeTruthy()
  expect(screen.getByRole('button', { name: copy.confirmRecall })).toBeTruthy()
})

it('does not require a name while loading and keeps the description keyed by phase', () => {
  const { props, close, confirm } = dialog({ phase: 'loading' })
  render(<RecallDialog {...props} />)
  const modal = within(screen.getByRole('dialog', { name: en.recall }))
  expect(modal.getByText(en.loading)).toBeTruthy()
  expect(modal.queryByRole('button', { name: en.confirmRecall })).toBeNull()
  fireEvent.click(modal.getByRole('button', { name: en.keepSummoned }))
  expect(close).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})

it('shows the recall hint for the confirmation and keeps actions live', () => {
  const { props, close, confirm } = dialog({ phase: 'confirm', offer })
  render(<RecallDialog {...props} />)
  const modal = within(screen.getByRole('dialog'))
  expect(modal.getByText(en.recallHint)).toBeTruthy()
  fireEvent.click(modal.getByRole('button', { name: en.confirmRecall }))
  expect(confirm).toHaveBeenCalledOnce()
  fireEvent.click(modal.getByRole('button', { name: en.keepSummoned }))
  expect(close).toHaveBeenCalledOnce()
})

it('disables both actions and labels waiting while the recall saves', () => {
  const { props, close, confirm } = dialog({ phase: 'saving', offer })
  render(<RecallDialog {...props} />)
  const modal = within(screen.getByRole('dialog'))
  const keep = modal.getByRole('button', { name: en.keepSummoned })
  const waiting = modal.getByRole('button', { name: en.waiting })
  expect(keep.hasAttribute('disabled')).toBe(true)
  expect(waiting.hasAttribute('disabled')).toBe(true)
  fireEvent.click(keep)
  fireEvent.click(waiting)
  expect(close).not.toHaveBeenCalled()
  expect(confirm).not.toHaveBeenCalled()
})

it.each(['recallUnknown', 'changed', 'recalledNavigation'] as const)('reports a %s failure with a close action', (reason) => {
  const { props, close, confirm } = dialog({ phase: 'error', reason })
  render(<RecallDialog {...props} />)
  const modal = within(screen.getByRole('dialog', { name: en.recall }))
  expect(modal.getByText(en[reason])).toBeTruthy()
  expect(modal.queryByRole('button', { name: en.confirmRecall })).toBeNull()
  // The header dismiss button and the footer Close action share the label; the footer action owns the phase.
  const footerClose = modal.getAllByRole('button', { name: en.close }).find(button => button.textContent === en.close)
  expect(footerClose).toBeTruthy()
  fireEvent.click(footerClose!)
  expect(close).toHaveBeenCalledOnce()
  expect(confirm).not.toHaveBeenCalled()
})

it('follows the shared state as it changes', () => {
  const { props, store } = dialog({ phase: 'loading' })
  render(<RecallDialog {...props} />)
  expect(screen.getByRole('dialog', { name: en.recall })).toBeTruthy()
  act(() => { store.set({ phase: 'confirm', offer }) })
  expect(screen.getByRole('dialog', { name: en.recallTitle.replace('{name}', offer.nameEn) })).toBeTruthy()
  act(() => { store.set({ phase: 'closed' }) })
  expect(screen.queryByRole('dialog')).toBeNull()
})
