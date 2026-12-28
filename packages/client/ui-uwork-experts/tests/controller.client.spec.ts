/** Expert controller recall, install and catalog reads share one confirmation and suppress stale work. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ExpertId, ExpertOffer, ExpertProblem } from '@deepseek-ai/dsh-uwork-experts/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ExpertController } from '../src/client/store.ts'

const expert: ExpertOffer = {
  id: brandString<ExpertId>('app-builder'), revision: 2, category: 'development', name: '开发', nameEn: 'Developer',
  description: '开发工具', descriptionEn: 'Build a tool', tags: [{ zh: '构建', en: 'Build' }], skillIds: ['skill-a'],
  starterPrompts: [{ zh: '编写脚本', en: 'Write a script' }],
}
const preset = 'expert-app-builder'
const installed: ExpertOffer = { ...expert, preset, installedRevision: 1 }
const unavailable = { ok: false as const, error: { code: 'gateway/internal' as const } }

function session(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: brandString<SessionId>(id), displayTitle: id, title: id, blank: false,
    updatedAt: 1, running: false, retainedBy: {}, projectionValues: { agentPreset: preset }, ...overrides,
  }
}
function workspace(id: string): WorkspaceView {
  return {
    workspaceId: brandString<WorkspaceId>(id), defaultEnvironmentId: brandString<EnvironmentId>('env-' + id),
    path: '/projects/' + id, title: id, sessionIds: [brandString<SessionId>(id)],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
}

interface Options {
  list?: (online: boolean, signal: AbortSignal) => Promise<unknown>
  recall?: (...args: unknown[]) => Promise<unknown>
  summon?: (...args: unknown[]) => Promise<unknown>
  initializeDefault?: () => Promise<WorkspaceView | undefined>
  switchPreset?: (sessionId: SessionId, agentPreset: string) => Promise<void>
  sessions?: SessionSummary[]
  locale?: string
}

function bench(options: Options = {}) {
  const ctx = new Context()
  const projects = createSnapshotStore<WorkspaceSnapshot>({
    items: [workspace('home')], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  const history = createSnapshotStore<SessionListState>({
    ids: (options.sessions ?? []).map(row => row.id),
    byId: Object.fromEntries((options.sessions ?? []).map(row => [row.id, row])),
    phase: 'ready', projectionsBySession: {},
  })
  const startSession = vi.fn()
  const openSession = vi.fn()
  const switchPreset = vi.fn(async (_sessionId: SessionId, _agentPreset: string) => {})
  if (options.switchPreset !== undefined) switchPreset.mockImplementation(options.switchPreset)
  const list = vi.fn(options.list ?? (async () => ({ ok: true, value: { experts: [installed] } })))
  const recall = vi.fn(options.recall ?? (async () => ({ ok: true, value: { experts: [expert] } })))
  const summon = vi.fn(options.summon ?? (async () => ({ ok: true, value: { ...installed, installedRevision: 2 } })))
  const initializeDefault = options.initializeDefault ?? vi.fn(async () => workspace('home'))
  ctx.provide('workspaces', { list: projects, initializeDefault } as never)
  ctx.provide('sessions', { list: history } as never)
  ctx.provide('uiWorkspace', { startSession, openSession, switchPreset } as never)
  ctx.provide('locale', { getSnapshot: () => ({ active: options.locale ?? 'en' }) } as never)
  ctx.provide('remote', { uworkExperts: { list, recall, summon } } as never)
  const rosterChanged = vi.fn()
  ctx.on('agent-preset/roster-changed', rosterChanged)
  const owner = new ExpertController(ctx)
  onTestFinished(() => { owner.dispose(); return ctx.fiber.dispose() })
  return { ctx, owner, projects, history, list, recall, summon, initializeDefault, startSession, openSession, switchPreset, rosterChanged }
}

const experts = (h: ReturnType<typeof bench>) => h.owner.face.hooks.experts.getSnapshot()
const recall = (h: ReturnType<typeof bench>) => h.owner.dialog.hooks.recallState.getSnapshot()

it('loads local and online catalogs, records workspace failures and ignores stale results', async () => {
  const missing = bench({
    list: async () => ({ ok: true, value: { experts: [expert] } }),
    initializeDefault: async () => { throw new Error('workspace failed') },
  })
  missing.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(missing)).toEqual({ online: false, items: [expert], defaultWorkspaceId: undefined, failure: 'workspace' }) })

  const refused = bench({ list: async () => ({ ok: false, error: { code: 'uwork-experts/failed', details: { reason: 'busy' } } }) })
  refused.owner.face.load(true)
  await vi.waitFor(() => { expect(experts(refused)).toEqual({ online: true, items: [], failure: 'busy' }) })

  const generic = bench({ list: async () => unavailable })
  generic.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(generic)).toEqual({ online: false, items: [], failure: 'unavailable' }) })

  const rejected = bench({ list: async () => { throw new Error('disconnected') } })
  rejected.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(rejected)).toEqual({ online: false, items: [], failure: 'unavailable' }) })

  const stale = bench()
  const gate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  stale.list.mockImplementationOnce(() => gate.promise)
  stale.owner.face.load(false)
  stale.owner.face.load(false)
  gate.resolve({ ok: true, value: { experts: [expert] } })
  await gate.promise
  expect(experts(stale)).toEqual({ online: false, items: [], pending: 'loading' })

  const failedGate = bench()
  const failing = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  failedGate.list.mockImplementationOnce(() => failing.promise)
  failedGate.owner.face.load(false)
  failedGate.owner.dispose()
  failing.reject(new Error('late failure'))
  await Promise.resolve()
  expect(experts(failedGate).failure).toBeUndefined()
})

it('keeps a pending install exclusive and releases read guards while reloading', async () => {
  const h = bench()
  const summonGate = Promise.withResolvers<RemoteResult<ExpertOffer>>()
  h.summon.mockImplementationOnce(() => summonGate.promise)
  h.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(h).items).toEqual([installed]) })
  h.owner.face.install(installed)
  expect(experts(h).pending).toBe(installed.id)
  const calls = h.list.mock.calls.length
  h.owner.face.load(false)
  expect(h.list.mock.calls.length).toBe(calls)
  summonGate.resolve({ ok: true, value: { ...installed, installedRevision: 2 } })
  await vi.waitFor(() => { expect(experts(h).pending).toBeUndefined() })
  h.owner.face.load(false)
  expect(h.list.mock.calls.length).toBe(calls + 1)
})

it('blocks reads while a recall is saving and focuses the active preset session after recall', async () => {
  const idle = session('idle', { retainedBy: {} })
  const other = session('other', { retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } })
  const active = session('active', { retainedBy: { mainView: 1 } })
  const h = bench({ sessions: [idle, other, active] })
  h.owner.face.load(true)
  await vi.waitFor(() => { expect(experts(h).online).toBe(true) })
  const recallGate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  h.recall.mockImplementationOnce(() => recallGate.promise)
  h.owner.face.recall(installed)
  expect(recall(h)).toEqual({ phase: 'confirm', offer: installed })
  h.owner.dialog.confirm()
  expect(recall(h).phase).toBe('saving')
  const calls = h.list.mock.calls.length
  h.owner.face.load(false)
  expect(h.list.mock.calls.length).toBe(calls)
  recallGate.resolve({ ok: true, value: { experts: [expert] } })
  await vi.waitFor(() => { expect(recall(h)).toEqual({ phase: 'closed' }) })
  expect(h.recall).toHaveBeenCalledExactlyOnceWith(preset, 1, expect.any(AbortSignal))
  expect(h.switchPreset).toHaveBeenCalledExactlyOnceWith(active.id, 'standard')
  expect(h.rosterChanged).toHaveBeenCalledTimes(1)
  expect(experts(h).items).toEqual([expert])
})

it('recalls into an offline list and maps online items without the removed preset', async () => {
  const otherItem: ExpertOffer = { ...expert, id: brandString<ExpertId>('other'), preset: 'expert-other', installedRevision: 1 }
  const h = bench({
    list: async () => ({ ok: true, value: { experts: [installed, otherItem] } }),
    recall: async () => ({ ok: true, value: { experts: [otherItem] } }),
  })
  h.owner.face.load(true)
  await vi.waitFor(() => { expect(experts(h).items).toHaveLength(2) })
  h.owner.face.recall(installed)
  h.owner.dialog.confirm()
  await vi.waitFor(() => { expect(recall(h)).toEqual({ phase: 'closed' }) })
  expect(experts(h)).toEqual({ online: true, defaultWorkspaceId: 'home', items: [expert, otherItem] })
})

it('reports recall failures and refreshes the roster only when the installed revision is unknown', async () => {
  const h = bench({
    list: async () => ({ ok: true, value: { experts: [installed] } }),
    recall: async () => ({ ok: false, error: { code: 'uwork-experts/failed', details: { reason: 'busy' } } }),
  })
  h.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(h).items).toEqual([installed]) })
  h.owner.face.recall(installed)
  h.owner.dialog.confirm()
  await vi.waitFor(() => { expect(recall(h)).toEqual({ phase: 'error', reason: 'busy' }) })
  expect(h.rosterChanged).not.toHaveBeenCalled()

  const changed = bench({
    recall: async () => ({ ok: false, error: { code: 'uwork-experts/failed', details: { reason: 'changed' } } }),
  })
  changed.owner.face.recall(installed)
  changed.owner.dialog.confirm()
  await vi.waitFor(() => { expect(recall(changed)).toEqual({ phase: 'error', reason: 'changed' }) })
  expect(changed.rosterChanged).toHaveBeenCalledTimes(1)

  const unknown = bench({ recall: async () => ({ ok: false, error: unavailable.error }) })
  unknown.owner.face.recall(installed)
  unknown.owner.dialog.confirm()
  await vi.waitFor(() => { expect(recall(unknown)).toEqual({ phase: 'error', reason: 'recallUnknown' }) })
  expect(unknown.rosterChanged).toHaveBeenCalledTimes(1)

  const rejected = bench({ recall: async () => { throw new Error('disconnected') } })
  rejected.owner.face.recall(installed)
  rejected.owner.dialog.confirm()
  await vi.waitFor(() => { expect(recall(rejected)).toEqual({ phase: 'error', reason: 'recallUnknown' }) })
})

it('reports a recall that fails while switching the active conversation', async () => {
  const active = session('active', { retainedBy: { mainView: 1 } })
  const h = bench({
    sessions: [active],
    switchPreset: async () => { throw new Error('navigation failed') },
  })
  h.owner.face.recall(installed)
  h.owner.dialog.confirm()
  await vi.waitFor(() => { expect(recall(h)).toEqual({ phase: 'error', reason: 'recalledNavigation' }) })
  expect(h.rosterChanged).toHaveBeenCalledTimes(1)

  const closing = bench({ sessions: [active] })
  const switchGate = Promise.withResolvers<undefined>()
  closing.switchPreset.mockImplementationOnce(async () => { await switchGate.promise })
  closing.owner.face.recall(installed)
  closing.owner.dialog.confirm()
  await vi.waitFor(() => { expect(closing.switchPreset).toHaveBeenCalledOnce() })
  closing.owner.dispose()
  switchGate.resolve(undefined)
  await switchGate.promise
  await Promise.resolve()
  expect(recall(closing).phase).toBe('saving')
})

it('requires a complete confirmation offer and ignores unrelated confirmation phases', async () => {
  const h = bench()
  h.owner.dialog.confirm()
  expect(recall(h)).toEqual({ phase: 'closed' })

  const missing: ExpertOffer = { ...expert, preset }
  h.owner.face.recall(missing)
  h.owner.dialog.confirm()
  expect(recall(h)).toEqual({ phase: 'error', reason: 'changed' })

  const presetless: ExpertOffer = { ...expert, installedRevision: 1 }
  const noPreset = bench()
  noPreset.owner.face.recall(presetless)
  expect(recall(noPreset)).toEqual({ phase: 'closed' })
})

it('resolves catalog offers for recall and reports changed or unknown entries', async () => {
  const h = bench()
  h.owner.face.recall(installed)
  await h.owner.requestRecall(preset)
  expect(recall(h)).toEqual({ phase: 'confirm', offer: installed })

  const changed = bench({ list: async () => ({ ok: true, value: { experts: [expert] } }) })
  await changed.owner.requestRecall('expert-other')
  expect(recall(changed)).toEqual({ phase: 'error', reason: 'changed' })
  expect(changed.rosterChanged).toHaveBeenCalledTimes(1)

  const unknown = bench({ list: async () => ({ ok: false, error: { code: 'gateway/internal' } }) })
  await unknown.owner.requestRecall(preset)
  expect(recall(unknown)).toEqual({ phase: 'error', reason: 'recallUnknown' })
  expect(unknown.rosterChanged).toHaveBeenCalledTimes(1)

  const rejected = bench({ list: async () => { throw new Error('disconnected') } })
  await rejected.owner.requestRecall(preset)
  expect(recall(rejected)).toEqual({ phase: 'error', reason: 'recallUnknown' })

  const repeated = bench()
  const gate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  repeated.list.mockImplementationOnce(() => gate.promise)
  const pending = repeated.owner.requestRecall(preset)
  await repeated.owner.requestRecall(preset)
  repeated.owner.dialog.close()
  gate.resolve({ ok: true, value: { experts: [installed] } })
  await pending
  expect(recall(repeated)).toEqual({ phase: 'closed' })
})

it('closes recall without interrupting a save and aborts a pending lookup', async () => {
  const h = bench()
  const gate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  h.list.mockImplementationOnce(() => gate.promise)
  const pending = h.owner.requestRecall(preset)
  h.owner.dialog.close()
  expect(h.list.mock.calls[0]![1].aborted).toBe(true)
  gate.resolve({ ok: true, value: { experts: [installed] } })
  await pending
  expect(recall(h)).toEqual({ phase: 'closed' })

  const saving = bench()
  const recallGate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  saving.recall.mockImplementationOnce(() => recallGate.promise)
  saving.owner.face.recall(installed)
  saving.owner.dialog.confirm()
  saving.owner.dialog.close()
  expect(recall(saving).phase).toBe('saving')
  recallGate.resolve({ ok: true, value: { experts: [expert] } })
  await vi.waitFor(() => { expect(recall(saving)).toEqual({ phase: 'closed' }) })
})

it('ignores a recall response that arrives after disposal', async () => {
  const h = bench()
  const gate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  h.recall.mockImplementationOnce(() => gate.promise)
  h.owner.face.recall(installed)
  h.owner.dialog.confirm()
  h.owner.dispose()
  gate.resolve({ ok: false, error: new RemoteError('gateway/internal', 'refused', {}) })
  await gate.promise
  await Promise.resolve()
  expect(recall(h).phase).toBe('saving')
})

it('offers start only for a preset without pending work and passes optional drafts', () => {
  const h = bench()
  h.owner.face.start({ ...expert, preset }, brandString<WorkspaceId>('home'))
  expect(h.startSession).toHaveBeenCalledExactlyOnceWith(brandString<WorkspaceId>('home'), { agentPreset: preset })

  h.owner.face.start(expert, brandString<WorkspaceId>('home'))
  expect(h.startSession).toHaveBeenCalledTimes(1)

  const pending = bench()
  const summonGate = Promise.withResolvers<RemoteResult<ExpertOffer>>()
  pending.summon.mockImplementationOnce(() => summonGate.promise)
  pending.owner.face.load(false)
  void pending.initializeDefault()
  return Promise.resolve().then(async () => {
    await vi.waitFor(() => { expect(experts(pending).items).toEqual([installed]) })
    pending.owner.face.install(installed)
    pending.owner.face.start(installed, brandString<WorkspaceId>('home'))
    expect(pending.startSession).not.toHaveBeenCalled()
    summonGate.resolve({ ok: true, value: { ...installed, installedRevision: 2 } })
  })
})

it('refuses starts and installs while the offered preset is missing or another request owns the catalog', async () => {
  const h = bench()
  h.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(h).items).toEqual([installed]) })

  const recallGate = Promise.withResolvers<RemoteResult<{ experts: readonly ExpertOffer[] }>>()
  h.recall.mockImplementationOnce(() => recallGate.promise)
  h.owner.face.recall(installed)
  h.owner.dialog.confirm()
  h.owner.face.install(installed)
  expect(h.summon).not.toHaveBeenCalled()
  recallGate.resolve({ ok: true, value: { experts: [expert] } })
  await vi.waitFor(() => { expect(recall(h).phase).toBe('closed') })

  h.owner.face.install({ ...installed, revision: 99 })
  expect(h.summon).not.toHaveBeenCalled()
})

it('waits for the roster before starting an install and applies the returned offer in place', async () => {
  const otherItem: ExpertOffer = { ...expert, id: brandString<ExpertId>('other'), preset: 'expert-other', installedRevision: 1 }
  const h = bench({ list: async () => ({ ok: true, value: { experts: [installed, otherItem] } }) })
  h.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(h).items).toHaveLength(2) })
  const update = { ...installed, installedRevision: 2 }
  h.summon.mockResolvedValueOnce({ ok: true, value: update })
  h.owner.face.install(installed)
  expect(h.summon).toHaveBeenCalledExactlyOnceWith(
    { id: installed.id, revision: installed.revision, online: false }, expect.any(AbortSignal))
  await vi.waitFor(() => { expect(experts(h).items).toEqual([update, otherItem]) })
  expect(h.rosterChanged).toHaveBeenCalledTimes(1)
})

it('reports install failures and ignores responses after aborts', async () => {
  const failed = bench({ summon: async () => ({ ok: false, error: { code: 'uwork-experts/failed', details: { reason: 'storage' } } }) })
  failed.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(failed).items).toEqual([installed]) })
  failed.owner.face.install(installed)
  await vi.waitFor(() => { expect(experts(failed).failure).toBe('storage') })

  const generic = bench({ summon: async () => unavailable })
  generic.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(generic).items).toEqual([installed]) })
  generic.owner.face.install(installed)
  await vi.waitFor(() => { expect(experts(generic).failure).toBe('unavailable') })

  const rejected = bench({ summon: async () => { throw new Error('disconnected') } })
  rejected.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(rejected).items).toEqual([installed]) })
  rejected.owner.face.install(installed)
  await vi.waitFor(() => { expect(experts(rejected).failure).toBe('unavailable') })

  const stale = bench()
  const gate = Promise.withResolvers<RemoteResult<ExpertOffer>>()
  stale.summon.mockImplementationOnce(() => gate.promise)
  stale.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(stale).items).toEqual([installed]) })
  stale.owner.face.install(installed)
  stale.owner.dispose()
  gate.reject(new Error('late failure'))
  await Promise.resolve()
  expect(experts(stale).failure).toBeUndefined()
  expect(experts(stale).pending).toBe(installed.id)

  const aborted = bench()
  const abortedGate = Promise.withResolvers<RemoteResult<ExpertOffer>>()
  aborted.summon.mockImplementationOnce(() => abortedGate.promise)
  aborted.owner.face.load(false)
  await vi.waitFor(() => { expect(experts(aborted).items).toEqual([installed]) })
  aborted.owner.face.install(installed)
  aborted.owner.dispose()
  abortedGate.resolve({ ok: true, value: { ...installed, installedRevision: 2 } })
  await abortedGate.promise
  await Promise.resolve()
  expect(experts(aborted).items).toEqual([installed])
})

it('reports the active locale and delegates navigation actions', () => {
  const zh = bench({ locale: 'zh' })
  expect(zh.owner.face.chinese()).toBe(true)
  const en = bench()
  expect(en.owner.face.chinese()).toBe(false)
  en.owner.face.resume(brandString<SessionId>('recent'))
  expect(en.openSession).toHaveBeenCalledExactlyOnceWith(brandString<SessionId>('recent'))
})

it.each<ExpertProblem>(['busy', 'changed', 'unavailable', 'integrity', 'unconfigured', 'storage', 'activation'])(
  'reports the %s catalog problem through the shared failure state',
  async (problem) => {
    const h = bench({ list: async () => ({ ok: false, error: { code: 'uwork-experts/failed', details: { reason: problem } } }) })
    h.owner.face.load(false)
    await vi.waitFor(() => { expect(experts(h).failure).toBe(problem) })
  },
)
