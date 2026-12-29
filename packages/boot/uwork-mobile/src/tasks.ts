/** Employee-scoped views over native workspaces, managed model routes and direct conversations. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { SessionRequestId, SessionSummary } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-uwork-experts'
import type {} from '@deepseek-ai/dsh-uwork-model-provisioning'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import type { Workspace, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createCommands } from './commands.ts'
import { createMobileData, type MobileDesktop } from './data.ts'
import { phoneHistory } from './history.ts'
import { truncateRedactedChars } from './redact.ts'
import {
  AgentId, CoworkSessionStatusValue as Status, CoworkTurnOutcome as Outcome, desktopRequestId,
  DshPermissionPreset as Permission, MobileError, UWORK_PROVIDER_ID,
  type CoworkSession, type MobileGrant, type UworkModel,
} from './protocol.ts'

const prefix = UWORK_PROVIDER_ID + '/'
type TaskSummary = NonNullable<SessionSummary['projections']>
interface Task {
  sessionId: SessionId
  workspaceId: WorkspaceId
  preset: string
  provider: string
  model: string
  effort?: string
  permission: string
  view: CoworkSession
  revision: number
  cached?: { hint: number | undefined; summary: TaskSummary }
  blank: boolean
  lastRead?: number
}

type Submit = Parameters<MobileDesktop['start']>[0] | Parameters<MobileDesktop['resume']>[0]
type Permit = Parameters<MobileDesktop['start']>[1]
type ModelRoute = { provider: string; models: UworkModel[] }

function denied(): never { throw new MobileError('Task unavailable') }

/** The phone addresses one directory by path and cannot distinguish projects that share it. */
function phoneProjects(ctx: Context): Map<string, Workspace> {
  const projects = new Map<string, Workspace>()
  const seen = new Set<string>()
  const { environments } = ctx.workspaceRegistry
  for (const project of ctx.workspaceRegistry.list()) {
    const environment = environments.get(project.defaultEnvironmentId)
    if (!environment) continue
    const path = environments.mainDirectory(environment.id)
    if (seen.has(path)) projects.delete(path)
    else if (environment.resources.length === 1) projects.set(path, project)
    seen.add(path)
  }
  return projects
}

async function availableProjects(ctx: Context): Promise<Map<string, Workspace>> {
  const projects = phoneProjects(ctx)
  await Promise.all([...projects.keys()].map(async (path) => {
    if ((await ctx.workspaceRegistry.environments.unavailable([{ kind: 'dir', path }])).length) projects.delete(path)
  }))
  return projects
}

function workspaceContains(ctx: Context, project: Workspace, sessionId: SessionId): boolean {
  return project.sessionIds.includes(sessionId) && !ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)
}

async function modelRoute(ctx: Context, signal: AbortSignal): Promise<ModelRoute> {
  const current = await ctx.uworkModelProvisioning.getState(signal)
  if (current.status !== 'ready') return { provider: '', models: [] }
  const { provider, modelIds } = current
  const details = await Promise.allSettled(modelIds.map(id => ctx.llm.resolveModelInfo(provider, id, signal)))
  signal.throwIfAborted()
  const models: UworkModel[] = []
  for (const item of details) {
    if (item.status !== 'fulfilled') continue
    const info = item.value
    if (info.provider !== provider || !modelIds.includes(info.id)) continue
    const reasoning = info.reasoning
    const options = reasoning?.efforts.map(effort => ({ level: effort.id }))
    models.push({
      id: info.id, name: info.name,
      ...(info.context ? { contextWindow: info.context.contextWindow } : {}),
      ...(info.defaultMaxTokens ? { maxTokens: info.defaultMaxTokens } : {}),
      supportsImage: info.inputModalities?.includes('image') ?? false,
      ...(options?.[0] ? { thinkingConfig: { options, defaultLevel: reasoning?.defaultEffort ?? options[0].level } } : {}),
    })
  }
  return { provider, models }
}

function safePermission(ctx: Context, name: string): Permission {
  if (name !== Permission.WorkspaceWrite && name !== Permission.ReadOnly) return Permission.Blocked
  const { approval, sandbox } = ctx.permissionPresets.resolve(name)
  return approval === 'ask' && sandbox === name ? name : Permission.Blocked
}

function activeUser(ctx: Context, agent: Agent, task: Task): boolean {
  const start = ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq
  const latest = task.view.messages.findLast(message => message.type === 'user')
  return agent.status === 'running' && start !== null && latest?.ordinal !== undefined && latest.ordinal >= start
}

/** One opt-in owns the command history and the selected phone windows across relay reconnects. */
export class MobileTasks {
  private readonly tasks = new Map<string, Task>()
  private workspaces = new Map<string, Workspace>()
  private route: ModelRoute = { provider: '', models: [] }
  private refreshTail: Promise<void> = Promise.resolve()
  private readonly reads = new Set<string>()
  /** Only the live Session created by this opt-in may receive a retried first prompt. */
  private readonly pendingDrafts = new WeakMap<Session, WorkspaceId>()
  private readonly desktop: MobileDesktop
  /** Strict adapter presented to the existing WeCom protocol. */
  readonly data: ReturnType<typeof createMobileData>
  /** Keep retries for the whole opt-in even if a different socket owns the terminal. */
  readonly commands: ReturnType<typeof createCommands>

  constructor(private readonly ctx: Context, private readonly grant: MobileGrant, private readonly signal: AbortSignal,
    private readonly primary: string) {
    this.desktop = {
      projects: () => this.projects(),
      store: () => ({
        getSession: id => this.current(id)?.view ?? null,
        listSessions: () => {
          const projects = phoneProjects(this.ctx)
          return [...this.tasks.values()].filter(task => this.current(task.sessionId, projects)).map(task => task.view)
        },
      }),
      canView: id => Boolean(this.current(id)),
      defaultModel: () => {
        const selection = ctx.agentDefaultModel.currentSelection()
        return this.route.provider && selection.provider === this.route.provider ? prefix + selection.model : ''
      },
      permission: (id) => {
        const task = id && this.tasks.get(id)
        const session = task ? ctx.sessions.get(task.sessionId) : undefined
        if (session) return safePermission(ctx, ctx.permissionPresets.current(session))
        return safePermission(ctx, task ? task.permission : ctx.permissionPresets.defaultPreset)
      },
      start: (turn, permit) => this.submit(turn, permit),
      resume: (turn, permit) => this.submit(turn, permit),
      stop: (id, check) => this.stop(id, check),
      prepare: (path, id) => this.prepare(path, id),
    }
    this.data = createMobileData(this.desktop, () => this.route.models, () => { this.invalidate() })
    this.commands = createCommands(this.data)
  }

  private check(): void {
    this.signal.throwIfAborted()
    this.grant.signal.throwIfAborted()
    if (this.grant.identity.expiresAt <= Date.now()) denied()
  }

  private projects() {
    this.check()
    const projects = phoneProjects(this.ctx)
    return [...this.workspaces].filter(([path, item]) => projects.get(path)?.id === item.id)
      .map(([path, item]) => ({ projectId: item.id, workspacePath: path, label: truncateRedactedChars(item.title, 128) }))
  }

  private current(id: string, projects = phoneProjects(this.ctx)): Task | undefined {
    this.check()
    const task = this.tasks.get(id)
    const project = task && projects.get(task.view.cwd)
    return task && project && project.id === task.workspaceId && workspaceContains(this.ctx, project, task.sessionId)
      ? task : undefined
  }

  private async summary(item: SessionSummary, previous?: Task): Promise<TaskSummary | undefined> {
    if (item.projections?.kind === 'sequenced') return item.projections
    if (previous?.cached && previous.cached.hint === item.projections?.asOfSeq
      && previous.view.updatedAt === item.updatedAt) return previous.cached.summary
    // The list cache may predate a rename, model or permission change after the last turn.
    const { sessionId } = item
    if (!await this.ctx.uworkExperts.ownsSession(this.grant.identity, sessionId)) return
    const current = await this.ctx.sessionController.projections({ sessionId }, this.signal)
    if (current?.kind !== 'sequenced') return
    const { agentPreset, title, permissions, modelSelection, sessionListMetadata } = current.values
    if (!agentPreset) return
    return { kind: 'sequenced', asOfSeq: current.asOfSeq, values: {
      agentPreset, title: title ?? null, ...(permissions && { permissions }),
      ...(modelSelection && { modelSelection }), ...(sessionListMetadata && { sessionListMetadata }),
    } }
  }

  private async describe(item: SessionSummary, project: Workspace, path: string, route: ModelRoute): Promise<Task | undefined> {
    if (item.origin || item.parentSessionId || item.formatStatus === 'migration-required' || item.cwd !== path) return
    const { sessionId } = item
    const previous = this.tasks.get(sessionId)
    const summary = await this.summary(item, previous)
    if (!summary?.values.agentPreset) return
    const projection = summary.values
    const owner = await this.ctx.uworkExperts.mobileTask(this.grant.identity, sessionId, summary.values.agentPreset)
    if (!owner) return
    const title = truncateRedactedChars(projection.title || '', 480)
    const name = owner.expert?.name
    const live = this.ctx.agents.get(sessionId)
    const model = live?.model.current() ?? projection.modelSelection?.next
    const provider = model?.provider ?? ''
    const ready = provider === route.provider && route.models.some(value => value.id === model?.model)
    const agentPreset = summary.values.agentPreset
    const view: CoworkSession = {
      id: sessionId, cwd: path, agentId: AgentId.Main,
      title: name ? '【' + name + '】' + title : title,
      updatedAt: item.updatedAt, createdAt: live?.session.header.createdAt ?? previous?.view.createdAt ?? item.updatedAt,
      pinned: this.ctx.workspaceRegistry.pinnedSessionIds.includes(sessionId),
      status: item.running ? Status.Running : Status.Completed,
      modelOverride: ready && model ? prefix + model.model : 'unavailable',
      thinkingLevel: model?.reasoningEffort,
      messages: previous?.view.messages ?? [], foregroundExecutionId: null,
    }
    const task: Task = {
      sessionId, workspaceId: project.id, preset: agentPreset, view, provider,
      model: model?.model ?? '', ...(model?.reasoningEffort ? { effort: model.reasoningEffort } : {}),
      permission: projection.permissions?.currentValue ?? Permission.Blocked, revision: summary.asOfSeq,
      blank: projection.sessionListMetadata?.blank ?? item.blank,
      ...(item.projections?.kind === 'sequenced' ? {} : { cached: { hint: item.projections?.asOfSeq, summary } }),
    }
    if (this.reads.has(sessionId)) {
      if (previous?.lastRead === task.revision && previous.view.updatedAt === item.updatedAt) task.lastRead = previous.lastRead
      else await this.readWindow(task)
    }
    this.foreground(task)
    return task
  }

  private foreground(task: Task): void {
    const live = this.ctx.agents.get(task.sessionId)
    const input = task.view.messages.findLast(row => row.type === 'user')
    task.view.foregroundExecutionId = live && input && activeUser(this.ctx, live, task) ? input.id : null
  }

  private async readWindow(task: Task): Promise<void> {
    const { sessionId } = task
    const page = await this.ctx.sessionController.events({ address: { kind: 'session', sessionId }, maxMessages: 60 }, this.signal)
    this.check()
    task.view.messages = phoneHistory(page.records)
    const latest = task.view.messages.findLast(row => row.type === 'user')
    if (!task.view.title) task.view.title = latest?.content.slice(0, 80) ?? ''
    if (latest?.metadata?.turnOutcome === Outcome.Failed && task.view.status !== Status.Running) task.view.status = Status.Error
    this.foreground(task)
    task.lastRead = task.revision
  }

  private async prepare(path: string, id: string): Promise<void> {
    const task = this.current(id)
    if (!task) return
    if (task.view.cwd !== path) denied()
    this.reads.add(id)
    await this.readWindow(task)
    const current = this.current(id)
    if (current && current !== task && current.view.cwd === path) await this.readWindow(current)
  }

  private invalidate(): void {
    void this.refresh().catch(() => {
      if (!this.signal.aborted) this.ctx.logger.warn('Mobile task list refresh failed')
    })
  }

  /** Refresh display metadata without activating cold agents. */
  refresh(): Promise<void> {
    const next = this.refreshTail.then(async () => {
      this.check()
      const ctx = this.ctx
      const [route, sessions, projects] = await Promise.all([
        modelRoute(ctx, this.signal), ctx.sessionController.list({}, this.signal),
        availableProjects(ctx),
      ])
      this.check()
      const memberships = new Map<SessionId, { path: string; project: Workspace }>()
      for (const [path, project] of projects) {
        const membership = { path, project }
        for (const id of project.sessionIds) if (!ctx.workspaceRegistry.archivedSessionIds.includes(id)) memberships.set(id, membership)
      }
      const nextTasks = new Map<string, Task>()
      const visible = new Set<WorkspaceId>()
      for (const item of sessions.items) {
        if (nextTasks.size >= 100) break
        const membership = memberships.get(item.sessionId)
        if (!membership) continue
        const { path, project } = membership
        const task = await this.describe(item, project, path, route)
        if (!task) continue
        visible.add(project.id)
        if (!task.blank || this.reads.has(task.sessionId)) nextTasks.set(item.sessionId, task)
      }
      this.check()
      this.tasks.clear()
      for (const [id, task] of nextTasks) this.tasks.set(id, task)
      this.workspaces = new Map([...projects].filter(([, item]) => visible.has(item.id) || !item.sessionIds.length))
      this.route = route
    })
    this.refreshTail = next.catch(() => {
      this.tasks.clear()
      this.workspaces.clear()
      this.route = { provider: '', models: [] }
    })
    return next
  }

  private async write(operation: () => Promise<void>): Promise<void> {
    this.check()
    await this.ctx.waterfall('uwork-mobile/write', () => this.ctx.uworkIdentity.withSession(async (session) => {
      if (session.generation !== this.grant.generation) denied()
      this.check()
      await operation()
    }, this.signal))
  }

  private async prepareDraft(sessionId: SessionId, project: Workspace): Promise<Session> {
    const live = this.ctx.sessions.get(sessionId)
    if (live) {
      if (this.pendingDrafts.get(live) !== project.id) denied()
      return live
    }
    if (project.sessionIds.includes(sessionId) || this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) denied()
    const created = await this.ctx.sessionController.create({ sessionId, workspaceId: project.id, agentPreset: this.primary })
    if (created.sessionId !== sessionId) denied()
    const session = this.ctx.sessions.get(sessionId) ?? denied()
    this.pendingDrafts.set(session, project.id)
    return session
  }

  private async submit(turn: Submit, permit: Permit): Promise<{ success: boolean }> {
    // The identity check can yield while a different project takes the same directory.
    const creating = 'cwd' in turn
    const projectId = creating ? this.workspaces.get(turn.cwd)?.id : this.tasks.get(turn.sessionId)?.workspaceId
    await this.write(async () => {
      permit.assertCurrent()
      const task = creating ? undefined : this.current(turn.sessionId)
      const path = creating ? turn.cwd : task?.view.cwd
      const project = path && this.workspaces.get(path)
      if (!project || project.id !== projectId || (task && project.id !== task.workspaceId)
        || (await this.ctx.workspaceRegistry.environments.unavailable([{ kind: 'dir', path }])).length) denied()
      const route = await modelRoute(this.ctx, this.signal)
      const model = creating ? turn.modelOverride.slice(prefix.length) : task?.model
      const effort = creating ? turn.thinkingLevel : task?.effort
      if (!model || !route.provider || route.provider !== this.route.provider || (task && route.provider !== task.provider)
        || !route.models.some(item => item.id === model)) denied()
      const selected = { provider: route.provider, model, ...(effort ? { reasoningEffort: brandString<ReasoningEffortId>(effort) } : {}) }
      await this.ctx.llm.resolveCallConfig(selected, this.signal)
      this.check()
      permit.assertCurrent()
      if (phoneProjects(this.ctx).get(path)?.id !== project.id) denied()
      const sessionId = task?.sessionId ?? brandString<SessionId>(permit.draftId ?? denied())
      const draft = creating ? await this.prepareDraft(sessionId, project) : undefined
      const result = await this.ctx.sessionController.resolveAgent(sessionId)
      if ('error' in result) denied()
      const { agent } = result
      const preset = this.ctx.agentPresets.composedPreset(agent.ctx)
      if (preset !== (task?.preset ?? this.primary)
        || !await this.ctx.uworkExperts.mobileTask(this.grant.identity, sessionId, preset)) denied()
      const verify = (target: Agent) => {
        this.check()
        permit.assertCurrent()
        if (draft) {
          if (agent.session !== draft || this.ctx.sessions.get(sessionId) !== draft) denied()
          const boundary = this.ctx.agents.turnBoundaryOf(draft)
          if (boundary.openTurnStartSeq !== null || boundary.lastTurn !== 0) denied()
        }
        const current = phoneProjects(this.ctx).get(path)
        if (agent !== target || current?.id !== project.id
          || !workspaceContains(this.ctx, current, sessionId) || agent.session.header.cwd !== path
          || agent.status === 'running' || agent.inbox.nextStep.length || agent.inbox.nextTurn.length
          || this.ctx.agentPresets.composedPreset(agent.ctx) !== preset
          || safePermission(this.ctx, this.ctx.permissionPresets.current(agent.session)) === Permission.Blocked) denied()
      }
      verify(agent)
      if (creating) agent.model.select(selected)
      await this.ctx.sessionController.queueText(sessionId, brandString<SessionRequestId>(desktopRequestId(turn.submissionId)),
        turn.prompt, (target) => {
          verify(target)
          const current = target.model.current()
          if (current?.provider !== selected.provider || current.model !== model || current.reasoningEffort !== effort) denied()
        })
      if (draft) this.pendingDrafts.delete(draft)
      this.reads.add(sessionId)
      // Admission is final. A failed subsequent display read must not invite a second submission.
      await this.refresh().catch(() => {
        if (!this.signal.aborted) this.ctx.logger.warn('Could not refresh the accepted mobile message')
      })
    })
    return { success: true }
  }

  private async stop(id: string, check: () => void): Promise<boolean> {
    await this.write(async () => {
      const task = this.current(id) ?? denied()
      const { sessionId, preset } = task
      if (!await this.ctx.uworkExperts.mobileTask(this.grant.identity, sessionId, preset)) denied()
      const agent = this.ctx.agents.get(sessionId)
      this.check()
      check()
      if (!agent || !activeUser(this.ctx, agent, task) || this.current(id)?.preset !== preset
        || this.ctx.agentPresets.composedPreset(agent.ctx) !== preset) denied()
      this.ctx.sessionController.cancel({ sessionId })
    })
    return true
  }
}
