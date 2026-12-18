/** The public page uses only signed, cross-checked Next assets. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { distribution } from '../../../packages/util/uwork-distribution/src/index.ts'
import { publishPage } from './download.mjs'
import { fakeBucket, keys } from './fixtures.mjs'
import { signDocument } from './publisher.mjs'

function fixture() {
  const { publicKey, privateKey } = keys()
  const { client, objects, fetcher } = fakeBucket()
  const version = '0.3.0-rc.2.20261215.2'
  const commit = '1'.repeat(40)
  const packages = distribution.targets.map(({ platform, arch, suffix }) => {
    const filename = 'uwork-next-' + version + '-' + suffix
    const body = Buffer.from(filename)
    const sha256 = createHash('sha256').update(body).digest('hex')
    const key = distribution.releases + version + '/' + filename
    objects.set(key, body)
    objects.set(key + '.sha256', Buffer.from(sha256 + '  ' + filename + '\n'))
    return { filename, size: body.length, platform, arch, sha256 }
  })
  const manifest = signDocument({ version, commit, product: distribution.product, channel: 'preview', packages }, privateKey, publicKey)
  const latest = distribution.releases + 'latest.json'
  objects.set(latest, manifest)
  const record = {
    tag_name: 'uwork-v' + version, target_commitish: commit, draft: false, published_at: '2026-12-14T23:30:00Z',
    assets: packages.map(item => ({ name: item.filename, size: item.size, digest: 'sha256:' + item.sha256, state: 'uploaded' })),
  }
  const ref = { type: 'commit', sha: commit }
  const pageKey = distribution.releases + 'index.html'
  const options = {
    publicKey, client,
    async fetcher(url, init) {
      if (url === 'https://api.github.com/repos/Jas0nxlee/uwork_frontend_rb/releases/tags/uwork-v' + version) return Response.json(record)
      if (url === 'https://api.github.com/repos/Jas0nxlee/uwork_frontend_rb/git/ref/tags/' + record.tag_name) return Response.json({ object: ref })
      if (url === 'https://api.github.com/repos/Jas0nxlee/uwork_frontend_rb/git/tags/' + '3'.repeat(40)) {
        return Response.json({ object: { type: 'commit', sha: commit } })
      }
      if (init.method === 'HEAD') {
        const data = objects.get(new URL(url).pathname.slice(1))
        return new Response(null, { headers: { 'Content-Length': String(data?.length ?? 0) } })
      }
      return fetcher(url, init)
    },
  }
  return { options, record, ref, objects, pageKey, latest, version, packages }
}

test('the single-file page links all three Next downloads and checksums and uses the Beijing release date', async () => {
  const { options, objects, pageKey, packages, version } = fixture()
  const { page, pageHash } = await publishPage(options)
  assert.deepEqual(objects.get(pageKey), page)
  assert.equal(createHash('sha256').update(page).digest('hex'), pageHash)
  const html = page.toString()
  assert.doesNotMatch(html, /<script|\{\{/iu)
  assert.match(html, /2026年12月15日/u)
  for (const asset of packages) {
    const url = 'https://' + distribution.host + '/' + distribution.releases + version + '/' + asset.filename
    assert.ok(html.includes('href="' + url + '"') && html.includes('href="' + url + '.sha256"'))
    assert.ok(html.includes(asset.sha256))
  }
})

test('a published release targeting master must resolve to the signed commit', async () => {
  const { options, record, ref } = fixture()
  record.target_commitish = 'master'
  await publishPage(options)
  Object.assign(ref, { type: 'tag', sha: '3'.repeat(40) })
  await publishPage(options)
  Object.assign(ref, { type: 'commit', sha: '4'.repeat(40) })
  await assert.rejects(publishPage(options), /commit mismatch/)
})

test('untrusted, stale, missing or mismatched inputs never overwrite the page', async () => {
  for (const change of [
    x => { x.options.publicKey = keys().publicKey },
    x => { x.record.target_commitish = '2'.repeat(40) },
    x => { x.record.draft = true },
    x => { x.ref.type = 'tree' },
    x => { x.ref.sha = '2'.repeat(40) },
    x => { x.record.assets[0].digest = 'sha256:' + '0'.repeat(64) },
    x => { x.objects.delete([...x.objects.keys()][0]) },
    x => { x.objects.set([...x.objects.keys()][1], Buffer.from('wrong checksum')) },
    x => {
      const read = x.options.fetcher
      x.options.fetcher = async (url, init) => {
        const response = await read(url, init)
        if (init.method === 'HEAD') x.objects.set(x.latest, Buffer.from('changed'))
        return response
      }
    },
  ]) {
    const state = fixture()
    change(state)
    await assert.rejects(publishPage(state.options))
    assert.equal(state.objects.has(state.pageKey), false)
  }
})

test('a changed OSS copy stops deployment', async () => {
  const { options } = fixture()
  options.client.get = async () => ({ content: Buffer.from('different') })
  await assert.rejects(publishPage(options), /read-back mismatch/u)
})
