// @vitest-environment jsdom
/** Expert plaza filters, detail view, update confirmation and localized copy render from one page. */
import { Context } from '@deepseek-ai/cordis'
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { EnvironmentId, WorkspaceId, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ExpertId, ExpertOffer } from '@deepseek-ai/dsh-uwork-experts/types'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ExpertIcon, ExpertPage } from '../src/client/Page.tsx'
import { dictionaries } from '../src/client/locales.ts'
import { ExpertController } from '../src/client/store.ts'

afterEach(cleanup)

const preset = 'expert-app-builder'
function offer(
  overrides: Partial<ExpertOffer> = {}, local = false,
): ExpertOffer {
  const value: ExpertOffer = {
    id: brandString<ExpertId>('app-builder'), revision: 2, category: 'development', name: '开发', nameEn: 'Developer',
    description: '开发工具', descriptionEn: 'Build a tool', tags: [{ zh: '构建', en: 'Build' }], skillIds: ['skill-a'],
    starterPrompts: [{ zh: '编写脚本', en: 'Write a script' }], ...local ? {} : { preset, installedRevision: 1 }, ...overrides,
  }
  return value
}
function workspace(id: string, title: string): WorkspaceView {
  return {
    workspaceId: brandString<WorkspaceId>(id), defaultEnvironmentId: brandString<EnvironmentId>('env-' + id),
    path: '/projects/' + id, title, sessionIds: [brandString<SessionId>('session-' + id)],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }
}
const home = workspace('home', 'default-workspace')

interface MountOptions {
  items?: WorkspaceView[]
  offers?: ExpertOffer[]
  summaries?: SessionSummary[]
  chinese?: boolean
  archivedSessionIds?: readonly SessionId[]
}

function mount(options: MountOptions = {}) {
  const items = options.items ?? [home]
  const offers = options.offers ?? [offer()]
  const ctx = new Context()
  const projects = createSnapshotStore<WorkspaceSnapshot>({
    items, archivedSessionIds: options.archivedSessionIds ?? [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
  })
  const summaries = options.summaries ?? []
  const history = createSnapshotStore<SessionListState>({
    ids: summaries.map(row => row.id), byId: Object.fromEntries(summaries.map(row => [row.id, row])),
    phase: 'ready', projectionsBySession: {},
  })
  const chinese = vi.fn(() => options.chinese === true)
  ctx.provide('workspaces', { list: projects, initializeDefault: async () => home } as never)
  ctx.provide('sessions', { list: history } as never)
  ctx.provide('uiWorkspace', { startSession: vi.fn(), openSession: vi.fn() } as never)
  ctx.provide('locale', { getSnapshot: () => ({ active: options.chinese ? 'zh' : 'en' }) } as never)
  ctx.provide('remote', { uworkExperts: {
    list: async () => ({ ok: true, value: { experts: offers } }),
    summon: async () => ({ ok: true, value: offer() }),
  } } as never)
  const owner = new ExpertController(ctx)
  onTestFinished(() => { owner.dispose(); return ctx.fiber.dispose() })
  const { hooks } = owner.face
  const load = vi.fn(owner.face.load)
  const install = vi.fn(owner.face.install)
  const recall = vi.fn(owner.face.recall)
  const start = vi.fn(owner.face.start)
  const resume = vi.fn(owner.face.resume)
  const props = {
    t: makeTranslate(options.chinese ? dictionaries.zh : dictionaries.en, options.chinese ? commonZh : commonEn),
    load, install, recall, start, resume, chinese,
    useProjects: bindSnapshotSelector(hooks.projects), useHistory: bindSnapshotSelector(hooks.history),
    useExperts: bindSnapshotSelector(hooks.experts),
  } as Parameters<typeof ExpertPage>[0]
  render(<ExpertPage {...props} />)
  return { projects, history, start, install, recall, resume, load }
}

const searchBox = () => screen.getByRole('textbox', { name: 'Search experts, skills or tags' })

it('filters by search text, tag and summoned state, then clears the filters', async () => {
  const developer = offer({ id: brandString<ExpertId>('dev'), skillIds: ['skill-a'], tags: [{ zh: '构建', en: 'Build' }] })
  const other = offer({ id: brandString<ExpertId>('other'), name: '其他', nameEn: 'Other',
    skillIds: [], tags: [{ zh: '运维', en: 'Ops' }] }, true)
  mount({ offers: [developer, other] })
  expect(await screen.findByRole('heading', { name: 'Developer' })).toBeTruthy()
  fireEvent.change(searchBox(), { target: { value: 'skill-a' } })
  expect(screen.queryByRole('heading', { name: 'Other' })).toBeNull()
  fireEvent.change(searchBox(), { target: { value: '' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'All tags' }), { target: { value: 'Ops' } })
  expect(screen.queryByRole('heading', { name: 'Developer' })).toBeNull()
  expect(screen.getByRole('heading', { name: 'Other' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Summoned' }))
  expect(screen.getByText('No matching experts')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(screen.getByRole('heading', { name: 'Developer' })).toBeTruthy()
})

it('summons a local expert, refreshes the current catalog and switches source buttons', async () => {
  const local = offer({}, true)
  const mounted = mount({ offers: [local] })
  await screen.findByRole('button', { name: 'Summon' })
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(mounted.load).toHaveBeenLastCalledWith(false)
  await screen.findByRole('button', { name: 'Summon' })
  fireEvent.click(screen.getByRole('button', { name: 'Get online' }))
  await waitFor(() => { expect(mounted.load).toHaveBeenLastCalledWith(true) })
  await screen.findByRole('button', { name: 'Summon' })
  fireEvent.click(screen.getByRole('button', { name: 'On this device' }))
  await waitFor(() => { expect(mounted.load).toHaveBeenLastCalledWith(false) })
  fireEvent.click(await screen.findByRole('button', { name: 'Summon' }))
  expect(mounted.install).toHaveBeenCalledExactlyOnceWith(local)
})

it('confirms an update and submits it only once', async () => {
  const mounted = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Update' }))
  expect(screen.getByRole('group').textContent).toContain('Apply revision 2?')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('group')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm update' }))
  expect(mounted.install).toHaveBeenCalledExactlyOnceWith(offer())
})

it('reports recall through the shared dialog action', async () => {
  const mounted = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Unsummon' }))
  expect(mounted.recall).toHaveBeenCalledExactlyOnceWith(offer())
})

it('renders the detail view with examples, tasks and resume navigation', async () => {
  const untitled: SessionSummary = {
    id: brandString<SessionId>('session-home'), displayTitle: 'Home', title: '', blank: false,
    updatedAt: 1, running: false, retainedBy: {}, projectionValues: { agentPreset: preset },
  }
  const titled: SessionSummary = {
    id: brandString<SessionId>('session-titled'), displayTitle: 'Titled', title: 'Existing task', blank: false,
    updatedAt: 2, running: false, retainedBy: {}, projectionValues: { agentPreset: preset },
  }
  const mounted = mount({ summaries: [untitled, titled], items: [{
    ...home, sessionIds: [untitled.id, titled.id],
  }] })
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
  expect(screen.getByRole('heading', { name: 'Developer' })).toBeTruthy()
  expect(screen.getByText('skill-a')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Write a script' }))
  expect(mounted.start).toHaveBeenCalledExactlyOnceWith(offer(), home.workspaceId, 'Write a script')
  fireEvent.click(screen.getByRole('button', { name: 'Untitled task' }))
  expect(mounted.resume).toHaveBeenCalledExactlyOnceWith(untitled.id)
  fireEvent.click(screen.getByRole('button', { name: 'Existing task' }))
  expect(mounted.resume).toHaveBeenLastCalledWith(titled.id)
  fireEvent.click(screen.getByRole('button', { name: 'All experts' }))
  expect(screen.queryByRole('group')).toBeNull()
  expect(screen.getByRole('button', { name: 'Details' })).toBeTruthy()
})

it('renders Chinese titles, tags and examples when the locale is Chinese', async () => {
  mount({ chinese: true })
  expect(await screen.findByRole('heading', { name: '开发' })).toBeTruthy()
  expect(screen.getByRole('option', { name: '构建' })).toBeTruthy()
  expect(screen.getAllByText('构建').length).toBeGreaterThan(1)
  fireEvent.click(screen.getByRole('button', { name: '查看详情' }))
  expect(screen.getByRole('button', { name: '编写脚本' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '编写脚本' }))
})

it('disables the chat action while no workspace is selected and keeps details usable', async () => {
  const mounted = mount({ items: [] })
  expect(await screen.findByRole('button', { name: 'Details' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Details' }))
  expect(screen.getByRole('button', { name: 'Write a script' })).toHaveProperty('disabled', true)
  expect(mounted.start).not.toHaveBeenCalled()
})

it('navigates to a chosen workspace and starts from that project', async () => {
  const recent = workspace('recent', 'Recent project')
  const mounted = mount({ items: [recent, home] })
  expect(await screen.findByRole('combobox', { name: 'Workspace' })).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Workspace' }), { target: { value: recent.workspaceId } })
  fireEvent.click(screen.getByRole('button', { name: 'Start chat' }))
  expect(mounted.start).toHaveBeenCalledExactlyOnceWith(offer(), recent.workspaceId)
})

it('distinguishes same-title projects by directory and opens the selected project', async () => {
  const first = workspace('A', '演示')
  const second = workspace('B', '演示')
  const mounted = mount({ items: [first, second, home], chinese: true })
  await screen.findByRole('heading', { name: '开发' })
  for (const project of [first, second]) {
    const option = screen.getByRole('option', { name: '演示 — ' + project.workspaceId })
    expect(option).toHaveProperty('value', project.workspaceId)
    expect(option).toHaveProperty('title', '演示 — ' + project.path)
    fireEvent.change(screen.getByRole('combobox', { name: '工作区' }), { target: { value: project.workspaceId } })
    fireEvent.click(screen.getByRole('button', { name: '开始对话' }))
  }
  expect(mounted.start.mock.calls.map(call => call[1])).toEqual([first.workspaceId, second.workspaceId])
})

it('keeps same-directory workspace labels distinct and leaves other titles alone', async () => {
  const first = workspace('A', 'Shared')
  const second = { ...workspace('B', 'Shared'), path: first.path }
  mount({ items: [first, second, workspace('x', 'Separate')] })
  await screen.findByRole('heading', { name: 'Developer' })
  expect(screen.getByRole('option', { name: 'Separate' })).toHaveProperty('value', 'x')
  expect(screen.getByRole('option', { name: 'A — Shared — /projects/A' })).toHaveProperty('value', 'A')
  expect(screen.getByRole('option', { name: 'B — Shared — /projects/A' })).toHaveProperty('value', 'B')
})

it('retains distinct ids even when two workspace ids start alike', async () => {
  const first = workspace('abcdefgh1', 'Shared')
  const second = { ...workspace('abcdefgh2', 'Shared'), path: first.path }
  mount({ items: [first, second] })
  await screen.findByRole('heading', { name: 'Developer' })
  expect(screen.getByRole('option', { name: /^abcdefgh1 — / })).toHaveProperty('value', first.workspaceId)
  expect(screen.getByRole('option', { name: /^abcdefgh2 — / })).toHaveProperty('value', second.workspaceId)
})

it('drops conversations outside the current workspace and archived tasks', async () => {
  const archived: SessionSummary = {
    id: brandString<SessionId>('session-home'), displayTitle: 'Home', title: 'Archived', blank: false,
    updatedAt: 1, running: false, retainedBy: {}, projectionValues: { agentPreset: preset },
  }
  mount({ summaries: [archived], archivedSessionIds: [archived.id] })
  fireEvent.click(await screen.findByRole('button', { name: 'Details' }))
  expect(screen.queryByRole('button', { name: 'Archived' })).toBeNull()
})

it('reuses the Agents glyph as the sidebar icon', () => {
  const view = render(<ExpertIcon {...{ size: 18 } as Parameters<typeof ExpertIcon>[0]} />)
  expect(view.container.querySelector('svg')?.getAttribute('width')).toBe('18')
})
