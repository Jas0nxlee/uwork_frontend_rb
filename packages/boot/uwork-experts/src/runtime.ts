/** Expert generation lifetime. Keep the Session, workspace, history, pins and model selection intact. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-skill'
import { PERSONA_PREFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ExpertFailure, type ExpertPack } from './catalog.ts'
import { presetName } from './ownership.ts'
import type { ExpertId } from './types.ts'

/**
 * Build the model schema from the employee's active roster.
 * @param catalog - Approved, activated roles.
 * @param delegate - Start the expert in a child Session of the calling primary Agent.
 * @returns A registration for exactly these expert identifiers.
 */
export function expertDelegation(
  catalog: readonly ExpertPack['expert'][],
  delegate: (id: string, prompt: string, exec: ToolRunContext) => Promise<{ name: string; expert: string }>,
): ToolDefinition {
  return defineTool({
    name: 'delegate_expert',
    host: 'independent',
    description: 'Delegate one self-contained task to a summoned specialist. The result returns to the parent conversation. '
      + 'Give the specialist the needed context. Available experts: '
      + catalog.map(expert => expert.id + ' (' + expert.name + '): ' + expert.descriptionEn).join(' '),
    parameters: {
      expert: { type: 'string', required: true, enum: catalog.map(item => item.id) },
      prompt: { type: 'string', required: true, description: 'Task, constraints, workspace context and expected deliverable.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        name: { type: 'string', required: true }, expert: { type: 'string', required: true },
      } },
      render: (_args, value) => [{ type: 'text', text: 'Started ' + value.expert + ' as ' + value.name }],
      presentationMeta: (_args, value) => ({ kind: 'activation', name: value.name }),
    },
    presentCall: args => ({ card: 'generic', title: catalog.find(item => item.id === args.expert)?.name ?? args.expert, kind: 'execute' }),
    async execute(args, exec) {
      return delegate(args.expert, args.prompt, exec)
    },
  })
}

interface ActiveRole {
  readonly pack: ExpertPack
  readonly preset: string
  readonly retire: () => Promise<void>
}

/** Registers only trusted template plugins. Role text stays literal, and skills belong to this preset scope. */
export class ExpertRuntime {
  /** Active roles for the current library, keyed by stable catalog identifier. */
  readonly active = new Map<ExpertId, ActiveRole>()
  private removeTool: (() => Promise<void>) | undefined
  private readonly changing = new Set<string>()
  private readonly delegating = new Map<string, number>()

  constructor(private readonly ctx: Context, private readonly template: string,
    private readonly currentOwner: () => Promise<string>) {}

  private async mount(owner: string, pack: ExpertPack): Promise<ActiveRole> {
    const { expert, skills } = pack
    const preset = presetName(owner, expert.id)
    const retire = await this.ctx.agentPresets.registerVariant(this.template, {
      id: preset, name: expert.name, description: expert.description,
    }, ['persona', 'skill-filesystem'], (scope) => {
      const systemPrompt = scope.get('systemPrompt')
      const registry = scope.get('skills')
      if (!systemPrompt || !registry) throw new ExpertFailure('activation')
      systemPrompt.section({
        name: PERSONA_PREFIX_SECTION, order: systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
        text: [expert.identity, expert.systemPrompt, 'Assigned skills: ' + expert.skillIds.join(', ')].join('\n\n'),
        interpolate: false,
      })
      for (const item of skills) {
        registry.register({
          name: item.id, source: 'uwork-expert', description: item.description, content: item.content,
        })
      }
    })
    try {
      const resolved = await this.ctx.agentPresets.resolve(preset)
      if (resolved.broken) throw new ExpertFailure('activation', resolved.broken)
      return { pack, preset, retire }
    } catch (error) {
      await retire()
      throw error
    }
  }

  private users(preset: string) {
    return this.ctx.agents.list().filter(agent => this.ctx.agentPresets.composedPreset(agent.ctx) === preset)
  }

  private checkIdle(preset: string): void {
    if (this.delegating.has(preset) || this.users(preset).some(agent => agent.status === 'running'
      || agent.inbox.nextStep.length || agent.inbox.nextTurn.length)) throw new ExpertFailure('busy')
  }

  /** Reject new expert activations while their generation is changing.
   * @param preset - Composed identity at publication.
   */
  assertAvailable(preset: string): void {
    if (this.changing.has(preset)) throw new ExpertFailure('busy')
    if (![...this.active.values()].some(entry => entry.preset === preset)) throw new ExpertFailure('changed')
  }

  /**
   * Rebuild the per-employee roster without changing any Session data.
   * @param owner - New library.
   * @param packs - Verified installed packs.
   */
  async load(owner: string, packs: readonly ExpertPack[]): Promise<void> {
    await this.dispose()
    try {
      for (const pack of packs) this.active.set(pack.expert.id, await this.mount(owner, pack))
      await this.refreshTool(owner)
    } catch (error) {
      await this.dispose()
      throw error
    }
  }

  /**
   * Change the installed revision or recall an idle role. Hold its agents until commit or rollback.
   * @param owner - Current employee or personal library.
   * @param id - Role validated against the active catalog.
   * @param pack - Replacement role, absent for recall.
   * @param persist - Atomic publication after the roster and delegation tool agree.
   */
  async change(owner: string, id: ExpertId, pack: ExpertPack | undefined, persist: () => Promise<void>): Promise<void> {
    const previous = this.active.get(id)
    const preset = presetName(owner, id)
    this.checkIdle(preset)
    const release = Promise.withResolvers<void>()
    const holds: Promise<void>[] = []
    const signals: AbortSignal[] = []
    this.changing.add(preset)
    try {
      // Maintenance prevents a new turn from observing a partially replaced role.
      try {
        for (const agent of this.users(preset)) {
          holds.push(agent.runMaintenance((signal) => {
            signals.push(signal)
            return release.promise
          }))
        }
      } catch (cause) { throw new ExpertFailure('busy', cause) }
      await this.replace(owner, id, pack, preset, previous, async () => {
        if (signals.some(signal => signal.aborted)) throw new ExpertFailure('busy')
        await persist()
      })
    } finally {
      this.changing.delete(preset)
      release.resolve()
      await Promise.all(holds)
    }
  }

  private async replace(owner: string, id: ExpertId, pack: ExpertPack | undefined, preset: string,
    previous: ActiveRole | undefined, persist: () => Promise<void>): Promise<void> {
    let next: ActiveRole | undefined
    try {
      await previous?.retire()
      if (pack) {
        next = await this.mount(owner, pack)
        this.checkIdle(preset)
        for (const agent of this.users(preset)) await this.ctx.agentPresets.recompose(agent.ctx, preset)
        this.active.set(id, next)
      } else this.active.delete(id)
      await this.refreshTool(owner)
      this.checkIdle(preset)
      await persist()
    } catch (error) {
      await next?.retire()
      this.active.delete(id)
      if (previous) {
        this.active.set(id, await this.mount(owner, previous.pack))
        for (const agent of this.users(preset)) await this.ctx.agentPresets.recompose(agent.ctx, preset)
      }
      await this.refreshTool(owner)
      throw error
    }
  }

  private async refreshTool(owner: string): Promise<void> {
    await this.removeTool?.()
    this.removeTool = undefined
    if (this.active.size === 0) return
    const catalog = [...this.active.values()].map(({ pack: { expert } }) => expert)
    const delegate = async (id: string, prompt: string, exec: ToolRunContext) => {
      const parent = exec.agent
      const role = this.active.get(brandString<ExpertId>(id))
      if (!parent || !role || !prompt.trim() || parent.session.header.origin === 'subagent'
        || this.ctx.agentPresets.composedPreset(parent.ctx)?.startsWith('uwork-expert-')
        || owner !== await this.currentOwner() || role !== this.active.get(role.pack.expert.id)) {
        throw new SubagentError('Choose a summoned expert from a primary conversation', 'PRESET_NOT_ALLOWED')
      }
      this.assertAvailable(role.preset)
      this.delegating.set(role.preset, (this.delegating.get(role.preset) ?? 0) + 1)
      try {
        const child = await this.ctx.subagents.startActivation({
          parent, provider: 'spawn', agentPreset: role.preset, label: role.pack.expert.name, delivery: 'parent',
          prompt: [{ type: 'text', text: prompt }], signal: exec.signal,
        })
        return { name: child.name, expert: role.pack.expert.name }
      } finally {
        /* v8 ignore next -- the count is incremented before this try, so cleanup always reads it. */
        const pending = (this.delegating.get(role.preset) ?? 1) - 1
        if (pending) this.delegating.set(role.preset, pending)
        else this.delegating.delete(role.preset)
      }
    }
    this.removeTool = this.ctx.effect(() => this.ctx.tools.register(expertDelegation(catalog, delegate)), 'uwork-experts.delegate')
  }

  /** Retire the previous employee's registrations. Existing agent lifetimes own their original bindings. */
  async dispose(): Promise<void> {
    await this.removeTool?.()
    this.removeTool = undefined
    const retired = [...this.active.values()]
    this.active.clear()
    await Promise.all(retired.map(role => role.retire()))
  }
}
