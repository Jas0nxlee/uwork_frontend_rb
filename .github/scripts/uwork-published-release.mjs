/** Check the downloaded GitHub preview before signing. The workflow resolves the tag and verifies master ancestry. */
import { constants } from 'node:fs'
import { appendFile, lstat, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { validateDownloads } from './wecom/release.mjs'

function previewVersion(tag) {
  const match = /^uwork-v((\d+\.\d+\.\d+-[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*)\.(\d{4})(\d{2})(\d{2})\.[1-9]\d*)$/u.exec(tag)
  if (!match || match[2].split(/[.-]/u).some(part => /^0\d+$/u.test(part))) throw Error('Invalid UWork preview tag')
  const date = `${match[3]}-${match[4]}-${match[5]}`
  if (new Date(date).toJSON() !== date + 'T00:00:00.000Z') throw Error('Invalid UWork preview date')
  return match[1]
}

async function verifyRelease({ RELEASE_TAG: tag, RELEASE_COMMIT: commit, RELEASE_JSON: json, ASSET_DIR: directory }) {
  const version = previewVersion(tag)
  if (!/^[a-f0-9]{40}$/u.test(commit)) throw Error('Expected the full resolved tag commit')
  if (!(await lstat(json)).isFile() || !(await lstat(resolve(directory))).isDirectory()) {
    throw Error('Expected a regular release record and an isolated asset directory')
  }
  const release = JSON.parse(await readFile(json, 'utf8'))
  const published = new Date(release.published_at).toJSON()
  if (release.tag_name !== tag || ![commit, 'master'].includes(release.target_commitish)
    || release.draft !== false || !published || ![published, published.replace('.000Z', 'Z')].includes(release.published_at)
    || !Array.isArray(release.assets)) throw Error('Expected a published GitHub release for the resolved tag')

  const installers = new Map([
    ['mac-arm64', `uwork-next-${version}-mac-arm64-unsigned.dmg`],
    ['win-x64', `uwork-next-${version}-win-x64-unsigned.exe`],
    ['linux-x64', `uwork-next-${version}-linux-x64-unsigned.AppImage`],
  ])
  const expected = new Map([['SHA256SUMS', 16_384]])
  for (const [target, name] of installers) {
    expected.set(name, 2 ** 31 - 1)
    expected.set(target + '.json', 16_384)
    expected.set(name + '.sha256', 512)
  }
  const assets = new Map(release.assets.map(asset => [asset.name, asset]))
  if (assets.size !== expected.size || assets.size !== release.assets.length) throw Error('Unexpected GitHub asset set')
  for (const [name, limit] of expected) {
    const asset = assets.get(name)
    if (asset?.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > limit
      || !/^sha256:[a-f0-9]{64}$/u.test(asset.digest)) throw Error(`Missing or invalid GitHub asset ${name}`)
  }
  const files = await readdir(directory, { withFileTypes: true })
  if (files.length !== expected.size || files.some(file => !expected.has(file.name) || !file.isFile())) {
    throw Error('Expected exactly the published regular files in the asset directory')
  }
  await validateDownloads(directory, release.assets)

  const sums = []
  for (const [target, name] of installers) {
    const { size, digest } = assets.get(name)
    const sha256 = digest.slice('sha256:'.length)
    const record = JSON.parse(await readFile(join(directory, target + '.json'), 'utf8'))
    if (!isDeepStrictEqual(record, { version, commit, target, signed: false, name, size, sha256 })) {
      throw Error(`Installer metadata mismatch for ${target}`)
    }
    const line = `${sha256}  ${name}\n`
    if (await readFile(join(directory, name + '.sha256'), 'utf8') !== line) throw Error(`Checksum mismatch for ${target}`)
    sums.push(line)
  }
  if (await readFile(join(directory, 'SHA256SUMS'), 'utf8') !== sums.join('')) throw Error('SHA256SUMS mismatch')
  return version
}

if (import.meta.main) {
  const version = await verifyRelease(process.env)
  await appendFile(process.env.GITHUB_OUTPUT, `version=${version}\n`, {
    flag: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
  })
}
