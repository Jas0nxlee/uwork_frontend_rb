/** Publish a static copy of the signed Next download list, with no browser-side manifest requests. */
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { distribution, downloadPublic, selectInstaller, verifyRelease } from '../../../packages/util/uwork-distribution/src/index.ts'
import { createPublisher } from './publisher.mjs'

const base = 'https://' + distribution.host + '/' + distribution.releases
const repository = 'Jas0nxlee/uwork_frontend_rb'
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

/** Build from the pinned signature and exact release tag, then read back the private OSS copy before deployment. */
export async function publishPage({ client, publicKey, fetcher = fetch }) {
  const raw = await download(fetcher, base + 'latest.json', distribution.manifestLimit)
  const release = verifyRelease(raw, publicKey)
  const tag = 'uwork-v' + release.version
  const api = 'https://api.github.com/repos/' + repository + '/releases/tags/' + tag
  const record = JSON.parse((await download(fetcher, api, 512 * 1024)).toString())
  if (record.tag_name !== tag || record.target_commitish !== release.commit || record.draft !== false
    || !record.published_at || !Array.isArray(record.assets)) throw Error('Release tag or commit mismatch')
  const values = {
    version: release.version,
    date: new Date(record.published_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'long' }),
    release: 'https://github.com/' + repository + '/releases/tag/' + tag,
    icon: (await readFile(new URL('../../../apps/desktop/resources/uwork/icon.svg', import.meta.url))).toString('base64'),
  }
  await Promise.all(distribution.targets.map(async ({ platform, arch }) => {
    const installer = selectInstaller(release, platform, arch)
    await validateAsset(fetcher, record.assets, installer)
    values[platform + 'Url'] = installer.url
    values[platform + 'Hash'] = installer.sha256
    values[platform + 'Size'] = (installer.size / 1048576).toFixed(1) + ' MiB'
  }))
  const template = await readFile(new URL('./download.html', import.meta.url), 'utf8')
  const page = Buffer.from(template.replace(/\{\{(\w+)\}\}/gu, (_, key) => {
    if (!Object.hasOwn(values, key)) throw Error('Unknown download field')
    return values[key]
  }))
  const key = distribution.releases + 'index.html'
  const latest = await download(fetcher, base + 'latest.json', distribution.manifestLimit)
  if (!latest.equals(raw)) throw Error('Release changed while building the page')
  await client.put(key, page, { mime: 'text/html; charset=utf-8', headers: { 'Cache-Control': 'no-cache' } })
  const { content } = await client.get(key, { headers: { Range: 'bytes=0-' + page.length } })
  if (!page.equals(content)) throw Error('OSS page read-back mismatch')
  return { page: content, manifestHash: hash(raw), pageHash: hash(content) }
}

if (import.meta.main) {
  try {
    const { page, manifestHash, pageHash } = await publishPage({
      client: createPublisher(process.env), publicKey: process.env.UWORK_NEXT_UPDATE_PUBLIC_KEY,
    })
    const directory = join(process.env.RUNNER_TEMP, 'next-download')
    await mkdir(directory)
    await writeFile(join(directory, 'index.html'), page, { flag: 'wx' })
    await appendFile(process.env.GITHUB_OUTPUT, 'manifest=' + manifestHash + '\npage=' + pageHash + '\n')
    console.log('Verified the signed Next release, three downloads and OSS page copy', pageHash)
  } catch (error) {
    console.error('Next download page failed', error?.code ?? error?.name, error?.status ?? '')
    process.exitCode = 1
  }
}
