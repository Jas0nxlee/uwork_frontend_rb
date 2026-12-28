// @vitest-environment jsdom
/** The mobile control plugin publishes its settings section and releases it with the connection. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apply, inject } from '../src/client/index.ts'

it('waits for the Remote namespace and settings slot, then releases both', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.get('slots') as SlotRegistry
  const unmount = vi.fn(async () => {})
  const mount = vi.fn(async () => unmount)
  const getState = vi.fn(async () => ({
    ok: true as const,
    value: { deviceName: 'Desktop', generation: null, status: 'off', enabled: false },
  }))
  ctx.provide('connection', { generation: createSnapshotStore(undefined) } as never)
  ctx.provide('remote', { $mount: mount, uworkMobile: { getState } } as never)
  ctx.provide('remote:uworkMobile', {} as never)
  const declare = () => ctx.effect(() => slots.register({
    name: 'root', children: { 'settings.section': { kind: 'list', scope: 'root' } },
  } as never, () => null))
  let undeclare = declare()
  const fiber = ctx.plugin({ inject, apply })
  await fiber.await()
  expect(mount).toHaveBeenCalledTimes(1)
  expect(slots.entries('settings.section')).toHaveLength(1)
  const entry = slots.entries('settings.section')[0]!
  expect(entry.options).toMatchObject({ id: 'uwork-mobile', order: -19 })
  expect(resolveSlotLabel(entry.options.label)).toBe('Mobile control')
  const face = entry.inject!() as {
    hooks: { phone: { getSnapshot: () => unknown } }
    watch: () => () => void
    change: (enabled: boolean) => void
  }
  expect(face.hooks.phone.getSnapshot()).toEqual({})
  await undeclare()
  expect(slots.entries('settings.section')).toHaveLength(0)
  undeclare = declare()
  await Promise.resolve()
  expect(slots.entries('settings.section')).toHaveLength(1)
  await fiber.dispose()
  expect(slots.entries('settings.section')).toHaveLength(0)
  expect(unmount).toHaveBeenCalledTimes(1)
})
