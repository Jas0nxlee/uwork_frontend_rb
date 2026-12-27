/** A shared conversation over the real UWork Web host, browser and loopback phone relay. */
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-uwork-mobile'
import type {} from '@deepseek-ai/dsh-uwork-model-provisioning'
import { employeeFixture } from './uwork-employee-fixture.ts'
import { phoneFixture } from './uwork-phone-fixture.ts'
import { connectFreshWorkspaceZh, saveFailureShot, startWithComposerPresetNoticeDismissed, ZH_BROWSER_LOCALE } from './support.ts'
import { webSnapshotMode } from './scaffold.ts'

it.skipIf(webSnapshotMode() === 'record')('continues a limited enterprise reply and stops it from either device', async () => {
  const phone = await phoneFixture()
  const { scaffold, resources, captures, requests, replies } = await employeeFixture(phone.issuer)
  const { ctx } = scaffold
  const signal = AbortSignal.timeout(60_000)
  const auth = await ctx.uworkIdentity.getState()
  if (auth.status !== 'authenticated') throw new Error('Missing test employee')
  const key = await ctx.uworkModelProvisioning.createManagedKey(auth, signal)
  if (key.status !== 'ready') throw new Error('Missing managed route')
  await ctx.agentDefaultModel.saveSelection({
    provider: key.provider, model: 'synthetic-model', reasoningEffort: brandString<ReasoningEffortId>('high'),
  })
  const browser = resources.browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1420, height: 870 }, locale: ZH_BROWSER_LOCALE })
  await startWithComposerPresetNoticeDismissed(page)
  page.setDefaultTimeout(9000)
  onTestFailed(() => saveFailureShot(page, 'uwork-output-continuation'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.locator('[data-uwork-title]').waitFor()
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
  const project = ctx.workspaceRegistry.list().find(entry => ctx.workspaceRegistry.environments.mainDirectory(entry.defaultEnvironmentId).endsWith('workspace'))
  if (!project) throw new Error('No test workspace')
  const projectPath = ctx.workspaceRegistry.environments.mainDirectory(project.defaultEnvironmentId)
  const editor = page.locator('[data-composer-input][contenteditable="true"]:visible').last()
  const stop = page.getByRole('button', { name: '停止生成', exact: true })
  const resume = page.getByRole('button', { name: '继续生成', exact: true })
  const continuing = '已达到单次输出上限，正在自动续写…'
  const notice = page.getByText(continuing, { exact: true })
  const messages = () => JSON.stringify(phone.messages().at(-1))
  const send = async (text: string) => {
    await editor.fill(text)
    await editor.press('Enter')
  }
  const cut = (text: string) => ({ text, finish: 'length' as const })
  replies.push(cut('第一部分的正文。'), 'wait')
  await send('请分段撰写技术方案')
  await expect.poll(() => requests.length).toBe(2)
  expect(requests.map(request => request.max_tokens)).toEqual([65_536, 65_536])
  expect(JSON.stringify(requests[1]?.messages)).toContain('第一部分的正文。')
  expect(JSON.stringify(requests[1]?.messages)).toContain('Continue from where it ended')
  const agent = ctx.agents.list().find(item => item.status === 'running')
  if (!agent) throw new Error('No running conversation')
  await notice.waitFor()
  await stop.waitFor()
  await page.getByText('第一部分的正文。', { exact: true }).first().waitFor()
  await page.screenshot({ path: join(captures, 'continuing.png'), animations: 'disabled' })
  await ctx.uworkMobile.setEnabled(true, auth.generation, signal)
  await expect.poll(async () => (await ctx.uworkMobile.getState()).status).toBe('waiting')
  await phone.pair(projectPath)
  await phone.rpc('zcode-agent', 'subscribeConversationV4', { sessionId: agent.id, workspacePath: projectPath })
  await expect.poll(messages).toContain(continuing)
  expect(messages()).toContain('第一部分的正文。')
  const execution = /"foregroundExecutionId":"([^"]+)"/u.exec(messages())?.[1]
  expect(execution).toBeTruthy()
  expect(await phone.send('stop', agent.id, { expectedForegroundExecutionId: execution })).toMatchObject({ status: 'accepted' })
  await agent.whenIdle()
  await notice.waitFor({ state: 'hidden' })
  await expect.poll(messages).toContain('"phase":"completedInterrupted"')
  expect(requests).toHaveLength(2)
  const ending = () => agent.session.snapshotEvents().findLast(event => event.type === 'turn/end')?.data.reason.kind
  expect(ending()).toBe('aborted')

  replies.push(cut('第二部分的正文。'), 'wait')
  expect(await phone.send('sendText', agent.id, { text: '请写第二部分' })).toMatchObject({ status: 'accepted' })
  await expect.poll(() => requests.length).toBe(4)
  await notice.waitFor()
  await expect.poll(messages).toContain(continuing)
  await stop.click()
  await agent.whenIdle()
  await expect.poll(messages).toContain('"phase":"completedInterrupted"')
  expect(messages()).not.toContain(continuing)
  expect(ending()).toBe('aborted')
  expect(requests).toHaveLength(4)

  replies.push(...['完成第一章。', '完成第二章。', '完成第三章。', '完成第四章。'].map(cut))
  await send('继续写章节')
  await resume.waitFor()
  await agent.whenIdle()
  expect(requests).toHaveLength(8)
  expect(ending()).toBe('max-tokens')
  expect(await page.locator('[data-turn-process]').last().innerText()).toBe('已停止')
  await expect.poll(messages).toContain('发送“继续”')
  expect(messages()).toContain('完成第一章。完成第二章。完成第三章。完成第四章。')
  expect(messages()).not.toContain('"phase":"error"')
  expect(messages()).not.toContain('Your previous response')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 820, height: 900 })
  await page.screenshot({ path: join(captures, 'continue-manually.png'), animations: 'disabled' })
  replies.push(cut('接着写第五章。'), { text: '全文完成。', finish: 'stop' })
  await resume.click()
  await page.getByText('全文完成。', { exact: true }).first().waitFor()
  await page.getByText('接着写第五章。', { exact: true }).first().waitFor()
  await agent.whenIdle()
  expect(requests).toHaveLength(10)
  expect(ending()).toBe('completed')
  await expect.poll(messages).toContain('接着写第五章。全文完成。')
  expect(messages()).toContain('completedSuccess')
  await resume.waitFor({ state: 'hidden' })
  await notice.waitFor({ state: 'hidden' })
  expect(await page.getByText(/Your previous response/).count()).toBe(0)
  await page.screenshot({ path: join(captures, 'continued.png'), animations: 'disabled' })
  // A long prompt reply exceeds the phone preview even before continuation.
  const longReply = '附录开头。' + '甲乙丙丁'.repeat(16_384) + '附录末尾。'
  replies.push(cut(longReply), { text: '续写附录完成。', finish: 'stop' })
  expect(await phone.send('sendText', agent.id, { text: '请补充附录' })).toMatchObject({ status: 'accepted' })
  await page.getByText('续写附录完成。', { exact: true }).first().waitFor()
  await agent.whenIdle()
  expect(requests).toHaveLength(12)
  expect(JSON.stringify(requests.at(-1)?.messages)).toContain(longReply)
  expect(ending()).toBe('completed')
  await expect.poll(messages).toContain('附录末尾。续写附录完成。')
  expect(messages()).toContain('手机仅显示部分回复')
  expect(messages()).not.toContain('附录开头。')
  expect(phone.errors).toEqual([])
}, 90_000)
