/** Account-scoped installations and immutable ownership receipts for new direct sessions. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { IdentityState } from '@deepseek-ai/dsh-uwork-enterprise/types'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import { ExpertFailure, receiptSchema, type Receipt } from './catalog.ts'
import type { ExpertId } from './types.ts'

const indexSchema = z.strictObject({
  version: z.literal(1),
  items: z.record(z.string().regex(/^[a-z0-9-]{1,64}$/u),
    z.strictObject({ receipt: receiptSchema.optional(), revision: z.int().positive() })),
})

type Installations = z.infer<typeof indexSchema>
function hash(value: string): string { return createHash('sha256').update(value).digest('hex') }

/**
 * Derive an opaque stable account id without persisting an employee name, session grant, or token.
 * @param identity - Authenticated enterprise account.
 * @returns Scope shared by direct desktop and mobile tasks across sign-ins.
 */
export function employeeScope(identity: { orgId: string; userId: string }): string {
  return hash(JSON.stringify([identity.orgId, identity.userId]))
}

/**
 * Resolve a personal or enterprise expert library. Never provision during restoration.
 * @param state - Current verified public identity.
 * @returns Per-account installation scope.
 */
export function libraryScope(state: IdentityState): string {
  if (state.status === 'restoring') throw new ExpertFailure('changed')
  return state.status === 'authenticated' ? employeeScope(state) : 'personal'
}

/**
 * Resolve a stable composition name. Revisions rebind without changing the identity recorded on the Session.
 * @param owner - Account scope.
 * @param id - Expert identifier.
 * @returns The private preset id.
 */
export function presetName(owner: string, id: ExpertId): string {
  return 'uwork-expert-' + owner.slice(0, 16) + '-' + id
}

/** A new session gets a single enrollment, independent of later sign-in changes. */
export class ExpertStore {
  private readonly memory = new Map<string, Installations>()
  private readonly owners = new Map<SessionId, string>()
  constructor(private readonly root: string | undefined) {}

  /**
   * Remember ownership only at session creation. A duplicate can never transfer a task.
   * @param sessionId - Newly published ordinary Session.
   * @param owner - Verified employee scope.
   */
  async enroll(sessionId: SessionId, owner: string): Promise<void> {
    if (this.root) {
      const folder = join(this.root, 'owners')
      await mkdir(folder, { mode: 0o700, recursive: true })
      try { await writeFile(join(folder, hash(sessionId)), owner, { flag: 'wx', mode: 0o600 }) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (!await this.belongsTo(sessionId, owner)) throw new ExpertFailure('changed')
      }
    } else if (!this.owners.has(sessionId)) this.owners.set(sessionId, owner)
    if (this.owners.has(sessionId) && this.owners.get(sessionId) !== owner) throw new ExpertFailure('changed')
    this.owners.set(sessionId, owner)
  }

  /**
   * A missing or unrecognized enrollment is never exposed to the phone.
   * @param sessionId - Actual persisted Session id.
   * @param owner - Current employee scope.
   * @returns Whether creation was attributed to this employee.
   */
  async belongsTo(sessionId: SessionId, owner: string): Promise<boolean> {
    if (!this.root || this.owners.has(sessionId)) return this.owners.get(sessionId) === owner
    try {
      const stored = await readFile(join(this.root, 'owners', hash(sessionId)), 'utf8')
      if (stored !== owner) return false
      this.owners.set(sessionId, stored)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw new ExpertFailure('storage', error)
    }
  }

  /**
   * Read a complete account snapshot.
   * @param owner - Account scope.
   * @returns Empty state on first use. Corrupt files are never silently overwritten.
   */
  async read(owner: string): Promise<Installations> {
    const empty: Installations = { version: 1, items: {} }
    if (!this.root) return this.memory.get(owner) ?? empty
    try { return indexSchema.parse(JSON.parse(await readFile(join(this.root, owner + '.json'), 'utf8'))) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty
      throw new ExpertFailure('storage', error)
    }
  }

  /**
   * Atomically publish only if the selected expert was not replaced by another process.
   * @param owner - Account scope.
   * @param id - Selected role.
   * @param previous - Expected installed revision.
   * @param next - Confirmed revision and optional offline receipt files, or undefined to recall the role.
   * @param signal - Cancels work up to the atomic write.
   */
  async save(owner: string, id: ExpertId, previous: number | undefined,
    next: { revision: number; receipt?: Receipt } | undefined, signal: AbortSignal): Promise<void> {
    const update = async () => {
      const state = await this.read(owner)
      if (state.items[id]?.revision !== previous) throw new ExpertFailure('changed')
      signal.throwIfAborted()
      const { [id]: _previous, ...items } = state.items
      if (next) items[id] = next
      const value = indexSchema.parse({ version: 1, items })
      if (!this.root) this.memory.set(owner, value)
      else await writeFileAtomic(join(this.root, owner + '.json'), JSON.stringify(value) + '\n', { mode: 0o600, dirMode: 0o700 })
    }
    if (!this.root) return update()
    await mkdir(this.root, { mode: 0o700, recursive: true })
    await withFileLock(join(this.root, owner + '.json'), update)
  }
}
