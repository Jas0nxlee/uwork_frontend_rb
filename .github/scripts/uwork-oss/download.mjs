/** Publish static downloads and release notes for the same signed Next version. */
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { distribution, downloadPublic, selectInstaller, verifyRelease } from '../../../packages/util/uwork-distribution/src/index.ts'
import { parseMarkdown } from '../../../scripts/markdown.ts'
import { createPublisher } from './publisher.mjs'

const base = 'https://' + distribution.host + '/' + distribution.releases
const repository = 'Jas0nxlee/uwork_frontend_rb'
const github = 'https://api.github.com/repos/' + repository
const hash = data => createHash('sha256').update(data).digest('hex')

async function download(fetcher, url, limit) {
  return (await downloadPublic(fetcher, url, limit, AbortSignal.timeout(30_000))).bytes
}

async function validateAsset(fetcher, assets, installer) {
  const { url, filename, size, sha256 } = installer
  const matches = assets.filter(asset => asset.name === filename)
  if (matches.length !== 1 || matches[0].state !== 'uploaded' || matches[0].size !== size
    || matches[0].digest !== 'sha256:' + sha256) throw Error('Installer differs from GitHub Release')
  const response = await fetcher(url, {
    method: 'HEAD', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30_000),
  })
  if (response.status !== 200 || Number(response.headers.get('content-length')) !== size) throw Error('Installer size mismatch')
  const checksum = await download(fetcher, url + '.sha256', 512)
  if (checksum.toString() !== sha256 + '  ' + filename + '\n') throw Error('Installer checksum differs from signed release')
}

async function tagCommit(fetcher, tag) {
  const git = github + '/git/'
  const read = async path => JSON.parse((await download(fetcher, git + path, 128 * 1024)).toString()).object
  let ref = await read('ref/tags/' + tag)
  if (ref.type === 'tag' && /^[0-9a-f]{40}$/u.test(ref.sha)) ref = await read('tags/' + ref.sha)
  if (ref.type !== 'commit') throw Error('Unresolved release tag')
  return ref.sha
}

function escapeHtml(text) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** Only fixed tags and GitHub links are allowed in release prose. Raw HTML and embeds are omitted. */
function renderNode(node) {
  const content = node.children?.map(renderNode).join('') ?? ''
  switch (node.type) {
    case 'text': return escapeHtml(node.value)
    case 'inlineCode': return '<code>' + escapeHtml(node.value) + '</code>'
    case 'code': return '<pre><code>' + escapeHtml(node.value) + '</code></pre>'
    case 'break': return '<br>'
    case 'heading': return '<h2>' + content + '</h2>'
    case 'paragraph': return '<p>' + content + '</p>'
    case 'list': return node.ordered ? '<ol>' + content + '</ol>' : '<ul>' + content + '</ul>'
    case 'listItem': return '<li>' + content + '</li>'
    case 'strong': return '<strong>' + content + '</strong>'
    case 'emphasis': return '<em>' + content + '</em>'
    case 'delete': return '<del>' + content + '</del>'
    case 'link':
      if (node.url.startsWith('https://github.com/')) return '<a href="' + escapeHtml(node.url) + '">' + content + '</a>'
      return content
    default: return content
  }
}

function releaseNotes(body) {
  const blocks = parseMarkdown(body ?? '').children
  const notes = []
  for (const block of blocks) {
    if (block.type === 'heading') {
      const title = block.children.map(renderNode).join('').trim()
      if (title === '安装与校验') break
      if (title === '本版更新' || title === '本次更新') continue
    }
    notes.push(renderNode(block))
  }
  return notes.join('\n').trim() || '<p>此版本尚未提供更新说明。</p>'
}

async function renderPage(filename, values) {
  const template = await readFile(new URL(filename, import.meta.url), 'utf8')
  return Buffer.from(template.replace(/\{\{(\w+)\}\}/gu, (_, key) => {
    if (!Object.hasOwn(values, key)) throw Error('Unknown download field')
    return values[key]
  }))
}

async function storePage(client, filename, page) {
  const key = distribution.releases + filename
  await client.put(key, page, { mime: 'text/html; charset=utf-8', headers: { 'Cache-Control': 'no-cache' } })
  const { content } = await client.get(key, { headers: { Range: 'bytes=0-' + page.length } })
  if (!page.equals(content)) throw Error('OSS page read-back mismatch for ' + filename)
}

/**
 * Verify the release tag, installers and both OSS copies before deploying either page.
 * @param options - OSS client, pinned public key and optional download transport.
 * @returns Static HTML and SHA-256 digests for GitHub Pages verification.
 */
export async function publishPage({ client, publicKey, fetcher = fetch }) {
  const raw = await download(fetcher, base + 'latest.json', distribution.manifestLimit)
  const release = verifyRelease(raw, publicKey)
  const tag = 'uwork-v' + release.version
  const api = github + '/releases/tags/' + tag
  const record = JSON.parse((await download(fetcher, api, 512 * 1024)).toString())
  if (record.tag_name !== tag || ![release.commit, 'master'].includes(record.target_commitish) || record.draft !== false
    || !record.published_at || !Array.isArray(record.assets) || await tagCommit(fetcher, tag) !== release.commit) {
    throw Error('Release tag or commit mismatch')
  }
  const values = {
    version: release.version,
    date: new Date(record.published_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'long' }),
    release: 'https://github.com/' + repository + '/releases/tag/' + tag,
    icon: (await readFile(new URL('../../../apps/desktop/resources/uwork/icon.svg', import.meta.url))).toString('base64'),
    styles: await readFile(new URL('./site.css', import.meta.url), 'utf8'),
  }
  await Promise.all(distribution.targets.map(async ({ platform, arch }) => {
    const installer = selectInstaller(release, platform, arch)
    await validateAsset(fetcher, record.assets, installer)
    values[platform + 'Url'] = installer.url
    values[platform + 'Hash'] = installer.sha256
    values[platform + 'Size'] = (installer.size / 1048576).toFixed(1) + ' MiB'
  }))
  const page = await renderPage('download.html', values)
  const notes = await renderPage('release-notes.html', { ...values, notes: releaseNotes(record.body) })
  const latest = await download(fetcher, base + 'latest.json', distribution.manifestLimit)
  if (!latest.equals(raw)) throw Error('Release changed while building the page')
  await storePage(client, 'release-notes.html', notes)
  await storePage(client, 'index.html', page)
  return { page, notes, manifestHash: hash(raw), pageHash: hash(page), notesHash: hash(notes) }
}

if (import.meta.main) {
  try {
    const { page, notes, manifestHash, pageHash, notesHash } = await publishPage({
      client: createPublisher(process.env), publicKey: process.env.UWORK_NEXT_UPDATE_PUBLIC_KEY,
    })
    const directory = join(process.env.RUNNER_TEMP, 'next-download')
    await mkdir(directory)
    await writeFile(join(directory, 'index.html'), page, { flag: 'wx' })
    await writeFile(join(directory, 'release-notes.html'), notes, { flag: 'wx' })
    await appendFile(process.env.GITHUB_OUTPUT, 'manifest=' + manifestHash + '\npage=' + pageHash + '\nnotes=' + notesHash + '\n')
    console.log('Verified the signed Next release, three downloads and both OSS page copies', pageHash, notesHash)
  } catch (error) {
    console.error('Next download page failed', error?.code ?? error?.name, error?.status ?? '')
    process.exitCode = 1
  }
}
