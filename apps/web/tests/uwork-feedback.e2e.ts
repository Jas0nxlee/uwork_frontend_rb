/** Verify the settings slot and the generated feedback Remote against the synthetic employee issuer. */
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import { newEnglishPage, saveFailureShot } from './support.ts'
import { employeeFixture } from './uwork-employee-fixture.ts'

it('sends one feedback ticket without diagnostics when the employee clears the checkbox', async () => {
  const { scaffold, captures, resources, feedback } = await employeeFixture()
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await newEnglishPage(browser, 1150)
  onTestFailed(() => saveFailureShot(page, 'uwork-feedback'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Help & feedback', exact: true }).click()
  const description = settings.getByRole('textbox', { name: 'Describe the problem' })
  await description.fill('Synthetic report')
  await settings.getByRole('checkbox', { name: 'Send diagnostics with this report' }).click()
  expect(feedback).toHaveLength(0)
  await page.screenshot({ path: join(captures, 'feedback.png'), animations: 'disabled' })
  await settings.getByRole('button', { name: 'Send feedback', exact: true }).click()
  await settings.getByText(/TEST-0001/).waitFor()
  expect(feedback).toHaveLength(1)
  expect(feedback[0]).toMatchObject({ category: 'bug', content: 'Synthetic report' })
  expect(feedback[0]).toHaveProperty('requestId', expect.stringMatching(/^fb-/))
  expect(feedback[0]).not.toHaveProperty('diagnostics')
  expect(feedback[0]).not.toHaveProperty('contact')
  expect(await description.inputValue()).toBe('')
  await page.setViewportSize({ width: 390, height: 840 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await settings.getByText(/TEST-0001/).waitFor()
  await page.screenshot({ path: join(captures, 'feedback-narrow.png'), animations: 'disabled' })
}, 90_000)
