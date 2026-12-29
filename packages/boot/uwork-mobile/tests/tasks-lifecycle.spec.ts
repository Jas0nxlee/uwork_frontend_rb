/** Mobile task refresh lifecycle: cached summaries, window reads, preparation and admission failures. */
import { describe, expect, test, vi } from 'vitest'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller'
import { fixture, model, project, provider, sid, summary } from './mobile-tasks-fixture.ts'

const legacy = (): Partial<SessionSummary> => ({ projections: { kind: 'legacy', asOfSeq: 1 } as never })
const first = (f: ReturnType<typeof fixture>): SessionSummary => f.items[0]!

describe('MobileTasks refresh and write lifecycle', () => {
  test('reads a cached summary when a legacy projection keeps its hint and timestamp', async () => {
    const legacyItem = summary('one', '/w/a', legacy())
    const f = fixture({ sessions: [legacyItem] })
    const projections = f.projectionsMock
    projections.mockResolvedValue({ kind: 'sequenced', asOfSeq: 7, values: {
      agentPreset: 'standard', title: 'Cached title',
      modelSelection: { next: { provider, model }, lastUsed: null },
    } })
    f.items[0] = { ...legacyItem, projections: { kind: 'legacy', asOfSeq: 7 } as never }
    await f.tasks.refresh()
    expect(projections).toHaveBeenCalledTimes(1)
    expect(f.tasks.data.sessions()).toMatchObject([{ title: 'Cached title' }])
    await f.tasks.refresh()
    expect(projections).toHaveBeenCalledTimes(1)
    expect(f.tasks.data.sessions()).toMatchObject([{ title: 'Cached title' }])
    f.items[0] = { ...first(f), updatedAt: 11 }
    await f.tasks.refresh()
    expect(projections).toHaveBeenCalledTimes(2)
  })

  test('skips sessions whose summary is missing, unowned, non-preset or not a mobile task', async () => {
    const f = fixture({
      projects: [project('ws', 'env-a', 'Work', ['one', 'two'])],
      sessions: [summary('one', '/w/a', legacy()), summary('two', '/w/a', legacy())],
    })
    const projections = f.projectionsMock
    projections.mockResolvedValue(undefined)
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(0)
    projections.mockResolvedValue({ kind: 'sequenced', asOfSeq: 2, values: { agentPreset: '', title: null } })
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(0)
    projections.mockResolvedValue({ kind: 'sequenced', asOfSeq: 2, values: { agentPreset: 'standard', title: 'x' } })
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(2)
    f.experts.ownsSession.mockResolvedValueOnce(false)
    f.items[0] = { ...f.items[0]!, updatedAt: 20 }
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(1)
    f.experts.mobileTask.mockResolvedValueOnce(undefined)
    f.items[0] = { ...first(f), updatedAt: 21 }
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(1)
    f.experts.mobileTask.mockResolvedValue({ expert: { name: 'Planner' } })
    projections.mockResolvedValue({ kind: 'sequenced', asOfSeq: 3, values: { agentPreset: 'standard', title: undefined } })
    f.items[0] = { ...first(f), updatedAt: 22, projections: { kind: 'legacy', asOfSeq: 3 } as never }
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()[0]?.title).toBe('【Planner】')
    f.experts.mobileTask.mockResolvedValue({})
    projections.mockResolvedValue({ kind: 'sequenced', asOfSeq: 4, values: { agentPreset: 'standard', title: 'No extras' } })
    f.items[0] = { ...first(f), updatedAt: 23, projections: { kind: 'legacy', asOfSeq: 4 } as never }
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()[0]?.title).toBe('No extras')
  })

  test('accepts a refreshed projection that carries only a preset and title', async () => {
    const f = fixture({ sessions: [summary('one', '/w/a', legacy())] })
    f.projectionsMock.mockResolvedValue({
      kind: 'sequenced', asOfSeq: 1, values: { agentPreset: 'standard', title: undefined },
    })
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toMatchObject([{ id: 'one', title: '', modelOverride: 'unavailable' }])
  })

  test('hides a blank task that was never read and caps the listed tasks at one hundred', async () => {
    const many = Array.from({ length: 101 }, (_, index) => summary('s' + String(index), '/w/a'))
    const f = fixture({
      projects: [project('ws', 'env-a', 'Work', many.map(item => item.sessionId))],
      sessions: many,
    })
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(100)
    const hidden = fixture({
      projects: [project('ws', 'env-a', 'Work', ['one'])],
      sessions: [summary('one', '/w/a', { blank: true })],
    })
    await hidden.tasks.refresh()
    expect(hidden.tasks.data.sessions()).toEqual([])
    hidden.archived.push(sid('one'))
    await hidden.tasks.refresh()
    expect(hidden.tasks.data.sessions()).toEqual([])
  })

  test('shows a read blank task and drops it once archived', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    await f.tasks.data.submit('/w/a', 'draft-one', true, { submissionId: 's', prompt: 'Hello' }, model, () => {})
    f.items.push(summary('draft-one', '/w/a', { blank: true }))
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toHaveLength(1)
    f.archived.push(sid('draft-one'))
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toEqual([])
  })

  test('fills a missing title and outcome from the read window', async () => {
    const f = fixture({
      sessions: [summary('one', '/w/a', legacy())],
      liveAgent: () => undefined,
    })
    f.projectionsMock.mockResolvedValue({
      kind: 'sequenced', asOfSeq: 1, values: { agentPreset: 'standard', title: null },
    })
    f.controller.events = async () => ({ records: [
      { type: 'event', event: { seq: 1, time: 1, type: 'user/message', data: {
        role: 'user', id: 'prompt', source: { kind: 'user' }, content: [{ type: 'text', text: 'First prompt' }],
      } } },
      { type: 'event', event: { seq: 2, time: 2, type: 'assistant/message', data: { message: {
        role: 'assistant', id: 'reply', source: { kind: 'model' }, content: [{ type: 'text', text: 'Answer' }],
      } } } },
      { type: 'event', event: { seq: 3, time: 3, type: 'turn/end', data: { reason: { kind: 'error' } } } },
    ], hasMore: false })
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()[0]?.title).toBe('')
    await f.tasks.data.prepare?.('/w/a', 'one')
    expect(f.tasks.data.session('/w/a', 'one')).toMatchObject({ title: 'First prompt', status: 'error' })
    const empty = fixture({ sessions: [summary('one', '/w/a', legacy())] })
    empty.projectionsMock.mockResolvedValue({
      kind: 'sequenced', asOfSeq: 1, values: { agentPreset: 'standard', title: null },
    })
    await empty.tasks.refresh()
    await empty.tasks.data.prepare?.('/w/a', 'one')
    expect(empty.tasks.data.sessions()[0]?.title).toBe('')
    const rich = fixture({ sessions: [summary('one', '/w/a', legacy())] })
    rich.projectionsMock.mockResolvedValue({ kind: 'sequenced', asOfSeq: 1, values: {
      agentPreset: 'standard', title: 'Rich',
      permissions: { currentValue: 'read-only' },
      modelSelection: { next: { provider, model }, lastUsed: null },
      sessionListMetadata: { blank: false, lastPromptAt: 1 },
    } })
    await rich.tasks.refresh()
    expect(rich.tasks.data.sessions()).toMatchObject([{ title: 'Rich' }])
  })

  test('prepares only a listed task and re-reads a replaced task after reading', async () => {
    const f = fixture()
    await f.tasks.refresh()
    await f.tasks.data.prepare?.('/w/a', 'absent')
    await expect(f.tasks.data.prepare?.('/w/b', 'one')).rejects.toThrow('Task unavailable')
    f.items[0] = summary('one', '/w/a', { updatedAt: 11 })
    await f.tasks.data.prepare?.('/w/a', 'one')
    let replaced = false
    const events = f.controller.events
    f.controller.events = async (request, signal) => {
      if (!replaced) {
        replaced = true
        f.items[0] = summary('one', '/w/a', { updatedAt: 12 })
        await f.tasks.refresh()
      }
      return await events(request, signal)
    }
    await f.tasks.data.prepare?.('/w/a', 'one')
    expect(replaced).toBe(true)
  })

  test('displays a live agent reasoning effort and expert title', async () => {
    const live = {
      session: { header: { cwd: '/w/a', createdAt: 5 } }, status: 'idle',
      inbox: { nextStep: [] as unknown[], nextTurn: [] as unknown[] }, ctx: {},
      model: { current: () => ({ provider, model, reasoningEffort: 'high' }), select: () => {} },
    }
    const f = fixture({ sessions: [summary('one', '/w/a')], liveAgent: () => live })
    f.experts.mobileTask.mockResolvedValue({ expert: { name: 'Reviewer' } })
    await f.tasks.refresh()
    expect(f.tasks.data.sessions()).toMatchObject([{ thinkingLevel: 'high' }])
    expect(f.tasks.data.session('/w/a', 'one').title).toBe('【Reviewer】Hello')
    f.experts.mobileTask.mockResolvedValue({})
    await f.tasks.refresh()
    expect(f.tasks.data.session('/w/a', 'one').thinkingLevel).toBe('high')
  })

  test('warns when an invalidated refresh fails while the lifetime is live and stays quiet after abort', async () => {
    const f = fixture()
    await f.tasks.refresh()
    const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
    f.controller.list = async () => { throw new Error('list failed') }
    await expect(f.tasks.data.submit('/w/a', 'one', false, { submissionId: 's', prompt: 'Hello' }, model, () => {}))
      .resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith('Could not refresh the accepted mobile message')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('Mobile task list refresh failed') })
    warn.mockRestore()
    const aborted = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await aborted.tasks.refresh()
    const quiet = vi.spyOn(aborted.ctx.logger, 'warn').mockImplementation(() => {})
    aborted.controller.list = async () => {
      aborted.owner.abort()
      throw new Error('refresh failed after abort')
    }
    await expect(aborted.tasks.data.submit('/w/a', 'draft', true, { submissionId: 's', prompt: 'Hello' }, model, () => {}))
      .resolves.toBeUndefined()
    expect(quiet).not.toHaveBeenCalled()
    quiet.mockRestore()
  })

  test('refuses writes whose session generation changed', async () => {
    const f = fixture()
    await f.tasks.refresh()
    const withSession = f.identityService.withSession
    f.identityService.withSession = async (run, signal) => await withSession(run, signal)
    f.identityService.withSession = async run => await run({
      orgId: 'org', userId: 'employee', generation: 'other', token: 't', signal: f.owner.signal,
    })
    await expect(f.tasks.data.submit('/w/a', 'one', false, { submissionId: 's', prompt: 'Hello' }, model, () => {}))
      .rejects.toThrow('Task unavailable')
    expect(f.queued).toEqual([])
  })

  test('denies a submission when the route, model, session record or agent does not match', async () => {
    const create = (f: ReturnType<typeof fixture>): Promise<unknown> =>
      f.tasks.data.submit('/w/a', 'draft', true, { submissionId: 's', prompt: 'Hello' }, model, () => {})
    const route = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await route.tasks.refresh()
    await expect(create(route)).resolves.toBeUndefined()
    const noRoute = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await noRoute.tasks.refresh()
    noRoute.provisioning.getState = async () => ({ status: 'ready', provider: 'other', modelIds: [model], needsModelSelection: false })
    await expect(create(noRoute)).rejects.toThrow('Task unavailable')
    const existing = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [], sessionExists: () => ({ id: 'draft' }) })
    await existing.tasks.refresh()
    await expect(create(existing)).rejects.toThrow('Task unavailable')
    const mismatch = fixture({
      projects: [project('ws', 'env-a', 'Work')], sessions: [],
      liveAgent: () => undefined,
    })
    mismatch.controller.create = async () => ({ sessionId: sid('draft-other') })
    await mismatch.tasks.refresh()
    await expect(create(mismatch)).rejects.toThrow('Task unavailable')
    const noAgent = fixture({
      projects: [project('ws', 'env-a', 'Work')], sessions: [],
      liveAgent: () => undefined,
    })
    noAgent.controller.resolveAgent = async () => ({ error: 'missing' })
    await noAgent.tasks.refresh()
    await expect(create(noAgent)).rejects.toThrow('Task unavailable')
    const preset = fixture({
      projects: [project('ws', 'env-a', 'Work')], sessions: [],
      composedPreset: () => 'other',
    })
    await preset.tasks.refresh()
    await expect(create(preset)).rejects.toThrow('Task unavailable')
    const unowned = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await unowned.tasks.refresh()
    unowned.experts.mobileTask.mockResolvedValueOnce(undefined)
    await expect(create(unowned)).rejects.toThrow('Task unavailable')
  })

  test('refuses admission when the queued target effort differs from the selected one', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    f.llm.resolveModelInfo = async (route, id) => ({
      provider: route, id, name: 'Flash', reasoning: { efforts: [{ id: 'high' }], defaultEffort: 'high' },
    })
    f.llm.resolveCallConfig = async (config) => {
      const value = config as { reasoningEffort?: string }
      value.reasoningEffort = 'low'
      return config
    }
    await f.tasks.refresh()
    await expect(f.tasks.data.submit('/w/a', 'draft', true, { submissionId: 's', prompt: 'Hello' }, model, () => {}, 'high'))
      .rejects.toThrow('Task unavailable')
  })

  test('refuses admission when the queued target model differs from the selected one', async () => {
    const f = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await f.tasks.refresh()
    const original = f.agent.model.current
    f.controller.queueText = async (_id, _requestId, _text, admit) => {
      f.agent.model.current = () => ({ provider, model: 'other', reasoningEffort: undefined })
      try { admit(f.agent) } finally { f.agent.model.current = original }
      return {}
    }
    await expect(f.tasks.data.submit('/w/a', 'draft', true, { submissionId: 's', prompt: 'Hello' }, model, () => {}))
      .rejects.toThrow('Task unavailable')
  })

  test('denies a resume for an unknown task and a draft without an identifier', async () => {
    const f = fixture()
    await f.tasks.refresh()
    await expect(f.tasks.data.submit('/w/a', 'absent', false, { submissionId: 's', prompt: 'Again' }, model, () => {}))
      .rejects.toThrow('Task unavailable')
    const draft = fixture({ projects: [project('ws', 'env-a', 'Work')], sessions: [] })
    await draft.tasks.refresh()
    await expect(draft.tasks.data.submit('/w/a', undefined as never, true, { submissionId: 's', prompt: 'Hello' }, model, () => {}))
      .rejects.toThrow('Task unavailable')
  })

  test('stops only a running task owned by this employee and matching its displayed preset', async () => {
    const f = fixture({ sessions: [summary('one', '/w/a', { running: true })] })
    const live = { ...f.agent, status: 'running' }
    f.agents.get = () => live
    f.agents.turnBoundaryOf = () => ({ openTurnStartSeq: 1, lastTurn: 1 })
    f.controller.events = async () => ({ records: [
      { type: 'event', event: { seq: 1, time: 1, type: 'user/message', data: {
        role: 'user', id: 'prompt', source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello' }],
      } } },
    ], hasMore: false })
    await f.tasks.refresh()
    await f.tasks.data.prepare?.('/w/a', 'one')
    expect(f.tasks.data.session('/w/a', 'one').foregroundExecutionId).toBe('prompt')
    await expect(f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})).resolves.toBeUndefined()
    expect(f.cancelled).toHaveLength(1)
    f.experts.mobileTask.mockResolvedValueOnce(undefined)
    await expect(f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})).rejects.toThrow('Task unavailable')
    live.status = 'idle'
    await expect(f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})).rejects.toThrow('Task unavailable')
    f.agents.get = () => undefined
    await expect(f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})).rejects.toThrow('Task unavailable')
    live.status = 'running'
    f.agents.get = () => live
    const withSession = f.identityService.withSession
    f.identityService.withSession = async (run, signal) => {
      f.archived.push(sid('one'))
      return await withSession(run, signal)
    }
    await expect(f.tasks.data.stop('/w/a', 'one', 'prompt', () => {})).rejects.toThrow('Task unavailable')
  })
})
