/** Signed, public in-memory expert offers for a disposable desktop Host. */
import { generateKeyPairSync, sign } from 'node:crypto'
import { createRequire } from 'node:module'
import { expect, onTestFinished } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import { distribution } from '@deepseek-ai/dsh-uwork-distribution'
import type { ExpertId } from '@deepseek-ai/dsh-uwork-experts/types'
import { bundledExperts, publicPack } from '@deepseek-ai/dsh-uwork-experts/src/catalog.ts'

/**
 * Supply one new role and an update with a revised skill. This test worker alone trusts its ephemeral signing key.
 * @returns Public download handler, revision identifiers and controllable failure modes.
 */
export function publicExpertsFixture() {
  const id = brandString<ExpertId>('software-test-planner')
  const fresh = brandString<ExpertId>('new-reviewer')
  const local = bundledExperts().get(id)
  if (!local?.skills[0]) throw new Error('Missing bundled acceptance expert')
  const marker = 'Test fixture revision of acceptance instructions'
  const skill = local.skills[0].id
  const revised = structuredClone(local)
  revised.expert.revision++
  revised.expert.systemPrompt += '\n' + marker
  revised.skills[0]!.revision++
  revised.skills[0]!.content += '\n' + marker
  const additional = structuredClone(local)
  additional.expert.id = fresh
  additional.expert.name = '新测试专家'
  additional.expert.nameEn = 'New test reviewer'
  const packs = [publicPack(revised), publicPack(additional)]
  const release = { product: distribution.product, channel: 'experts', revision: 2, entries: packs.map(pack => pack.entry) }
  const keys = generateKeyPairSync('ed25519')
  const signature = sign(null, Buffer.from(JSON.stringify(release)), keys.privateKey).toString('base64')
  const runtime = createRequire(new URL('../../../packages/boot/uwork-experts/package.json', import.meta.url))
  const { distributionKeys } = runtime('@deepseek-ai/dsh-uwork-distribution') as typeof import('@deepseek-ai/dsh-uwork-distribution')
  const original = distributionKeys.experts
  onTestFinished(() => { distributionKeys.experts = original })
  distributionKeys.experts = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  const files = new Map([['latest.json', JSON.stringify({ release, signature })]])
  for (const { bytes, entry: { card } } of packs) files.set(card.id + '/' + String(card.revision) + '/pack.json', bytes.toString())
  const options = { offline: false, tamper: false, downloads: 0 }
  const read: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    expect(url.origin).toBe('https://' + distribution.host)
    expect(init?.credentials).toBe('omit')
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toBeUndefined()
    const path = url.pathname.slice(distribution.experts.length + 1)
    const file = files.get(path)
    if (options.offline || !file) return new Response('', { status: 503 })
    if (path.endsWith('pack.json')) {
      options.downloads++
      if (options.tamper) return new Response(file.replace('expert', 'Expert'))
    }
    return new Response(file)
  }
  return { read, id, fresh, options, marker, skill, revision: revised.expert.revision }
}
