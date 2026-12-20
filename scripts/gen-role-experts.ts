/**
 * Build the four role expert packs (next-v1) from their reviewed source texts.
 *
 * Inputs:  packages/boot/uwork-experts/roles/sources/<id>/expert.json + *.md
 *          packages/boot/uwork-experts/roles/notices/<notice name>
 * Outputs: packages/boot/uwork-experts/roles/packs/<id>/content.json
 *          packages/boot/uwork-experts/roles/packs/<id>/pack.json
 *          packages/boot/uwork-experts/roles/packs/manifest.json
 *
 * Usage: pnpm exec tsx scripts/gen-role-experts.ts [--check]
 * The packs are authored locally; this script never signs or publishes them.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { publicPack, type ExpertPack } from '@deepseek-ai/dsh-uwork-experts/src/catalog.ts'

const root = resolve(import.meta.dirname, '..')
const sourcesDir = resolve(root, 'packages/boot/uwork-experts/roles/sources')
const noticesDir = resolve(root, 'packages/boot/uwork-experts/roles/notices')

/** The role ids this generator owns, in manifest order. */
export const ROLE_IDS = [
  'hardware-design-engineer',
  'embedded-software-engineer',
  'quality-compliance-engineer',
  'document-knowledge-engineer',
] as const

const idPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u
const label = z.strictObject({ zh: z.string().min(1), en: z.string().min(1) })
const expertMeta = z.strictObject({
  id: z.enum(ROLE_IDS),
  revision: z.number().int().positive(),
  category: z.string().regex(idPattern),
  name: z.string().min(1),
  nameEn: z.string().min(1),
  description: z.string().min(1),
  descriptionEn: z.string().min(1),
  tags: z.array(label).min(1).max(12),
  starterPrompts: z.array(label).min(1).max(12),
  skillIds: z.array(z.string().regex(idPattern)).min(1).max(16),
  notices: z.array(z.string().regex(/^[A-Za-z0-9._-]+$/u)).min(1).max(24),
})

/** Read one reviewed UTF-8 source text with normalized line endings. */
function text(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/gu, '\n').trim()
}

/** Build one canonical pack plus its raw asset content from the reviewed texts. */
function buildRole(id: typeof ROLE_IDS[number]): ExpertPack {
  const dir = resolve(sourcesDir, id)
  const meta = expertMeta.parse(JSON.parse(readFileSync(resolve(dir, 'expert.json'), 'utf8')))
  if (meta.id !== id) throw new Error(`expert.json id ${meta.id} does not match folder ${id}`)
  const { notices: noticeNames, ...card } = meta
  const expert = {
    ...card,
    identity: text(resolve(dir, 'identity.zh.md')),
    identityEn: text(resolve(dir, 'identity.en.md')),
    systemPrompt: text(resolve(dir, 'systemPrompt.zh.md')),
    systemPromptEn: text(resolve(dir, 'systemPrompt.en.md')),
  }
  const skills = meta.skillIds.map(skillId => ({
    id: skillId,
    revision: 1,
    description: text(resolve(dir, 'skills', skillId + '.description.txt')),
    content: text(resolve(dir, 'skills', skillId + '.md')),
  }))
  const notices = noticeNames.map(name => text(resolve(noticesDir, name)))
  // publicPack() runs the client pack schema, trims and returns the canonical bytes.
  const { bytes } = publicPack({ expert, skills, notices } as ExpertPack)
  return JSON.parse(bytes.toString('utf8')) as ExpertPack
}

/** Deterministic JSON with two-space indent and one trailing newline. */
function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}

/**
 * Build every role pack.
 * @returns Files to write, keyed by repository-relative path, and the manifest rows.
 */
export function buildRoleFiles(): {
  files: Map<string, string>
  entries: Array<{ id: string; revision: number; sha256: string; size: number; skills: Array<{ id: string; revision: number }> }>
} {
  const files = new Map<string, string>()
  const entries = []
  for (const id of ROLE_IDS) {
    const pack = buildRole(id)
    const { bytes, entry } = publicPack(pack)
    const content = { format: 'next-v1', expert: pack.expert, skills: pack.skills, notices: pack.notices }
    files.set(`roles/packs/${id}/content.json`, pretty(content))
    files.set(`roles/packs/${id}/pack.json`, bytes.toString('utf8'))
    entries.push({ id, revision: entry.card.revision, sha256: entry.sha256, size: entry.size, skills: entry.skills })
  }
  files.set('roles/packs/manifest.json', pretty({ format: 'next-v1', roles: entries }))
  return { files, entries }
}

/** Write or verify the generated pack files under the package's roles directory. */
function main(): void {
  const { files, entries } = buildRoleFiles()
  if (process.argv.includes('--check')) {
    let stale = 0
    for (const [rel, body] of files) {
      const target = resolve(root, 'packages/boot/uwork-experts', rel)
      let current: string | null = null
      try { current = readFileSync(target, 'utf8') } catch { current = null }
      if (current !== body) { console.error('stale: ' + rel); stale++ }
    }
    if (stale) {
      console.error('role expert packs are stale; run `pnpm exec tsx scripts/gen-role-experts.ts`')
      process.exitCode = 1
      return
    }
    console.log(`role expert packs are up to date (${files.size} files)`)
    return
  }
  for (const [rel, body] of files) {
    const target = resolve(root, 'packages/boot/uwork-experts', rel)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, body)
  }
  for (const entry of entries) console.log(`${entry.id}: ${entry.size} bytes, sha256 ${entry.sha256.slice(0, 12)}…`)
  console.log(`wrote ${files.size} files under packages/boot/uwork-experts/roles/packs`)
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) main()
