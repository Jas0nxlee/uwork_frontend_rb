/** The public page uses only signed, cross-checked Next assets. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { distribution } from '../../../packages/util/uwork-distribution/src/index.ts'
import { publishPage } from './download.mjs'
import { fakeBucket, keys } from './fixtures.mjs'
import { signDocument } from './publisher.mjs'

function fixture(version = '0.3.0-rc.2.20261215.2') {
  const { publicKey, privateKey } = keys()
  const { client, objects, fetcher } = fakeBucket()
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
    body: '### 本版更新\n\n- 新增企业登录。\n- 支持 `DSH_HOME`。\n\n### 安装与校验\n\n构建信息',
    assets: packages.map(item => ({ name: item.filename, size: item.size, digest: 'sha256:' + item.sha256, state: 'uploaded' })),
  }
  const ref = { type: 'commit', sha: commit }
  const pageKey = distribution.releases + 'index.html'
  const notesKey = distribution.releases + 'release-notes.html'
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
  return { options, record, ref, objects, pageKey, notesKey, latest, version, packages }
}

test('the download page links to local release notes, all three installers and their checksums', async () => {
  const { options, objects, pageKey, packages, version } = fixture()
  const { page, pageHash } = await publishPage(options)
  assert.deepEqual(objects.get(pageKey), page)
  assert.equal(createHash('sha256').update(page).digest('hex'), pageHash)
  const html = page.toString()
  assert.doesNotMatch(html, /<script|\{\{/iu)
  assert.match(html, /2026年12月15日/u)
  assert.ok(html.includes('href="./release-notes.html">版本说明</a>'))
  assert.ok(html.includes('/releases/tag/uwork-v' + version + '">GitHub 备用下载'))
  assert.match(html, /<strong>安装须知<\/strong>\s*<p>本版本不支持老版本（zcode内核）对话记录迁移。如需迁移请在新版本中让AI帮你完成。<\/p><\/div>/u)
  for (const asset of packages) {
    const url = 'https://' + distribution.host + '/' + distribution.releases + version + '/' + asset.filename
    assert.ok(html.includes('href="' + url + '"') && html.includes('href="' + url + '.sha256"'))
    assert.ok(html.includes(asset.sha256))
  }
})

test('both pages follow the signed version and only the release notes show the update list', async () => {
  const { options, objects, version, notesKey } = fixture()
  const { notes, notesHash, page } = await publishPage(options)
  assert.deepEqual(objects.get(notesKey), notes)
  assert.equal(createHash('sha256').update(notes).digest('hex'), notesHash)
  const html = notes.toString()
  assert.ok(html.includes('预览版 · ' + version) && html.includes('/releases/tag/uwork-v' + version))
  assert.match(html, /2026年12月15日/u)
  assert.ok(html.includes('href="./">← 返回下载页'))
  assert.match(html, /<ul><li>.*新增企业登录.*<code>DSH_HOME<\/code>.*<\/li><\/ul>/u)
  assert.doesNotMatch(html, /安装与校验|构建信息|<script|\{\{/iu)
  assert.doesNotMatch(page.toString(), /新增企业登录/u)

  const next = fixture('0.3.0-rc.2.20261216.1')
  next.record.body = '改进了模型选择。'
  next.record.published_at = '2026-12-16T01:00:00Z'
  next.options.client = options.client
  await publishPage(next.options)
  for (const key of [next.pageKey, notesKey]) {
    const updated = objects.get(key).toString()
    assert.ok(updated.includes(next.version) && !updated.includes(version))
    assert.match(updated, /2026年12月16日/u)
    assert.doesNotMatch(updated, /新增企业登录/u)
  }
  assert.match(objects.get(notesKey).toString(), /改进了模型选择/u)
})

test('both static pages embed the desktop icon in the header and hero and share the same styles', async () => {
  const { page, notes } = await publishPage(fixture().options)
  const svg = await readFile(new URL('../../../apps/desktop/resources/uwork/icon.svg', import.meta.url))
  const icon = '<img src="data:image/svg+xml;base64,' + svg.toString('base64') + '"'
  const styles = await readFile(new URL('./site.css', import.meta.url), 'utf8')
  for (const html of [page.toString(), notes.toString()]) {
    assert.ok(html.slice(html.indexOf('<header>'), html.indexOf('</header>')).includes(icon))
    assert.ok(html.slice(html.indexOf('<section class="hero">'), html.indexOf('</section>')).includes(icon))
    assert.ok(html.includes('<style>\n' + styles + '\n</style>'))
  }
})

test('release prose cannot embed HTML, images or unsafe links in the site', async () => {
  const { options, record } = fixture()
  record.body = '### 本次更新\n\n<script>alert(1)</script>\n\n**A & B** `<img>` [查看](javascript:alert(1)) ![图](https://example.org/pixel) [PR](https://github.com/owner/repo/pull/1)'
  const { notes } = await publishPage(options)
  const html = notes.toString()
  assert.doesNotMatch(html, /<script|javascript:|example\.org|本次更新/iu)
  assert.ok(html.includes('<strong>A &amp; B</strong> <code>&lt;img&gt;</code> 查看'))
  assert.ok(html.includes('<a href="https://github.com/owner/repo/pull/1">PR</a>'))
  record.body = null
  assert.match((await publishPage(options)).notes.toString(), /此版本尚未提供更新说明/u)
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
    assert.equal(state.objects.has(state.notesKey), false)
  }
})

test('a changed OSS copy of either page stops deployment', async () => {
  for (const filename of ['index.html', 'release-notes.html']) {
    const { options, objects } = fixture()
    options.client.get = async key => ({ content: key.endsWith(filename) ? Buffer.from('different') : objects.get(key) })
    await assert.rejects(publishPage(options), /read-back mismatch/u)
  }
})
