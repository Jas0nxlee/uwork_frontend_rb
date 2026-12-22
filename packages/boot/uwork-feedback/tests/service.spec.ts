/** Synthetic issuer and console replies against real Host services; tokens stay inside the Host. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Authorization from '@deepseek-ai/dsh-authorization'
import NativeAuthorization from '@deepseek-ai/dsh-native-authorization'
import CredentialsLocal from '@deepseek-ai/dsh-credentials-local'
import EnterpriseIdentity from '@deepseek-ai/dsh-uwork-enterprise'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import FeedbackService from '../src/index.ts'
import type { FeedbackDraft } from '../src/types.ts'

const signal = () => new AbortController().signal
const contexts: Context[] = []
const directories: string[] = []
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const token = () => `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.synthetic-signature`
const ticket = (overrides: Record<string, unknown> = {}) => ({ ticket: { id: 7, ticketNo: 'FB-20261221-000007', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z', content: 'synthetic problem', ...overrides } })

function external() {
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    switch (url.pathname) {
      case '/api/auth/handoff/start': return response({ handoff_id: 'synthetic-handoff', handoff_secret: 'synthetic-private-secret', expires_at: new Date(Date.now() + 60000).toISOString() }, 201)
      case '/api/auth/login':
      case '/api/auth/refresh': return response({ token: token(), user: { id: 'synthetic-user', org_id: 'synthetic-org', name: 'Synthetic employee' } })
      case '/api/auth/orgs': return response({ llm_base_url: 'https://models.example.com/v1', llm_base_url_internal: 'http://10.0.0.1/v1' })
      case '/api/me/feedback': {
        const body = bodyOf(init)
        return response(ticket({ category: body.category ?? 'bug' }), 201)
      }
      default: throw new Error(`Unexpected synthetic endpoint ${url.pathname}`)
    }
  })
  vi.stubGlobal('fetch', request)
  return request
}

async function harness(loader = false) {
  const ctx = new Context()
  contexts.push(ctx)
  const directory = await mkdtemp(join(tmpdir(), 'feedback-service-test-'))
  directories.push(directory)
  await ctx.plugin(CredentialsLocal, { path: join(directory, 'credentials.yaml'), watch: false })
  await ctx.plugin(Authorization)
  await ctx.plugin(NativeAuthorization)
  await ctx.plugin(EnterpriseIdentity, {
    apiBaseUrl: 'https://issuer.example.com',
    organizations: [{ orgId: 'synthetic-org', label: 'Synthetic organization', corpId: 'synthetic-corp', agentId: '123', callbackUrl: 'https://issuer.example.com/callback' }],
    defaultOrgId: 'synthetic-org',
  })
  const config = { apiBaseUrl: 'https://issuer.example.com', timeoutMs: 5000 }
  if (loader) {
    await ctx.plugin(Loader)
    ctx.loader.builtins['feedback-service'] = FeedbackService
    await ctx.loader.create({ name: 'cordis:feedback-service', config })
    await ctx.loader.await()
  } else await ctx.plugin(FeedbackService, config)
  return ctx
}

async function login(ctx: Context) {
  const attempt = await ctx.uworkIdentity.startSignIn('synthetic-org')
  const callback = new URL(attempt.callbackUrl)
  callback.searchParams.set('code', 'synthetic-private-code')
  callback.searchParams.set('state', 'synthetic-org')
  await ctx.uworkIdentity.completeSignIn(attempt.id, callback.href)
}

/** The newest fetch call that carries the ticket body (auth requests also go through fetch). */
/** Read the JSON body of a recorded fetch call; the service always sends a string. */
function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  const body = init?.body
  if (typeof body !== 'string') throw new Error('expected a JSON string body')
  return JSON.parse(body) as Record<string, unknown>
}
const submission = (request: ReturnType<typeof external>) => request.mock.calls.filter(([input]) => {
  const url = input instanceof Request ? input.url : String(input)
  return url.endsWith('/api/me/feedback')
}).at(-1)

const draft = (overrides: Partial<FeedbackDraft> = {}): FeedbackDraft => ({
  requestId: 'req-feedback-0001', category: 'bug', content: '  点发送后界面卡住  ', contact: ' wx: feedback.staff ',
  diagnostics: { appVersion: '0.3.0-rc.4', platform: 'darwin', accessToken: 'synthetic-private-token' } as never,
  ...overrides,
})

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true })))
  vi.unstubAllGlobals()
})

it('submits a draft under the signed-in session and returns only the ticket summary', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const result = await ctx.uworkFeedback.submit(draft(), signal())
  expect(result).toEqual({ id: 7, ticketNo: 'FB-20261221-000007', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z' })
  const call = submission(request)!
  expect(new URL(call[0] instanceof Request ? call[0].url : String(call[0])).href).toBe('https://issuer.example.com/api/me/feedback')
  const init = call[1] as RequestInit
  expect(init.method).toBe('POST')
  expect(new Headers(init.headers as HeadersInit).get('authorization')).toBe(`Bearer ${token()}`)
  const body = bodyOf(init)
  expect(body).toEqual({ requestId: 'req-feedback-0001', category: 'bug', content: '点发送后界面卡住', contact: 'wx: feedback.staff',
    diagnostics: { appVersion: '0.3.0-rc.4', platform: 'darwin' } })
  expect(JSON.stringify(result)).not.toContain('synthetic-private-token')
})

it('never sends credentials inside diagnostics and rejects a draft larger than the limit', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  await ctx.uworkFeedback.submit(draft({ diagnostics: { apiKey: 'synthetic-private-key', nested: { password: 'synthetic-password', retries: 2 } } as never }), signal())
  const body = bodyOf(submission(request)![1]) as { diagnostics: Record<string, unknown> }
  expect(body.diagnostics).toEqual({ nested: { retries: 2 } })
  await expect(ctx.uworkFeedback.submit(draft({ content: 'x'.repeat(10_001) }), signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  await expect(ctx.uworkFeedback.submit(draft({ category: 'nonsense' as never }), signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  await expect(ctx.uworkFeedback.submit(draft({ content: '   ' }), signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  expect(request.mock.calls.filter(([input]) => (input instanceof Request ? input.url : String(input)).endsWith('/api/me/feedback'))).toHaveLength(1)
})

it('does not issue a request while signed out and reports an identity failure', async () => {
  const request = external()
  const ctx = await harness()
  await expect(ctx.uworkFeedback.submit(draft(), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'identity' } })
  expect(request.mock.calls.some(([input]) => (input instanceof Request ? input.url : String(input)).endsWith('/api/me/feedback'))).toBe(false)
})

it('maps console statuses to safe reasons: 429 rate-limited, 400 invalid, 401 identity, 500 server', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  for (const [status, reason] of [[429, 'rate-limited'], [400, 'invalid'], [401, 'identity'], [500, 'server']] as const) {
    const base = request.getMockImplementation()!
    request.mockImplementationOnce(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.endsWith('/api/me/feedback')) return response({ error: 'synthetic failure' }, status)
      return base(input, init)
    })
    await expect(ctx.uworkFeedback.submit(draft(), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason } })
  }
})

it('reports a timeout as timeout and an unreachable console as network', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const base = request.getMockImplementation()!
  request.mockImplementationOnce(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/api/me/feedback')) throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    return base(input, init)
  })
  await expect(ctx.uworkFeedback.submit(draft(), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'timeout' } })
  request.mockImplementationOnce(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/api/me/feedback')) throw new TypeError('fetch failed')
    return base(input, init)
  })
  await expect(ctx.uworkFeedback.submit(draft(), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'network' } })
})

it('rejects a malformed 2xx reply instead of fabricating a ticket', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const base = request.getMockImplementation()!
  request.mockImplementationOnce(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/api/me/feedback')) return response({ ok: true }, 200)
    return base(input, init)
  })
  await expect(ctx.uworkFeedback.submit(draft(), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'server' } })
})

it('refuses a non-https or non-origin apiBaseUrl at load', async () => {
  for (const apiBaseUrl of ['http://pivot.example.com', 'https://pivot.example.com/other']) {
    const ctx = new Context()
    contexts.push(ctx)
    // Cordis contains a constructor failure to the fiber; the service must not become available.
    await ctx.plugin(FeedbackService, { apiBaseUrl, timeoutMs: 5000 })
    expect(ctx.get('uworkFeedback')).toBeUndefined()
  }
})

it('boots through the real Loader composition', async () => {
  const request = external()
  const ctx = await harness(true)
  expect(ctx.get('uworkFeedback')).toBeDefined()
  await login(ctx)
  const result = await ctx.uworkFeedback.submit(draft(), signal())
  expect(result.ticketNo).toBe('FB-20261221-000007')
  expect(submission(request)).toBeDefined()
})
