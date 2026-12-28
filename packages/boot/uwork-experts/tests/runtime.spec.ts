/** Role activation, replacement, delegation and rollback over the agent-preset registry. */
import { onTestFinished, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentPreset } from '@deepseek-ai/dsh-agent-preset-registry'
import { PERSONA_PREFIX_SECTION, type PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { brandString } from '@deepseek-ai/dsh-brand'
import { bundledExperts, type ExpertPack } from '../src/catalog.ts'
import { presetName } from '../src/ownership.ts'
import { expertDelegation, ExpertRuntime } from '../src/runtime.ts'
import type { ExpertId } from '../src/types.ts'

const id = brandString<ExpertId>('software-test-planner')
const owner = 'owner-a'

interface VariantRecord {
  template: string
  id: string
  name: string | undefined
  description: string | undefined
  omit: readonly string[]
  configure: (scope: Context) => void
  retired: number
}

interface ActivationSpec {
  parent: Agent
  provider: string
  agentPreset: string
  label: string
  delivery: string
  prompt: readonly { type: 'text'; text: string }[]
  signal: AbortSignal
}

interface AgentDouble {
  id: Agent['id']
  ctx: Context
  status: Agent['status']
  inbox: { nextStep: readonly unknown[]; nextTurn: readonly unknown[] }
  session: { header: { origin?: 'subagent' } }
  runMaintenance: (task: (signal: AbortSignal) => Promise<unknown>) => Promise<unknown>
}

function agentDouble(overrides: Partial<AgentDouble> = {}): AgentDouble {
  const value: AgentDouble = {
    id: brandString<Agent['id']>('agent-1'),
    ctx: {} as Context,
    status: 'idle',
    inbox: { nextStep: [], nextTurn: [] },
    session: { header: {} },
    runMaintenance: async task => task(new AbortController().signal),
    ...overrides,
  }
  return value
}

function asAgent(value: AgentDouble): Agent {
  return value as Agent
}

interface Services {
  sections: PromptSection[]
  skills: unknown[]
  systemPrompt: {
    getSectionOrder(name: string): number
    section(section: PromptSection): () => void
  }
  skillRegistry: { register(item: unknown): () => void }
}

function createFixture() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const services: Services = {
    sections: [],
    skills: [],
    systemPrompt: {
      getSectionOrder: name => name === 'DEPLOYMENT_PERSONA_PREFIX' ? 42 : 0,
      section: (section) => { services.sections.push(section); return () => {} },
    },
    skillRegistry: { register: (item) => { services.skills.push(item); return () => {} } },
  }
  const variants: VariantRecord[] = []
  const resolves = new Map<string, AgentPreset>()
  const composed = new WeakMap<object, string>()
  const recompositions: Array<{ ctx: Context; preset: string }> = []
  const agents: AgentDouble[] = []
  const definitions: ToolDefinition[] = []
  let disposedTools = 0
  const activations: ActivationSpec[] = []
  let activationImpl: (spec: ActivationSpec) => Promise<{ name: string }> = async (spec) => {
    activations.push(spec)
    return { name: 'child-' + String(activations.length) }
  }
  let ownerValue = owner
  let ownerImpl: () => Promise<string> = async () => ownerValue
  let ownerCalls = 0
  let scopeForConfigure = (): Context => ({
    get: (name: string) => {
      if (name === 'systemPrompt') return services.systemPrompt
      if (name === 'skills') return services.skillRegistry
      return undefined
    },
  }) as never

  const agentPresets = {
    registerVariant: async (template: string, identity: { id: string; name?: string; description?: string },
      omit: readonly string[], configure: (scope: Context) => void) => {
      const record: VariantRecord = {
        template, id: identity.id, name: identity.name, description: identity.description, omit, configure, retired: 0,
      }
      variants.push(record)
      configure(scopeForConfigure())
      return async () => { record.retired++ }
    },
    resolve: async (preset: string): Promise<AgentPreset> => resolves.get(preset) ?? { id: preset },
    composedPreset: (agentCtx: Context): string | undefined => composed.get(agentCtx),
    recompose: async (agentCtx: Context, preset: string): Promise<AgentPreset> => {
      recompositions.push({ ctx: agentCtx, preset })
      return { id: preset }
    },
  }
  const subagents = {
    startActivation: (spec: ActivationSpec): Promise<{ name: string }> => activationImpl(spec),
  }
  ctx.provide('agentPresets', agentPresets as never)
  ctx.provide('agents', { list: () => agents.map(asAgent) } as never)
  ctx.provide('tools', {
    register: (definition: ToolDefinition) => {
      definitions.push(definition)
      return () => { disposedTools++ }
    },
  } as never)
  ctx.provide('subagents', subagents as never)

  const runtime = new ExpertRuntime(ctx, 'standard', () => { ownerCalls++; return ownerImpl() })
  return {
    ctx, runtime, services, variants, resolves, composed, recompositions, agents, definitions,
    activations, get disposedTools() { return disposedTools }, get ownerCalls() { return ownerCalls },
    setOwner(value: string) { ownerValue = value },
    setOwnerImpl(impl: () => Promise<string>) { ownerImpl = impl },
    setScopeForConfigure(scope: () => Context) { scopeForConfigure = scope },
    setActivation(impl: (spec: ActivationSpec) => Promise<{ name: string }>) { activationImpl = impl },
  }
}

function packWithRevision(revision: number): ExpertPack {
  const local = bundledExperts().get(id)
  if (!local) throw new Error('missing bundled expert')
  const pack = structuredClone(local)
  pack.expert.revision = revision
  return pack
}

function execFor(agent: Agent | undefined, signal: AbortSignal = new AbortController().signal): ToolRunContext {
  const callId = brandString<ToolRunContext['callId']>('call-1')
  return {
    callId, rootCallId: callId, name: 'delegate_expert', arguments: {}, token: Symbol('call') as ToolExecutionToken,
    signal, ...agent === undefined ? {} : { agent }, deferContext() {}, concludeTurn() {},
  }
}

const reasonOf = async (promise: Promise<unknown>): Promise<string> => {
  try { await promise; return 'resolved' } catch (error) { return (error as { reason?: string }).reason ?? String(error) }
}

function delegateOf(fixture: ReturnType<typeof createFixture>): ToolDefinition {
  const definition = fixture.definitions.at(-1)
  if (!definition) throw new Error('missing delegate tool')
  return definition
}

describe('expert runtime activation', () => {
  it('mounts the persona section and role skills, exposes the delegate tool and retires on dispose', async () => {
    const fixture = createFixture()
    const pack = packWithRevision(2)
    await fixture.runtime.load(owner, [pack])
    const preset = presetName(owner, id)
    expect(fixture.variants).toHaveLength(1)
    const variant = fixture.variants[0]!
    expect(variant).toMatchObject({
      template: 'standard', id: preset, name: pack.expert.name, description: pack.expert.description,
      omit: ['persona', 'skill-filesystem'],
    })
    expect(fixture.services.sections).toEqual([{
      name: PERSONA_PREFIX_SECTION, order: 42, interpolate: false,
      text: [pack.expert.identity, pack.expert.systemPrompt, 'Assigned skills: ' + pack.expert.skillIds.join(', ')].join('\n\n'),
    }])
    expect(fixture.services.skills).toEqual(pack.skills.map(item => ({
      name: item.id, source: 'uwork-expert', description: item.description, content: item.content,
    })))
    const role = fixture.runtime.active.get(id)
    expect(role?.preset).toBe(preset)
    expect(role?.pack).toBe(pack)
    expect(fixture.definitions.map(item => item.name)).toEqual(['delegate_expert'])
    fixture.runtime.assertAvailable(preset)
    expect(() => { fixture.runtime.assertAvailable('uwork-expert-unknown') }).toThrow(expect.objectContaining({ reason: 'changed' }))
    await fixture.runtime.dispose()
    expect(fixture.runtime.active.size).toBe(0)
    expect(variant.retired).toBe(1)
    expect(fixture.disposedTools).toBe(1)
    expect(() => { fixture.runtime.assertAvailable(preset) }).toThrow(expect.objectContaining({ reason: 'changed' }))
  })

  it('rejects a role whose composition resolved broken and retires its variant', async () => {
    const fixture = createFixture()
    const pack = packWithRevision(2)
    const preset = presetName(owner, id)
    fixture.resolves.set(preset, { id: preset, broken: 'missing systemPrompt row' })
    expect(await reasonOf(fixture.runtime.load(owner, [pack]))).toBe('activation')
    expect(fixture.runtime.active.size).toBe(0)
    expect(fixture.variants[0]?.retired).toBe(1)
    expect(fixture.definitions).toEqual([])
  })

  it('requires both scoped services when the role configure callback runs', async () => {
    const fixture = createFixture()
    await fixture.runtime.load(owner, [packWithRevision(2)])
    const configure = fixture.variants[0]!.configure
    expect(() => { configure({ get: () => undefined } as never) }).toThrow(expect.objectContaining({ reason: 'activation' }))
    expect(() => {
      configure({ get: (name: string) => name === 'systemPrompt' ? fixture.services.systemPrompt : undefined } as never)
    }).toThrow(expect.objectContaining({ reason: 'activation' }))
  })

  it('presents delegated calls by catalog name and falls back to the raw expert identifier', async () => {
    const local = bundledExperts().get(id)!
    const catalog: ExpertPack['expert'][] = [local.expert]
    const definition = expertDelegation(catalog, async (_id, _prompt, _exec) => ({ name: 'Ada', expert: local.expert.name }))
    expect(definition.presentCall?.({ expert: id, prompt: 'task' })).toEqual({
      card: 'generic', title: local.expert.name, kind: 'execute',
    })
    catalog.length = 0
    expect(definition.presentCall?.({ expert: id, prompt: 'task' })).toEqual({
      card: 'generic', title: id, kind: 'execute',
    })
    expect(definition.output.render({ expert: id, prompt: 'task' }, { name: 'Ada', expert: 'e' })).toEqual([
      { type: 'text', text: 'Started e as Ada' },
    ])
    expect(definition.output.presentationMeta?.({ expert: id, prompt: 'task' }, { name: 'Ada', expert: 'e' }))
      .toEqual({ kind: 'activation', name: 'Ada' })
    expect(await definition.execute({ expert: id, prompt: 'task' }, execFor(undefined))).toEqual({ name: 'Ada', expert: local.expert.name })
  })
})

describe('expert runtime role changes', () => {
  it('replaces a role while holding its idle agent, exposes busy state during publication and recomposes users', async () => {
    const fixture = createFixture()
    const first = packWithRevision(2)
    const second = packWithRevision(3)
    const preset = presetName(owner, id)
    await fixture.runtime.load(owner, [first])
    const user = agentDouble()
    const other = agentDouble({ id: brandString<Agent['id']>('agent-2') })
    fixture.composed.set(user.ctx, preset)
    fixture.composed.set(other.ctx, 'standard')
    fixture.agents.push(user, other)
    let maintenanceStarted = false
    let maintenanceSettled = false
    const controller = new AbortController()
    user.runMaintenance = task => task(controller.signal).then(() => { maintenanceSettled = true })
    const originalRun = user.runMaintenance
    user.runMaintenance = (task) => { maintenanceStarted = true; return originalRun(task) }
    let published: Promise<void> | undefined
    let busyDuringPublication: string | undefined
    const persist = async () => {
      published = Promise.resolve()
      try { fixture.runtime.assertAvailable(preset) } catch (error) { busyDuringPublication = (error as { reason: string }).reason }
    }
    const change = fixture.runtime.change(owner, id, second, persist)
    await change
    expect(maintenanceStarted).toBe(true)
    expect(published).toBeDefined()
    expect(busyDuringPublication).toBe('busy')
    expect(fixture.runtime.active.get(id)?.pack.expert.revision).toBe(3)
    expect(fixture.recompositions).toEqual([{ ctx: user.ctx, preset }])
    expect(fixture.variants.map(item => item.id)).toEqual([preset, preset])
    expect(fixture.variants[0]?.retired).toBe(1)
    expect(fixture.disposedTools).toBe(1)
    await Promise.resolve()
    expect(maintenanceSettled).toBe(true)
  })

  it('recalls an idle role and removes the delegate tool', async () => {
    const fixture = createFixture()
    await fixture.runtime.load(owner, [packWithRevision(2)])
    const user = agentDouble()
    fixture.composed.set(user.ctx, presetName(owner, id))
    fixture.agents.push(user)
    let persisted = 0
    await fixture.runtime.change(owner, id, undefined, async () => { persisted++ })
    expect(persisted).toBe(1)
    expect(fixture.runtime.active.size).toBe(0)
    expect(fixture.variants[0]?.retired).toBe(1)
    expect(fixture.disposedTools).toBe(1)
    expect(fixture.definitions).toHaveLength(1)
  })

  it.each([
    ['running', { status: 'running' as const }],
    ['with a pending next-step message', { inbox: { nextStep: [{}], nextTurn: [] } }],
    ['with a pending next-turn message', { inbox: { nextStep: [], nextTurn: [{}] } }],
  ] as const)('refuses to change a role while a user agent is %s', async (_label, overrides) => {
    const fixture = createFixture()
    await fixture.runtime.load(owner, [packWithRevision(2)])
    const preset = presetName(owner, id)
    const user = agentDouble(overrides)
    fixture.composed.set(user.ctx, preset)
    fixture.agents.push(user)
    let persisted = 0
    expect(await reasonOf(fixture.runtime.change(owner, id, packWithRevision(3), async () => { persisted++ }))).toBe('busy')
    expect(persisted).toBe(0)
    expect(fixture.runtime.active.get(id)?.pack.expert.revision).toBe(2)
  })

  it('reports busy when the user agent cannot enter maintenance', async () => {
    const fixture = createFixture()
    await fixture.runtime.load(owner, [packWithRevision(2)])
    const preset = presetName(owner, id)
    const user = agentDouble()
    user.runMaintenance = () => { throw new Error('already driving a turn') }
    fixture.composed.set(user.ctx, preset)
    fixture.agents.push(user)
    expect(await reasonOf(fixture.runtime.change(owner, id, packWithRevision(3), async () => {}))).toBe('busy')
    expect(fixture.runtime.active.get(id)?.pack.expert.revision).toBe(2)
  })

  it('aborts the publication when the held agent cancels maintenance and restores the previous role', async () => {
    const fixture = createFixture()
    const previous = packWithRevision(2)
    await fixture.runtime.load(owner, [previous])
    const preset = presetName(owner, id)
    const user = agentDouble()
    const controller = new AbortController()
    user.runMaintenance = task => task(controller.signal)
    fixture.composed.set(user.ctx, preset)
    fixture.agents.push(user)
    let persisted = 0
    const change = fixture.runtime.change(owner, id, packWithRevision(3), async () => { persisted++ })
    controller.abort(new Error('cancelled'))
    expect(await reasonOf(change)).toBe('busy')
    expect(persisted).toBe(0)
    expect(fixture.runtime.active.get(id)?.pack.expert.revision).toBe(2)
    expect(fixture.recompositions.length).toBeGreaterThanOrEqual(1)
    expect(fixture.variants.map(item => item.retired)).toEqual([1, 1, 0])
    expect(fixture.definitions).toHaveLength(3)
  })

  it('rolls back a failed new role and removes its registration when there was no previous role', async () => {
    const fixture = createFixture()
    const pack = packWithRevision(2)
    await expect(fixture.runtime.change(owner, id, pack, async () => { throw new Error('disk full') }))
      .rejects.toThrow('disk full')
    expect(fixture.runtime.active.size).toBe(0)
    expect(fixture.variants[0]?.retired).toBe(1)
    expect(fixture.disposedTools).toBe(1)
  })
})

describe('expert runtime delegation', () => {
  it('rejects delegation from an absent parent, a missing role, blank prompts, subagents, expert agents and another owner',
    async () => {
      const pack = packWithRevision(2)
      const preset = presetName(owner, id)
      let fixture = createFixture()
      await fixture.runtime.load(owner, [pack])
      let definition = delegateOf(fixture)
      const parent = asAgent(agentDouble())
      await expect(definition.execute({ expert: id, prompt: 'task' }, execFor(undefined)))
        .rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
      await expect(definition.execute({ expert: id, prompt: '   ' }, execFor(parent)))
        .rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
      const subagent = agentDouble({ session: { header: { origin: 'subagent' } } })
      await expect(definition.execute({ expert: id, prompt: 'task' }, execFor(asAgent(subagent))))
        .rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
      const expertParent = agentDouble()
      fixture.composed.set(expertParent.ctx, 'uwork-expert-someone')
      await expect(definition.execute({ expert: id, prompt: 'task' }, execFor(asAgent(expertParent))))
        .rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
      fixture.setOwner('owner-b')
      await expect(definition.execute({ expert: id, prompt: 'task' }, execFor(parent)))
        .rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
      expect(preset).toBe(presetName(owner, id))

      fixture = createFixture()
      await fixture.runtime.load(owner, [pack])
      definition = delegateOf(fixture)
      await fixture.runtime.dispose()
      await expect(definition.execute({ expert: id, prompt: 'task' }, execFor(parent)))
        .rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
    })

  it('rejects a delegation whose role was replaced while the owner was checked', async () => {
    const fixture = createFixture()
    await fixture.runtime.load(owner, [packWithRevision(2)])
    const definition = delegateOf(fixture)
    const deferred = Promise.withResolvers<string>()
    fixture.setOwnerImpl(() => deferred.promise)
    const parent = asAgent(agentDouble())
    const pending = definition.execute({ expert: id, prompt: 'task' }, execFor(parent))
    await Promise.resolve()
    await fixture.runtime.change(owner, id, packWithRevision(4), async () => {})
    deferred.resolve(owner)
    await expect(pending).rejects.toMatchObject({ code: 'PRESET_NOT_ALLOWED' })
    expect(fixture.activations).toEqual([])
  })

  it('delegates concurrently, rejects changes while delegating and decrements the delegation count in order', async () => {
    const fixture = createFixture()
    const pack = packWithRevision(2)
    await fixture.runtime.load(owner, [pack])
    const preset = presetName(owner, id)
    const definition = delegateOf(fixture)
    const pendingActivations: Array<{ spec: ActivationSpec; resolve: (value: { name: string }) => void }> = []
    fixture.setActivation(spec => new Promise((resolve) => { pendingActivations.push({ spec, resolve }) }))
    const parent = asAgent(agentDouble())
    const signal = new AbortController().signal
    const first = definition.execute({ expert: id, prompt: 'first task' }, execFor(parent, signal))
    const second = definition.execute({ expert: id, prompt: 'second task' }, execFor(parent, signal))
    await Promise.resolve()
    await Promise.resolve()
    expect(pendingActivations).toHaveLength(2)
    expect(pendingActivations[0]?.spec).toMatchObject({
      parent, provider: 'spawn', agentPreset: preset, label: pack.expert.name, delivery: 'parent',
      prompt: [{ type: 'text', text: 'first task' }], signal,
    })
    expect(await reasonOf(fixture.runtime.change(owner, id, undefined, async () => {}))).toBe('busy')
    pendingActivations[0]!.resolve({ name: 'agent-one' })
    pendingActivations[1]!.resolve({ name: 'agent-two' })
    expect(await first).toEqual({ name: 'agent-one', expert: pack.expert.name })
    expect(await second).toEqual({ name: 'agent-two', expert: pack.expert.name })
    let persisted = 0
    await fixture.runtime.change(owner, id, undefined, async () => { persisted++ })
    expect(persisted).toBe(1)
    expect(fixture.runtime.active.size).toBe(0)
  })
})
