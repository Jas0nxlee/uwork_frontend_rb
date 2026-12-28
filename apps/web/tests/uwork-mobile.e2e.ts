/** Exercise the deployed WeCom workflow against real desktop Sessions and a disposable TLS relay. */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import type {} from '@deepseek-ai/dsh-uwork-model-provisioning'
import type {} from '@deepseek-ai/dsh-uwork-experts'
import { employeeScope } from '@deepseek-ai/dsh-uwork-experts/src/ownership.ts'
import type {} from '@deepseek-ai/dsh-uwork-mobile'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-workspace'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { publicExpertsFixture } from './uwork-public-experts.ts'
import { employeeFixture } from './uwork-employee-fixture.ts'
import { phoneFixture } from './uwork-phone-fixture.ts'
import { newEnglishPage, openSettings, saveFailureShot } from './support.ts'
import { captureStableAria, compareOrRefreshGolden, rawSessionLog, webSnapshotMode, workspaceMainDirectory } from './scaffold.ts'

const expected = fileURLToPath(new URL('./expected/uwork-mobile/', import.meta.url))

it.skipIf(webSnapshotMode() === 'record')('continues the selected same-title expert, deduplicates retries and revokes a paired terminal', async () => {
  const phone = await phoneFixture()
  const { scaffold, resources, captures, options, requestedModels } = await employeeFixture(phone.issuer)
  const { ctx } = scaffold
  const signal = AbortSignal.timeout(45_000)
  const auth = await ctx.uworkIdentity.getState()
  if (auth.status !== 'authenticated') throw new Error('The employee fixture was not activated')
  expect((await ctx.uworkMobile.getState()).enabled).toBe(false)
  await expect(ctx.uworkMobile.setEnabled(true, 'stale', signal)).rejects.toThrow()
  const key = await ctx.uworkModelProvisioning.createManagedKey(auth, signal)
  if (key.status !== 'ready') throw new Error('Test provider unavailable: ' + key.status)
  const project = await ctx.workspaceRegistry.create(scaffold.workspaceCwd, 'Mobile workspace')
  const path = workspaceMainDirectory(scaffold, project)
  const catalog = await ctx.uworkExperts.list(false, signal)
  const title = '登录流程'
  async function direct(id: string) {
    const role = catalog.experts.find(item => item.id === id)
    if (!role) throw new Error('Missing role ' + id)
    const { preset } = await ctx.uworkExperts.summon({ id: role.id, revision: role.revision, online: false }, signal)
    if (!preset) throw new Error('No active preset')
    const { sessionId } = await ctx.sessionController.create({ workspaceId: project.id, agentPreset: preset })
    const agent = ctx.agents.get(sessionId)
    if (!agent || key.status !== 'ready') throw new Error('No direct agent')
    agent.model.select({ provider: key.provider, model: 'synthetic-model', reasoningEffort: brandString<ReasoningEffortId>('high') })
    await ctx.sessionController.prompt({
      sessionId, requestId: brandString<SessionRequestId>(randomUUID()), mode: 'queue',
      content: [{ type: 'text', text: 'Check login. password=private-fixture' }],
    }, signal)
    await agent.whenIdle()
    await ctx.sessionController.rename({ sessionId, title })
    return agent
  }
  const dev = await direct('app-builder')
  const review = await direct('software-test-planner')
  expect(requestedModels).toHaveLength(2)
  const browser = resources.browser = await chromium.launch()
  const page = await newEnglishPage(browser, 1120)
  page.setDefaultTimeout(6000)
  onTestFailed(() => saveFailureShot(page, 'uwork-mobile'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.locator('[data-uwork-title]').waitFor()
  const settings = page.locator('[data-shortcut-modal="settings"]')
  const shortcut = page.getByRole('button', { name: 'Settings', exact: true })
  if (await shortcut.isVisible()) await shortcut.click()
  else await openSettings(page, 'en')
  await settings.getByRole('button', { name: 'Mobile control', exact: true }).click()
  const allow = settings.getByRole('switch', { name: 'Allow access from WeCom' })
  await allow.click()
  await expect.poll(async () => (await ctx.uworkMobile.getState()).status, { timeout: 6000 }).toBe('waiting')
  await phone.pair(path)
  await settings.getByText('Connected', { exact: true }).waitFor()
  await page.screenshot({ path: join(captures, 'mobile.png'), animations: 'disabled' })
  if (webSnapshotMode() === 'refresh') await mkdir(expected, { recursive: true })
  await compareOrRefreshGolden(join(expected, 'connected.expected.md'),
    await captureStableAria(page, 'section[aria-label="Mobile control"]', scaffold.workspaceCwd), webSnapshotMode())
  const tasks = await phone.rpc('zcode-task', 'listTasks', { workspacePath: path })
  expect(tasks).toEqual(expect.arrayContaining([
    expect.objectContaining({ taskId: review.id, title: '【软件验收专家】' + title }),
    expect.objectContaining({ taskId: dev.id, title: '【应用开发专家】' + title }),
  ]))
  const subscribe = () => phone.rpc('zcode-agent', 'subscribeConversationV4', { sessionId: review.id, workspacePath: path })
  await subscribe()
  await expect.poll(() => JSON.stringify(phone.messages()), { timeout: 4000 }).toContain('password=[redacted]')
  expect(JSON.stringify(phone.messages())).not.toContain('private-fixture')
  const command = randomUUID()
  const followup = 'Check only the audit log'
  const again = () => phone.send('sendText', review.id, { text: followup }, command)
  expect(await again()).toMatchObject({ status: 'accepted' })
  await review.whenIdle()
  expect(rawSessionLog(review.session)).toContain(followup)
  expect(rawSessionLog(dev.session)).not.toContain(followup)
  expect((await ctx.sessionController.projections({ sessionId: review.id }, signal))?.values.title).toBe(title)
  await phone.pair(path)
  expect(await again()).toMatchObject({ status: 'accepted' })
  expect(requestedModels).toHaveLength(3)
  expect(await phone.send('createSession', null, { workspaceId: path, expertId: 'app-builder' })).toMatchObject({ status: 'failed' })
  const modelSelection = { providerId: 'uwork-ucas', modelId: 'synthetic-alternate', options: { reasoningLevel: 'xhigh' } }
  const primary = await phone.send('createSession', null, { workspaceId: path, firstInput: { text: 'Main task', modelSelection } })
  expect(primary).toMatchObject({ status: 'accepted', result: { type: 'createSession' } })
  await expect.poll(() => requestedModels.at(-1)).toBe('synthetic-alternate')
  await subscribe()
  options.hold = true
  expect(await phone.send('sendText', review.id, { text: 'Wait for cancellation' })).toMatchObject({ status: 'accepted' })
  await expect.poll(() => review.status).toBe('running')
  await expect.poll(() => JSON.stringify(phone.messages()), { timeout: 4000 }).toContain('foregroundExecutionId')
  const execution = /"foregroundExecutionId":"([^"]+)"/u.exec(JSON.stringify(phone.messages()))?.[1]
  expect(await phone.send('stop', review.id, { expectedForegroundExecutionId: 'outdated' })).toMatchObject({ status: 'failed' })
  expect(review.status).toBe('running')
  expect(await phone.send('stop', review.id, { expectedForegroundExecutionId: execution })).toMatchObject({ status: 'accepted' })
  await review.whenIdle()
  options.hold = false
  await allow.click()
  await expect.poll(() => phone.pending()).toBe(0)
  expect(options.directoryDeletes).toBe(1)
  expect((await ctx.uworkMobile.getState()).enabled).toBe(false)
  await ctx.uworkMobile.setEnabled(true, auth.generation, signal)
  await expect.poll(async () => (await ctx.uworkMobile.getState()).status).toBe('waiting')
  await phone.pair(path)
  await ctx.uworkIdentity.signOut()
  await expect.poll(() => phone.pending()).toBe(0)
  expect(await ctx.uworkMobile.getState()).toMatchObject({ enabled: false, generation: null })
  expect(phone.errors).toEqual([])
}, 60_000)

it.skipIf(webSnapshotMode() === 'record')('resumes a cold expert task only for its original employee', async () => {
  const saved = await mkdtemp(join(tmpdir(), 'uwork-phone-restart-'))
  onTestFinished(() => rm(saved, { recursive: true, force: true }))
  const phone = await phoneFixture()
  const catalog = publicExpertsFixture()
  const { scaffold, restart, signIn, requestedModels } = await employeeFixture(phone.issuer, saved, catalog.read)
  const signal = AbortSignal.timeout(45_000)
  const original = scaffold.ctx
  const account = await original.uworkIdentity.getState()
  if (account.status !== 'authenticated') throw new Error('No employee')
  const key = await original.uworkModelProvisioning.createManagedKey(account, signal)
  if (key.status !== 'ready') throw new Error('No route')
  const directory = join(saved, 'project')
  await mkdir(directory)
  const project = await original.workspaceRegistry.create(directory, 'Shared project')
  const { id: workspaceId } = project
  const path = workspaceMainDirectory(scaffold, project)
  const role = (await original.uworkExperts.list(false, signal)).experts.find(item => item.id === 'software-test-planner')
  if (!role) throw new Error('No expert')
  const { preset } = await original.uworkExperts.summon({ ...role, online: false }, signal)
  if (!preset) throw new Error('Missing expert binding')
  const { sessionId } = await original.sessionController.create({ workspaceId, agentPreset: preset })
  const agent = original.agents.get(sessionId)
  if (!agent) throw new Error('Missing expert')
  agent.model.select({ provider: key.provider, model: 'synthetic-model', reasoningEffort: brandString<ReasoningEffortId>('high') })
  await original.sessionController.prompt({
    sessionId, requestId: brandString<SessionRequestId>(randomUUID()), mode: 'queue',
    content: [{ type: 'text', text: 'Review a private test workflow' }],
  }, signal)
  await agent.whenIdle()
  await original.sessionController.rename({ sessionId, title: 'Original private task' })
  await original.workspaceRegistry.pinSession(sessionId)
  const online = (await original.uworkExperts.list(true, signal)).experts
  const update = online.find(item => item.id === catalog.id)
  const fresh = online.find(item => item.id === catalog.fresh)
  if (!update || !fresh) throw new Error('Missing public expert')
  expect(update).toMatchObject({ revision: catalog.revision, installedRevision: role.revision, preset })
  expect((await original.uworkExperts.summon({ ...fresh, online: true }, signal)).preset).toBeDefined()
  const install = async () => original.uworkExperts.summon({ ...update, online: true }, signal)
  const skill = () => original.skills.get(catalog.skill, { scope: agent, cwd: path, signal })
  expect((await skill())?.source).toBe('uwork-expert')
  expect((await original.skills.get(catalog.skill, { cwd: path, signal }))?.source).not.toBe('uwork-expert')
  await agent.runMaintenance(async () => {
    await expect(install()).rejects.toMatchObject({ details: { reason: 'busy' } })
  })
  catalog.options.tamper = true
  await expect(install()).rejects.toMatchObject({ details: { reason: 'integrity' } })
  expect((await skill())?.content).not.toContain(catalog.marker)
  catalog.options.tamper = false
  const index = join(saved, 'home', 'profiles', 'scaffold', 'experts', employeeScope(account) + '.json')
  const installedFile = await readFile(index)
  try {
    await writeFile(index, 'unreadable test file')
    await expect(install()).rejects.toMatchObject({ details: { reason: 'storage' } })
    expect((await skill())?.content).not.toContain(catalog.marker)
    expect(original.agentPresets.composedPreset(agent.ctx)).toBe(preset)
  } finally { await writeFile(index, installedFile) }
  expect(await install()).toMatchObject({ installedRevision: catalog.revision, preset })
  expect((await skill())?.content).toContain(catalog.marker)
  const completed = catalog.options.downloads
  expect(await install()).toMatchObject({ installedRevision: catalog.revision, preset })
  expect(catalog.options.downloads).toBe(completed)
  catalog.options.offline = true
  await original.sessions.flush(agent.session)
  const { ctx } = await restart()
  const auth = await signIn(account.userId)
  expect((await ctx.uworkMobile.getState()).enabled).toBe(false)
  expect(ctx.agents.get(sessionId)).toBeUndefined()
  await expect(ctx.uworkExperts.list(true, signal)).rejects.toMatchObject({ details: { reason: 'unavailable' } })
  const installed = (await ctx.uworkExperts.list(false, signal)).experts
  expect(installed.find(item => item.id === role.id)).toMatchObject({ preset, installedRevision: catalog.revision })
  expect(installed.find(item => item.id === catalog.fresh)?.preset).toBeDefined()
  expect(ctx.workspaceRegistry.get(workspaceId)?.sessionIds).toContain(sessionId)
  expect(ctx.workspaceRegistry.pinnedSessionIds).toContain(sessionId)
  // Sign-in starts an asynchronous refresh. Join it without retrying a failed provision.
  const models = await ctx.uworkModelProvisioning.getState(signal)
  const provisioned = models.status === 'syncing' ? await ctx.uworkModelProvisioning.refresh(signal) : models
  expect(provisioned.status).toBe('ready')
  await ctx.uworkMobile.setEnabled(true, auth.generation, signal)
  await expect.poll(async () => (await ctx.uworkMobile.getState()).status).toBe('waiting')
  await phone.pair(path)
  const list = () => phone.rpc('zcode-task', 'listTasks', { workspacePath: path })
  expect(await list()).toContainEqual(expect.objectContaining({ taskId: sessionId, title: '【软件验收专家】Original private task' }))
  await phone.rpc('zcode-agent', 'subscribeConversationV4', { sessionId, workspacePath: path })
  await expect.poll(() => JSON.stringify(phone.messages())).toContain('Review a private test workflow')
  expect(ctx.agents.get(sessionId)).toBeUndefined()
  expect(await phone.send('sendText', sessionId, { text: 'Complete the test report' })).toMatchObject({ status: 'accepted' })
  await expect.poll(() => requestedModels.length).toBe(2)
  const resumed = ctx.agents.get(sessionId)
  if (!resumed) throw new Error('Missing resumed task')
  await resumed.whenIdle()
  expect(rawSessionLog(resumed.session)).toContain('Complete the test report')
  expect(rawSessionLog(resumed.session)).toContain(catalog.marker)
  expect(resumed.model.current()).toMatchObject({ provider: key.provider, model: 'synthetic-model', reasoningEffort: 'high' })
  await ctx.uworkIdentity.signOut()
  await expect.poll(() => phone.pending()).toBe(0)
  const other = await signIn('other-employee')
  expect((await ctx.uworkExperts.list(false, signal)).experts.find(item => item.id === role.id)?.preset).toBeUndefined()
  await ctx.sessionController.create({ workspaceId })
  await ctx.uworkMobile.setEnabled(true, other.generation, signal)
  await expect.poll(async () => (await ctx.uworkMobile.getState()).status).toBe('waiting')
  await phone.pair(path)
  expect(await list()).toEqual([])
  expect(await phone.send('sendText', sessionId, { text: 'Unauthorized continuation' })).toMatchObject({ status: 'failed' })
  expect(rawSessionLog(resumed.session)).not.toContain('Unauthorized continuation')
  await ctx.uworkMobile.setEnabled(false, other.generation, signal)
  expect(phone.errors).toEqual([])
}, 60_000)
