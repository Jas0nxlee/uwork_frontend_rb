/** Verify the settings slot and the generated feedback Remote against the synthetic employee issuer. */
import { join } from 'node:path'
import { chromium } from 'playwright'
import { expect, it, onTestFailed } from 'vitest'
import { newEnglishPage, saveFailureShot } from './support.ts'
import { employeeFixture } from './uwork-employee-fixture.ts'

async function openFeedback() {
  const fixture = await employeeFixture()
  const { scaffold, resources } = fixture
  const browser = await chromium.launch()
  resources.browser = browser
  const page = await newEnglishPage(browser, 1150)
  onTestFailed(() => saveFailureShot(page, 'uwork-feedback'))
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Help & feedback', exact: true }).click()
  const description = settings.getByRole('textbox', { name: 'Describe the problem' })
  const contact = settings.getByRole('textbox', { name: 'Contact (optional)' })
  const send = settings.getByRole('button', { name: 'Send feedback', exact: true })
  await description.waitFor()
  return { ...fixture, page, settings, description, contact, send }
}

it('sends one feedback ticket without diagnostics when the employee clears the checkbox', async () => {
  const { page, settings, description, send, feedback, captures } = await openFeedback()
  await description.fill('Synthetic report')
  await settings.getByRole('checkbox', { name: 'Send diagnostics with this report' }).click()
  expect(feedback).toHaveLength(0)
  await page.screenshot({ path: join(captures, 'feedback.png'), animations: 'disabled' })
  await send.click()
  await settings.getByText(/TEST-0001/).waitFor()
  expect(feedback).toHaveLength(1)
  expect(feedback[0]).toMatchObject({ category: 'bug', content: 'Synthetic report' })
  expect(feedback[0]).toHaveProperty('requestId', expect.stringMatching(/^fb-/))
  expect(feedback[0]).not.toHaveProperty('diagnostics')
  expect(feedback[0]).not.toHaveProperty('expectedGeneration')
  expect(feedback[0]).not.toHaveProperty('contact')
  expect(await description.inputValue()).toBe('')
  await page.setViewportSize({ width: 390, height: 840 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await settings.getByText(/TEST-0001/).waitFor()
  await page.screenshot({ path: join(captures, 'feedback-narrow.png'), animations: 'disabled' })
}, 90_000)

it('keeps one retry key for the same employee across Settings navigation and reauthentication', async () => {
  const { scaffold, options, feedback, page, settings, description, contact, send, signIn, captures } = await openFeedback()
  options.feedbackUnavailable = true
  await description.fill('Synthetic report before an outage')
  await contact.fill('employee@example.com')
  await send.click()
  await settings.getByRole('alert').filter({ hasText: /could not accept the report/ }).waitFor()
  expect(feedback).toHaveLength(1)
  await scaffold.ctx.uworkIdentity.signOut()
  await settings.getByText(/Sign in under Enterprise account/).waitFor()
  expect(await description.count()).toBe(0)
  await page.screenshot({ path: join(captures, 'feedback-sign-in.png'), animations: 'disabled' })
  await settings.getByRole('button', { name: 'Enterprise account', exact: true }).click()
  await signIn('synthetic-user')
  await settings.getByRole('button', { name: 'Help & feedback', exact: true }).click()
  expect(await description.inputValue()).toBe('Synthetic report before an outage')
  expect(await contact.inputValue()).toBe('employee@example.com')
  options.feedbackUnavailable = false
  await send.click()
  await settings.getByText(/TEST-0001/).waitFor()
  expect(feedback).toHaveLength(2)
  expect(feedback[1]).toEqual(feedback[0])
  await description.fill('Discard on close')
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await settings.getByRole('button', { name: 'Help & feedback', exact: true }).click()
  expect(await description.inputValue()).toBe('')
})

it('hides offline drafts and gives another employee a blank form without sending the previous report', async () => {
  const { scaffold, options, feedback, page, settings, description, contact, send, restoreEmployee, signIn, captures }
    = await openFeedback()
  await description.fill('First employee draft')
  await contact.fill('first@example.com')
  options.feedbackUnavailable = true
  await send.click()
  await settings.getByRole('alert').filter({ hasText: /could not accept the report/ }).waitFor()
  options.feedbackUnavailable = false
  expect(feedback).toHaveLength(1)
  await scaffold.ctx.uworkIdentity.signOut()
  await settings.getByText(/Sign in under Enterprise account/).waitFor()
  options.verificationUnavailable = true
  expect((await restoreEmployee('synthetic-user')).status).toBe('offline')
  await settings.getByText(/will verify your account automatically/).waitFor()
  await page.setViewportSize({ width: 390, height: 840 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: join(captures, 'feedback-offline.png'), animations: 'disabled' })
  expect(await description.count()).toBe(0)
  expect(await contact.count()).toBe(0)
  expect(await send.count()).toBe(0)
  options.verificationUnavailable = false
  await scaffold.ctx.uworkIdentity.signOut()
  await signIn('synthetic-other')
  expect(await description.inputValue()).toBe('')
  expect(await contact.inputValue()).toBe('')
  expect(await send.isDisabled()).toBe(true)
  expect(feedback).toHaveLength(1)
  await description.fill('Second employee report')
  await send.click()
  await settings.getByText(/TEST-0001/).waitFor()
  expect(feedback).toHaveLength(2)
  expect(feedback[1]).toMatchObject({ content: 'Second employee report' })
  expect(feedback[1]).not.toHaveProperty('contact')
  await scaffold.ctx.uworkIdentity.signOut()
  await settings.getByText(/Sign in under Enterprise account/).waitFor()
  await signIn('synthetic-user')
  expect(await description.inputValue()).toBe('First employee draft')
  expect(await contact.inputValue()).toBe('first@example.com')
  await send.click()
  await settings.getByText(/TEST-0001/).waitFor()
  expect(feedback).toHaveLength(3)
  expect(feedback[2]).toEqual(feedback[0])
})
