/** Bounded declarative role packs and the public catalog. No executable plugin rows come from a pack. */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { distribution, distributionKeys, downloadPublic, verifyDocument } from '@deepseek-ai/dsh-uwork-distribution'
import { z } from 'zod'
import type { ExpertCard, ExpertId, ExpertProblem } from './types.ts'

const id = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u).max(64)
const expertId = id.transform(value => brandString<ExpertId>(value))
const revision = z.int().positive()
const title = z.string().trim().min(1).max(128)
const summary = z.string().trim().min(1).max(1024)
const label = z.strictObject({ zh: summary, en: summary })
const cardFields = {
  id: expertId, revision, category: id, name: title, nameEn: title, description: summary, descriptionEn: summary,
  tags: z.array(label).min(1).max(12), starterPrompts: z.array(label).min(1).max(12),
  skillIds: z.array(id).max(16).refine(values => new Set(values).size === values.length),
}
const card = z.strictObject(cardFields)
const role = z.strictObject({
  ...cardFields, identity: summary, identityEn: summary,
  systemPrompt: z.string().trim().min(1).max(32768), systemPromptEn: z.string().trim().min(1).max(32768),
})
const skill = z.strictObject({ id, revision, description: summary, content: z.string().trim().min(1).max(65536) })
const packSchema = z.strictObject({
  expert: role, skills: z.array(skill).max(16), notices: z.array(z.string().min(1).max(32768)).min(1).max(24),
}).refine(({ expert, skills }) => skills.length === expert.skillIds.length
  && skills.every((item, index) => item.id === expert.skillIds[index]), 'Incomplete expert skill set')
const offer = z.strictObject({
  card, sha256: z.string().regex(/^[a-f0-9]{64}$/u), size: z.int().positive().max(2 * 1024 * 1024),
  skills: z.array(z.strictObject({ id, revision })).max(16),
})
const index = z.strictObject({
  product: z.literal(distribution.product), channel: z.literal('experts'), revision,
  entries: z.array(offer).min(0).max(100),
}).refine(value => new Set(value.entries.map(item => item.card.id)).size === value.entries.length)
/** Largest accepted catalog document in bytes. */
export const maxIndex = 1024 * 1024
const root = 'https://' + distribution.host + '/' + distribution.experts

/** Host-only profile and pinned skill contents. */
export type ExpertPack = z.infer<typeof packSchema>
/** One advertised public pack with an expected digest and dependency revisions. */
export type CatalogEntry = z.infer<typeof offer>
const receiptBytes = { manifest: z.string().max(maxIndex * 2), body: z.string().max(4 * 1024 * 1024) }
/** Unmarked receipts always require the OSS signature. Enterprise receipts belong to one issuer and employee. */
export const receiptSchema = z.union([
  z.strictObject(receiptBytes),
  z.strictObject({ ...receiptBytes, source: z.literal('enterprise'), origin: z.string().max(2048), owner: z.string().regex(/^[a-f0-9]{64}$/u) }),
])
/** Durable catalog and pack bytes retained to restore an installed public expert offline. */
export type Receipt = z.infer<typeof receiptSchema>

/** Recoverable failures reported without disclosing the raw remote payload. */
export class ExpertFailure extends HarnessError {
  constructor(readonly reason: ExpertProblem, cause?: unknown) {
    super('UWork expert operation failed', 'UWORK_EXPERT_FAILURE', { cause })
  }
}

/**
 * Extract only fields approved for display.
 * @param pack - Locally loaded or verified skill bundle.
 * @returns Public role metadata.
 */
export function displayCard(pack: ExpertPack): ExpertCard {
  const { identity: _identity, identityEn: _identityEn, systemPrompt: _prompt, systemPromptEn: _promptEn, ...rest } = pack.expert
  return rest
}

/**
 * Read a fixed set of application-owned text assets. Role ids cannot select arbitrary files.
 * @returns Six validated roles and their exact bundled skills.
 */
export function bundledExperts(): Map<ExpertId, ExpertPack> {
  const read = (name: string) => readFileSync(new URL('../assets/' + name, import.meta.url), 'utf8')
  const roles = z.array(role).length(6).parse(JSON.parse(read('experts.json')))
  const skills = new Map(['web-search', 'playwright', 'create-plan', 'frontend-design', 'xlsx'].map(name => [
    name, skill.parse(JSON.parse(read(name + '.json'))),
  ]))
  const result = new Map<ExpertId, ExpertPack>()
  for (const expert of roles) {
    const notices = [read('LICENSE-Youdao'), read('LICENSE-UWork')]
    for (const skillId of expert.skillIds) {
      if (['create-plan', 'frontend-design', 'playwright'].includes(skillId)) notices.push(read('LICENSE-' + skillId))
      if (skillId === 'playwright') notices.push(read('NOTICE-playwright'))
    }
    if (result.has(expert.id)) throw new ExpertFailure('integrity')
    result.set(expert.id, packSchema.parse({ expert, skills: expert.skillIds.map(key => skills.get(key)), notices }))
  }
  return result
}

/**
 * Produce deterministic text-only artifacts for the publication allowlist.
 * @param pack - Reviewed bundle with the expert id as text or a validated identifier.
 * @returns Canonical bytes and complete catalog entry.
 */
export function publicPack(pack: z.input<typeof packSchema>): { bytes: Buffer; entry: CatalogEntry } {
  const canonical = packSchema.parse(pack)
  const bytes = Buffer.from(JSON.stringify(canonical) + '\n')
  return { bytes, entry: offer.parse({
    card: displayCard(canonical), skills: canonical.skills.map(({ id, revision }) => ({ id, revision })),
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  }) }
}

/**
 * Verify a directory with the expert key only.
 * @param bytes - Signed catalog.
 * @param key - Build-pinned SPKI public key.
 * @returns Validated public catalog.
 */
export function verifyCatalog(bytes: Buffer, key = distributionKeys.experts): z.infer<typeof index> {
  if (!key) throw new ExpertFailure('unconfigured')
  if (bytes.length > maxIndex) throw new ExpertFailure('integrity')
  try { return index.parse(verifyDocument(bytes, key)) }
  catch (cause) { throw new ExpertFailure('integrity', cause) }
}

/** Signed catalog envelope accepted from a trusted connection: the signature member is not consulted. */
const trustedEnvelope = z.strictObject({ release: z.record(z.string(), z.unknown()), signature: z.string().optional() })

/**
 * Parse a catalog received over an authenticated connection (the enterprise backend). No publisher
 * key is consulted: the connection is the trust anchor, and the directory schema and per-pack
 * digest checks still apply.
 * @param bytes - Catalog envelope, with or without a signature member.
 * @returns Validated public catalog.
 */
export function parseTrustedCatalog(bytes: Buffer): z.infer<typeof index> {
  if (bytes.length > maxIndex) throw new ExpertFailure('integrity')
  try {
    const parsed: unknown = JSON.parse(bytes.toString('utf8'))
    const envelope = trustedEnvelope.safeParse(parsed)
    return index.parse(envelope.success ? envelope.data.release : parsed)
  } catch (cause) { throw new ExpertFailure('integrity', cause) }
}

/**
 * Check pack bytes against one catalog entry and the canonical bundle rules.
 * @param catalog - Validated public catalog.
 * @param id - Selected expert identifier.
 * @param bytes - Downloaded pack bytes.
 * @returns Complete verified role.
 */
function openPack(catalog: z.infer<typeof index>, id: ExpertId, bytes: Buffer): ExpertPack {
  const entry = catalog.entries.find(item => item.card.id === id)
  if (!entry || bytes.length !== entry.size || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) {
    throw new ExpertFailure('integrity')
  }
  try {
    const pack = packSchema.parse(JSON.parse(bytes.toString('utf8')))
    if (JSON.stringify(publicPack(pack).entry) !== JSON.stringify(entry)) throw new ExpertFailure('integrity')
    return pack
  } catch (cause) { throw new ExpertFailure('integrity', cause) }
}

/**
 * Verify body, role metadata, every dependency and exact version against a build-pinned signature.
 * @param id - Selected expert identifier.
 * @param receipt - Previously downloaded signed catalog and pack.
 * @param key - Key supplied by the current build.
 * @returns Complete verified role.
 */
export function readReceipt(id: ExpertId, receipt: Receipt, key = distributionKeys.experts): ExpertPack {
  if ('source' in receipt) throw new ExpertFailure('integrity')
  const catalog = verifyCatalog(Buffer.from(receipt.manifest, 'base64'), key)
  return openPack(catalog, id, Buffer.from(receipt.body, 'base64'))
}

/**
 * Recheck a receipt downloaded over an authenticated connection without consulting a publisher key.
 * The digest, size, canonical bundle and skill list must still match the catalog entry.
 * @param id - Selected expert identifier.
 * @param receipt - Previously downloaded catalog and pack bytes.
 * @param origin - Configured enterprise issuer.
 * @param owner - Current employee scope.
 * @returns Complete verified role.
 */
export function readTrustedReceipt(id: ExpertId, receipt: Receipt, origin: string, owner: string): ExpertPack {
  if (!('source' in receipt) || receipt.origin !== origin || receipt.owner !== owner) throw new ExpertFailure('integrity')
  const catalog = parseTrustedCatalog(Buffer.from(receipt.manifest, 'base64'))
  return openPack(catalog, id, Buffer.from(receipt.body, 'base64'))
}

/** A verified catalog source. Both the anonymous OSS channel and the enterprise channel implement it. */
export interface ExpertSource {
  /**
   * Fetch directory display metadata.
   * @param signal - Catalog request lifetime.
   * @returns Available offers.
   */
  list(signal: AbortSignal): Promise<ExpertCard[]>
  /**
   * Recheck the selection after consent. Never install a different revision on a stale click.
   * @param id - Expert in the user's confirmation.
   * @param revision - Confirmed expert revision.
   * @param signal - Download lifetime.
   * @returns The verified pack and its durable offline receipt.
   */
  acquire(id: ExpertId, revision: number, signal: AbortSignal): Promise<{ pack: ExpertPack; receipt: Receipt }>
  /**
   * Open an offline installation without touching the network.
   * @param id - Locally selected expert.
   * @param receipt - Durable catalog and pack bytes from this channel.
   * @param owner - Current library scope.
   * @returns Verified role.
   */
  restore(id: ExpertId, receipt: Receipt, owner: string): ExpertPack
}

/** Anonymous OSS reads with no profile paths or account information in the request. */
export class PublicExperts implements ExpertSource {
  constructor(private readonly fetcher: typeof fetch, private readonly key = distributionKeys.experts) {}

  private async read(path: string, limit: number, signal: AbortSignal): Promise<Buffer> {
    if (!this.key) throw new ExpertFailure('unconfigured')
    try { return (await downloadPublic(this.fetcher, root + path, limit, signal)).bytes }
    catch (cause) { throw new ExpertFailure('unavailable', cause) }
  }

  /**
   * Fetch display metadata from the anonymous OSS catalog.
   * @param signal - Catalog request lifetime.
   * @returns Available public offers.
   */
  async list(signal: AbortSignal): Promise<ExpertCard[]> {
    return verifyCatalog(await this.read('latest.json', maxIndex, signal), this.key).entries.map(entry => entry.card)
  }

  /**
   * Recheck the selection after consent. Never install a different revision on a stale click.
   * @param id - Expert in the user's confirmation.
   * @param revision - Confirmed expert revision.
   * @param signal - Download lifetime.
   * @returns The verified pack and its durable offline receipt.
   */
  async acquire(id: ExpertId, revision: number, signal: AbortSignal): Promise<{ pack: ExpertPack; receipt: Receipt }> {
    const manifest = await this.read('latest.json', maxIndex, signal)
    const entry = verifyCatalog(manifest, this.key).entries.find(item => item.card.id === id)
    if (entry?.card.revision !== revision) throw new ExpertFailure('changed')
    const body = await this.read(id + '/' + String(revision) + '/pack.json', entry.size, signal)
    const receipt = { manifest: manifest.toString('base64'), body: body.toString('base64') }
    return { pack: readReceipt(id, receipt, this.key), receipt }
  }

  /**
   * Open an offline installation using this deployment's key.
   * @param id - Locally selected expert.
   * @param receipt - Durable catalog and pack bytes.
   * @returns Verified role.
   */
  restore(id: ExpertId, receipt: Receipt): ExpertPack { return readReceipt(id, receipt, this.key) }
}
