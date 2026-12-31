/** Real UWork Client/Host composition with a labeled synthetic HTTPS issuer fixture. */
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Browser } from 'playwright'
import { expect, onTestFinished, vi } from 'vitest'
import { distribution } from '@deepseek-ai/dsh-uwork-distribution'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-uwork-enterprise'
import { launchWebScaffold, type WebScaffold } from './scaffold.ts'

const bundle = fileURLToPath(new URL('../../../packages/bundle/uwork-desktop', import.meta.url))
const artifacts = fileURLToPath(new URL('../../../.artifacts/uwork-enterprise/', import.meta.url))
export const orgName = '联合研究实验室 / Enterprise Research Organization with a long name'

/**
 * Launch an isolated employee profile with synthetic identity and managed-model endpoints.
 * @param issuer - Test issuer, optionally sharing its origin with a loopback WebSocket relay.
 * @param saved - Persistent test profile under a caller-owned temporary directory.
 * @param catalog - Optional local public catalog simulation. No test may contact the real bucket.
 * @returns The running desk, network observations and disposable resources.
 */
export async function employeeFixture(issuer = 'https://issuer.uwork.example.com', saved?: string, catalog?: typeof fetch) {
  await mkdir(artifacts, { recursive: true })
  const captures = await mkdtemp(join(artifacts, 'run-'))
  const resources: { scaffold?: WebScaffold; browser?: Browser } = {}
  const token = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.synthetic-signature`
  let employee = 'synthetic-user'
  let keyAlias: string | undefined
  let creates = 0
  const options = {
    modelFailure: false, existingKey: false, unreadableKey: false, hold: false, directoryDeletes: 0,
    feedbackUnavailable: false, verificationUnavailable: false,
  }
  const plan = { models: ['synthetic-model', 'synthetic-alternate'], reads: 0, release: Promise.resolve() }
  const requestedModels: string[] = []
  const replies: Array<{ text: string; finish: 'length' | 'stop'; expectLowEffort?: boolean } | 'wait'> = []
  const requests: Array<{ max_tokens?: number; messages: readonly { role: string; content: unknown }[] }> = []
  const feedback: unknown[] = []
  const originalFetch = globalThis.fetch
  const fixture = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })
    // External HTTPS protocol fixture only. The real app transport and unrelated requests remain real.
    if (url.hostname === distribution.host) return catalog ? catalog(input, init) : response({}, 503)
    if (url.origin === issuer || url.origin === 'https://issuer.uwork.example.com') {
      if (url.pathname === '/api/me/feedback') {
        if (url.origin !== issuer || init?.method !== 'POST' || new Headers(init.headers).get('authorization') !== 'Bearer ' + token) {
          return response({}, 401)
        }
        if (typeof init.body !== 'string') return response({}, 400)
        feedback.push(JSON.parse(init.body))
        if (options.feedbackUnavailable) return response({}, 503)
        return response({ ticket: {
          id: 1, ticketNo: 'TEST-0001', status: 'open', category: 'bug', createdAt: '2026-01-01T00:00:00Z',
        } }, 201)
      }
      if (url.pathname.startsWith('/api/client/remote-devices/')) {
        if (init?.method === 'DELETE') options.directoryDeletes++
        return response({})
      }
      if (url.pathname === '/api/client/remote-pairings/next') return response({ pairing: null })
      if (url.pathname === '/api/auth/refresh') {
        if (options.verificationUnavailable) return response({}, 503)
        return response({ token, user: { id: employee, org_id: 'synthetic-org', name: 'Synthetic enterprise employee' } })
      }
      if (url.pathname === '/api/auth/orgs') return options.modelFailure ? response({}, 503) : response({ llm_base_url: 'https://models.uwork.example.com' })
      if (url.pathname === '/api/keys/generate') {
        creates += 1
        if (typeof init?.body !== 'string') throw new Error('Synthetic key creation requires a JSON body')
        const body = JSON.parse(init.body) as { alias: string }
        keyAlias = body.alias
        return response({ id: 1, key: 'synthetic-managed-key-private', masked_key: 'synthetic-mask', status: 'active' })
      }
      if (url.pathname === '/api/keys') return response({ keys: keyAlias === undefined && !options.existingKey ? [] : [{ id: 1, alias: keyAlias ?? 'existing', masked_key: 'synthetic-mask', status: 'active' }] })
      if (url.pathname === '/api/keys/1/reveal') return options.unreadableKey ? response({}, 500) : response({ key: 'synthetic-managed-key-private' })
      if (url.pathname === '/api/usage') return response({ subscriptions: [] })
      if (url.pathname === '/api/usage/models') {
        plan.reads++
        await plan.release
        return response({ models: plan.models, unrestricted: false, hasSubscription: true })
      }
      if (url.pathname === '/api/usage/stats') return response({ period: url.searchParams.get('period'), metric: url.searchParams.get('metric'), from: '2026-11-01', until: '2026-11-07', summary: { requestCount: 10, successCount: 9, successRate: 90, cost: 2, averageCost: .2, promptTokens: 15, completionTokens: 5, totalTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0 }, trend: [{ date: '2026-11-06', requestCount: 4, cost: 0.8, tokens: 8 }, { date: '2026-11-07', requestCount: 6, cost: 1.2, tokens: 12 }], models: [{ model: 'synthetic-model-with-a-long-published-name-for-wrapping', requestCount: 10, cost: 2, share: 1 }] })
      return response({}, 404)
    }
    if (url.origin === 'https://models.uwork.example.com') {
      if (url.pathname === '/v1/models') return response({ data: [{ id: 'synthetic-model' }, { id: 'synthetic-alternate' }, { id: 'synthetic-hidden' }] })
      if (url.pathname === '/v1/chat/completions' && typeof init?.body === 'string') {
        expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic-managed-key-private')
        const request = JSON.parse(init.body) as typeof requests[number] & {
          model: string
          reasoning_effort?: string
          thinking?: { type: string }
        }
        const { model } = request
        const reply = replies.shift()
        const low = reply !== 'wait' && reply?.expectLowEffort
        const chatEffort = model === 'synthetic-model' ? 'high' : 'xhigh'
        expect(request.reasoning_effort).toBe(low ? 'low' : chatEffort)
        expect(request.thinking).toEqual(model === 'synthetic-model' ? { type: 'enabled' } : undefined)
        requestedModels.push(model)
        requests.push(request)
        if (options.hold || reply === 'wait') return new Promise<Response>((_resolve, reject) => {
          const aborted = () => { reject(new DOMException('Cancelled', 'AbortError')) }
          if (init?.signal?.aborted) aborted()
          else init?.signal?.addEventListener('abort', aborted, { once: true })
        })
        const chunk = { id: 'synthetic-completion', object: 'chat.completion.chunk', created: 1, model }
        return new Response(`data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: { role: 'assistant', content: reply?.text ?? `Enterprise fixture replied using ${model}.` }, finish_reason: null }] })}\n\n`
          + `data: ${JSON.stringify({ ...chunk, choices: [{ index: 0, delta: {}, finish_reason: reply?.finish ?? 'stop' }] })}\n\ndata: [DONE]\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } })
      }
      return response({}, 404)
    }
    return originalFetch(input, init)
  })
  onTestFinished(async () => {
    try { await resources.browser?.close() } finally {
      try { await resources.scaffold?.close() } finally { fixture.mockRestore(); await rm(join(captures, 'fixture.yml'), { force: true }) }
    }
  })
  const overlay = join(captures, 'fixture.yml')
  await writeFile(overlay, `- id: uwork-experts\n  config:\n    online:\n      source: oss\n- id: uwork-enterprise\n  config:\n    apiBaseUrl: ${issuer}\n    defaultOrgId: synthetic-org\n    observationIntervalMs: 20\n    organizations:\n      - orgId: synthetic-org\n        corpId: synthetic-corp\n        agentId: "123"\n        label: ${JSON.stringify(orgName)}\n        callbackUrl: ${issuer}/callback\n- id: uwork-feedback\n  config:\n    apiBaseUrl: ${issuer}\n- id: uwork-gateway-service\n  config:\n    apiBaseUrl: https://issuer.uwork.example.com\n    allowedModelEndpointOrigins: [https://models.uwork.example.com]\n- id: uwork-model-provisioning\n  config:\n    gatewayApiBaseUrl: https://issuer.uwork.example.com\n    allowedModelEndpointOrigins: [https://models.uwork.example.com]\n    preferredModels: [synthetic-model]\n    modelCatalog:\n      - id: synthetic-model\n        contextWindow: 1048576\n        maxOutputTokens: 65536\n        inputModalities: [text, image]\n        supportsTools: true\n        supportsReasoning: true\n        reasoningLevels: [low, high, max]\n        thinkingFormat: deepseek\n        useRuntimeOutputCap: true\n        compactionReasoningEffort: low\n      - id: synthetic-alternate\n        contextWindow: 1000000\n        maxOutputTokens: 32768\n        inputModalities: [text, image]\n        supportsTools: true\n        supportsReasoning: true\n        reasoningLevels: [low, medium, high, xhigh, max]\n- id: uwork-mobile\n  config:\n    deviceName: Test computer\n    refreshMs: 300\n`)
  const launch = async (restoreFrom?: { storage: string; sessions: string }) => {
    const result = await launchWebScaffold({
      extraInstallAnchors: [join(bundle, 'package.json')], extraOverlayPath: [join(bundle, 'cordis.patch.yml'), overlay],
      profile: { hmr: false, packages: [] },
      ...(saved && { harnessHome: join(saved, 'home') }), ...(restoreFrom && { restoreFrom }),
    })
    resources.scaffold = result
    return result
  }
  const restoreEmployee = async (userId: string) => {
    const ctx = resources.scaffold?.ctx
    if (!ctx) throw new Error('Test Host closed')
    employee = userId
    await ctx.credentials.modifyRecord(credentialKey('uwork-enterprise', 'identity'), async () => ({
      kind: 'grant', payload: { version: 1, state: 'session', generation: randomUUID(), orgId: 'synthetic-org', userId, token },
    }))
    return ctx.uworkIdentity.getState()
  }
  const signIn = async (userId: string) => {
    const state = await restoreEmployee(userId)
    if (state.status !== 'authenticated' || state.userId !== userId) throw new Error('Employee was not activated')
    return state
  }
  const scaffold = await launch()
  await signIn(employee)
  const restart = async () => {
    if (!saved) throw new Error('No restart folder provided')
    const sessions = join(saved, 'sessions')
    const storage = join(saved, 'storage')
    await Promise.all([
      cp(scaffold.persistenceRoot, sessions, { recursive: true }),
      cp(join(scaffold.workspaceCwd, '.dsh-storages'), storage, { recursive: true }),
    ])
    await scaffold.close()
    delete resources.scaffold
    // The test launcher creates this junction on every boot, even when the profile survives.
    await unlink(join(saved, 'home', 'profiles', 'scaffold', 'node_modules', '@deepseek-ai', 'dsh-uwork-desktop'))
    return launch({ sessions, storage })
  }
  return {
    scaffold, captures, options, plan, token, requestedModels, replies, requests, feedback,
    creates: () => creates, resources, restart, restoreEmployee, signIn,
  }
}
