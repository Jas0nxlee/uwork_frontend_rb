/** Direct-session ownership survives a restart and cannot transfer across sign-ins. */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { ExpertStore, employeeScope, presetName } from '../src/ownership.ts'
import type { ExpertId } from '../src/types.ts'

const owner = employeeScope({ orgId: 'engineering', userId: 'employee-a' })
const other = employeeScope({ orgId: 'engineering', userId: 'employee-b' })
const external = employeeScope({ orgId: 'sales', userId: 'employee-a' })
const sessionId = brandString<SessionId>('review-login')
const expert = brandString<ExpertId>('software-test-planner')

async function folder() {
  const root = await mkdtemp(join(tmpdir(), 'expert-scope-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return root
}

it.each([true, false])('requires enrollment under the original organization and employee, persisted=%s', async (persist) => {
  const root = persist ? await folder() : undefined
  const first = new ExpertStore(root)
  expect(await first.belongsTo(sessionId, owner)).toBe(false)
  await first.enroll(sessionId, owner)
  const second = persist ? new ExpertStore(root) : first
  await second.enroll(sessionId, owner)
  for (const candidate of [other, external, 'personal']) {
    expect(await second.belongsTo(sessionId, candidate)).toBe(false)
    await expect(second.enroll(sessionId, candidate)).rejects.toMatchObject({ reason: 'changed' })
    expect(presetName(candidate, expert)).not.toBe(presetName(owner, expert))
  }
  expect(await second.belongsTo(sessionId, owner)).toBe(true)
  if (root) {
    const names = await readdir(join(root, 'owners'))
    expect(names).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/u)])
    expect(await readFile(join(root, 'owners', names[0]!), 'utf8')).toBe(owner)
    expect(owner).toMatch(/^[0-9a-f]{64}$/u)
  }
})

it('prevents simultaneous enrollments from handing the same task to two employees', async () => {
  const root = await folder()
  const accounts = [owner, other]
  const results = await Promise.allSettled(accounts.map(account => new ExpertStore(root).enroll(sessionId, account)))
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  const restored = new ExpertStore(root)
  for (const [index, account] of accounts.entries()) {
    expect(await restored.belongsTo(sessionId, account)).toBe(results[index]?.status === 'fulfilled')
  }
})

it('keeps the original file on a corrupt library or an aborted save', async () => {
  const root = await folder()
  const store = new ExpertStore(root)
  const file = join(root, owner + '.json')
  await writeFile(file, 'invalid')
  await expect(store.save(owner, expert, undefined, { revision: 1 }, new AbortController().signal))
    .rejects.toMatchObject({ reason: 'storage' })
  expect(await readFile(file, 'utf8')).toBe('invalid')
  await expect(store.save(other, expert, undefined, { revision: 1 }, AbortSignal.abort())).rejects.toThrow()
  expect((await store.read(other)).items).toEqual({})
})

it.each([true, false])('recalls only the confirmed revision and keeps enrollments, persisted=%s', async (persist) => {
  const root = persist ? await folder() : undefined
  const store = new ExpertStore(root)
  const signal = new AbortController().signal
  const sibling = brandString<ExpertId>('app-builder')
  await store.enroll(sessionId, owner)
  await store.save(owner, expert, undefined, { revision: 3 }, signal)
  await store.save(owner, sibling, undefined, { revision: 2 }, signal)
  await store.save(other, expert, undefined, { revision: 3 }, signal)
  await expect(store.save(owner, expert, 2, undefined, signal)).rejects.toMatchObject({ reason: 'changed' })
  await expect(store.save(owner, expert, 3, undefined, AbortSignal.abort())).rejects.toThrow()
  expect((await store.read(owner)).items[expert]?.revision).toBe(3)
  await store.save(owner, expert, 3, undefined, signal)
  const restored = persist ? new ExpertStore(root) : store
  expect((await restored.read(owner)).items).toEqual({ [sibling]: { revision: 2 } })
  expect((await restored.read(other)).items[expert]?.revision).toBe(3)
  expect(await restored.belongsTo(sessionId, owner)).toBe(true)
  await restored.save(owner, expert, undefined, { revision: 3 }, signal)
  expect((await restored.read(owner)).items[expert]?.revision).toBe(3)
})
