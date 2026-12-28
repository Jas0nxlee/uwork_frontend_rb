/** Explicit, per-process WeCom opt-in backed by one verified enterprise grant. */
import { hostname } from 'node:os'
import { readFileSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as parse } from 'zod'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import type {} from '@deepseek-ai/dsh-workspace'
import type { IdentityGeneration, IdentityState } from '@deepseek-ai/dsh-uwork-enterprise/types'
import { connectMobile } from './connection.ts'
import { createMobileController } from './controller.ts'
import { MobileError, type MobileGrant } from './protocol.ts'
import { MobileTasks } from './tasks.ts'
import { MobileFailure, MobileStatus, type MobileState } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Owns the opt-in and exposes no pairing credentials. */
    uworkMobile: MobileControl
  }
  interface Events {
    /**
     * Hold desktop update admission while submitting or cancelling a mobile task.
     * @mode waterfall
     * @param next - Execute one already authenticated operation.
     */
    'uwork-mobile/write'(next: () => Promise<void>): Promise<void>
  }
}

/** Deployment choices for the phone adapter. The authentication service owns the issuer. */
export interface Config {
  /** Optional desktop display label, defaulting to this computer's local hostname. */
  readonly deviceName?: string
  /** Trusted primary preset for newly created mobile tasks. */
  readonly primary: string
  /** Minimum delay between refreshes of an active device's task index. */
  readonly refreshMs: number
}

interface Attempt {
  readonly generation: IdentityGeneration
  readonly lifetime: AbortController
  readonly started: PromiseWithResolvers<void>
  done: Promise<void>
  state: MobileState
}

type Employee = Extract<IdentityState, { status: 'authenticated' }>

function aborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

/** Keeps the phone transport within the lifetime of a Host-only identity capability. */
export default class MobileControl extends TypertRemoteService {
  static inject = ['uworkIdentity', 'uworkModelProvisioning', 'uworkExperts', 'sessionController', 'workspaceRegistry',
    'permissionPresets', 'agentPresets', 'agentDefaultModel', 'agents', 'sessions', 'llm']
  static Config = z.object({
    deviceName: z.string().min(1).max(128),
    primary: z.string().min(1).default('standard'),
    refreshMs: z.natural().min(250).max(2147483647).default(2_000),
  })
  private readonly deviceName: string
  private readonly version: string
  private readonly lifetime = new AbortController()
  private current: Attempt | undefined
  private decision = 0
  private failure: MobileState | undefined

  constructor(ctx: Context, private readonly options: Config) {
    super(ctx, 'uworkMobile')
    this.deviceName = options.deviceName ?? (hostname().split('.')[0]?.slice(0, 100) || 'UWork Next')
    this.version = parse.object({ version: parse.string() }).parse(JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'))).version
    ctx.on('uwork-identity/changed', (state) => {
      const generation = state.status === 'authenticated' ? state.generation : null
      if (this.failure?.generation !== generation) this.failure = undefined
      if (this.current?.generation !== generation) this.current?.lifetime.abort()
    })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      await this.current?.done
    }, 'uwork-mobile.lifetime')
  }

  private requireOwner(): void {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('uwork-mobile/unavailable', 'Only the desktop owner can manage this connection', { reason: 'identity' })
    }
    this.lifetime.signal.throwIfAborted()
  }

  private view(auth: IdentityState): MobileState {
    const generation = auth.status === 'authenticated' ? auth.generation : null
    if (this.current && !this.current.lifetime.signal.aborted && this.current.generation === generation) {
      return { ...this.current.state }
    }
    if (this.failure && this.failure.generation === generation) return { ...this.failure }
    return { deviceName: this.deviceName, generation, status: MobileStatus.Off, enabled: false }
  }

  /**
   * Read connection state without exposing a session token, relay address or pairing hash.
   * @returns Current device label, account generation, connection phase and safe failure category.
   */
  @Remote
  async getState(): Promise<MobileState> {
    this.requireOwner()
    return this.view(await this.ctx.uworkIdentity.getState())
  }

  /**
   * Start or revoke phone access for this sign-in only. No setting is restored on launch.
   * @param enabled - Explicit selection in desktop settings.
   * @param generation - Verified identity shown when the user acted.
   * @param signal - Cancels the request before opt-in.
   * @returns The resulting opt-in and transport status.
   */
  @Remote
  async setEnabled(enabled: boolean, generation: string, signal: AbortSignal): Promise<MobileState> {
    this.requireOwner()
    const decision = ++this.decision
    if (!enabled && this.current?.generation === generation) {
      const active = this.current
      active.lifetime.abort()
      await active.done
    }
    const auth = await this.ctx.uworkIdentity.getState()
    signal.throwIfAborted()
    if (auth.status !== 'authenticated' || generation !== auth.generation || auth.expiresAt <= Date.now()) {
      throw new RemoteError('uwork-mobile/unavailable', 'Refresh the enterprise account first', { reason: 'identity' })
    }
    if (decision !== this.decision) return this.view(auth)
    if (this.current && (this.current.generation !== auth.generation || this.current.lifetime.signal.aborted)) {
      this.current.lifetime.abort()
      await this.current.done
    }
    if (decision !== this.decision) return this.view(auth)
    this.failure = undefined
    if (!enabled) return this.view(auth)
    if (!this.current) {
      signal.throwIfAborted()
      this.lifetime.signal.throwIfAborted()
      const attempt: Attempt = {
        generation: auth.generation, lifetime: new AbortController(), started: Promise.withResolvers<void>(),
        state: { generation, deviceName: this.deviceName, status: MobileStatus.Connecting, enabled: true },
        done: Promise.resolve(),
      }
      this.current = attempt
      attempt.done = this.run(attempt, auth)
    }
    await this.current.started.promise
    return this.view(await this.ctx.uworkIdentity.getState())
  }

  private async run(attempt: Attempt, auth: Employee): Promise<void> {
    const signal = AbortSignal.any([this.lifetime.signal, attempt.lifetime.signal])
    try {
      await this.ctx.uworkIdentity.withSession(async (session) => {
        if (session.generation !== auth.generation || session.userId !== auth.userId || session.orgId !== auth.orgId) {
          throw new MobileError('Account changed')
        }
        const grant: MobileGrant = {
          signal: session.signal, generation: session.generation,
          identity: { orgId: session.orgId, userId: session.userId, token: session.token, name: auth.name,
            expiresAt: auth.expiresAt, origin: this.ctx.uworkIdentity.issuerOrigin() },
        }
        await this.serve(attempt, grant)
      }, signal)
    } catch (_error) {
      if (!signal.aborted) this.failure = { generation: auth.generation, deviceName: this.deviceName,
        status: MobileStatus.Failed, enabled: false, detail: MobileFailure.Session }
    } finally {
      /* v8 ignore next -- replacements await this done promise, so only the owning attempt can still be current. */
      if (this.current === attempt) this.current = undefined
      attempt.started.resolve()
    }
  }

  private async serve(attempt: Attempt, grant: MobileGrant): Promise<void> {
    const active = AbortSignal.any([grant.signal, attempt.lifetime.signal])
    const tasks = new MobileTasks(this.ctx, grant, active, this.options.primary)
    await tasks.refresh()
    active.throwIfAborted()
    let wire: ReturnType<typeof connectMobile> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const control = createMobileController({
      account: { mobileSession: () => active.aborted ? null : grant },
      blocked: () => active.aborted,
      appVersion: this.version,
      deviceName: this.deviceName,
      changed: () => {
        const state = control.state()
        attempt.state = state
        if (state.status !== MobileStatus.Connected) wire = undefined
        if (!state.enabled) {
          if (state.status === MobileStatus.Failed) this.failure = state
          attempt.lifetime.abort()
        }
      },
      connect: (relay, check) => {
        wire = connectMobile(relay, check, tasks.data, tasks.commands)
        return wire
      },
    })
    const live = () => !active.aborted
    const refresh = async () => {
      if (active.aborted) return
      try {
        const before = JSON.stringify(tasks.data.workspaces())
        await tasks.refresh()
        if (live() && before !== JSON.stringify(tasks.data.workspaces())) wire?.updateWorkspaces()
      } catch (_error) {
        if (live()) {
          this.failure = { ...attempt.state, status: MobileStatus.Failed, enabled: false, detail: MobileFailure.Session }
          attempt.lifetime.abort()
        }
      }
      if (live()) timer = setTimeout(() => { void refresh() }, this.options.refreshMs)
    }
    try {
      attempt.state = control.setEnabled(true, grant.generation)
      attempt.started.resolve()
      timer = setTimeout(() => { void refresh() }, this.options.refreshMs)
      await aborted(active)
    } finally {
      clearTimeout(timer)
      await control.stop()
    }
  }
}
