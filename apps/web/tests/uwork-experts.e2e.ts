/** Public expert cards, durable summons and direct conversations in a shipped UWork profile. */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-uwork-experts'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, rawSessionLog, webSnapshotMode, workspaceMainDirectory } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, revealNavigationDrawer, saveFailureShot, writeComposerDraft } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/bundle/uwork-desktop', import.meta.url))
const artifacts = fileURLToPath(new URL('../../../.artifacts/uwork-experts/', import.meta.url))
const expected = fileURLToPath(new URL('./expected/uwork-experts/', import.meta.url))

async function expertWindow(firstUse: boolean, existingDraft?: string) {
  const root = await mkdtemp(join(tmpdir(), 'next-experts-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const replayOverride = join(root, 'replay.override.json')
  const reply = 'I will check the login flow and its failure cases.'
  const answer = (reply: string) => ({ kind: 'chunks', chunks: [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: reply },
    { type: 'block-end', index: 0, block: { type: 'text', text: reply } },
    { type: 'usage', usage: { inputTokens: 256, outputTokens: 8 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ] })
  await writeFile(replayOverride, JSON.stringify([answer(reply)]))
  const overlay = join(root, 'settings.yml')
  await writeFile(overlay, '- id: uwork-experts\n  config:\n    directory: ' + JSON.stringify(join(root, 'roles')) + '\n')
  const scaffold = await launchWebScaffold({
    firstUse, replayFixture: join(root, 'override-only.jsonl'), replayOverride,
    extraInstallAnchors: [join(bundle, 'package.json')], extraOverlayPath: [join(bundle, 'cordis.patch.yml'), overlay],
    profile: { hmr: false, packages: [] },
  })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await scaffold.close()
  }
  onTestFinished(close)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1150)
  page.setDefaultTimeout(10000)
  onTestFailed(() => saveFailureShot(page, firstUse ? 'uwork-expert-switch' : 'uwork-experts'))
  const errors: string[] = []
  page.on('pageerror', (error) => { errors.push(error.message) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const workspace = page.getByRole('button', { name: 'Choose workspace', exact: true })
  if (firstUse) await workspace.getByText('Default workspace', { exact: true }).waitFor()
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
  await workspace.getByText('workspace', { exact: true }).waitFor()
  const composer = page.locator('[data-composer-input][contenteditable="true"]:visible').last()
  if (existingDraft) await writeComposerDraft(page, composer, existingDraft)
  const visit = async () => {
    await revealNavigationDrawer(page, 'en')
    await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Experts', exact: true }).click()
  }
  await visit()
  const panel = page.getByRole('region', { name: 'Experts', exact: true })
  const cards = panel.getByRole('article')
  await cards.first().waitFor()
  expect(await cards.count()).toBe(6)
  await mkdir(artifacts, { recursive: true })
  if (webSnapshotMode() === 'refresh') await mkdir(expected, { recursive: true })
  const project = panel.getByRole('combobox', { name: 'Workspace', exact: true })
  const model = page.getByRole('button', { name: /^Select model(?:, current|$)/ })
  const chooseModel = async (name: string) => {
    const selected = (await model.getAttribute('aria-label'))?.includes(', current:') === true
    await model.click()
    if (selected) await page.getByRole('menuitem', { name: /^Model\b/ }).click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
    await expect.poll(() => model.getAttribute('aria-label')).toContain(name)
  }
  return { root, replayOverride, reply, answer, overlay, scaffold, close, page, errors, visit, panel, cards, project,
    workspace, composer, chooseModel, model }
}

it.skipIf(webSnapshotMode() === 'record')('summons a scoped expert and keeps the original project conversation', async () => {
  const { root, replayOverride, reply, answer, overlay, scaffold, close, page, errors, visit, panel, cards, project,
    composer, chooseModel } = await expertWindow(false)
  await page.screenshot({ path: join(artifacts, 'library.png'), animations: 'disabled' })
  await compareOrRefreshGolden(join(expected, 'library.expected.md'),
    await captureStableAria(page, 'section[aria-label="Experts"]', scaffold.workspaceCwd), webSnapshotMode())
  const search = panel.getByPlaceholder('Search experts, skills or tags')
  await search.fill('acceptance')
  await expect.poll(() => cards.count()).toBe(1)
  await cards.getByRole('button', { name: 'Summon', exact: true }).click()
  await expect.poll(async () => panel.innerText(), { timeout: 3000 }).toContain('Start chat')
  expect(await cards.getByRole('button', { name: 'Start chat' }).isDisabled()).toBe(true)
  await project.selectOption({ label: 'workspace' })
  await cards.getByRole('button', { name: 'Details' }).click()
  await panel.getByText('playwright', { exact: true }).waitFor()
  await page.screenshot({ path: join(artifacts, 'detail.png'), animations: 'disabled' })
  await panel.getByRole('button', { name: 'Start chat' }).click()
  await composer.waitFor()
  await page.getByText('软件验收专家', { exact: true }).first().waitFor()
  await page.screenshot({ path: join(artifacts, 'conversation.png'), animations: 'disabled' })
  await chooseModel('DeepSeek-V4-Flash')
  const settled = scaffold.whenTurnSettled()
  await composer.fill('Check the login flow')
  await composer.press('Enter')
  await page.getByText(reply, { exact: true }).first().waitFor()
  const sessionId = await settled
  const session = scaffold.ctx.sessions.get(sessionId)
  expect(session?.header.cwd).toBe(join(scaffold.workspaceCwd, 'workspace'))
  expect(JSON.stringify(session?.snapshotEvents())).toContain('软件验收专家')
  expect(JSON.stringify(session?.snapshotEvents())).toContain('playwright')
  await visit()
  await expect.poll(() => project.locator('option:checked').textContent()).toBe('Choose a workspace')
  await project.selectOption({ label: 'workspace' })
  const installed = cards.filter({ hasText: 'Software Acceptance Partner' })
  await installed.getByRole('button', { name: 'Details' }).click()
  await panel.getByText('Conversations in this workspace', { exact: true }).waitFor()
  await panel.getByRole('button').last().click()
  await page.getByText(reply, { exact: true }).first().waitFor()
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.getByRole('button', { name: /Start a new conversation with a different mode or expert .*软件验收专家/ }).click()
  const menu = page.getByRole('menu')
  await menu.getByText('Switching starts a new conversation', { exact: true }).waitFor()
  const typography = {
    reply: page.getByText(reply, { exact: true }).first(),
    draft: composer,
    mode: menu.getByText('Standard mode', { exact: true }),
    description: menu.getByText(/^Work with code, files/),
  }
  const sizes = await Promise.all(Object.entries(typography).map(async ([role, locator]) => {
    const metrics = await locator.evaluate((element) => {
      const style = getComputedStyle(element)
      return [style.fontSize, style.lineHeight]
    })
    return [role, metrics]
  }))
  await compareOrRefreshGolden(join(expected, 'typography.expected.json'),
    JSON.stringify(Object.fromEntries(sizes), null, 2), webSnapshotMode())
  await page.screenshot({ path: join(artifacts, 'started-menu.png'), animations: 'disabled' })
  await menu.getByRole('menuitem', { name: /^Standard mode/ }).click()
  await page.getByRole('button', { name: 'Standard mode', exact: true }).waitFor()
  expect(await page.getByText(reply, { exact: true }).count()).toBe(0)
  expect(errors).toEqual([])
  if (!session) throw new Error('Missing expert session')
  const child = join(root, 'expert-replay.jsonl')
  await writeFile(child, rawSessionLog(session))
  await page.close()
  await close()
  const ready = 'The main assistant is ready.'
  const reported = 'The expert reviewed the login flow.'
  await writeFile(replayOverride, JSON.stringify([answer(ready), answer(reported)]))
  const second = await launchWebScaffold({
    replayFixture: join(root, 'override-only.jsonl'), replayOverride, replayChildFixtures: [child],
    extraInstallAnchors: [join(bundle, 'package.json')], extraOverlayPath: [join(bundle, 'cordis.patch.yml'), overlay],
    profile: { hmr: false, packages: [] },
  })
  onTestFinished(() => second.close())
  const { ctx } = second
  const signal = AbortSignal.timeout(10_000)
  expect(ctx.tools.get('delegate_expert')).toBeDefined()
  const expert = (await ctx.uworkExperts.list(false, signal)).experts.find(item => item.id === 'software-test-planner')
  if (!expert?.preset) throw new Error('Expert was not restored')
  expect((await ctx.uworkExperts.summon({ ...expert, online: false }, signal)).preset).toBe(expert.preset)
  const sessions: Session[] = []
  ctx.on('session/created', (value) => { sessions.push(value) }, { global: true })
  const created = await ctx.sessionController.create({ cwd: second.workspaceCwd })
  const agent = ctx.agents.get(created.sessionId)
  if (!agent) throw new Error('Missing primary Agent')
  agent.model.select({ provider: 'deepseek-official', model: 'deepseek-v4-flash' })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Are you ready?' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect(rawSessionLog(agent.session)).toContain(ready)
  const result = await ctx.tools.execute({ agent, signal, calls: [{
    type: 'tool-call', id: brandString<ToolCallId>('check-acceptance'), name: 'delegate_expert',
    arguments: JSON.stringify({ expert: expert.id, prompt: 'Check the login flow' }),
  }] })
  expect(result.results[0]?.result).toMatchObject({ isError: false, value: { expert: expert.name } })
  await expect.poll(() => rawSessionLog(agent.session).includes(reply), { timeout: 5000 }).toBe(true)
  await agent.whenIdle()
  expect(rawSessionLog(agent.session)).toContain(reported)
  const delegated = sessions.find(item => item.header.parentSession === agent.id)
  expect(delegated?.header).toMatchObject({ agentPreset: expert.preset, origin: 'subagent' })
})

it.skipIf(webSnapshotMode() === 'record')('keeps the selected expert and model across projects and leaves sent messages in place', async () => {
  const original = 'Unsent notes in the original workspace'
  const { scaffold, page, errors, visit, panel, cards, project, workspace, composer, chooseModel, model, reply } =
    await expertWindow(true, original)
  const { ctx, workspaceCwd } = scaffold
  const defaultPath = join(workspaceCwd, 'Documents', 'deepseek-harness', 'default-workspace')
  const existing = join(workspaceCwd, 'workspace')
  const created = join(workspaceCwd, 'new-project')
  const expert = '软件验收专家'
  const builder = '应用开发专家'
  const draft = 'Check the login flow'
  const vision = 'DeepSeek-V4-Flash-Vision-Exp'
  const chip = (name: string) => page.getByRole('button', { name, exact: true })
  const summon = async (title: string) => {
    const card = cards.filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    await card.getByRole('button', { name: 'Summon', exact: true }).click()
    const start = card.getByRole('button', { name: 'Start chat', exact: true })
    await start.waitFor()
    return start
  }
  const firstWorkspace = ctx.workspaceRegistry.list()[0]
  if (!firstWorkspace) throw new Error('No test workspace')
  expect(workspaceMainDirectory(scaffold, firstWorkspace)).toBe(existing)
  await expect.poll(() => project.locator('option:checked').textContent()).toBe('Default workspace')
  await summon('Application Builder')
  const start = await summon('Software Acceptance Partner')
  await start.click()
  await panel.waitFor({ state: 'hidden' })
  await workspace.getByText('Default workspace', { exact: true }).waitFor()
  await chip(expert).waitFor()
  await chooseModel(vision)
  await model.click()
  await page.getByRole('menuitem', { name: /^Effort/ }).click()
  await page.getByRole('menuitemradio', { name: /^max$/i }).click()
  await writeComposerDraft(page, composer, draft)
  const catalog = (await ctx.uworkExperts.list(false, AbortSignal.timeout(5000))).experts
  const preset = (id: string) => {
    const role = catalog.find(item => item.id === id)
    if (!role?.preset) throw new Error('Missing summoned expert: ' + id)
    return role.preset
  }
  const testPreset = preset('software-test-planner')
  const developerPreset = preset('app-builder')
  const active = async () => {
    const id = await page.locator('[data-conversation-session]').filter({ has: composer }).getAttribute('data-conversation-session')
    return ctx.agents.list().find(agent => agent.id === id)
  }
  const selection = { provider: 'deepseek-official', model: 'deepseek-v4-flash-vision-exp', reasoningEffort: 'max' }
  const verify = async (path: string, expectedPreset: string, text: string) => {
    await expect.poll(async () => {
      const agent = await active()
      return agent && {
        cwd: agent.session.header.cwd,
        preset: ctx.agentPresets.composedPreset(agent.ctx),
        selection: agent.model.current(),
      }
    }, { timeout: 10_000 }).toEqual({ cwd: path, preset: expectedPreset, selection })
    await expect.poll(() => model.getAttribute('aria-label')).toContain(vision)
    await expect.poll(async () => (await composer.innerText()).trim()).toBe(text)
  }
  const chooseWorkspace = async (name: string) => {
    await workspace.click()
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  await verify(defaultPath, testPreset, draft)
  await chooseWorkspace('workspace')
  await verify(existing, testPreset, draft)
  await chooseWorkspace('Add workspace…')
  const dialog = page.getByRole('dialog', { name: 'Select folder', exact: true })
  await dialog.getByRole('button', { name: 'Edit path' }).click()
  const pathInput = dialog.getByRole('textbox', { name: 'Edit path' })
  await pathInput.fill(workspaceCwd)
  await page.keyboard.press('Enter')
  await pathInput.waitFor({ state: 'detached' })
  await dialog.getByRole('button', { name: 'New folder' }).click()
  await page.getByLabel('Folder name').fill('new-project')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await dialog.getByRole('button', { name: 'Open', exact: true }).click()
  await verify(created, testPreset, draft)
  await chooseWorkspace('Default workspace')
  await verify(defaultPath, testPreset, draft)
  await chip(expert).click()
  const menu = page.getByRole('menu')
  await menu.getByText('General modes', { exact: true }).waitFor()
  await menu.getByText('My experts', { exact: true }).waitFor()
  await page.screenshot({ path: join(artifacts, 'expert-menu.png'), animations: 'disabled' })
  await menu.getByRole('menuitem', { name: /应用开发专家/ }).click()
  await chip(builder).waitFor()
  await verify(defaultPath, developerPreset, draft)
  const settled = scaffold.whenTurnSettled()
  await composer.press('Enter')
  await page.getByText(reply, { exact: true }).first().waitFor()
  const sentId = await settled
  const sent = ctx.sessions.get(sentId)
  if (!sent) throw new Error('Missing submitted expert conversation')
  expect(sent.header.cwd).toBe(defaultPath)
  expect(ctx.agentPresets.presetForSession(sent)).toBe(developerPreset)
  const events = sent.snapshotEvents()
  const config = events.find(event => event.type === 'request/header')?.data.header.config
  expect(config).toMatchObject(selection)
  const prompts = events.flatMap(event => event.type === 'system/message' ? [event.data.message] : [])
  expect(JSON.stringify(prompts)).toContain('你是应用开发专家')
  await page.getByRole('button', { name: /Start a new conversation with a different mode or expert .*应用开发专家/ }).waitFor()
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.screenshot({ path: join(artifacts, 'started.png'), animations: 'disabled' })
  const followup = 'Follow-up for this project only'
  await writeComposerDraft(page, composer, followup)
  await chooseWorkspace('workspace')
  await verify(existing, developerPreset, '')
  const target = await active()
  if (!target) throw new Error('Missing replacement conversation')
  expect(target.id).not.toBe(sentId)
  expect(target.session.snapshotEvents().filter(event => event.type === 'user/message')).toEqual([])
  expect(await page.getByText(reply, { exact: true }).count()).toBe(0)
  expect(rawSessionLog(sent)).toContain(draft)
  await chooseWorkspace('new-project')
  await verify(created, developerPreset, '')
  await chip(builder).click()
  await menu.getByRole('menuitem', { name: /^Standard mode/ }).click()
  await chip('Standard mode').waitFor()
  await verify(created, 'standard', '')
  await chip('Standard mode').click()
  await menu.getByRole('menuitem', { name: /软件验收专家/ }).click()
  await verify(created, testPreset, '')
  await chooseWorkspace('workspace')
  await verify(existing, testPreset, '')
  await page.getByRole('button', { name: 'New session', exact: true }).filter({ hasText: 'New Session' }).click()
  await chip('Standard mode').waitFor()
  await expect.poll(async () => (await active())?.session.header.agentPreset).toBe('standard')
  await expect.poll(() => composer.innerText()).toBe(original)

  await visit()
  await expect.poll(() => project.locator('option:checked').textContent()).toBe('Default workspace')
  await cards.filter({ hasText: 'Application Builder' }).getByRole('button', { name: 'Details' }).click()
  await panel.getByRole('button', { name: draft, exact: true }).click()
  await verify(defaultPath, developerPreset, followup)
  expect((await active())?.id).toBe(sentId)
  await page.getByText(reply, { exact: true }).first().waitFor()

  const picker = page.getByRole('button', { name: /Start a new conversation with a different mode or expert .*应用开发专家/ })
  await picker.click()
  const tester = menu.getByRole('group', { name: expert, exact: true })
  await tester.getByRole('menuitem', { name: 'Unsummon' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await verify(defaultPath, developerPreset, followup)
  expect((await active())?.id).toBe(sentId)
  await picker.click()
  await menu.getByRole('group', { name: builder, exact: true }).waitFor()
  expect(await tester.count()).toBe(0)
  await page.keyboard.press('Escape')
  expect(errors).toEqual([])
})

it.skipIf(webSnapshotMode() === 'record')('recalls in the plaza and picker, retaining drafts and expert history', async () => {
  const { scaffold, page, errors, visit, panel, cards, composer, chooseModel, reply } = await expertWindow(true)
  const { ctx } = scaffold
  const card = (name: string) => cards.filter({ has: page.getByRole('heading', { name, exact: true }) })
  const builder = card('Application Builder')
  const tester = card('Software Acceptance Partner')
  const action = (name: string) => page.getByRole('button', { name, exact: true })
  const modal = page.getByRole('dialog')
  const confirm = modal.getByRole('button', { name: 'Confirm', exact: true })
  const roster = async () => (await ctx.uworkExperts.list(false, AbortSignal.timeout(5000))).experts.filter(row => row.preset)
  await builder.getByRole('button', { name: 'Summon' }).click()
  await tester.getByRole('button', { name: 'Summon' }).click()
  await tester.getByRole('button', { name: 'Unsummon' }).waitFor()
  await action('Summoned').click()
  await expect.poll(() => cards.count()).toBe(2)
  if (webSnapshotMode() === 'refresh') await mkdir(expected, { recursive: true })
  await compareOrRefreshGolden(join(expected, 'summoned.expected.md'),
    await captureStableAria(page, 'section[aria-label="Experts"]', scaffold.workspaceCwd), webSnapshotMode())
  await page.screenshot({ path: join(artifacts, 'recall-list.png'), animations: 'disabled' })
  await tester.getByRole('button', { name: 'Unsummon' }).click()
  await confirm.waitFor()
  await modal.getByRole('button', { name: 'Keep summoned' }).click()
  expect(await roster()).toHaveLength(2)
  await tester.getByRole('button', { name: 'Details' }).click()
  await panel.getByRole('button', { name: 'Unsummon' }).click()
  await confirm.click()
  await panel.getByRole('button', { name: 'Summon', exact: true }).waitFor()
  expect((await roster()).map(row => row.id)).toEqual(['app-builder'])
  await action('All experts').click()
  await expect.poll(() => cards.count()).toBe(1)
  await builder.getByRole('button', { name: 'Start chat' }).click()
  const chip = action('应用开发专家')
  await chip.waitFor()
  const draft = 'Draft before recalling this expert'
  await writeComposerDraft(page, composer, draft)
  await chip.click()
  const menu = page.getByRole('menu')
  const recall = menu.getByRole('menuitem', { name: 'Unsummon', exact: true })
  await recall.waitFor()
  await page.setViewportSize({ width: 390, height: 740 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await recall.scrollIntoViewIfNeeded()
  const bounds = await recall.boundingBox()
  expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390).toBe(true)
  await page.screenshot({ path: join(artifacts, 'recall-narrow.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize({ width: 1280, height: 820 })
  await chip.click()
  await recall.waitFor()
  await compareOrRefreshGolden(join(expected, 'recall-menu.expected.md'),
    await captureStableAria(page, '[role="menu"]', scaffold.workspaceCwd), webSnapshotMode())
  await page.screenshot({ path: join(artifacts, 'recall-menu.png'), animations: 'disabled' })
  await recall.click()
  await confirm.waitFor()
  await page.screenshot({ path: join(artifacts, 'recall-dialog.png'), animations: 'disabled' })
  await confirm.click()
  await action('Standard mode').waitFor()
  await expect.poll(() => composer.innerText()).toBe(draft)
  expect(await roster()).toHaveLength(0)
  expect(ctx.tools.get('delegate_expert')).toBeUndefined()
  await action('Standard mode').click()
  await menu.waitFor()
  expect(await recall.count()).toBe(0)
  expect(await menu.getByText('My experts').count()).toBe(0)
  await page.keyboard.press('Escape')
  await visit()
  const summonAgain = builder.getByRole('button', { name: 'Summon', exact: true })
  await summonAgain.waitFor()
  expect(await builder.getByRole('button', { name: 'Unsummon' }).count()).toBe(0)
  await action('Summoned').click()
  await page.getByText('No matching experts', { exact: true }).waitFor()
  await action('Summoned').click()
  await summonAgain.click()
  await builder.getByRole('button', { name: 'Start chat' }).click()
  await chip.waitFor()
  await chooseModel('DeepSeek-V4-Flash')
  const settled = scaffold.whenTurnSettled()
  await composer.fill('Explain the project')
  await composer.press('Enter')
  await page.getByText(reply, { exact: true }).first().waitFor()
  const id = await settled
  const session = ctx.sessions.get(id)
  if (!session) throw new Error('Missing expert conversation')
  const before = ctx.agentPresets.presetForSession(session)
  await page.getByRole('button', { name: /Start a new conversation with a different mode or expert .*应用开发专家/ }).click()
  await recall.click()
  await confirm.click()
  await action('Standard mode').waitFor()
  expect(await roster()).toHaveLength(0)
  expect(ctx.agentPresets.presetForSession(session)).toBe(before)
  await visit()
  await builder.getByRole('button', { name: 'Summon' }).click()
  await builder.getByRole('button', { name: 'Start chat' }).waitFor()
  await builder.getByRole('button', { name: 'Details' }).click()
  await panel.getByText('Conversations in this workspace', { exact: true }).waitFor()
  await panel.getByRole('button').last().click()
  await page.getByText(reply, { exact: true }).first().waitFor()
  expect(await page.locator('[data-conversation-session]').filter({ has: composer }).getAttribute('data-conversation-session')).toBe(id)
  expect(errors).toEqual([])
})

it.skipIf(webSnapshotMode() === 'record')('keeps the active expert on stale, busy and failed recalls', async () => {
  const { scaffold, root, cards, page, errors, chooseModel, composer, reply } = await expertWindow(true)
  const { ctx } = scaffold
  const builder = cards.filter({ has: page.getByRole('heading', { name: 'Application Builder' }) })
  await builder.getByRole('button', { name: 'Summon' }).click()
  await builder.getByRole('button', { name: 'Start chat' }).click()
  const chip = page.getByRole('button', { name: '应用开发专家', exact: true })
  await chip.waitFor()
  const signal = AbortSignal.timeout(20_000)
  const offer = (await ctx.uworkExperts.list(false, signal)).experts.find(row => row.id === 'app-builder')
  if (!offer?.preset || !offer.installedRevision) throw new Error('Missing expert enrollment')
  const { preset, installedRevision } = offer
  const recall = () => ctx.uworkExperts.recall(preset, installedRevision, signal)
  await expect(ctx.uworkExperts.recall(preset, installedRevision + 1, signal)).rejects.toMatchObject({ details: { reason: 'changed' } })
  await expect(ctx.uworkExperts.recall('standard', installedRevision, signal)).rejects.toMatchObject({ details: { reason: 'changed' } })
  const agent = ctx.agents.list().find(item => ctx.agentPresets.composedPreset(item.ctx) === preset)
  if (!agent) throw new Error('Missing active expert')
  await agent.runMaintenance(async () => {
    await expect(recall()).rejects.toMatchObject({ details: { reason: 'busy' } })
  })
  const directory = join(root, 'roles')
  const index = (await readdir(directory)).find(name => name.endsWith('.json'))
  if (!index) throw new Error('Missing activation index')
  const file = join(directory, index)
  const original = await readFile(file)
  await writeFile(file, 'invalid')
  await expect(recall()).rejects.toMatchObject({ details: { reason: 'storage' } })
  expect(await readFile(file, 'utf8')).toBe('invalid')
  await writeFile(file, original)
  expect(ctx.tools.get('delegate_expert')).toBeDefined()
  expect((await ctx.agentPresets.remoteExportList()).managed?.map(item => item.id)).toContain(preset)
  expect((await ctx.uworkExperts.list(false, signal)).experts.find(row => row.id === offer.id)).toEqual(offer)
  await chooseModel('DeepSeek-V4-Flash')
  const settled = scaffold.whenTurnSettled()
  await composer.fill('Check that the restored expert can answer')
  await composer.press('Enter')
  await page.getByText(reply, { exact: true }).first().waitFor()
  await settled
  expect((await recall()).experts.find(row => row.id === offer.id)?.preset).toBeUndefined()
  expect(ctx.tools.get('delegate_expert')).toBeUndefined()
  expect(errors).toEqual([])
})
