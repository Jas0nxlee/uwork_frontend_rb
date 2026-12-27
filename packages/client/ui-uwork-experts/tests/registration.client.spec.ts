// @vitest-environment jsdom
/** The experts plugin registers its panel, navigation entry and recall overlay, then releases them. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ExpertId, ExpertOffer } from '@deepseek-ai/dsh-uwork-experts/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

const offer: ExpertOffer = {
  id: brandString<ExpertId>('app-builder'), revision: 1, category: 'development', name: '开发', nameEn: 'Developer',
  description: '开发工具', descriptionEn: 'Build a tool', tags: [], skillIds: [],
  starterPrompts: [], preset: 'expert-app-builder', installedRevision: 1,
}

it('waits for the generated Remote namespace and slot declarations, then releases them', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  ctx.provide('workspaces', { list: createSnapshotStore({ items: [], archivedSessionIds: [], pinnedSessionIds: [] }) } as never)
  ctx.provide('sessions', { list: createSnapshotStore({ ids: [], byId: {} }) } as never)
  ctx.provide('uiWorkspace', { startSession: vi.fn(), openSession: vi.fn() } as never)
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  const unmount = vi.fn(async () => {})
  const mount = vi.fn(async () => unmount)
  const list = vi.fn(async () => ({ ok: true, value: { experts: [offer] } }))
  ctx.provide('remote', { $mount: mount, uworkExperts: { list } } as never)
  ctx.provide('remote:uworkExperts', {} as never)
  const declare = () => ctx.effect(() => slots.register({
    name: 'root',
    children: {
      'shell.overlay': { kind: 'list', scope: 'root' },
      'main': { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    },
  } as never, () => null))
  let undeclare = declare()
  const fiber = ctx.plugin({ inject, apply })
  await fiber.await()
  expect(mount).toHaveBeenCalledTimes(1)
  expect(slots.entries('shell.overlay').map(entry => entry.options.id)).toEqual(['uwork-experts.recall'])
  expect(slots.entries('main')).toHaveLength(1)
  expect(slots.entries('sidebar.panellist').map(entry => resolveSlotLabel(entry.options.label))).toEqual(['Experts'])
  const panel = slots.entries('main')[0]!.inject!() as {
    hooks: { experts: { getSnapshot: () => unknown } }
    load: (online: boolean) => void
  }
  expect(panel.hooks.experts.getSnapshot()).toEqual({ online: false, items: [] })
  expect(typeof panel.load).toBe('function')
  // The sidebar entry resolves its label from the locale namespace the plugin registered.
  expect(slots.entries('sidebar.panellist')[0]!.locale).toBe('uworkExperts')
  const dialog = slots.entries('shell.overlay')[0]!.inject!() as {
    hooks: { recallState: { getSnapshot: () => unknown } }
    close: () => void
    confirm: () => void
    chinese: () => boolean
  }
  expect(dialog.hooks.recallState.getSnapshot()).toEqual({ phase: 'closed' })
  expect(dialog.chinese()).toBe(false)
  ctx.emit('agent-preset/recall-requested', offer.preset!)
  await vi.waitFor(() => {
    expect(dialog.hooks.recallState.getSnapshot()).toMatchObject({ phase: 'confirm', offer })
  })
  expect(list).toHaveBeenCalledWith(false, expect.any(AbortSignal))
  dialog.close()
  expect(dialog.hooks.recallState.getSnapshot()).toEqual({ phase: 'closed' })
  await undeclare()
  expect(slots.entries('shell.overlay')).toHaveLength(0)
  expect(slots.entries('main')).toHaveLength(0)
  expect(slots.entries('sidebar.panellist')).toHaveLength(0)
  undeclare = declare()
  await Promise.resolve()
  expect(slots.entries('main')).toHaveLength(1)
  await fiber.dispose()
  expect(slots.entries('main')).toHaveLength(0)
  expect(unmount).toHaveBeenCalledTimes(1)
})
