/** Mobile settings observation reads one generation, writes exclusively and stops stale polling. */
import { Context } from '@deepseek-ai/cordis'
import type { ConnectionGeneration } from '@deepseek-ai/dsh-client-connection/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MobileState } from '@deepseek-ai/dsh-uwork-mobile/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MobileStore } from '../src/client/store.ts'

const state: MobileState = { deviceName: 'Desktop', generation: 'gen-a', status: 'connected', enabled: true }

function bench(initial: MobileState = state) {
  const ctx = new Context()
  const generation = createSnapshotStore<ConnectionGeneration | undefined>({ id: 1, host: { home: '/home/test' } })
  const getState = vi.fn(async () => ({ ok: true as const, value: initial }))
  const setEnabled = vi.fn(async () => ({ ok: true as const, value: { ...initial, enabled: false } }))
  ctx.provide('connection', { generation } as never)
  ctx.provide('remote', { uworkMobile: { getState, setEnabled } } as never)
  const store = new MobileStore(ctx)
  onTestFinished(() => { store.dispose() })
  return { ctx, getState, setEnabled, store, face: store.face }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

const phone = (face: ReturnType<typeof bench>['face']) => face.hooks.phone.getSnapshot()

it('ignores reads before watching, then reads, polls while active and stops on release', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const h = bench()
    h.face.refresh()
    h.face.change(true)
    expect(h.getState).not.toHaveBeenCalled()
    expect(h.setEnabled).not.toHaveBeenCalled()
    const stop = h.face.watch()
    expect(phone(h.face)).toEqual({})
    expect(h.getState).toHaveBeenCalledTimes(1)
    await flush()
    expect(phone(h.face)).toEqual({ value: state })
    vi.advanceTimersByTime(2000)
    expect(h.getState).toHaveBeenCalledTimes(2)
    await flush()
    expect(phone(h.face)).toEqual({ value: state })
    stop()
    h.face.refresh()
    expect(h.getState).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})

it('toggles the switch through the host generation and keeps writes exclusive while pending', async () => {
  const h = bench()
  h.face.watch()
  await flush()
  expect(phone(h.face)).toEqual({ value: state })
  const gate = Promise.withResolvers<{ ok: true; value: MobileState }>()
  h.setEnabled.mockImplementationOnce(() => gate.promise)
  h.face.change(false)
  expect(phone(h.face)).toEqual({ value: state, pending: true })
  expect(h.setEnabled).toHaveBeenCalledExactlyOnceWith(false, 'gen-a', expect.any(AbortSignal))
  h.face.change(true)
  expect(h.setEnabled).toHaveBeenCalledTimes(1)
  gate.resolve({ ok: true, value: { ...state, enabled: false } })
  await flush()
  expect(phone(h.face)).toEqual({ value: { ...state, enabled: false } })
})

it('refuses a write until the account generation is known', async () => {
  const h = bench({ deviceName: 'Desktop', generation: null, status: 'off', enabled: false })
  h.face.watch()
  await flush()
  h.face.change(true)
  expect(h.setEnabled).not.toHaveBeenCalled()
  expect(phone(h.face)).toEqual({ value: { deviceName: 'Desktop', generation: null, status: 'off', enabled: false } })
})

it('reports unavailable state for a refused, failed or rejected read and write', async () => {
  const refused = bench()
  refused.getState.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'gateway/internal' } }) as never)
  refused.face.watch()
  await flush()
  expect(phone(refused.face)).toEqual({ unavailable: true })

  const thrown = bench()
  thrown.getState.mockImplementationOnce(async () => { throw new Error('disconnected') })
  thrown.face.watch()
  await flush()
  expect(phone(thrown.face)).toEqual({ unavailable: true })

  const writeRefused = bench()
  writeRefused.face.watch()
  await flush()
  writeRefused.setEnabled.mockImplementationOnce(async () => ({ ok: false as const, error: { code: 'gateway/internal' } }) as never)
  writeRefused.face.change(false)
  await flush()
  expect(phone(writeRefused.face)).toEqual({ unavailable: true })

  const writeThrown = bench()
  writeThrown.face.watch()
  await flush()
  writeThrown.setEnabled.mockImplementationOnce(async () => { throw new Error('disconnected') })
  writeThrown.face.change(false)
  await flush()
  expect(phone(writeThrown.face)).toEqual({ unavailable: true })
})

it('drops an obsolete read result or failure after another read supersedes it', async () => {
  const h = bench()
  const first = Promise.withResolvers<{ ok: true; value: MobileState }>()
  const second = Promise.withResolvers<{ ok: true; value: MobileState }>()
  h.getState.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
  h.face.watch()
  h.face.refresh()
  second.resolve({ ok: true, value: { ...state, enabled: false } })
  await flush()
  expect(phone(h.face)).toEqual({ value: { ...state, enabled: false } })
  first.resolve({ ok: true, value: state })
  await flush()
  expect(phone(h.face)).toEqual({ value: { ...state, enabled: false } })

  const failed = bench()
  const staleFailure = Promise.withResolvers<{ ok: true; value: MobileState }>()
  const newer = Promise.withResolvers<{ ok: true; value: MobileState }>()
  failed.getState.mockImplementationOnce(() => staleFailure.promise).mockImplementationOnce(() => newer.promise)
  failed.face.watch()
  failed.face.refresh()
  staleFailure.reject(new Error('late failure'))
  await flush()
  expect(phone(failed.face)).toEqual({})
  newer.resolve({ ok: true, value: state })
  await flush()
  expect(phone(failed.face)).toEqual({ value: state })
})

it('ignores a response that settles after the observer was released', async () => {
  const h = bench()
  const gate = Promise.withResolvers<{ ok: true; value: MobileState }>()
  h.getState.mockImplementationOnce(() => gate.promise)
  const stop = h.face.watch()
  stop()
  gate.resolve({ ok: true, value: state })
  await flush()
  expect(phone(h.face)).toEqual({})
})
