/** Mobile task routes, permissions and foreground ownership follow live desktop and provisioning state. */
import { describe, expect, test } from 'vitest'
import { MobileError } from '../src/protocol.ts'
import { fixture, model, project, provider, sid, summary, type Project } from './mobile-tasks-fixture.ts'

describe('UWork mobile task routes', () => {
  test('lists no models and falls back to the route default before provisioning is ready', async () => {
    const f = fixture({ state: async () => ({ status: 'syncing' }) })
    await f.tasks.refresh()
    expect(f.tasks.data.models()).toEqual([])
    expect(f.tasks.data.defaultModel()).toBe('')
  })

  test('maps model details and skips rejected and foreign model routes', async () => {
    const f = fixture({
      state: async () => ({
        status: 'ready', provider, modelIds: ['good', 'bad', 'foreign', 'plain', 'no-default'], needsModelSelection: false,
      }),
      resolveModelInfo: async (route, id) => {
        if (id === 'bad') throw new Error('model unavailable')
        if (id === 'foreign') return { provider: 'other', id, name: 'Foreign' }
        if (id === 'plain') return { provider: route, id, name: 'Plain', inputModalities: ['text'] }
        if (id === 'no-default') {
          return { provider: route, id, name: 'NoDefault', reasoning: { efforts: [{ id: 'low', name: 'Low' }] } }
        }
        return {
          provider: route, id, name: 'Full', context: { contextWindow: 4096 }, defaultMaxTokens: 1024,
          inputModalities: ['text', 'image'],
          reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'high' },
        }
      },
    })
    await f.tasks.refresh()
    expect(f.tasks.data.models()).toEqual([
      {
        id: 'good', name: 'Full', contextWindow: 4096, maxTokens: 1024, supportsImage: true,
        thinkingConfig: { options: [{ level: 'low' }, { level: 'high' }], defaultLevel: 'high' },
      },
      { id: 'plain', name: 'Plain', supportsImage: false },
      {
        id: 'no-default', name: 'NoDefault', supportsImage: false,
        thinkingConfig: { options: [{ level: 'low' }], defaultLevel: 'low' },
      },
    ])
  })

  test('reports the default model only when the selected provider owns the ready route', async () => {
    const f = fixture()
    await f.tasks.refresh()
    expect(f.tasks.data.defaultModel()).toBe(model)
    const mismatch = fixture({ currentSelection: () => ({ provider: 'other', model }) })
    await mismatch.tasks.refresh()
    expect(mismatch.tasks.data.defaultModel()).toBe(model)
    const empty = fixture({ state: async () => ({ status: 'idle' }) })
    await empty.tasks.refresh()
    expect(empty.tasks.data.defaultModel()).toBe('')
  })

  test('blocks unknown permission names and mismatched approval or sandbox presets', async () => {
    const unknown = fixture({
      permissionPresets: {
        resolve: (name: string) => ({ approval: 'ask', sandbox: name }),
        current: () => 'custom-mode',
        defaultPreset: 'custom-mode',
      },
    })
    await unknown.tasks.refresh()
    await expect(unknown.tasks.data.submit(
      '/w/a', 'draft-one', true, { submissionId: 'submission', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Turn unavailable')
  })

  test('uses the live session permission and blocks a mismatched preset', async () => {
    const f = fixture({
      liveSession: { id: 'session' },
      permissionPresets: {
        resolve: () => ({ approval: 'ask', sandbox: 'other' }),
        current: () => 'read-only',
        defaultPreset: 'workspace-write',
      },
    })
    await f.tasks.refresh()
    await expect(f.tasks.data.submit(
      '/w/a', 'one', false, { submissionId: 'submission', prompt: 'Hello' }, model, () => {},
    )).rejects.toThrow('Turn unavailable')
  })

  test('keeps a foreground turn while its agent runs with an open user turn', async () => {
    const f = fixture({
      sessions: [summary('one', '/w/a', { running: true })],
      openTurnStartSeq: 4,
      agentStatus: 'running',
      live: true,
      history: [{
        type: 'event',
        event: {
          type: 'user/message', seq: 5, time: 5,
          data: { role: 'user', id: 'prompt', source: { kind: 'user' }, content: [{ type: 'text', text: 'Hi' }] },
        },
      }],
    })
    await f.tasks.refresh()
    await f.tasks.data.prepare?.('/w/a', 'one')
    expect(f.tasks.data.session('/w/a', 'one').foregroundExecutionId).toBe('prompt')
    await f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})
    expect(f.cancelled).toEqual([{ sessionId: sid('one') }])
  })

  test('rejects stop for a missing task and reads after grant expiry', async () => {
    const f = fixture()
    await f.tasks.refresh()
    await expect(f.tasks.data.stop('/w/a', 'absent', 'prompt', () => {})).rejects.toThrow(MobileError)
    const expired = fixture({ expiresAt: Date.now() - 1 })
    expect(() => expired.tasks.data.workspaces()).toThrow('Task unavailable')
  })

  test('reports no stored session when membership disappears between visibility and lookup', async () => {
    const f = fixture()
    await f.tasks.refresh()
    const base = project('ws', 'env-a', 'Work', ['one'])
    let reads = 0
    const flipping: Project = {
      ...base,
      get sessionIds() {
        reads += 1
        return reads === 1 ? base.sessionIds : []
      },
    }
    f.records.set('ws', flipping)
    expect(() => f.tasks.data.session('/w/a', 'one')).toThrow(MobileError)
  })
})
