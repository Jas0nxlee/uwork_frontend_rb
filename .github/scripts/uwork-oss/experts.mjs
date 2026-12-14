/** Assemble approved role packs from exact content hashes. No directories are traversed or archived. */
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { distribution } from '../../../packages/util/uwork-distribution/src/index.ts'
import { bundledExperts, publicPack, verifyCatalog } from '../../../packages/boot/uwork-experts/src/catalog.ts'
import { createPublisher, publish, signDocument } from './publisher.mjs'

const approved = z.strictObject({
  revision: z.int().positive(),
  items: z.array(z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/u), revision: z.int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/u), source: z.enum(['bundled', 'public']),
  })).min(1).max(100),
})

/** Read only the exact reviewed file, preventing paths and links from selecting working files. */
async function readPack(root, id) {
  const path = join(root, 'public', id + '.json')
  const stat = await lstat(path)
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || !(await lstat(join(root, 'public'))).isDirectory()) {
    throw Error('Expected a regular public expert pack')
  }
  return JSON.parse(await readFile(path, 'utf8'))
}

export async function collectExperts(root = import.meta.dirname) {
  const allowlist = approved.parse(JSON.parse(await readFile(join(root, 'public-experts.json'), 'utf8')))
  const roles = bundledExperts()
  const entries = []
  const objects = []
  for (const row of allowlist.items) {
    const pack = row.source === 'bundled' ? roles.get(row.id) : await readPack(root, row.id)
    if (!pack) throw Error('Missing approved expert')
    const { bytes, entry } = publicPack(pack)
    if (entries.some(value => value.card.id === row.id) || entry.sha256 !== row.sha256
      || row.id !== entry.card.id || row.revision !== entry.card.revision) throw Error('The reviewed expert pack changed')
    if (/(?:BEGIN [A-Z ]*PRIVATE KEY|(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*\S{6,}|Bearer\s+[A-Za-z0-9._-]{12,}|\/Users\/|\/home\/|\\Users\\|\.ucas\.com\.cn)/iu.test(bytes.toString())) {
      throw Error('Private data in the public expert bundle')
    }
    entries.push(entry)
    objects.push({ path: row.id + '/' + String(row.revision) + '/pack.json', source: bytes, expected: entry })
  }
  return { catalog: { channel: 'experts', product: distribution.product, revision: allowlist.revision, entries }, objects }
}

export async function mirrorExperts({ client, root, privateKey, publicKey, fetcher }) {
  const { catalog, objects } = await collectExperts(root)
  const bytes = signDocument(catalog, privateKey, publicKey)
  verifyCatalog(bytes, publicKey)
  await publish({
    client, prefix: distribution.experts, objects, bytes, limit: 1024 * 1024, fetcher,
    checkPrevious(previous) {
      const old = verifyCatalog(previous, publicKey)
      if (old.revision >= catalog.revision) throw Error('Catalog revision must increase')
      for (const item of catalog.entries) {
        const prior = old.entries.find(entry => entry.card.id === item.card.id)
        if (prior && prior.sha256 !== item.sha256 && prior.card.revision >= item.card.revision) {
          throw Error('Changed expert packs require a higher revision')
        }
      }
    },
  })
}

if (import.meta.main) {
  const env = process.env
  if (process.argv[2] === 'check') {
    const { objects } = await collectExperts()
    console.log('Verified reviewed public expert packs:', objects.length)
  } else if (process.argv[2] === 'publish') {
    try {
      await mirrorExperts({
        client: createPublisher(env), privateKey: env.UWORK_NEXT_EXPERT_PRIVATE_KEY, publicKey: env.UWORK_NEXT_EXPERT_PUBLIC_KEY,
      })
      console.log('Verified public packs and signed expert catalog.')
    } catch (error) {
      console.error('Expert publication failed', typeof error.code === 'string' && /^[A-Za-z]{1,64}$/u.test(error.code) ? error.code : 'Invalid pack or upload')
      process.exitCode = 1
    }
  } else throw Error('Expected check or publish')
}
