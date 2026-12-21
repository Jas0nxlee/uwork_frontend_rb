/**
 * Generate a disposable signed catalog for offline compatibility tests.
 *
 * Produces twice-checked bytes with the exact Next schemas and `publicPack`:
 *  - pack.json       canonical pack bytes (with trailing newline)
 *  - latest.json     signed catalog envelope (revision 1, one entry, trailing newline)
 *  - content.json    raw asset content { format:'next-v1', expert, skills, notices } with untrimmed
 *                    strings, to check the backend applies the same trimming as Next
 *  - public-key.txt / private-key.txt  disposable test key (NEVER a production key)
 *
 * Usage: pnpm exec tsx scripts/gen-enterprise-expert-fixture.ts <outputDir>
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { distribution } from '@deepseek-ai/dsh-uwork-distribution'
import { publicPack, readReceipt, verifyCatalog } from '@deepseek-ai/dsh-uwork-experts/src/catalog.ts'

if (!process.argv[2]) throw new Error('Specify a directory for the disposable catalog and key pair')
const out = resolve(process.argv[2])
const rawPack = {
  expert: {
    id: 'fixture-expert',
    revision: 1,
    category: 'fixture',
    name: '  Fixture Expert  ',
    nameEn: '  Fixture Expert EN  ',
    description: '  A fixture expert for enterprise catalog byte checks.  ',
    descriptionEn: '  A fixture expert for enterprise catalog byte checks (EN).  ',
    tags: [{ zh: '  测试  ', en: '  test  ' }],
    starterPrompts: [{ zh: '  你好  ', en: '  Hello  ' }],
    skillIds: ['fixture-skill'],
    identity: '  你是夹具专家。  ',
    identityEn: '  You are a fixture expert.  ',
    systemPrompt: '  仅用于字节级夹具验证。  ',
    systemPromptEn: '  Only for canonical byte fixture verification.  ',
  },
  skills: [{
    id: 'fixture-skill', revision: 1,
    description: '  夹具技能  ',
    content: '  Fixture skill content.  ',
  }],
  notices: ['  Fixture notice (whitespace is intentional).  '],
}

const { bytes, entry } = publicPack(rawPack)
const keys = generateKeyPairSync('ed25519')
const privateKey = keys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
const publicKey = keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const release = { product: distribution.product, channel: 'experts', revision: 1, entries: [entry] }
const latest = Buffer.from(JSON.stringify({
  release,
  signature: sign(null, Buffer.from(JSON.stringify(release)), keys.privateKey).toString('base64'),
}) + '\n')

// Self-check with the same functions the desktop uses on every receipt.
verifyCatalog(latest, publicKey)
const restored = readReceipt(entry.card.id, {
  manifest: latest.toString('base64'), body: bytes.toString('base64'),
}, publicKey)
if (JSON.stringify(publicPack(restored).entry) !== JSON.stringify(entry)) throw new Error('fixture self-check failed')

mkdirSync(out, { recursive: true })
writeFileSync(resolve(out, 'private-key.txt'), privateKey + '\n', { mode: 0o600, flag: 'wx' })
const content = { format: 'next-v1', expert: rawPack.expert, skills: rawPack.skills, notices: rawPack.notices }
writeFileSync(resolve(out, 'content.json'), JSON.stringify(content, null, 2) + '\n')
writeFileSync(resolve(out, 'pack.json'), bytes)
writeFileSync(resolve(out, 'latest.json'), latest)
writeFileSync(resolve(out, 'public-key.txt'), publicKey + '\n')
writeFileSync(resolve(out, 'meta.json'), JSON.stringify({
  expertId: entry.card.id, revision: entry.card.revision, sha256: entry.sha256, size: entry.size,
  catalogRevision: release.revision, packSha256: createHash('sha256').update(bytes).digest('hex'),
}, null, 2) + '\n')
console.log(`fixture written: ${out} (pack ${entry.size} bytes, sha256 ${entry.sha256.slice(0, 12)}…)`)
