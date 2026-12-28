// @vitest-environment jsdom
/** The expert panel chooses a workspace by identity and opens conversations through native navigation. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { en as common } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ExpertId, ExpertOffer, ExpertProblem } from '@deepseek-ai/dsh-uwork-experts/types'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ExpertPage } from '../src/client/Page.tsx'
import { dictionaries } from '../src/client/locales.ts'
import { ExpertController } from '../src/client/store.ts'

afterEach(cleanup)

const expert: ExpertOffer = {
  id: brandString<ExpertId>('app-builder'), revision: 1, category: 'development', name: '开发', nameEn: 'Developer',
  description: '开发工具', descriptionEn: 'Build a tool', tags: [], skillIds: [],
  starterPrompts: [{ zh: '编写脚本', en: 'Write a script' }],
}
const preset = 'expert-app-builder'
const active = { ...expert, preset, installedRevision: 1 }
function workspace(id: string, title: string): WorkspaceView {
  return {
    workspaceId: brandString<WorkspaceId>(id), defaultEnvironmentId: brandString<EnvironmentId>(`env-${id}`),
    path: '/projects/' + id, title, sessionIds: [brandString<SessionId>(id)],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
}
const recent = workspace('recent', 'Recent project')
const home = workspace('home', 'default-workspace')

function mount(
  items: WorkspaceView[], initializeDefault: () => Promise<WorkspaceView | undefined>,
  offer: ExpertOffer = active, onlineFailure?: ExpertProblem,
) {
  const ctx = new Context()
  const projects = createSnapshotStore<WorkspaceSnapshot>({
    items, archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  const summaries: SessionSummary[] = items.map(item => ({
    id: item.sessionIds[0]!, displayTitle: item.title, title: item.title + ' chat', blank: false,
    updatedAt: 1, running: false, retainedBy: {}, projectionValues: { agentPreset: preset },
  }))
  const history = createSnapshotStore<SessionListState>({
    ids: summaries.map(row => row.id), byId: Object.fromEntries(summaries.map(row => [row.id, row])),
    phase: 'ready', projectionsBySession: {},
  })
  const startSession = vi.fn()
  const openSession = vi.fn()
  ctx.provide('workspaces', { list: projects, initializeDefault } as never)
  ctx.provide('sessions', { list: history } as never)
  ctx.provide('uiWorkspace', { startSession, openSession } as never)
  ctx.provide('locale', { getSnapshot: () => ({ active: 'en' }) } as never)
  ctx.provide('remote', { uworkExperts: {
    list: async (online: boolean) => online && onlineFailure
      ? { ok: false, error: { code: 'uwork-experts/failed', details: { reason: onlineFailure } } }
      : { ok: true, value: { experts: [offer] } },
    summon: async () => ({ ok: true, value: active }),
  } } as never)
  const owner = new ExpertController(ctx)
  onTestFinished(() => { owner.dispose(); return ctx.fiber.dispose() })
  const { hooks, ...actions } = owner.face
  const props = {
    ...actions, t: makeTranslate(dictionaries.en, common),
    useProjects: bindSnapshotSelector(hooks.projects), useHistory: bindSnapshotSelector(hooks.history),
    useExperts: bindSnapshotSelector(hooks.experts),
  } as Parameters<typeof ExpertPage>[0]
  render(<ExpertPage {...props} />)
  return { projects, startSession, openSession }
}

const picker = () => screen.getByRole('combobox', { name: 'Workspace' })
const chat = () => screen.findByRole('button', { name: 'Start chat' })

it('selects the registered default after summoning even if the first row is another project', async () => {
  const { startSession } = mount([recent, home], async () => home, expert)
  fireEvent.click(await screen.findByRole('button', { name: 'Summon' }))
  fireEvent.click(await chat())
  expect(screen.getByRole('option', { name: 'Default workspace' })).toHaveProperty('selected', true)
  expect(startSession).toHaveBeenCalledExactlyOnceWith(home.workspaceId, { agentPreset: preset })
})

it('keeps a renamed default and scopes drafts and history to the chosen workspace', async () => {
  const renamed = { ...home, title: 'Renamed' }
  const { startSession, openSession } = mount([recent, renamed], async () => renamed)
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
  expect(picker()).toHaveProperty('value', home.workspaceId)
  expect(screen.getByRole('button', { name: 'Renamed chat' })).toBeTruthy()
  fireEvent.change(picker(), { target: { value: recent.workspaceId } })
  expect(screen.queryByRole('button', { name: 'Renamed chat' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Write a script' }))
  expect(startSession).toHaveBeenCalledExactlyOnceWith(recent.workspaceId, {
    agentPreset: preset, prompt: 'Write a script', whenDraftExists: 'keep',
  })
  fireEvent.click(screen.getByRole('button', { name: 'Recent project chat' }))
  expect(openSession).toHaveBeenCalledExactlyOnceWith(recent.sessionIds[0])
})

it('requires an explicit choice if the default is unavailable or the selection was removed', async () => {
  const { projects, startSession } = mount([recent, home], async () => undefined)
  expect(await chat()).toHaveProperty('disabled', true)
  expect(picker()).toHaveProperty('value', '')
  fireEvent.change(picker(), { target: { value: home.workspaceId } })
  fireEvent.click(await chat())
  expect(startSession).toHaveBeenCalledExactlyOnceWith(home.workspaceId, { agentPreset: preset })
  act(() => { projects.set({ ...projects.getSnapshot(), items: [recent] }) })
  expect(await chat()).toHaveProperty('disabled', true)
  expect(picker()).toHaveProperty('value', '')
})

it('keeps explicit projects usable when the default lookup fails', async () => {
  const { startSession } = mount([recent], async () => { throw new Error('Unavailable') })
  expect((await screen.findByRole('alert')).textContent).toContain('Could not open the default workspace')
  fireEvent.change(picker(), { target: { value: recent.workspaceId } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(await chat())
  expect(startSession).toHaveBeenCalledExactlyOnceWith(recent.workspaceId, { agentPreset: preset })
})

it('retains a selection made while the default lookup was pending', async () => {
  const lookup = Promise.withResolvers<WorkspaceView>()
  const { startSession } = mount([recent, home], () => lookup.promise)
  fireEvent.change(picker(), { target: { value: recent.workspaceId } })
  lookup.resolve(home)
  fireEvent.click(await chat())
  expect(startSession).toHaveBeenCalledExactlyOnceWith(recent.workspaceId, { agentPreset: preset })
})

it('keeps examples disabled and explains how to add a workspace when none are available', async () => {
  const { startSession } = mount([], async () => undefined)
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
  expect(screen.getByRole('status').textContent).toContain('Add a workspace')
  expect(screen.getByRole('button', { name: 'Write a script' })).toHaveProperty('disabled', true)
  expect(startSession).not.toHaveBeenCalled()
})

it('guides a signed-out employee to sign in and hides the local bypass for the enterprise catalog', async () => {
  mount([recent, home], async () => home, active, 'signin')
  fireEvent.click(await screen.findByRole('button', { name: 'Get online' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Sign in to your enterprise account')
  expect(alert.textContent).toContain('Settings')
  expect(screen.queryByRole('button', { name: 'Browse local experts' })).toBeNull()
  expect(screen.getByRole('button', { name: 'On this device' })).toBeTruthy()
})

it('keeps the local experts reachable when the account is not entitled or access is denied', async () => {
  for (const [problem, expected] of [['entitled', 'does not include access'], ['forbidden', 'was denied']] as const) {
    mount([recent, home], async () => home, active, problem)
    fireEvent.click(await screen.findByRole('button', { name: 'Get online' }))
    expect((await screen.findByRole('alert')).textContent).toContain(expected)
    fireEvent.click(screen.getByRole('button', { name: 'Browse local experts' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(screen.getByRole('button', { name: 'On this device' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Start chat' })).toBeTruthy()
    cleanup()
  }
})
