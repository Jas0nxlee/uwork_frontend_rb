/** Host-only enterprise model configuration through the native pi-ai adapter. */
import { installPublicModelDiscovery, type PublicModelCatalogConfig } from './public-model-discovery.ts'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialKey, credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-llm-pi-ai'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import type { IdentityState } from '@deepseek-ai/dsh-uwork-enterprise/types'
import type { ModelCatalogVisibility } from '@deepseek-ai/dsh-llm'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { GatewayClient, GatewayRequestError } from '@deepseek-ai/dsh-uwork-gateway'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ManagedRouteTransaction, ProvisioningError, type Journal, type ProvisionInput } from './transaction.ts'
import { ModelSynchronizer, type KeyIntent } from './synchronizer.ts'
import type { LegacyTextCatalog, ModelCatalogEntry, ModelIdentityBinding, ModelProvisioningState, SyncResult } from './types.ts'

declare module '@deepseek-ai/cordis' { interface Context { uworkModelProvisioning: UworkModelProvisioning } }
interface Config {
  /** Optional public metadata directory for custom provider model discovery. */
  publicModelCatalog?: PublicModelCatalogConfig | null

  /** Native pi-ai profile entry whose provider dictionary stores owned routes. */
  settingsNamespace: string
  /** Optional HTTPS control-plane origin; omission disables account-to-model synchronization. */
  gatewayApiBaseUrl?: string
  /** Explicit HTTPS inference origins allowed to receive enterprise API keys. */
  allowedModelEndpointOrigins: string[]
  /** Deadline in milliseconds for each gateway request. */
  timeoutMs: number
  /** Delays between retries of transient, read-only gateway failures. An empty list disables retries. */
  retryDelaysMs: number[]
  /** Maximum accepted bytes per gateway JSON response. */
  maxResponseBytes: number
  /** Maximum accepted items in a gateway catalog or key listing. */
  maxItems: number
  /** Release-owned initial model order; empty requires explicit user selection. */
  preferredModels: string[]
  /** Exact known text/tool routes and client budgets when the endpoint lists only model IDs. */
  legacyTextCatalog: LegacyTextCatalog | null
  /** Per-model release capabilities used when the endpoint omits those fields. */
  modelCatalog: ModelCatalogEntry[]
  /** Removed product providers whose saved default may move to an authorized enterprise model. */
  retiredDefaultProviders: string[]
}
const journalKey = credentialKey('uwork-model-provisioning', 'route')

/** Reject malformed durable state without assuming it describes a working route. */
function journalFrom(value: unknown): Journal {
  if (value === null || typeof value !== 'object' || !('version' in value) || value.version !== 1
    || !('phase' in value) || (value.phase !== 'staged' && value.phase !== 'committed') || !('route' in value)) {
    throw new ProvisioningError('RECOVERY_REQUIRED', 'Invalid enterprise route recovery record')
  }
  const route = value.route
  if (route === null || typeof route !== 'object' || !('provider' in route) || typeof route.provider !== 'string'
    || !/^uwork-[a-z0-9-]+$/.test(route.provider) || !('credentialRef' in route) || typeof route.credentialRef !== 'string'
    || !/^UWORK_[A-Z0-9_]+$/.test(route.credentialRef) || !('profile' in route) || route.profile === null || typeof route.profile !== 'object'
    || !('binding' in route) || route.binding === null || typeof route.binding !== 'object'
    || !('orgId' in route.binding) || typeof route.binding.orgId !== 'string'
    || !('userId' in route.binding) || typeof route.binding.userId !== 'string'
    || !('generation' in route.binding) || typeof route.binding.generation !== 'string') {
    throw new ProvisioningError('RECOVERY_REQUIRED', 'Invalid enterprise route recovery record')
  }
  const profile = route.profile
  if (!('apiKeyEnv' in profile) || profile.apiKeyEnv !== route.credentialRef || !('api' in profile) || profile.api !== 'openai-completions'
    || !('baseURL' in profile) || typeof profile.baseURL !== 'string' || !profile.baseURL.startsWith('https://')
    || !('models' in profile) || !Array.isArray(profile.models) || !profile.models.every((model: unknown) =>
    model !== null && typeof model === 'object' && 'id' in model && typeof model.id === 'string'
      && 'contextWindow' in model && Number.isSafeInteger(model.contextWindow) && 'maxTokens' in model && Number.isSafeInteger(model.maxTokens)
      && 'input' in model && Array.isArray(model.input) && model.input.every((item: unknown) => item === 'text' || item === 'image'))) {
    throw new ProvisioningError('RECOVERY_REQUIRED', 'Invalid enterprise route recovery profile')
  }
  // The journal is owner-written JSON; only owned provider/ref addresses are used during recovery.
  return value as Journal
}

/** Main-process capability. No Remote projection exposes input keys or credential records. */
export class UworkModelProvisioning extends TypertRemoteService {
  static inject = ['credentials', 'settings', 'agentDefaultModel']
  static Config = z.object({ publicModelCatalog: z.union([z.object({
    url: z.string().default('https://models.dev/api.json'),
    maxBytes: z.natural().min(1).default(12582912),
    timeoutMs: z.natural().min(1).max(2147483647).default(15000),
    ttlMs: z.natural().min(1).max(2147483647).default(86400000),
    retryMs: z.natural().min(1).max(2147483647).default(300000),
  }), z.const(null)]).default(null), settingsNamespace: z.string().default('llm-pi-ai'), gatewayApiBaseUrl: z.string(),
  allowedModelEndpointOrigins: z.array(String).default([]),
  retryDelaysMs: z.array(z.natural().min(1).max(2147483647).required()).default([1500, 5000, 15000]),
  timeoutMs: z.natural().min(1).max(2147483647).default(30000), maxResponseBytes: z.natural().min(1).max(2147483647).default(524288),
  maxItems: z.natural().min(1).max(2147483647).default(10000), preferredModels: z.array(String).default([]),
  retiredDefaultProviders: z.array(String).default([]),
  modelCatalog: z.array(z.object({
    id: z.string().required(),
    contextWindow: z.natural().min(1).max(2147483647).required(),
    maxOutputTokens: z.natural().min(1).max(2147483647).required(),
    inputModalities: z.array(z.union(['text', 'image'])).required(),
    supportsTools: z.boolean().required(), supportsReasoning: z.boolean().required(),
    reasoningLevels: z.array(z.union(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])).required(),
    thinkingFormat: z.const('deepseek'),
    useRuntimeOutputCap: z.boolean(),
    compactionReasoningEffort: z.union(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  })).default([]),
  legacyTextCatalog: z.union([z.object({ modelIds: z.array(z.string().required()).required(),
    contextWindow: z.natural().min(1).max(2147483647).required(), maxOutputTokens: z.natural().min(1).max(2147483647).required() }),
  z.const(null)]).default(null) })
  private readonly transaction: ManagedRouteTransaction
  private startup: Promise<void>
  private readonly synchronizer: ModelSynchronizer | undefined
  private readonly lifetime = new AbortController()
  private readonly retiredDefaultProviders: readonly string[]
  private readonly protectedRoutes = new Map<string, () => void>()
  private readonly pending = new Set<Promise<SyncResult>>()
  private state: ModelProvisioningState = { status: 'idle' }
  private observation = 0
  private readonly retryDelays: readonly number[]
  private retryTimer: ReturnType<typeof setTimeout> | undefined
  private refreshWork: Promise<ModelProvisioningState> | undefined
  private offline = false
  constructor(ctx: Context, config: Config) {
    super(ctx, 'uworkModelProvisioning')
    if (config.publicModelCatalog != null) {
      const catalogConfig = config.publicModelCatalog
      ctx.inject(['llm'], (child) => { installPublicModelDiscovery(child, catalogConfig) })
    }
    this.retryDelays = config.retryDelaysMs
    this.retiredDefaultProviders = config.retiredDefaultProviders
    const legacy = config.legacyTextCatalog ?? undefined
    if (legacy !== undefined && (legacy.maxOutputTokens >= legacy.contextWindow || legacy.modelIds.length === 0
      || legacy.modelIds.length !== new Set(legacy.modelIds).size
      || legacy.modelIds.some(id => id.trim() === '' || id.trim() !== id))) {
      throw new ProvisioningError('INVALID_INPUT', 'Invalid legacy enterprise model catalog')
    }
    const catalog = config.modelCatalog
    if (new Set(catalog.map(model => model.id)).size !== catalog.length
      || catalog.some(model => model.id.trim() === '' || model.id.trim() !== model.id
        || (model.maxOutputTokens ?? 0) >= (model.contextWindow ?? 0)
        || !model.inputModalities?.includes('text')
        || (model.compactionReasoningEffort !== undefined
          && (!model.supportsReasoning || !model.reasoningLevels?.includes(model.compactionReasoningEffort)))
        || (model.supportsReasoning && !model.reasoningLevels?.length))) {
      throw new ProvisioningError('INVALID_INPUT', 'Invalid enterprise model capability catalog')
    }
    const describeRoutes = () => {
      const descriptor = ctx.settings.describe().find(row => row.ns === config.settingsNamespace)
      if (descriptor === undefined) throw new ProvisioningError('RECOVERY_REQUIRED', 'Native model settings are unavailable')
      return descriptor
    }
    const protectRoutes = (providers: Record<string, unknown>): void => {
      for (const provider of Object.keys(providers)) {
        if (provider.startsWith('uwork-') && !this.protectedRoutes.has(provider)) {
          this.protectedRoutes.set(provider, ctx.settings.protectPath(config.settingsNamespace, ['providers', provider]))
        }
      }
      for (const [provider, dispose] of this.protectedRoutes) {
        if (Object.hasOwn(providers, provider)) continue
        dispose()
        this.protectedRoutes.delete(provider)
      }
    }
    ctx.effect(() => () => {
      for (const dispose of this.protectedRoutes.values()) dispose()
      this.protectedRoutes.clear()
    })
    this.transaction = new ManagedRouteTransaction({
      readJournal: async () => {
        const record = await ctx.credentials.readRecord(journalKey)
        if (record === undefined) return undefined
        if (record.kind !== 'grant') throw new ProvisioningError('RECOVERY_REQUIRED', 'Unexpected enterprise route record kind')
        return record.payload === null ? undefined : journalFrom(record.payload)
      },
      writeJournal: async (journal, expected) => {
        // modifyRecord(undefined) means no write; a null payload is the owner's tombstone.
        await ctx.credentials.modifyRecord(journalKey, (current) => {
          if (current !== undefined && current.kind !== 'grant') throw new ProvisioningError('RECOVERY_REQUIRED', 'Unexpected enterprise route record kind')
          const actual = current?.kind === 'grant' && current.payload !== null ? journalFrom(current.payload) : undefined
          if (!isDeepStrictEqual(actual?.route, expected?.route)) {
            throw new ProvisioningError('ROUTE_CONFLICT', 'Another enterprise transaction owns the recovery record')
          }
          return Promise.resolve({ kind: 'grant', payload: journal ?? null })
        })
      },
      hasSecret: async ref => (await ctx.credentials.describe(credentialRef(ref))).configured,
      setSecret: (ref, key) => ctx.credentials.set(credentialRef(ref), key),
      deleteSecret: ref => ctx.credentials.unset(credentialRef(ref)),
      readRoutes: () => {
        const descriptor = describeRoutes()
        const value = descriptor.value as { providers?: Record<string, PiAiProviderProfile> }
        const user = descriptor.user as { providers?: Record<string, PiAiProviderProfile> }
        protectRoutes(value.providers ?? {})
        return { revision: descriptor.revision, providers: structuredClone(value.providers ?? {}),
          rawProviders: structuredClone(user.providers ?? {}) }
      },
      writeRoutes: async (providers, revision) => {
        const descriptor = describeRoutes()
        const current = (descriptor.value as { providers?: Record<string, unknown> }).providers ?? {}
        const ops: import('@deepseek-ai/dsh-settings').SettingsPathOp[] = []
        for (const key of new Set([...Object.keys(current), ...Object.keys(providers)])) {
          if (JSON.stringify(current[key]) === JSON.stringify(providers[key])) continue
          ops.push(providers[key] === undefined ? { op: 'unset', path: ['providers', key] } : { op: 'set', path: ['providers', key], value: providers[key] })
        }
        protectRoutes({ ...current, ...providers })
        await ctx.settings.mutate(config.settingsNamespace, ops, revision)
        protectRoutes(providers)
      },
      currentDefault: () => ctx.agentDefaultModel.currentSelection(),
      saveDefault: (selection, expected) => ctx.agentDefaultModel.saveSelection(selection, expected),
    })
    if (config.gatewayApiBaseUrl !== undefined) {
      const gatewayApiBaseUrl = config.gatewayApiBaseUrl
      const intentKey = (binding: { orgId: string; userId: string }) => credentialKey('uwork-model-provisioning',
        `key-intent-${createHash('sha256').update(JSON.stringify([binding.orgId, binding.userId])).digest('hex')}`)
      this.synchronizer = new ModelSynchronizer({
        withSession: (run) => {
          const identity = ctx.get('uworkIdentity')
          if (identity === undefined) throw new ProvisioningError('REVOKED', 'Enterprise identity is unavailable')
          return identity.withSession(run)
        },
        client: session => new GatewayClient({ apiBaseUrl: gatewayApiBaseUrl, timeoutMs: config.timeoutMs,
          allowedModelEndpointOrigins: config.allowedModelEndpointOrigins,
          maxResponseBytes: config.maxResponseBytes, maxItems: config.maxItems }, session),
        readIntent: async (binding) => {
          const record = await ctx.credentials.readRecord(intentKey(binding))
          if (record === undefined || (record.kind === 'grant' && record.payload === null)) return undefined
          if (record.kind !== 'grant') throw new ProvisioningError('RECOVERY_REQUIRED', 'Invalid enterprise key intent')
          const value = record.payload
          if (value === null || typeof value !== 'object' || !('version' in value) || value.version !== 1
            || !('orgId' in value) || value.orgId !== binding.orgId || !('userId' in value) || value.userId !== binding.userId
            || !('alias' in value) || typeof value.alias !== 'string' || !/^UWork-(?:[A-Za-z0-9_-]{7}|[a-f0-9-]{36})$/.test(value.alias)
            || !('outcome' in value) || (value.outcome !== 'pending' && value.outcome !== 'unknown')) {
            throw new ProvisioningError('RECOVERY_REQUIRED', 'Invalid enterprise key intent')
          }
          return value as KeyIntent
        },
        writeIntent: async (binding, intent, expected) => {
          await ctx.credentials.modifyRecord(intentKey(binding), (current) => {
            const payload = current?.kind === 'grant' ? current.payload : undefined
            const currentAlias = payload !== null && typeof payload === 'object' && 'alias' in payload ? payload.alias : undefined
            const empty = current === undefined || (current.kind === 'grant' && current.payload === null)
            if (expected === undefined ? !empty : currentAlias !== expected.alias) {
              throw new ProvisioningError('ROUTE_CONFLICT', 'Enterprise key creation is already pending')
            }
            return Promise.resolve({ kind: 'grant', payload: intent ?? null })
          })
        },
        provision: input => this.provisionRoute(input), revoke: () => { this.revoke() },
        needsModelSelection: (provider, modelIds) => {
          const selection = ctx.agentDefaultModel.currentSelection()
          return selection.provider === '' || selection.model === ''
            || (selection.provider.startsWith('uwork-') && (selection.provider !== provider || !modelIds.includes(selection.model)))
        },
      }, config.preferredModels, legacy, catalog)
    }
    this.startup = this.transaction.recover('startup')
    // Recovery failure remains observable to explicit refresh and repair.
    void this.startup.then(() => { this.catalogChanged() }, () => {})
    ctx.effect(() => ctx.on('llm/catalog-visibility', (visibility) => { this.applyVisibility(visibility) }))
    if (this.synchronizer) {
      ctx.inject(['uworkIdentity'], (child) => {
        child.on('uwork-identity/changed', (state) => { this.identityChanged(state) })
        const current = child.uworkIdentity.verifiedAccount
        if (current) this.identityChanged(current)
        return () => { this.withdraw() }
      })
    }
    ctx.effect(() => ctx.on('llm-pi-ai/request-signal', (request, next) => {
      const descriptor = ctx.settings.describe().find(row => row.ns === config.settingsNamespace)
      const user = descriptor?.user as { providers?: Record<string, PiAiProviderProfile> } | undefined
      const own = this.transaction.requestSignal(request.provider, request.model, request.baseURL, user?.providers?.[request.provider])
      const inherited = next()
      return own && inherited ? AbortSignal.any([own, inherited]) : own ?? inherited
    }))
    ctx.effect(() => ctx.on('llm-pi-ai/chat-completions-policy', (request, next) => {
      const inherited = next()
      if (request.provider !== this.transaction.activeProvider) return inherited
      const entry = catalog.find(model => model.id === request.model)
      const effort = request.purpose === 'compaction' ? entry?.compactionReasoningEffort : undefined
      return {
        ...inherited,
        ...entry?.useRuntimeOutputCap ? { useRuntimeOutputCap: true } : {},
        ...effort === undefined ? {} : { reasoningEffort: effort },
      }
    }))
    ctx.effect(() => ctx.on('llm-pi-ai/discovery-signal', (request, next) => {
      if (request.provider?.startsWith('uwork-')) {
        throw new ProvisioningError('REVOKED', 'Managed models are discovered through enterprise authorization; refresh the account model catalog')
      }
      return next()
    }))
    ctx.effect(() => ctx.on('settings/document-updated', (ns) => {
      if (ns !== config.settingsNamespace) return
      const descriptor = ctx.settings.describe().find(row => row.ns === config.settingsNamespace)
      const user = descriptor?.user as { providers?: Record<string, PiAiProviderProfile> } | undefined
      this.transaction.configurationChanged(user?.providers ?? {})
    }))
    ctx.effect(() => async () => {
      const refresh = this.refreshWork
      this.lifetime.abort()
      this.withdraw()
      await Promise.allSettled([this.startup, refresh, ...this.pending])
    })
  }

  private applyVisibility(visibility: ModelCatalogVisibility): void {
    for (const provider of visibility.providers) {
      if (provider.startsWith('uwork-') && provider !== this.transaction.activeProvider) visibility.hidden.add(provider)
    }
    if (this.state.status !== 'syncing' && !this.offline) return
    const owner = this.ctx.get('uworkIdentity')?.verifiedAccount
    const group = owner && this.transaction.preview(owner)
    if (group) visibility.preview = { group, status: this.offline ? 'offline' : 'verifying' }
  }

  private catalogChanged(): void {
    const provider = this.transaction.catalogProvider
    if (!provider || this.lifetime.signal.aborted) return
    const listeners = this.ctx.events.dispatch('emit', ['llm/models-updated', provider]) as Array<(provider: string) => unknown>
    for (const listener of listeners) {
      try {
        void Promise.resolve(listener(provider)).catch(() => { this.ctx.logger.warn('Model catalog listener failed') })
      } catch { this.ctx.logger.warn('Model catalog listener failed') }
    }
  }

  private withdraw(): void {
    this.observation++
    clearTimeout(this.retryTimer)
    this.refreshWork = undefined
    this.offline = false
    this.revoke()
    this.state = { status: 'signed-out' }
    this.catalogChanged()
  }

  private identityChanged(state: IdentityState): void {
    this.withdraw()
    if (state.status === 'authenticated') void this.refresh(this.lifetime.signal)
    if (state.status === 'signed-out') {
      const version = this.observation
      this.startup = this.startup.then(async () => {
        if (version === this.observation) await this.transaction.forget()
      })
      void this.startup.catch(() => {
        if (version === this.observation) this.state = { status: 'error', reason: 'storage' }
      })
    }
  }
  /** Provision fresh identity-scoped material supplied only by a Host identity callback.
   * @param input - Host-only identity, capability and secret material.
   */
  async provision(input: ProvisionInput): Promise<void> { await this.provisionRoute(input) }

  private async provisionRoute(input: ProvisionInput): Promise<string> {
    await this.startup
    await this.transaction.recover('replace')
    return (await this.transaction.provision({ ...input, retiredDefaultProviders: this.retiredDefaultProviders })).provider
  }
  /** Close admission synchronously; durable recovery removes only this plugin's owned route. */
  revoke(): void { this.transaction.revoke() }
  /** Retry startup reconciliation after the credential/settings backend is repaired. */
  async recover(): Promise<void> { this.startup = this.transaction.recover(); await this.startup }
  /** Host orchestration; createKey=true is reserved for an explicit user key-creation action.
   * @param createKey - Whether the user explicitly requested key creation.
   * @param signal - Optional caller cancellation.
   * @param expectedBinding - Account identity captured by an explicit key confirmation.
   * @returns Safe synchronization result with no credential values.
   */
  async syncCurrent(createKey: boolean = false, signal?: AbortSignal, expectedBinding?: ModelIdentityBinding): Promise<SyncResult> {
    if (this.synchronizer === undefined) throw new ProvisioningError('INVALID_INPUT', 'Enterprise gateway provisioning is not configured')
    const work = this.synchronizer.sync(createKey,
      AbortSignal.any([this.lifetime.signal, ...signal === undefined ? [] : [signal]]), expectedBinding)
    this.pending.add(work)
    try { return await work } finally { this.pending.delete(work) }
  }
  /** Read current safe provisioning state and observe cross-process identity revocation.
   * @param signal - Caller cancellation.
   * @returns Detached safe current status.
   */
  @Remote
  async getState(signal: AbortSignal): Promise<ModelProvisioningState> {
    signal.throwIfAborted()
    const identity = this.ctx.get('uworkIdentity')
    if (identity !== undefined) {
      try {
        const state = await identity.getState()
        if (state.status !== 'authenticated') this.withdraw()
        else if (this.state.status === 'idle') return await this.refresh(signal)
      } catch { this.withdraw(); this.state = { status: 'error', reason: 'identity' } }
    }
    signal.throwIfAborted()
    return structuredClone(this.state)
  }
  /** Refresh authorization and native routes without creating an API key.
   * @param signal - Caller cancellation.
   * @returns Safe refreshed status or classified failure.
   */
  @Remote
  async refresh(signal: AbortSignal): Promise<ModelProvisioningState> {
    if (signal.aborted) return { status: 'error', reason: 'unavailable' }
    return this.refreshOnce(0)
  }

  private refreshOnce(attempt: number): Promise<ModelProvisioningState> {
    if (this.refreshWork) return this.refreshWork
    const work = this.runSync(false, this.lifetime.signal, undefined, attempt).finally(() => {
      if (this.refreshWork === work) this.refreshWork = undefined
    })
    this.refreshWork = work
    return work
  }

  private retry(attempt: number): boolean {
    const delay = this.retryDelays[attempt]
    if (delay === undefined || this.lifetime.signal.aborted) return false
    this.retryTimer = setTimeout(() => { void this.refreshOnce(attempt + 1) }, delay)
    this.retryTimer.unref()
    return true
  }

  /** Explicit user action; a durable unknown key outcome prevents another create POST.
   * @param expectedBinding - Safe account identity captured by the confirmation dialog.
   * @param signal - Caller cancellation.
   * @returns Safe creation/reconciliation status or classified failure.
   */
  @Remote
  async createManagedKey(expectedBinding: ModelIdentityBinding, signal: AbortSignal): Promise<ModelProvisioningState> {
    this.refreshWork = undefined
    return this.runSync(true, signal, expectedBinding)
  }
  private async runSync(
    createKey: boolean, signal: AbortSignal, expectedBinding?: ModelIdentityBinding, attempt = 0,
  ): Promise<ModelProvisioningState> {
    clearTimeout(this.retryTimer)
    this.offline = false
    const observation = ++this.observation
    this.state = { status: 'syncing' }
    if (!createKey) this.revoke()
    this.catalogChanged()
    try {
      if (!createKey) {
        try { await this.startup } catch { await this.recover() }
        if (observation !== this.observation) return { status: 'error', reason: 'unavailable' }
      }
      const next = await this.syncCurrent(createKey, signal, expectedBinding)
      if (observation === this.observation) {
        this.state = next
        // An unreadable existing key is not authorization to create a replacement.
        // Keep the committed preview only while a bounded read retry is pending.
        if (!createKey && next.status === 'key-unavailable' && this.retry(attempt)) this.offline = true
      }
    }
    catch (error) {
      if (!createKey && signal.aborted && observation === this.observation) {
        this.state = { status: 'idle' }
        return { status: 'error', reason: 'unavailable' }
      }
      if (observation === this.observation) {
        let reason: Extract<ModelProvisioningState, { status: 'error' }>['reason'] = 'unavailable'
        if (error instanceof GatewayRequestError) {
          reason = 'gateway'
          if (!createKey && (error.kind === 'network' || error.kind === 'timeout' || error.kind === 'rate-limited'
            || error.status === 408 || (error.status !== undefined && error.status >= 500))) {
            this.offline = true
            this.retry(attempt)
          }
        } else if (error instanceof ProvisioningError) reason = error.code === 'IDENTITY_CHANGED' ? 'identity' : 'storage'
        this.state = { status: 'error', reason }
      }
    }
    if (observation === this.observation) {
      this.catalogChanged()
      if (!createKey && !this.offline && this.state.status !== 'ready') {
        try { await this.transaction.forget() } catch {
          if (observation === this.observation) this.state = { status: 'error', reason: 'storage' }
        }
      }
    }
    if (observation !== this.observation) return { status: 'error', reason: 'unavailable' }
    return structuredClone(this.state)
  }
}
export default UworkModelProvisioning
