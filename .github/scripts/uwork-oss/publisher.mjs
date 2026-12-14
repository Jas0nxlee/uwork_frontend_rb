/** Signed pointers and immutable read-back, adapted from UWork Enterprise mirror.cjs. */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { gt } from 'semver'
import {
  distribution, downloadPublic, verifyRelease,
} from '../../../packages/util/uwork-distribution/src/index.ts'

const repository = 'Jas0nxlee/uwork_frontend_rb'
const base = 'https://' + distribution.host + '/'

/** Only the Next master publisher may use temporary RAM credentials for this fixed bucket. */
export function createPublisher(env) {
  const bucket = 'uwork-enterprise-updates-bj'
  const endpoint = 'https://oss-cn-beijing.aliyuncs.com'
  if (env.GITHUB_REPOSITORY !== repository || env.GITHUB_REF !== 'refs/heads/master'
    || distribution.host !== bucket + '.' + new URL(endpoint).hostname
    || !env.ALIYUN_SECURITY_TOKEN || !env.ALIYUN_ACCESS_KEY_ID || !env.ALIYUN_ACCESS_KEY_SECRET) {
    throw Error('Invalid OSS publisher identity')
  }
  const OSS = createRequire(import.meta.url)('ali-oss')
  return new OSS({
    accessKeyId: env.ALIYUN_ACCESS_KEY_ID, accessKeySecret: env.ALIYUN_ACCESS_KEY_SECRET,
    stsToken: env.ALIYUN_SECURITY_TOKEN, endpoint, region: 'oss-cn-beijing', bucket,
    authorizationV4: true, secure: true, timeout: 900000,
  })
}

/** Builds never receive the signing key. Each publication must match its pinned verification key. */
export function signDocument(release, privateKey, publicKey) {
  const key = createPrivateKey({ key: Buffer.from(privateKey, 'base64'), type: 'pkcs8', format: 'der' })
  if (key.asymmetricKeyType !== 'ed25519' || createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64') !== publicKey) {
    throw Error('Publisher key mismatch')
  }
  const signature = sign(null, Buffer.from(JSON.stringify(release)), key).toString('base64')
  return Buffer.from(JSON.stringify({ release, signature }) + '\n')
}

async function digest(source) {
  const hash = createHash('sha256')
  if (Buffer.isBuffer(source)) return { size: source.length, sha256: hash.update(source).digest('hex') }
  const stat = await lstat(source)
  if (!stat.isFile() || !stat.size || stat.size > 2 ** 31 - 1) throw Error('Unexpected release file')
  for await (const chunk of createReadStream(source)) hash.update(chunk)
  return { size: stat.size, sha256: hash.digest('hex') }
}

async function readBack(key, expected, fetcher) {
  const result = await downloadPublic(fetcher, base + key, expected.size, AbortSignal.timeout(900_000), async () => {})
  if (result.size !== expected.size || result.sha256 !== expected.sha256) throw Error('Anonymous read-back failed for ' + key)
}

async function current(client, key, limit) {
  try {
    const result = await client.get(key, { headers: { Range: 'bytes=0-' + limit } })
    if (result.content.length > limit) throw Error('Oversized existing manifest')
    return result.content
  } catch (error) {
    if (error.status === 404 && error.code === 'NoSuchKey') return null
    throw error
  }
}

/** Immutable objects can be retried. Replace the pointer only after every object verifies anonymously. */
export async function publish({ client, prefix, objects, bytes, limit, checkPrevious, fetcher = fetch }) {
  if (![distribution.releases, distribution.experts].includes(prefix) || !objects.length || bytes.length > limit) {
    throw Error('Unsupported release destination or manifest')
  }
  const latest = prefix + 'latest.json'
  const before = await current(client, latest, limit)
  if (before && !bytes.equals(before)) checkPrevious(before)
  for (const { path, source, expected } of objects) {
    if (!/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+$/u.test(path) || path.split('/').some(part => part === '.' || part === '..')) {
      throw Error('Invalid OSS key')
    }
    const key = prefix + path
    const contentType = path.endsWith('.json') ? 'application/json' : 'application/octet-stream'
    try {
      await client.put(key, source, {
        mime: path.endsWith('.sha256') ? 'text/plain' : contentType,
        headers: {
          'x-oss-forbid-overwrite': 'true', 'Cache-Control': 'public, max-age=31536000, immutable',
          'Content-Disposition': 'attachment; filename="' + path.split('/').at(-1) + '"',
        },
      })
    } catch (error) {
      if (error.status !== 409 || error.code !== 'FileAlreadyExists') throw error
    }
    await readBack(key, expected, fetcher)
  }
  const existing = await current(client, latest, limit)
  if (!bytes.equals(existing ?? Buffer.alloc(0))) {
    if (before ? !before.equals(existing ?? Buffer.alloc(0)) : existing !== null) throw Error('Manifest changed during upload')
    await client.put(latest, bytes, {
      mime: 'application/json', headers: { 'Cache-Control': 'no-store, must-revalidate',
        ...(existing ? {} : { 'x-oss-forbid-overwrite': 'true' }) },
    })
  }
  await readBack(latest, await digest(bytes), fetcher)
}

/** Collect exactly three preview installers from a single source revision, independent of directory contents. */
export async function mirrorRelease({ client, directory, version, commit, privateKey, publicKey, fetcher }) {
  if (!/^[a-zA-Z0-9.-]+$/u.test(version)) throw Error('Invalid release version')
  const packages = []
  const objects = []
  for (const { platform, arch, suffix } of distribution.targets) {
    const filename = 'uwork-next-' + version + '-' + suffix
    const target = suffix.split('-unsigned.')[0]
    const source = join(directory, filename)
    const info = await digest(source)
    const record = JSON.parse(await readFile(join(directory, target + '.json'), 'utf8'))
    if (record.name !== filename || record.version !== version || record.signed !== false || record.commit !== commit
      || record.target !== target || record.size !== info.size || record.sha256 !== info.sha256) throw Error('Unexpected installer metadata')
    packages.push({ platform, arch, filename, ...info })
    const path = version + '/' + filename
    const checksum = Buffer.from(info.sha256 + '  ' + filename + '\n')
    objects.push({ path, source, expected: info }, { path: path + '.sha256', source: checksum, expected: await digest(checksum) })
  }
  const bytes = signDocument({ product: distribution.product, channel: 'preview', version, commit, packages }, privateKey, publicKey)
  verifyRelease(bytes, publicKey)
  await publish({
    client, prefix: distribution.releases, objects, bytes, limit: distribution.manifestLimit, fetcher,
    checkPrevious(previous) {
      if (!gt(version, verifyRelease(previous, publicKey).version)) throw Error('Refusing to replace the same or newer release')
    },
  })
}

if (import.meta.main) {
  const env = process.env
  try {
    await mirrorRelease({
      client: createPublisher(env), directory: '.artifacts/uwork-preview',
      version: env.BUILD_VERSION, commit: env.GITHUB_SHA,
      privateKey: env.UWORK_NEXT_UPDATE_PRIVATE_KEY, publicKey: env.UWORK_NEXT_UPDATE_PUBLIC_KEY,
    })
    console.log('All three Next downloads, their checksums and the signed release were verified.')
  } catch (error) {
    console.error('Next release publication failed', typeof error?.code === 'string' && /^[A-Za-z]{1,64}$/u.test(error.code) ? error.code : 'Invalid release or upload')
    process.exitCode = 1
  }
}
