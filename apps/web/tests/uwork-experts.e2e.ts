/** Public expert cards, durable summons and direct conversations in a shipped UWork profile. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, rawSessionLog, webSnapshotMode } from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, revealNavigationDrawer, saveFailureShot } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/bundle/uwork-desktop', import.meta.url))
const artifacts = fileURLToPath(new URL('../../../.artifacts/uwork-experts/', import.meta.url))
const expected = fileURLToPath(new URL('./expected/uwork-experts/', import.meta.url))

it.skipIf(webSnapshotMode() === 'record')('summons a scoped expert and keeps the original project conversation', async () => {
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
    replayFixture: join(root, 'override-only.jsonl'), replayOverride,
    extraInstallAnchors: [join(bundle, 'package.json')], extraOverlayPath: [join(bundle, 'cordis.patch.yml'), overlay],
    profile: { hmr: false, packages: [] },
  })
  let closed = false
  onTestFinished(async () => { if (!closed) await scaffold.close() })
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1150)
  page.setDefaultTimeout(10000)
  onTestFailed(() => saveFailureShot(page, 'uwork-experts'))
  const errors: string[] = []
  page.on('pageerror', (error) => { errors.push(error.message) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await connectFreshWorkspace(page, scaffold.workspaceCwd)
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
  await page.screenshot({ path: join(artifacts, 'library.png'), animations: 'disabled' })
  await compareOrRefreshGolden(join(expected, 'library.expected.md'),
    await captureStableAria(page, 'section[aria-label="Experts"]', scaffold.workspaceCwd), webSnapshotMode())
  const search = panel.getByPlaceholder('Search experts, skills or tags')
  await search.fill('acceptance')
  await expect.poll(() => cards.count()).toBe(1)
  await cards.getByRole('button', { name: 'Summon', exact: true }).click()
  await expect.poll(async () => panel.innerText(), { timeout: 3000 }).toContain('Start chat')
  await cards.getByRole('button', { name: 'Details' }).click()
  await panel.getByText('playwright', { exact: true }).waitFor()
  await page.screenshot({ path: join(artifacts, 'detail.png'), animations: 'disabled' })
  await panel.getByRole('button', { name: 'Start chat' }).click()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  await composer.waitFor()
  await page.getByText('软件验收专家', { exact: true }).first().waitFor()
  await page.screenshot({ path: join(artifacts, 'conversation.png'), animations: 'disabled' })
  const model = page.getByRole('button', { name: /^Select model(?:, current|$)/ })
  const selected = (await model.getAttribute('aria-label'))?.includes(', current:') === true
  await model.click()
  if (selected) await page.getByRole('menuitem', { name: /^Model\b/ }).click()
  await page.getByRole('menuitemradio', { name: 'DeepSeek-V4-Flash', exact: true }).click()
  const settled = scaffold.whenTurnSettled()
  await composer.fill('Check the login flow')
  await composer.press('Enter')
  await page.getByText(reply, { exact: true }).first().waitFor()
  const sessionId = await settled
  const session = scaffold.ctx.sessions.get(sessionId)
  expect(session).toBeDefined()
  expect(JSON.stringify(session?.snapshotEvents())).toContain('软件验收专家')
  expect(JSON.stringify(session?.snapshotEvents())).toContain('playwright')
  await visit()
  const installed = cards.filter({ hasText: 'Software Acceptance Partner' })
  await installed.getByRole('button', { name: 'Details' }).click()
  await panel.getByText('Conversations in this workspace', { exact: true }).waitFor()
  await panel.getByRole('button').last().click()
  await page.getByText(reply, { exact: true }).first().waitFor()
  expect(errors).toEqual([])
  if (!session) throw new Error('Missing expert session')
  const child = join(root, 'expert-replay.jsonl')
  await writeFile(child, rawSessionLog(session))
  await page.close()
  closed = true
  await scaffold.close()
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
