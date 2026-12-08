/** Editing a discovered model with no catalog entry in the UWork desktop composition. */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { openSettings, saveFailureShot, ZH_BROWSER_LOCALE } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/bundle/uwork-desktop', import.meta.url))

it('creates and edits a discovered custom model when the endpoint lists only its ID', async () => {
  const scaffold = await launchWebScaffold({
    extraInstallAnchors: [join(bundle, 'package.json')], extraOverlayPath: join(bundle, 'cordis.patch.yml'),
    profile: { hmr: false, packages: [] },
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, locale: ZH_BROWSER_LOCALE })
  onTestFailed(() => saveFailureShot(page, 'uwork-custom-model'))
  const fetch = globalThis.fetch
  const remote = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === 'https://models.example/v1/models') return Promise.resolve(Response.json({ data: [{ id: 'local-chat' }] }))
    if (url === 'https://models.dev/api.json') return Promise.resolve(Response.json({}))
    return fetch(input, init)
  })
  onTestFinished(() => { remote.mockRestore() })

  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.locator('[data-uwork-title]').waitFor()
  const settings = page.getByRole('button', { name: '设置', exact: true })
  if (await settings.isVisible()) await settings.click()
  else await openSettings(page, 'zh')
  const dialog = page.getByRole('dialog', { name: '设置', exact: true })
  await dialog.getByRole('button', { name: '模型', exact: true }).click()
  await dialog.getByRole('button', { name: '添加模型提供商', exact: true }).click()
  await dialog.getByRole('tab', { name: '自定义模型 API' }).click()
  const custom = dialog.getByRole('tabpanel', { name: '自定义模型 API' })
  await custom.getByLabel('Provider ID', { exact: true }).fill('local-gateway')
  await custom.getByLabel('API 地址', { exact: true }).fill('https://models.example/v1')
  await custom.getByRole('button', { name: '获取可用模型', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '选择模型', exact: true })
  await picker.getByRole('checkbox', { name: 'local-chat', exact: true }).check()
  await picker.getByRole('button', { name: '更新列表', exact: true }).click()
  await custom.getByRole('button', { name: '模型选项 1' }).click()
  await custom.getByLabel('上下文窗口 1').fill('32768')
  await custom.getByLabel('最大输出 token 数 1').fill('2048')
  await custom.getByRole('checkbox', { name: '图片' }).check()
  await custom.getByRole('checkbox', { name: '文本' }).check()
  await custom.getByRole('switch', { name: '推理等级 1' }).click()
  await custom.getByLabel('high API 参数值').fill('deep')
  await custom.getByRole('button', { name: '创建提供商', exact: true }).click()

  const edit = dialog.getByRole('button', { name: '编辑 local-gateway', exact: true })
  await edit.click()
  await dialog.getByRole('button', { name: '高级设置', exact: true }).click()
  await dialog.getByRole('button', { name: '模型选项 1' }).click()
  expect(await dialog.getByLabel('上下文窗口 1').inputValue()).toBe('32768')
  expect(await dialog.getByLabel('最大输出 token 数 1').inputValue()).toBe('2048')
  expect(await dialog.getByRole('checkbox', { name: '图片' }).isChecked()).toBe(true)
  expect(await dialog.getByLabel('high API 参数值').inputValue()).toBe('deep')
  await dialog.getByLabel('最大输出 token 数 1').fill('4096')
  await dialog.getByRole('button', { name: '保存', exact: true }).click()
  await edit.waitFor()
  expect(scaffold.ctx.settings.describe().find(row => row.ns === 'llm-pi-ai')?.value).toMatchObject({
    providers: { 'local-gateway': { models: [{ id: 'local-chat', contextWindow: 32768, maxTokens: 4096,
      input: ['text', 'image'], reasoningEfforts: { high: 'deep' } }] } },
  })
})
