/** Publish to an isolated bucket and consume the bytes through the desktop verifier. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { distribution } from '../../../packages/util/uwork-distribution/src/index.ts'
import { bundledExperts, publicPack, PublicExperts } from '../../../packages/boot/uwork-experts/src/catalog.ts'
import { ExpertStore } from '../../../packages/boot/uwork-experts/src/ownership.ts'
import { collectExperts, mirrorExperts } from './experts.mjs'
import { fakeBucket, keys } from './fixtures.mjs'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'next-expert-publish-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const publish = { root, ...keys(), ...fakeBucket() }
  const local = bundledExperts().get('software-test-planner')
  const fresh = structuredClone(local)
  fresh.expert.id = 'new-reviewer'
  fresh.expert.name = '临时测试专家'
  const next = structuredClone(local)
  next.expert.revision++
  next.skills[0].revision++
  const packPath = id => join(root, 'public', id + '.json')
  await mkdir(join(root, 'public'))
  const prepare = async (revision, packs) => {
    const items = []
    for (const pack of packs) {
      const { entry: { sha256, card } } = publicPack(pack)
      items.push({ id: card.id, revision: card.revision, sha256, source: 'public' })
      await writeFile(packPath(card.id), JSON.stringify(pack))
    }
    await writeFile(join(root, 'public-experts.json'), JSON.stringify({ revision, items }))
  }
  return { publish, local, fresh, next, prepare, packPath }
}

test('only reviewed role contents and exact skill revisions reach the public directory', async () => {
  const { catalog, objects } = await collectExperts()
  assert.equal(catalog.entries.length, 6)
  assert.equal(objects.length, 6)
  for (const { source, path } of objects) {
    assert.match(path, /^[a-z-]+\/\d+\/pack.json$/)
    const { expert, skills } = JSON.parse(source)
    assert.deepEqual(expert.skillIds, skills.map(item => item.id))
    assert.ok(skills.every(item => item.revision > 0))
    assert.equal(expert.icon, undefined)
  }
})

test('acquires a new role and a new revision, reloads offline and keeps the old record on failure', async t => {
  const { publish, local, fresh, next, prepare } = await fixture(t)
  await prepare(1, [local])
  await mirrorExperts(publish)
  const online = new PublicExperts(publish.fetcher, publish.publicKey)
  const signal = new AbortController().signal
  const id = local.expert.id
  const store = new ExpertStore(join(publish.root, 'profile'))
  const first = await online.acquire(id, local.expert.revision, signal)
  await store.save('personal', id, undefined, { revision: local.expert.revision, receipt: first.receipt }, signal)
  await prepare(2, [next, fresh])
  await mirrorExperts(publish)
  assert.equal((await online.list(signal)).length, 2)
  assert.deepEqual((await online.acquire(fresh.expert.id, fresh.expert.revision, signal)).pack, fresh)
  await assert.rejects(online.acquire(id, local.expert.revision, signal), { reason: 'changed' })
  const update = await online.acquire(id, next.expert.revision, signal)
  const path = distribution.experts + id + '/' + next.expert.revision + '/pack.json'
  publish.objects.get(path).fill(0)
  await assert.rejects(online.acquire(id, next.expert.revision, signal), { reason: 'integrity' })
  assert.deepEqual(online.restore(id, (await store.read('personal')).items[id].receipt), local)
  await store.save('personal', id, local.expert.revision, { revision: next.expert.revision, receipt: update.receipt }, signal)
  await assert.rejects(store.save('personal', id, local.expert.revision, { revision: next.expert.revision }, signal), { reason: 'changed' })
  publish.objects.clear()
  const offline = new ExpertStore(join(publish.root, 'profile'))
  await assert.rejects(online.list(signal), { reason: 'unavailable' })
  assert.deepEqual(online.restore(id, (await offline.read('personal')).items[id].receipt), next)
  assert.deepEqual((await offline.read('other')).items, {})
})

test('refuses secrets, unexpected fields, missing dependencies, changed approvals, links and forged catalogs', async t => {
  const { publish, next, fresh, prepare, packPath } = await fixture(t)
  await prepare(1, [fresh])
  await mirrorExperts(publish)
  const pointer = distribution.experts + 'latest.json'
  const before = publish.objects.get(pointer)
  const foreign = new PublicExperts(publish.fetcher, keys().publicKey)
  await assert.rejects(foreign.list(new AbortController().signal), { reason: 'integrity' })
  await prepare(2, [next])
  next.expert.description = 'Changed after review'
  await writeFile(packPath(next.expert.id), JSON.stringify(next))
  await assert.rejects(mirrorExperts(publish), /reviewed/)
  next.expert.description = 'api_key=synthetic-placeholder'
  await prepare(2, [next])
  await assert.rejects(mirrorExperts(publish), /Private/)
  assert.throws(() => publicPack({ ...next, token: 'not-publishable' }))
  assert.throws(() => publicPack({ ...next, skills: [] }))
  await rm(packPath(next.expert.id))
  await symlink(packPath(fresh.expert.id), packPath(next.expert.id))
  await assert.rejects(mirrorExperts(publish), /regular/)
  assert.equal(publish.objects.get(pointer), before)
})
