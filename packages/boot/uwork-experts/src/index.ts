/** Expert plaza, account-scoped roles and direct task ownership for the UWork desktop profile. */
import { isAbsolute, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { bundledExperts, displayCard, ExpertFailure, PublicExperts, type ExpertPack, type ExpertSource } from './catalog.ts'
import { EnterpriseExperts } from './enterprise.ts'
import { employeeScope, ExpertStore, libraryScope, presetName } from './ownership.ts'
import { ExpertRuntime } from './runtime.ts'
import type { ExpertCard, ExpertCatalog, ExpertId, ExpertOffer, ExpertRequest } from './types.ts'

/** Trusted desktop policy. A public role cannot choose plugins, paths or proxy credentials. */
export interface Config {
  /** Local deployment preset to derive tools from. */
  readonly template: string
  /** Absolute per-profile state folder, defaulting to the active profile's expert directory. */
  readonly directory?: string
  /** Request deadline for catalog and pack downloads. */
  readonly timeoutMs: number
  /** Which online source the plaza's online actions read. Defaults to the legacy anonymous OSS catalog. */
  readonly online?: OnlineSource
}

/** Selected online catalog channel. The enterprise channel requires a bare HTTPS origin. */
export interface OnlineSource {
  /** Legacy anonymous OSS catalog or the authenticated enterprise catalog. */
  readonly source: 'oss' | 'enterprise'
  /** Must match the sign-in issuer's HTTPS origin for enterprise. Ignored for OSS. */
  readonly baseUrl?: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Manages direct and delegated expert conversations. */
    uworkExperts: ExpertPlaza
  }
}

/** Public cards and employee-specific activation. */
export default class ExpertPlaza extends TypertRemoteService {
  static inject = ['agents', 'agentPresets', 'uworkIdentity', 'tools', 'skills', 'systemPrompt', 'subagents']
  static Config = z.object({
    template: z.string().min(1).default('standard'),
    directory: z.string().min(1),
    timeoutMs: z.natural().min(1).max(2147483647).default(30_000),
    online: z.object({
      source: z.union(['oss', 'enterprise'] as const).default('oss'),
      baseUrl: z.string(),
    }).default({ source: 'oss' }),
  })
  private readonly local = bundledExperts()
  private readonly oss = new PublicExperts(fetch)
  private readonly online: ExpertSource
  private readonly store: ExpertStore
  private readonly runtime: ExpertRuntime
  private readonly lifetime = new AbortController()
  private readonly host: Context
  private currentOwner: string | undefined
  private readonly storedRevisions = new Map<ExpertId, number>()
  private tail: Promise<void> = Promise.resolve()

  constructor(ctx: Context, private readonly options: Config) {
    super(ctx, 'uworkExperts')
    this.host = ctx
    const profile = ctx.get('profileContext')
    const root = options.directory ?? (profile ? join(profile.dir, 'experts') : undefined)
    if (root && !isAbsolute(root)) throw new ExpertFailure('storage')
    this.online = this.selectSource(options.online)
    this.store = new ExpertStore(root)
    this.runtime = new ExpertRuntime(ctx, options.template, () => this.owner())
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await this.tail
      await this.runtime.dispose()
    }, 'uwork-experts.lifetime')
  }

  /**
   * Choose the online catalog channel once at construction. An enterprise channel without a valid
   * HTTPS origin is a configuration error rather than a silent fallback to the anonymous catalog.
   * @param online - Validated plugin option.
   * @returns The selected online source.
   */
  private selectSource(online: OnlineSource | undefined): ExpertSource {
    if (online?.source !== 'enterprise') return this.oss
    if (!online.baseUrl) throw new HarnessError('Enterprise catalog requires an HTTPS baseUrl', 'UWORK_EXPERTS_CONFIG')
    return new EnterpriseExperts(this.host.uworkIdentity, online.baseUrl)
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.host
    ctx.on('uwork-identity/changed', (state) => {
      if (state.status === 'restoring') return
      void this.queue(() => this.activate(libraryScope(state))).catch(() => {
        if (!this.lifetime.signal.aborted) ctx.logger.warn('Could not restore UWork experts after account change')
      })
    })
    ctx.on('agent/created', ({ agent }) => {
      const preset = ctx.agentPresets.composedPreset(agent.ctx)
      if (preset?.startsWith('uwork-expert-')) this.runtime.assertAvailable(preset)
    }, { global: true })
    // An idle agent may outlive its retired preset while the transcript remains open.
    ctx.on('agent/pre-step', ({ agent }, next) => {
      const preset = ctx.agentPresets.composedPreset(agent.ctx)
      if (preset?.startsWith('uwork-expert-')) this.runtime.assertAvailable(preset)
      return next()
    }, { global: true })
    ctx.on('api-session/creating', async (sessionId, next) => {
      const before = await ctx.uworkIdentity.getState().catch(() => undefined)
      const agent = await next()
      if (before?.status !== 'authenticated' || sessionId !== agent.id
        || agent.session.header.origin || agent.session.header.parentSession) return agent
      try {
        const after = await ctx.uworkIdentity.getState()
        if (after.status === 'authenticated' && before.generation === after.generation) {
          await this.store.enroll(sessionId, employeeScope(after))
        }
      } catch (_error) {
        ctx.logger.warn('This Session is available only on the desktop. Mobile ownership could not be confirmed.')
      }
      return agent
    })
    try { await this.queue(async () => this.activate(await this.owner())) }
    catch (error) {
      if (error instanceof ExpertFailure && error.reason === 'changed') return
      ctx.logger.warn('The UWork expert library could not be restored. Reopen the plaza to retry.')
    }
  }

  private async owner(): Promise<string> { return libraryScope(await this.host.uworkIdentity.getState()) }

  private queue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(() => {
      this.lifetime.signal.throwIfAborted()
      return operation()
    })
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }

  private async activate(owner: string): Promise<void> {
    if (this.currentOwner === owner) return
    this.currentOwner = undefined
    this.storedRevisions.clear()
    await this.runtime.dispose()
    const installed = await this.store.read(owner)
    const packs: ExpertPack[] = []
    for (const [key, value] of Object.entries(installed.items)) {
      const id = brandString<ExpertId>(key)
      const { receipt } = value
      let pack: ExpertPack | undefined
      if (!receipt) pack = this.local.get(id)
      else if (!('source' in receipt)) pack = this.oss.restore(id, receipt)
      else {
        // Keep installations for an inactive issuer on disk without adding them to this roster.
        if (!(this.online instanceof EnterpriseExperts) || receipt.origin !== this.online.origin) continue
        pack = this.online.restore(id, receipt, owner)
      }
      if (!pack || pack.expert.revision < value.revision) throw new ExpertFailure('integrity')
      this.storedRevisions.set(id, value.revision)
      packs.push(pack)
    }
    await this.runtime.load(owner, packs)
    this.currentOwner = owner
  }

  private offlineCards(): ExpertCard[] {
    const all = new Map(this.local)
    for (const [id, entry] of this.runtime.active) all.set(id, entry.pack)
    return [...all.values()].map(displayCard)
  }

  private offer(card: ExpertCard): ExpertOffer {
    const active = this.runtime.active.get(card.id)
    return !active ? card : { ...card, installedRevision: active.pack.expert.revision, preset: active.preset }
  }

  private request<T>(signal: AbortSignal, operation: (owner: string, active: AbortSignal) => Promise<T>): Promise<T> {
    const active = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.options.timeoutMs)])
    return this.queue(async () => {
      const owner = await this.owner()
      await this.activate(owner)
      active.throwIfAborted()
      const result = await operation(owner, active)
      if (owner !== await this.owner()) throw new ExpertFailure('changed')
      return result
    }).catch((error: unknown) => {
      if (signal.aborted) throw signal.reason
      const fallback = active.aborted ? 'unavailable' : 'activation'
      throw new RemoteError('uwork-experts/failed', 'Could not load the selected expert', {
        reason: error instanceof ExpertFailure ? error.reason : fallback,
      }, { cause: error })
    })
  }

  /**
   * Browse bundled and previously acquired experts offline, or check the selected catalog explicitly.
   * @param online - Read the configured online catalog when true.
   * @param signal - Caller lifetime.
   * @returns Current employee's visible role cards and installed revisions.
   */
  @Remote
  list(online: boolean, signal: AbortSignal): Promise<ExpertCatalog> {
    return this.request(signal, async (_owner, active) => {
      const cards = online ? await this.online.list(active) : this.offlineCards()
      return { experts: cards.map(card => this.offer(card)) }
    })
  }

  /**
   * Summon once per account and role, or install an explicitly selected newer revision.
   * @param request - Exact source, id and revision confirmed in the plaza.
   * @param signal - Caller lifetime up to commit.
   * @returns Installed expert and private composition id.
   */
  @Remote
  summon(request: ExpertRequest, signal: AbortSignal): Promise<ExpertOffer> {
    return this.request(signal, async (owner, active) => {
      const { id, revision } = request
      const previous = this.runtime.active.get(id)?.pack
      if (previous && previous.expert.revision >= revision) return this.offer(displayCard(previous))
      const { pack, receipt } = request.online ? await this.online.acquire(id, revision, active)
        : { pack: this.local.get(id), receipt: undefined }
      if (pack?.expert.revision !== revision) throw new ExpertFailure('changed')
      if (receipt && 'source' in receipt && receipt.owner !== owner) throw new ExpertFailure('changed')
      active.throwIfAborted()
      await this.runtime.change(owner, id, pack, async () => {
        if (owner !== await this.owner()) throw new ExpertFailure('changed')
        try {
          await this.store.save(owner, id, this.storedRevisions.get(id), { revision, ...(receipt ? { receipt } : {}) }, active)
          this.storedRevisions.set(id, revision)
        }
        catch (cause) { throw cause instanceof ExpertFailure ? cause : new ExpertFailure('storage', cause) }
      })
      return this.offer(displayCard(pack))
    })
  }

  /**
   * Withdraw an installed expert from the current library without changing its Sessions.
   * @param preset - Account-scoped preset from the confirmed offer.
   * @param revision - Installed revision shown at confirmation.
   * @param signal - Caller lifetime up to the atomic index write.
   * @returns The remaining offline catalog, including bundled roles available to summon again.
   */
  @Remote
  recall(preset: string, revision: number, signal: AbortSignal): Promise<ExpertCatalog> {
    return this.request(signal, async (owner, active) => {
      const role = [...this.runtime.active.values()].find(entry => entry.preset === preset)
      if (!role || role.pack.expert.revision !== revision) throw new ExpertFailure('changed')
      const id = role.pack.expert.id
      const previous = this.storedRevisions.get(id)
      /* v8 ignore next -- activate records every active role's stored revision before mounting it. */
      if (previous === undefined) throw new ExpertFailure('changed')
      await this.runtime.change(owner, id, undefined, async () => {
        if (owner !== await this.owner()) throw new ExpertFailure('changed')
        try {
          await this.store.save(owner, id, previous, undefined, active)
          this.storedRevisions.delete(id)
        } catch (cause) { throw cause instanceof ExpertFailure ? cause : new ExpertFailure('storage', cause) }
      })
      return { experts: this.offlineCards().map(card => this.offer(card)) }
    })
  }

  /**
   * Verify ownership before reading a cold task's exact projections.
   * @param identity - Active employee without credentials.
   * @param sessionId - Session referenced by the local workspace.
   * @returns Whether this employee created the task in a direct conversation.
   */
  async ownsSession(identity: { orgId: string; userId: string }, sessionId: SessionId): Promise<boolean> {
    const owner = employeeScope(identity)
    return this.currentOwner === owner && await this.store.belongsTo(sessionId, owner) && this.currentOwner === owner
  }

  /**
   * Resolve an employee task for mobile use. The caller independently verifies project membership and Session type.
   * @param identity - Active Host employee grant, excluding credentials.
   * @param sessionId - Actual Session id.
   * @param preset - Composition recorded on this Session.
   * @returns A primary task or its installed expert, absent when ownership cannot be confirmed.
   */
  async mobileTask(identity: { orgId: string; userId: string }, sessionId: SessionId, preset: string | null):
  Promise<{ expert?: ExpertCard } | undefined> {
    const owner = employeeScope(identity)
    if (!await this.ownsSession(identity, sessionId)) return undefined
    if (preset === this.options.template) return {}
    if (!preset?.startsWith('uwork-expert-')) return undefined
    for (const [id, role] of this.runtime.active) {
      if (presetName(owner, id) === preset && role.preset === preset) return { expert: displayCard(role.pack) }
    }
    return undefined
  }
}
