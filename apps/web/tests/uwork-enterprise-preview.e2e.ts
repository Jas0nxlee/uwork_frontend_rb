/** Managed models shown during a cold start remain unavailable until the employee's fresh plan arrives. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-api-settings-controller'
import type {} from '@deepseek-ai/dsh-uwork-model-provisioning'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, watchConsole, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage, saveFailureShot, waitForNavigationLayout, writeComposerDraft } from './support.ts'
import { employeeFixture } from './uwork-employee-fixture.ts'

const expected = fileURLToPath(new URL('./expected/uwork-enterprise/', import.meta.url))

it.skipIf(webSnapshotMode() === 'record')('previews a restored employee selection but waits for fresh authorization before sending', async () => {
  const saved = await mkdtemp(join(tmpdir(), 'uwork-enterprise-restart-'))
  onTestFinished(() => rm(saved, { recursive: true, force: true }))
  const { scaffold, captures, restart, resources, plan, requestedModels, creates } = await employeeFixture(undefined, saved)
  const signal = AbortSignal.timeout(60_000)
  const original = scaffold.ctx
  const account = await original.uworkIdentity.getState()
  if (account.status !== 'authenticated') throw new Error('Missing test employee')
  const key = await original.uworkModelProvisioning.createManagedKey(account, signal)
  if (key.status !== 'ready') throw new Error('Missing managed route')
  const selection = { provider: key.provider, model: 'synthetic-alternate', reasoningEffort: brandString<ReasoningEffortId>('xhigh') }
  await original.agentDefaultModel.saveSelection(selection)
  const project = join(saved, 'project')
  await mkdir(project)
  await original.workspaceRegistry.create(project, 'Test project')

  const verification = Promise.withResolvers<undefined>()
  onTestFinished(async () => {
    verification.resolve(undefined)
    const host = resources.scaffold?.ctx
    if (host) await expect.poll(async () => (await host.uworkModelProvisioning.getState(signal)).status)
      .not.toBe('syncing')
  })
  const previousReads = plan.reads
  plan.release = verification.promise
  plan.models = [selection.model]
  const restored = await restart()
  const { ctx } = restored
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await newEnglishPage(browser, 820)
  page.setDefaultTimeout(10_000)
  await page.setViewportSize({ width: 1280, height: 820 })
  onTestFailed(() => saveFailureShot(page, 'uwork-enterprise-preview'))
  const console = watchConsole(page)
  await page.goto(restored.authenticatedUrl, { waitUntil: 'load' })
  await expect.poll(() => plan.reads, { timeout: 10_000 }).toBe(previousReads + 1)
  expect(await ctx.uworkIdentity.getState()).toMatchObject(account)
  expect(ctx.agentDefaultModel.currentSelection()).toEqual(selection)
  const selector = page.getByRole('button', { name: /^Select model/ }).last()
  await expect.poll(() => selector.getAttribute('aria-label'), { timeout: 10_000 }).toMatch(/synthetic-alternate.*Verifying/)
  await page.screenshot({ path: join(captures, 'restart.png'), animations: 'disabled' })
  const pending = await ctx.modelController.catalog()
  expect(pending).toMatchObject({ preview: { status: 'verifying', group: { id: key.provider } } })
  expect(pending.groups.map(group => group.id)).not.toContain(key.provider)
  expect(pending.routableProviders).not.toContain(key.provider)
  const editor = page.locator('[data-composer-input][contenteditable="true"]:visible').last()
  const draft = 'Wait for my managed model.'
  await writeComposerDraft(page, editor, draft)
  const send = page.getByRole('button', { name: 'Send message', exact: true })
  expect(await send.isDisabled()).toBe(true)
  await editor.press('Enter')
  await selector.click()
  const row = (name: string) => page.getByRole('menuitemradio', { name, exact: true })
  expect(await row('synthetic-model').isDisabled()).toBe(true)
  expect(await row(selection.model).isDisabled()).toBe(true)
  expect(await row('synthetic-hidden').count()).toBe(0)
  expect(await editor.innerText()).toBe(draft)
  expect(requestedModels).toEqual([])
  expect(ctx.agents.list().some(agent => agent.session.snapshotEvents().some(event => event.type === 'user/message'))).toBe(false)
  if (webSnapshotMode() === 'refresh') await mkdir(expected, { recursive: true })
  await compareOrRefreshGolden(join(expected, 'verifying.expected.md'),
    await captureStableAria(page, '[role="menu"]', restored.workspaceCwd), webSnapshotMode())
  await page.screenshot({ path: join(captures, 'verifying.png'), animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('body[data-ds-dark-theme]').waitFor()
  await page.screenshot({ path: join(captures, 'verifying-dark.png'), animations: 'disabled' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 820 })
  await waitForNavigationLayout(page)
  expect(await selector.getAttribute('aria-label')).toMatch(/synthetic-alternate.*Verifying/)
  await page.screenshot({ path: join(captures, 'verifying-narrow.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 1280, height: 820 })
  await waitForNavigationLayout(page)
  expect(await send.isDisabled()).toBe(true)
  const updates: Promise<typeof pending>[] = []
  const stop = ctx.on('credentials/record-updated', () => { updates.push(ctx.modelController.catalog()) })
  try {
    verification.resolve(undefined)
    await expect.poll(() => send.isEnabled(), { timeout: 10_000 }).toBe(true)
  } finally { stop() }
  expect(updates.length).toBeGreaterThan(0)
  for (const catalog of await Promise.all(updates)) {
    expect(catalog.preview?.group.id === key.provider || catalog.routableProviders.includes(key.provider)).toBe(true)
  }
  const live = await ctx.modelController.catalog()
  expect(live).not.toHaveProperty('preview')
  expect(live.routableProviders).toContain(key.provider)
  expect(live.groups.find(group => group.id === key.provider)?.models.map(model => model.id)).toEqual([selection.model])
  expect(await selector.getAttribute('aria-label')).toContain(selection.model)
  expect(await selector.getAttribute('aria-label')).not.toContain('Verifying')
  expect(await editor.innerText()).toBe(draft)
  await selector.click()
  await page.getByRole('menuitem', { name: /^Model/ }).click()
  expect(await row(selection.model).isEnabled()).toBe(true)
  expect(await row('synthetic-model').count()).toBe(0)
  await page.screenshot({ path: join(captures, 'verified.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'hidden' })
  const [id] = await Promise.all([restored.whenTurnSettled(), editor.press('Enter')])
  await page.getByText('Enterprise fixture replied using synthetic-alternate.', { exact: true }).waitFor()
  expect(ctx.sessions.get(id)?.requestHeader()?.config).toMatchObject(selection)
  expect(requestedModels).toEqual([selection.model])
  expect(plan.reads).toBe(previousReads + 1)
  expect(creates()).toBe(1)
  await ctx.uworkIdentity.signOut()
  await expect.poll(async () => (await ctx.modelController.catalog()).routableProviders).not.toContain(key.provider)
  expect(await ctx.modelController.catalog()).not.toHaveProperty('preview')
  expect(console.pageErrors).toEqual([])
  expect(console.warnings).toEqual([])
}, 90_000)
