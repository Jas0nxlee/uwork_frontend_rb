import { describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { ComposerBlockRegistry } from '../src/client/input/blocks.ts'

const SESSION = 'blocked-session' as SessionId

describe('ComposerBlockRegistry', () => {
  it('republishes when the reason or editing permission changes', () => {
    const registry = new ComposerBlockRegistry()
    const listener = vi.fn()
    const store = registry.storeFor(SESSION)
    store.subscribe(listener)

    registry.set(SESSION, { reason: 'select a model first' })
    expect(store.getSnapshot()).toEqual({ reason: 'select a model first' })
    expect(listener).toHaveBeenCalledTimes(1)

    // Identical copy: no publication at all.
    registry.set(SESSION, { reason: 'select a model first' })
    expect(listener).toHaveBeenCalledTimes(1)

    registry.set(SESSION, { reason: 'select a model first', allowDraft: true })
    expect(store.getSnapshot()?.allowDraft).toBe(true)
    expect(listener).toHaveBeenCalledTimes(2)

    registry.set(SESSION, undefined)
    expect(store.getSnapshot()).toBeUndefined()

    registry.forget(SESSION)
    expect(registry.storeFor(SESSION).getSnapshot()).toBeUndefined()
  })

  it('preserves a read-only owner when an independent submission block changes or clears', () => {
    const registry = new ComposerBlockRegistry()
    const owner = Symbol()
    const store = registry.storeFor(SESSION)
    const pending = { reason: 'Checking', allowDraft: true }
    const readOnly = { reason: 'Read only' }
    registry.set(SESSION, pending, owner)
    registry.set(SESSION, readOnly)
    expect(store.getSnapshot()).toEqual(readOnly)
    registry.set(SESSION, undefined, owner)
    expect(store.getSnapshot()).toEqual(readOnly)
    registry.set(SESSION, pending, owner)
    expect(store.getSnapshot()).toEqual(readOnly)
    registry.set(SESSION, undefined)
    expect(store.getSnapshot()).toEqual(pending)
    registry.forget(SESSION)
    registry.set(SESSION, undefined)
    expect(registry.storeFor(SESSION).getSnapshot()).toBeUndefined()
  })
})
