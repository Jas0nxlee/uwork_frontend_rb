/** Anonymous OSS mirror simulation, including interrupted transfers and immutable retries. */
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { distribution, verifyRelease } from '../../../packages/util/uwork-distribution/src/index.ts'
import { createPublisher, mirrorRelease, signDocument } from './publisher.mjs'

export function keys() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  }
}

export function fakeBucket() {
  const objects = new Map()
  const client = {
    async get(key) {
      if (!objects.has(key)) throw Object.assign(Error('Missing'), { status: 404, code: 'NoSuchKey' })
      return { content: objects.get(key) }
    },
    async put(key, data, { headers }) {
      if (client.block && key.includes(client.block)) throw Error('Interrupted')
      if (objects.has(key) && headers['x-oss-forbid-overwrite'] === 'true') {
        throw Object.assign(Error('Exists'), { status: 409, code: 'FileAlreadyExists' })
      }
      objects.set(key, Buffer.isBuffer(data) ? data : await readFile(data))
    },
  }
  const fetcher = async (url, init) => {
    assert.equal(new URL(url).host, distribution.host)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    const data = objects.get(new URL(url).pathname.slice(1))
    return new Response(data ?? '', { status: data ? 200 : 404 })
  }
  return { client, objects, fetcher }
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'uwork-next-oss-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const state = { directory, commit: '1'.repeat(40), ...fakeBucket(), ...keys() }
  return {
    ...state,
    async upload(sequence, override = {}) {
      const version = '0.3.0-rc.2.20261215.' + sequence
      for (const { suffix } of distribution.targets) {
        const target = suffix.split('-unsigned.')[0]
        const name = 'uwork-next-' + version + '-' + suffix
        const bytes = Buffer.from('Installer ' + name)
        const sha256 = createHash('sha256').update(bytes).digest('hex')
        await writeFile(join(directory, name), bytes)
        await writeFile(join(directory, target + '.json'), JSON.stringify({
          name, version, target, signed: false, commit: state.commit, size: bytes.length, sha256,
        }))
      }
      return mirrorRelease({ ...state, version, ...override })
    },
  }
}

const latest = distribution.releases + 'latest.json'
test('interrupted Linux upload preserves the old pointer, retries read back all six files and never touch Enterprise', async t => {
  const { client, objects, upload, publicKey } = await fixture(t)
  const other = 'uwork-enterprise/releases/latest.json'
  objects.set(other, Buffer.from('Enterprise'))
  await upload(1)
  const before = objects.get(latest)
  client.block = 'linux-x64'
  await assert.rejects(upload(2), /Interrupted/)
  assert.equal(objects.get(latest), before)
  delete client.block
  await upload(2)
  const next = objects.get(latest)
  assert.equal(verifyRelease(next, publicKey).version, '0.3.0-rc.2.20261215.2')
  assert.equal(objects.size, 14)
  assert.equal(objects.get(other).toString(), 'Enterprise')
  await upload(2)
  assert.equal(objects.get(latest), next)
  await assert.rejects(upload(1), /same or newer/)
  await assert.rejects(upload(3, { commit: '2'.repeat(40) }), /metadata/)
  await assert.rejects(upload(3, { privateKey: keys().privateKey }), /mismatch/)
  assert.equal(objects.get(latest), next)
})

test('corrupt public download and concurrent pointer changes block publication', async t => {
  const { upload, objects, fetcher } = await fixture(t)
  await upload(1)
  const before = objects.get(latest)
  await assert.rejects(upload(2, { fetcher: async () => new Response('bad') }), /read-back/)
  assert.equal(objects.get(latest), before)
  await assert.rejects(upload(2, { fetcher: (...args) => {
    objects.set(latest, Buffer.from('competing publisher'))
    return fetcher(...args)
  } }), /changed during upload/)
  await assert.rejects(upload(2), /signed document/)
})

test('rejects other repositories, invalid keys and missing temporary credentials', () => {
  assert.throws(() => createPublisher({ GITHUB_REPOSITORY: 'Jas0nxlee/UWork_Enterprise' }), /identity/)
  assert.throws(() => createPublisher({ GITHUB_REPOSITORY: 'Jas0nxlee/uwork_frontend_rb', GITHUB_REF: 'refs/heads/master' }), /identity/)
  assert.throws(() => signDocument({}, keys().privateKey, keys().publicKey), /mismatch/)
})
