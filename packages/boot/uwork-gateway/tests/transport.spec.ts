/** TLS compatibility applies only to configured enterprise origins and releases its owned dispatcher. */
import { Context } from '@deepseek-ai/cordis'
import { Dispatcher, getGlobalDispatcher, setGlobalDispatcher } from 'undici'
import { afterEach, expect, it, vi } from 'vitest'
import { createRouteDispatcher } from '@deepseek-ai/dsh-http-proxy'
import { apply, Config } from '../src/transport-plugin.ts'

vi.mock('@deepseek-ai/dsh-http-proxy', () => ({ createRouteDispatcher: vi.fn() }))

class TestDispatcher extends Dispatcher {
  readonly dispatches: string[] = []
  readonly closed = vi.fn()
  override dispatch(options: Dispatcher.DispatchOptions): boolean {
    this.dispatches.push(String(options.origin))
    return true
  }
  override async close(): Promise<void> { this.closed() }
}

const original = getGlobalDispatcher()
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  setGlobalDispatcher(original)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('routes the enterprise origin and restores the previous dispatcher on unload', async () => {
  const fallback = new TestDispatcher()
  const transport = new TestDispatcher()
  setGlobalDispatcher(fallback)
  vi.mocked(createRouteDispatcher).mockResolvedValue(transport)
  const ctx = new Context()
  contexts.push(ctx)
  const plugin = ctx.plugin({ apply, Config }, { origins: ['https://issuer.example'], ecdhCurve: 'X25519:prime256v1' })
  await plugin.await()
  const dispatcher = getGlobalDispatcher()
  dispatcher.dispatch({ origin: 'https://issuer.example', path: '/', method: 'GET' }, {})
  dispatcher.dispatch({ origin: 'https://other.example', path: '/', method: 'GET' }, {})
  expect(transport.dispatches).toEqual(['https://issuer.example'])
  expect(fallback.dispatches).toEqual(['https://other.example'])
  await plugin.dispose()
  expect(getGlobalDispatcher()).toBe(fallback)
  expect(transport.closed).toHaveBeenCalledOnce()
  expect(fallback.closed).not.toHaveBeenCalled()
})

it('passes launch proxy settings and leaves a replacement dispatcher installed on unload', async () => {
  vi.stubEnv('HTTPS_PROXY', 'http://proxy.example:8080')
  vi.stubEnv('NO_PROXY', undefined)
  const transport = new TestDispatcher()
  const create = vi.mocked(createRouteDispatcher)
  create.mockResolvedValueOnce(transport)
  const ctx = new Context()
  contexts.push(ctx)
  const plugin = ctx.plugin({ apply, Config }, { origins: ['https://issuer.example'], ecdhCurve: 'P-256' })
  await plugin.await()
  const [environment, options] = create.mock.lastCall!
  expect(environment.get('HTTPS_PROXY')).toEqual({ value: 'http://proxy.example:8080' })
  expect(environment.get('NO_PROXY')).toBeUndefined()
  expect(options).toEqual({ ecdhCurve: 'P-256' })

  const replacement = new TestDispatcher()
  setGlobalDispatcher(replacement)
  await plugin.dispose()
  expect(getGlobalDispatcher()).toBe(replacement)
  expect(transport.closed).toHaveBeenCalledOnce()
  expect(replacement.closed).not.toHaveBeenCalled()
})

it.each(['http://issuer.example', 'https://issuer.example/account'])(
  'rejects the non-origin setting %s before installing a dispatcher',
  async (value) => {
    const create = vi.mocked(createRouteDispatcher)
    create.mockClear()
    const ctx = new Context()
    contexts.push(ctx)
    await expect(apply(ctx, { origins: ['https://valid.example', value], ecdhCurve: 'P-256' }))
      .rejects.toThrow('Enterprise TLS transport requires exact HTTPS origins')
    expect(create).not.toHaveBeenCalled()
    expect(getGlobalDispatcher()).toBe(original)
  },
)
