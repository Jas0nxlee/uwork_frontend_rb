/** Disposable publisher credentials and in-memory public storage for local tests only. */
import { generateKeyPairSync } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { distribution } from '../../../packages/util/uwork-distribution/src/index.ts'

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
