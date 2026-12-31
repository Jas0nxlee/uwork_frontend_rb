/** Provider usage anchors pi-ai context estimation so replay keeps the configured output cap. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import * as LlmPiAi from '@deepseek-ai/dsh-llm-pi-ai'
import { assemble } from './assemble.ts'
import type { AssembledResult } from './assemble.ts'
import { closeMockServers, mockServer } from './mock-server.ts'
import type { MockServer } from './mock-server.ts'

const ROUTE = 'gateway'
const API = 'openai-completions'
const WINDOW_EDGE = 1_048_576
const CAP_EDGE = 65_536
const WINDOW_SMALL = 262_144
const CAP_SMALL = 8_192
/** Text whose pi-ai character estimate alone fills the 1,048,576-token window. */
const BIG_EDGE = 'x'.repeat((WINDOW_EDGE - 4_096) * 3.5)
/** Text whose pi-ai character estimate alone fills the 262,144-token window. */
const BIG_SMALL = 'x'.repeat((WINDOW_SMALL - 4_096) * 3.5)

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await closeMockServers()
  vi.unstubAllEnvs()
})

interface ScriptChunk {
  delta: Record<string, unknown>
  finishReason: string
  usage?: Record<string, unknown>
}

/** Chat Completions SSE frames for one streamed response. */
function frames(script: ScriptChunk): string[] {
  return [
    JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', ...script.delta }, finish_reason: null }] }),
    JSON.stringify({
      choices: [{ index: 0, delta: {}, finish_reason: script.finishReason }],
      ...script.usage === undefined ? {} : { usage: script.usage },
    }),
    '[DONE]',
  ]
}

function textEvents(text: string, usage?: Record<string, unknown>): string[] {
  return frames({ delta: { content: text }, finishReason: 'stop', ...usage === undefined ? {} : { usage } })
}

async function harness(server: MockServer, model: { id: string; contextWindow: number; maxTokens: number }): Promise<Context> {
  vi.stubEnv('PI_TEST_KEY', 'test-key')
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(LlmPiAi, {
    providers: {
      [ROUTE]: {
        apiKeyEnv: 'PI_TEST_KEY',
        api: API,
        baseURL: `${server.url}/v1`,
        compat: { maxTokensField: 'max_tokens' },
        models: [model],
      },
    },
  })
  return ctx
}

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

function replayOf(result: AssembledResult): Record<string, unknown> {
  const source = result.message.source
  if (source.kind !== 'model' || source.replayState === undefined) throw new Error('expected model replay state')
  return (source.replayState as { response: Record<string, unknown> }).response
}

interface UsageCounts {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}

function replayBlockType(type: ContentBlock['type']): 'text' | 'reasoning' | 'tool-call' {
  if (type === 'reasoning') return 'reasoning'
  if (type === 'tool-call') return 'tool-call'
  return 'text'
}

/** One historical assistant message with an optional recorded usage anchor. */
function historicalAssistant(
  model: string,
  content: ContentBlock[],
  usage?: UsageCounts,
  stopReason = 'stop',
) {
  return createAssistantMessage({
    content,
    source: {
      provider: ROUTE,
      model,
      replayState: {
        response: {
          kind: 'pi-ai',
          version: 2,
          api: API,
          provider: ROUTE,
          model,
          stopReason,
          ...usage === undefined ? {} : { usage },
        },
        blocks: content.map(block => ({ type: replayBlockType(block.type) })),
      },
    },
  })
}

function wireRequest(server: MockServer, index: number): Record<string, unknown> {
  const request = server.requests[index]
  if (typeof request !== 'object' || request === null) throw new Error(`missing request ${index}`)
  return request as Record<string, unknown>
}

describe('pi-ai replay usage anchor', () => {
  it('keeps max_tokens at the configured cap on the 1,048,576-token route after one provider response', async () => {
    const model = { id: 'acme-edge', contextWindow: WINDOW_EDGE, maxTokens: CAP_EDGE }
    const server = await mockServer([
      { events: textEvents('first', { prompt_tokens: 505_000, completion_tokens: 10 }) },
      { events: textEvents('second', { prompt_tokens: 505_020, completion_tokens: 5 }) },
    ])
    const ctx = await harness(server, model)
    const question = userMessage(BIG_EDGE)
    const first = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [question] })
    // With no provider usage anchor yet, the character estimate fills the
    // window and pi-ai clamps the output cap to one token.
    expect(wireRequest(server, 0)['max_tokens']).toBe(1)
    expect(first.finish).toEqual({ kind: 'stop' })
    const firstUsage = replayOf(first)['usage']
    expect(firstUsage).toEqual({ input: 505_000, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 505_010 })

    const second = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [question, first.message, userMessage('continue')],
    })
    expect(second.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 1)['max_tokens']).toBe(CAP_EDGE)
  })

  it('recovers an old session after one real response writes usage', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([
      { events: frames({
        delta: { reasoning_content: 'truncated reasoning' },
        finishReason: 'length',
        usage: { prompt_tokens: 126_000, completion_tokens: 16 },
      }) },
      { events: textEvents('recovered', { prompt_tokens: 126_020, completion_tokens: 4 }) },
    ])
    const ctx = await harness(server, model)
    const question = userMessage(BIG_SMALL)
    // An old replay state written before usage was persisted has no anchor.
    const legacy = historicalAssistant(model.id, [{ type: 'text', text: 'partial' }])
    const first = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [question, legacy, userMessage('continue')],
    })
    expect(first.finish).toEqual({ kind: 'max-tokens' })
    expect(wireRequest(server, 0)['max_tokens']).toBe(1)
    expect(first.usage).toEqual({ inputTokens: 126_000, outputTokens: 16, totalTokens: 126_016 })
    expect(replayOf(first)['stopReason']).toBe('length')
    expect(replayOf(first)['usage']).toEqual({ input: 126_000, output: 16, cacheRead: 0, cacheWrite: 0, totalTokens: 126_016 })

    const second = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [question, legacy, userMessage('continue'), first.message, userMessage('continue again')],
    })
    expect(second.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 1)['max_tokens']).toBe(CAP_SMALL)
  })

  it('preserves an explicit request max_tokens once a usage anchor exists', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([
      { events: textEvents('first', { prompt_tokens: 126_000, completion_tokens: 10 }) },
      { events: textEvents('second', { prompt_tokens: 126_020, completion_tokens: 4 }) },
    ])
    const ctx = await harness(server, model)
    const question = userMessage(BIG_SMALL)
    const first = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [question], maxTokens: 2_048 })
    expect(wireRequest(server, 0)['max_tokens']).toBe(1)
    const second = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [question, first.message, userMessage('continue')],
      maxTokens: 2_048,
    })
    expect(second.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 1)['max_tokens']).toBe(2_048)
  })

  it('anchors a long reasoning history with provider usage', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([{ events: textEvents('answer', { prompt_tokens: 126_020, completion_tokens: 4 }) }])
    const ctx = await harness(server, model)
    const reasoning = 'r'.repeat(40_000)
    const history = [
      userMessage(BIG_SMALL),
      historicalAssistant(
        model.id,
        [{ type: 'reasoning', text: reasoning }, { type: 'text', text: 'answer' }],
        { input: 126_000, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 126_010 },
      ),
      userMessage('next'),
    ]
    const result = await assemble(ctx, { provider: ROUTE, model: model.id, messages: history })
    expect(result.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 0)['max_tokens']).toBe(CAP_SMALL)
  })

  it('keeps the old fallback for replay state without usage', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([{ events: textEvents('answer', { prompt_tokens: 3, completion_tokens: 1 }) }])
    const ctx = await harness(server, model)
    const result = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [
        userMessage(BIG_SMALL),
        historicalAssistant(model.id, [{ type: 'text', text: 'partial' }]),
        userMessage('continue'),
      ],
    })
    expect(result.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 0)['max_tokens']).toBe(1)
  })

  it('reports a real length stop and anchors the following request', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([
      { events: frames({
        delta: { content: 'partial' },
        finishReason: 'length',
        usage: { prompt_tokens: 100, completion_tokens: 8_192 },
      }) },
      { events: textEvents('next', { prompt_tokens: 8_300, completion_tokens: 4 }) },
    ])
    const ctx = await harness(server, model)
    const first = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [userMessage('hi')] })
    expect(first.finish).toEqual({ kind: 'max-tokens' })
    expect(replayOf(first)['stopReason']).toBe('length')
    expect(replayOf(first)['usage']).toEqual({ input: 100, output: 8_192, cacheRead: 0, cacheWrite: 0, totalTokens: 8_292 })

    const second = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [userMessage('hi'), first.message, userMessage('continue')],
    })
    expect(second.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 1)['max_tokens']).toBe(CAP_SMALL)
  })

  it('persists provider usage on a normal stop and on a tool-call finish', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([
      { events: textEvents('hello', { prompt_tokens: 3, completion_tokens: 1 }) },
      { events: frames({
        delta: {
          tool_calls: [{
            index: 0,
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: '{}' },
          }],
        },
        finishReason: 'tool_calls',
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }) },
    ])
    const ctx = await harness(server, model)
    const stopped = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [userMessage('hi')] })
    expect(stopped.finish).toEqual({ kind: 'stop' })
    expect(replayOf(stopped)['usage']).toEqual({ input: 3, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 4 })

    const called = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [userMessage('call it')] })
    expect(called.finish).toEqual({ kind: 'tool-calls' })
    expect(replayOf(called)['usage']).toEqual({ input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 })
  })

  it('persists the pi-ai usage decomposition with cache and reasoning tokens', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([{ events: frames({
      delta: { reasoning_content: 'think', content: 'answer' },
      finishReason: 'stop',
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 10 },
        completion_tokens_details: { reasoning_tokens: 5 },
      },
    }) }])
    const ctx = await harness(server, model)
    const result = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [userMessage('hi')] })
    expect(result.finish).toEqual({ kind: 'stop' })
    // pi-ai counts cache reads and writes separately and folds reasoning into
    // output, so the restored anchor equals the provider context count.
    expect(replayOf(result)['usage']).toEqual({
      input: 60, output: 20, cacheRead: 30, cacheWrite: 10, totalTokens: 120,
    })
  })

  it('stores no usage when the provider reports none', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([{ events: textEvents('hello') }])
    const ctx = await harness(server, model)
    const result = await assemble(ctx, { provider: ROUTE, model: model.id, messages: [userMessage('hi')] })
    expect(result.finish).toEqual({ kind: 'stop' })
    expect(replayOf(result)).not.toHaveProperty('usage')
  })

  it('degrades one malformed usage without failing the request', async () => {
    const model = { id: 'acme-small', contextWindow: WINDOW_SMALL, maxTokens: CAP_SMALL }
    const server = await mockServer([{ events: textEvents('hello', { prompt_tokens: 3, completion_tokens: 1 }) }])
    const ctx = await harness(server, model)
    const malformed = historicalAssistant(model.id, [{ type: 'text', text: 'partial' }], {
      input: 3, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: -5,
    })
    const result = await assemble(ctx, {
      provider: ROUTE,
      model: model.id,
      messages: [userMessage('hi'), malformed, userMessage('continue')],
    })
    expect(result.finish).toEqual({ kind: 'stop' })
    expect(wireRequest(server, 0)).toMatchObject({
      messages: [
        { role: 'user' },
        { role: 'assistant', content: 'partial' },
        { role: 'user' },
      ],
    })
  })
})
