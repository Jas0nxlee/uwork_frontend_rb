/** DSH Market is available solely as the next Plugins tab after Company market. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { expect, it, onTestFailed, onTestFinished } from 'vitest'
import { launchWebScaffold } from './scaffold.ts'
import { newEnglishPage, revealNavigationDrawer, saveFailureShot } from './support.ts'

const bundle = fileURLToPath(new URL('../../../packages/bundle/uwork-desktop', import.meta.url))
const artifacts = fileURLToPath(new URL('../../../.artifacts/uwork-market/', import.meta.url))

it('opens the bundled DSH Market only after Company market', async () => {
  const scaffold = await launchWebScaffold({
    extraInstallAnchors: [join(bundle, 'package.json')], extraOverlayPath: join(bundle, 'cordis.patch.yml'),
    profile: { hmr: false, packages: [] },
  })
  onTestFinished(() => scaffold.close())
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await newEnglishPage(browser, 1120)
  page.setDefaultTimeout(15000)
  onTestFailed(() => saveFailureShot(page, 'uwork-market'))
  const errors: string[] = []
  page.on('pageerror', (error) => { errors.push(error.message) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await revealNavigationDrawer(page, 'en')
  const panels = page.getByRole('navigation', { name: 'Global panels' })
  expect(await panels.getByText('DSH Market', { exact: true }).count()).toBe(0)
  await panels.getByRole('button', { name: 'Plugins', exact: true }).click()
  const market = page.getByRole('tab', { name: 'DSH Market', exact: true })
  await market.waitFor()
  const tabs = await page.getByRole('tab').allTextContents()
  expect(tabs).toContain('Company market')
  expect(tabs.indexOf('DSH Market')).toBe(tabs.indexOf('Company market') + 1)
  expect(await market.count()).toBe(1)
  await market.click()
  await page.locator('[data-dsh-market-plugins-tab="true"]').waitFor()
  await page.getByText('Loading the catalog…', { exact: true }).waitFor({ state: 'hidden', timeout: 45000 })
  await mkdir(artifacts, { recursive: true })
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width: colorScheme === 'light' ? 1120 : 760, height: 760 })
    if (await page.getByRole('dialog', { name: 'Navigation' }).isVisible()) await page.keyboard.press('Escape')
    await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme')))
      .toBe(colorScheme === 'dark')
    await page.screenshot({ animations: 'disabled', path: join(artifacts, colorScheme + '.png') })
  }
  expect(errors).toEqual([])
})
