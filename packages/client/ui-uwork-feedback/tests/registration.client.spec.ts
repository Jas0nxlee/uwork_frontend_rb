// @vitest-environment jsdom
/** Registration and withdrawal of the feedback settings section against a synthetic Host Remote. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'

async function mountClient() {
  const ctx = new Context()
  ctx.provide('connection', { generation: createSnapshotStore(undefined) } as never)
  ctx.provide('resources', {} as never)
  onTestFinished(() => ctx.fiber.dispose())
  hostApply()
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  slots.installLocale(locale)
  const submit = vi.fn(async () => ({ ok: true as const, value: { id: 1, ticketNo: 'FB-20261221-000001', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z' } }))
  const namespace = { submit }
  const unmount = vi.fn(async () => {})
  ctx.provide('remote', { $mount: vi.fn(async () => unmount), uworkFeedback: namespace } as never)
  ctx.provide('remote:uworkFeedback', namespace as never)
  ctx.effect(() => slots.register({ name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } } } as never, () => null))
  const fiber = ctx.plugin({ inject, apply })
  await fiber.await()
  return { ctx, slots, fiber, unmount, submit }
}

it('registers the help and feedback settings section and withdraws it on unload', async () => {
  const { slots, fiber, unmount } = await mountClient()
  const entries = slots.entries('settings.section')
  expect(entries).toHaveLength(1)
  expect(entries[0]!.options.id).toBe('uwork-feedback')
  expect(entries[0]!.options.order).toBe(30)
  expect(resolveSlotLabel(entries[0]!.options.label)).toBe('Help & feedback')
  const face = entries[0]!.inject!() as { submit: (draft: never, signal: AbortSignal) => Promise<unknown> }
  const result = await face.submit({ expectedGeneration: 'test-generation', requestId: 'req-feedback-0001', category: 'bug', content: 'synthetic problem' } as never, new AbortController().signal)
  expect(result).toEqual({ ok: true, ticket: { id: 1, ticketNo: 'FB-20261221-000001', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z' } })
  await fiber.dispose()
  expect(slots.entries('settings.section')).toHaveLength(0)
  expect(unmount).toHaveBeenCalledTimes(1)
})

it('does not register a section when the Host Remote namespace never becomes available', async () => {
  const ctx = new Context()
  ctx.provide('connection', { generation: createSnapshotStore(undefined) } as never)
  ctx.provide('resources', {} as never)
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  ctx.provide('locale', new LocaleRuntime(ctx))
  const unmount = vi.fn(async () => {})
  ctx.provide('remote', { $mount: vi.fn(async () => unmount) } as never)
  ctx.effect(() => slots.register({ name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } } } as never, () => null))
  await ctx.plugin({ inject, apply }).await()
  expect(slots.entries('settings.section')).toHaveLength(0)
  expect(unmount).not.toHaveBeenCalled()
})
