/** Synthetic issuer and console replies against real Host services; tokens stay inside the Host. */
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Authorization from '@deepseek-ai/dsh-authorization'
import NativeAuthorization from '@deepseek-ai/dsh-native-authorization'
import CredentialsLocal from '@deepseek-ai/dsh-credentials-local'
import EnterpriseIdentity, { IdentityError } from '@deepseek-ai/dsh-uwork-enterprise'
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
const token = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.synthetic-signature`
const ticket = (overrides: Record<string, unknown> = {}) => ({ ticket: { id: 7, ticketNo: 'FB-20261221-000007', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z', content: 'synthetic problem', ...overrides } })

function external() {
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    switch (url.pathname) {
      case '/api/auth/handoff/start': return response({ handoff_id: 'synthetic-handoff', handoff_secret: 'synthetic-private-secret', expires_at: new Date(Date.now() + 60000).toISOString() }, 201)
      case '/api/auth/login':
      case '/api/auth/refresh': return response({ token, user: { id: 'synthetic-user', org_id: 'synthetic-org', name: 'Synthetic employee' } })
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

async function setupIdentity() {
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
  return ctx
}

const config = { apiBaseUrl: 'https://issuer.example.com', timeoutMs: 5000 }

async function harness(loader = false) {
  const ctx = await setupIdentity()
  if (loader) {
    await ctx.plugin(Loader)
    ctx.loader.builtins['feedback-service'] = FeedbackService
    await ctx.loader.create({ name: 'cordis:feedback-service', config })
    await ctx.loader.await()
  } else await ctx.plugin(FeedbackService, config).await()
  return ctx
}

async function login(ctx: Context) {
  const attempt = await ctx.uworkIdentity.startSignIn('synthetic-org')
  const callback = new URL(attempt.callbackUrl)
  callback.searchParams.set('code', 'synthetic-private-code')
  callback.searchParams.set('state', 'synthetic-org')
  await ctx.uworkIdentity.completeSignIn(attempt.id, callback.href)
}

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

const draft = (ctx: Context, overrides: Partial<FeedbackDraft> = {}): FeedbackDraft => ({
  expectedGeneration: ctx.uworkIdentity.verifiedAccount?.generation ?? 'test-signed-out' as FeedbackDraft['expectedGeneration'],
  requestId: 'req-feedback-0001', category: 'bug', content: '  点发送后界面卡住  ', contact: ' wx: feedback.staff ',
  diagnostics: { appVersion: '0.4.0-rc.1', platform: 'darwin', accessToken: 'synthetic-private-token' } as never,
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
  const result = await ctx.uworkFeedback.submit(draft(ctx), signal())
  expect(result).toEqual({ id: 7, ticketNo: 'FB-20261221-000007', status: 'open', category: 'bug', createdAt: '2026-12-21T10:00:00.000Z' })
  const call = submission(request)!
  expect(new URL(call[0] instanceof Request ? call[0].url : String(call[0])).href).toBe('https://issuer.example.com/api/me/feedback')
  const init = call[1] as RequestInit
  expect(init.method).toBe('POST')
  expect(init.redirect).toBe('error')
  expect(new Headers(init.headers as HeadersInit).get('authorization')).toBe(`Bearer ${token}`)
  const body = bodyOf(init)
  expect(body).toEqual({ requestId: 'req-feedback-0001', category: 'bug', content: '点发送后界面卡住', contact: 'wx: feedback.staff',
    diagnostics: { appVersion: '0.4.0-rc.1', platform: 'darwin' } })
  expect(JSON.stringify(result)).not.toContain('synthetic-private-token')
})

it('never sends credentials inside diagnostics and rejects a draft larger than the limit', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const diagnostics = {
    platform: 'darwin', language: 'zh', appVersion: '1.2.3-preview.5', coreVersion: '1.2.3', userAgent: 'Example', capturedAt: '2026-12-21T10:00:00Z',
  }
  const extras = {
    ...diagnostics, apiKey: 'synthetic-private-key', lastError: 'synthetic-private-error', nested: { retries: 2 }, sessionId: 'test',
  }
  await ctx.uworkFeedback.submit(draft(ctx, { diagnostics: extras }), signal())
  const body = bodyOf(submission(request)![1]) as { diagnostics: Record<string, unknown> }
  expect(body.diagnostics).toEqual(diagnostics)
  const malformed = draft(ctx, { diagnostics: { userAgent: { privateValue: 'hidden' } } as never })
  await expect(ctx.uworkFeedback.submit(malformed, signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  const oversized = draft(ctx, { diagnostics: { userAgent: 'x'.repeat(401) } })
  await expect(ctx.uworkFeedback.submit(oversized, signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  await expect(ctx.uworkFeedback.submit(draft(ctx, { content: 'x'.repeat(10_001) }), signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  await expect(ctx.uworkFeedback.submit(draft(ctx, { category: 'nonsense' as never }), signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  await expect(ctx.uworkFeedback.submit(draft(ctx, { content: '   ' }), signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  expect(request.mock.calls.filter(([input]) => (input instanceof Request ? input.url : String(input)).endsWith('/api/me/feedback'))).toHaveLength(1)
})

it('does not issue a request while signed out and reports an identity failure', async () => {
  const request = external()
  const ctx = await harness()
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'identity' } })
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
    await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason } })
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
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'timeout' } })
  request.mockImplementationOnce(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.endsWith('/api/me/feedback')) throw new TypeError('fetch failed')
    return base(input, init)
  })
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'network' } })
})

it('applies the HTTP timeout while waiting for the ticket body', async () => {
  const request = external()
  const ctx = await setupIdentity()
  await ctx.plugin(FeedbackService, { ...config, timeoutMs: 50 }).await()
  await login(ctx)
  request.mockImplementationOnce(async (_input, init) => {
    const deadline = init?.signal
    if (!deadline) throw new Error('Missing HTTP deadline')
    return new Response(new ReadableStream({
      start(controller) {
        deadline.addEventListener('abort', () => { controller.error(deadline.reason) }, { once: true })
      },
    }))
  })
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'timeout' } })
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
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ code: 'uwork-feedback/unavailable', details: { reason: 'server' } })
})

it.each([
  'http://issuer.example.com', 'https://issuer.example.com/other', 'https://other.example.com',
  'https://issuer.example.com:9443', 'https://user@issuer.example.com', 'https://issuer.example.com/?other',
  'https://issuer.example.com/#other', 'invalid',
])('refuses feedback outside the configured issuer origin (%s)', async (apiBaseUrl) => {
  const request = external()
  const ctx = await setupIdentity()
  const plugin = ctx.plugin(FeedbackService, { ...config, apiBaseUrl })
  await expect(plugin.await()).rejects.toThrow('enterprise sign-in issuer origin')
  expect(ctx.get('uworkFeedback')).toBeUndefined()
  expect(submission(request)).toBeUndefined()
})

it('enforces the response byte limit across chunks before the stream ends', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const cancel = vi.fn()
  request.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from('界'.repeat(20_000)))
      controller.enqueue(Buffer.from('界'.repeat(2_000)))
    },
    cancel,
  })))
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'server' } })
  expect(cancel).toHaveBeenCalledOnce()
})

it('accepts a ticket exactly at the response byte limit', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  request.mockResolvedValueOnce(new Response(JSON.stringify(ticket()).padEnd(64 * 1024)))
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).resolves.toMatchObject({ id: 7 })
})

it('aborts pending feedback and waits for the request to settle on unload', async () => {
  const request = external()
  const ctx = await setupIdentity()
  const plugin = ctx.plugin(FeedbackService, config)
  await plugin.await()
  await login(ctx)
  const started = Promise.withResolvers<AbortSignal>()
  const reply = Promise.withResolvers<Response>()
  request.mockImplementationOnce(async (_input, init) => {
    if (!init?.signal) throw new Error('Missing request cancellation')
    started.resolve(init.signal)
    return reply.promise
  })
  const result = expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'cancelled' } })
  const active = await started.promise
  let disposed = false
  const disposing = Promise.resolve(plugin.dispose()).then(() => { disposed = true })
  try {
    await vi.waitFor(() => { expect(active.aborted).toBe(true) })
    expect(disposed).toBe(false)
  } finally {
    reply.reject(active.reason)
    await Promise.all([result, disposing])
  }
  expect(disposed).toBe(true)
})

it('boots through the real Loader composition', async () => {
  const request = external()
  const ctx = await harness(true)
  expect(ctx.get('uworkFeedback')).toBeDefined()
  await login(ctx)
  const result = await ctx.uworkFeedback.submit(draft(ctx), signal())
  expect(result.ticketNo).toBe('FB-20261221-000007')
  expect(submission(request)).toBeDefined()
})

it('blocks a draft when the session was replaced before the Host accepted the submission', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const stale = draft(ctx)
  await ctx.uworkIdentity.signOut()
  await login(ctx)
  expect(ctx.uworkIdentity.verifiedAccount?.generation).not.toBe(stale.expectedGeneration)
  await expect(ctx.uworkFeedback.submit(stale, signal())).rejects.toMatchObject({ details: { reason: 'identity' } })
  expect(submission(request)).toBeUndefined()
  await ctx.uworkFeedback.submit(draft(ctx, { requestId: stale.requestId }), signal())
  const body = bodyOf(submission(request)![1])
  expect(body.requestId).toBe(stale.requestId)
  expect(body).not.toHaveProperty('expectedGeneration')
})

it('keeps offline account verification distinct from a missing login', async () => {
  const request = external()
  const ctx = await harness()
  const session = vi.spyOn(ctx.uworkIdentity, 'withSession').mockRejectedValueOnce(new IdentityError('NETWORK', 'fixture offline'))
  try {
    await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'network' } })
    expect(submission(request)).toBeUndefined()
  } finally { session.mockRestore() }
})

it('rejects malformed wire fields before contacting the issuer and omits unselected details', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const invalid = [null, { ...draft(ctx), diagnostics: [] }, draft(ctx, { requestId: 'bad' }), draft(ctx, { contact: 'x'.repeat(201) })]
  for (const value of invalid) {
    await expect(ctx.uworkFeedback.submit(value as FeedbackDraft, signal())).rejects.toMatchObject({ code: 'uwork-feedback/invalid' })
  }
  expect(submission(request)).toBeUndefined()
  const { diagnostics: _diagnostics, contact: _contact, ...minimal } = draft(ctx)
  request.mockResolvedValueOnce(response(ticket({ category: undefined })))
  await expect(ctx.uworkFeedback.submit(minimal, signal())).resolves.toMatchObject({ category: 'other' })
  expect(bodyOf(submission(request)![1])).toEqual({
    requestId: minimal.requestId, category: minimal.category, content: minimal.content.trim(),
  })
})

it('distinguishes invalid ticket documents from interrupted response streams', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  for (const body of [null, '{']) {
    request.mockResolvedValueOnce(new Response(body))
    await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'server' } })
  }
  request.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) { controller.error(new Error('fixture connection lost')) },
  })))
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'network' } })
  request.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array())
      controller.enqueue(new Uint8Array(65_537))
    },
    cancel() { throw new Error('fixture stream already closed') },
  })))
  await expect(ctx.uworkFeedback.submit(draft(ctx), signal())).rejects.toMatchObject({ details: { reason: 'server' } })
})

it('does not post a draft cancelled before or during account verification', async () => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const cancelled = new AbortController()
  cancelled.abort()
  await expect(ctx.uworkFeedback.submit(draft(ctx), cancelled.signal)).rejects.toMatchObject({ details: { reason: 'cancelled' } })
  const active = new AbortController()
  const result = ctx.uworkFeedback.submit(draft(ctx), active.signal)
  active.abort()
  await expect(result).rejects.toMatchObject({ details: { reason: 'cancelled' } })
  expect(submission(request)).toBeUndefined()
})

it.each(['before-response', 'reading-body', 'caller-cancelled'])('stops a submission on sign-out or cancellation (%s)', async (phase) => {
  const request = external()
  const ctx = await harness()
  await login(ctx)
  const ready = Promise.withResolvers<undefined>()
  const active = new AbortController()
  request.mockImplementationOnce(async (_input, init) => {
    const deadline = init?.signal
    if (!deadline) throw new Error('Missing HTTP deadline')
    if (phase === 'before-response') return new Promise<Response>((_resolve, reject) => {
      deadline.addEventListener('abort', () => { reject(new DOMException('Cancelled', 'AbortError')) }, { once: true })
      ready.resolve(undefined)
    })
    return new Response(new ReadableStream({
      start(controller) {
        deadline.addEventListener('abort', () => { controller.error(deadline.reason) }, { once: true })
        ready.resolve(undefined)
      },
    }))
  })
  const cancelled = phase === 'caller-cancelled'
  const check = expect(ctx.uworkFeedback.submit(draft(ctx), active.signal)).rejects.toMatchObject({
    details: { reason: cancelled ? 'cancelled' : 'identity' },
  })
  await ready.promise
  if (cancelled) active.abort()
  else await ctx.uworkIdentity.signOut()
  await check
})
