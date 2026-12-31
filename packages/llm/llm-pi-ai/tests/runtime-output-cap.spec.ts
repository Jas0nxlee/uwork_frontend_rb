/** Compare the final Chat Completions requests with and without runtime output fitting. */

import { afterEach, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createMessage, createToolResultMessage, createUserMessage, ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, type PiAiChatCompletionsPolicy } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles } from '../src/config.ts'
import { assemble } from './assemble.ts'
import { memoryAuth } from './auth-double.ts'
import { closeMockServers, mockServer, textEvents } from './mock-server.ts'

afterEach(closeMockServers)

const contextWindow = 1_048_576
const maxTokens = 65_536
const request = {
  provider: 'gateway', model: 'chat', reasoningEffort: ReasoningEffortId('max'),
  tools: [{ name: 'read', description: 'Read a record', parameters: { type: 'object', properties: {} } }],
  temperature: 0.4,
}
const runtimeCap = { useRuntimeOutputCap: true }

async function runtime(baseURL: string, policy: PiAiChatCompletionsPolicy) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  const profiles = resolveProfiles({ gateway: {
    api: 'openai-completions', baseURL,
    compat: { thinkingFormat: 'deepseek', supportsReasoningEffort: true, maxTokensField: 'max_tokens' },
    models: [
      { id: 'chat', contextWindow, maxTokens, reasoningEfforts: { low: 'low', max: 'max' } },
      { id: 'inherited', contextWindow, reasoningEfforts: { low: 'low', max: 'max' } },
    ],
  } })
  ctx.effect(() => ctx.llm.registerAdapter(['gateway'], new PiAiAdapter({
    profiles: () => profiles, auth: memoryAuth(), resolveApiKey: () => Promise.resolve('test-key'),
    chatCompletionsPolicy: () => policy,
  })))
  return ctx
}

function user(text: string) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

it('keeps the configured cap across long replay while preserving Max, thinking and tool calls', async () => {
  const thinking = 'plan'.repeat(1024)
  const toolEvents = [
    JSON.stringify({ choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: thinking } }] }),
    JSON.stringify({ choices: [{ index: 0, delta: {
      tool_calls: [{ index: 0, id: 'call', type: 'function', function: { name: 'read', arguments: '{}' } }],
    }, finish_reason: 'tool_calls' }] }),
    '[DONE]',
  ]
  const server = await mockServer([{ events: toolEvents }, { events: textEvents }, { events: textEvents }])
  const ordinary = await runtime(server.url, {})
  const selected = await runtime(server.url, runtimeCap)
  const messages: Message[] = [user('Read all records')]
  const { message } = await assemble(ordinary, { ...request, messages })
  if (message.role !== 'assistant') throw new Error('Expected an assistant tool call')
  // 3.5 MiB of history fills the SDK estimate but leaves room for the entire runtime cap.
  for (let index = 0; index < 128; index++) {
    const callId = ToolCallId(`call_${index}`)
    const content = message.content.map(block => block.type === 'tool-call' ? { ...block, id: callId } : block)
    messages.push(createMessage({ role: 'assistant', source: message.source, content }))
    messages.push(createToolResultMessage({ callId, content: [{ type: 'text', text: 'r'.repeat(24 * 1024) }], isError: false }))
  }
  await assemble(ordinary, { ...request, messages })
  await assemble(selected, { ...request, messages })
  const [, baseline, fitted] = server.requests
  if (typeof baseline !== 'object' || baseline === null) throw new Error('Missing baseline request')
  expect(baseline).toMatchObject({ max_tokens: 1, reasoning_effort: 'max', thinking: { type: 'enabled' } })
  expect(fitted).toEqual({ ...baseline, max_tokens: maxTokens })
  expect(fitted).toHaveProperty('messages.1.reasoning_content', thinking)
  expect(fitted).toHaveProperty('messages.1.tool_calls.0.function.name', 'read')
})

it('sends the reduced runtime cap that the compaction listener receives on truncation', async () => {
  const server = await mockServer([{ events: ['{"choices":[{"index":0,"delta":{},"finish_reason":"length"}]}', '[DONE]'] }])
  const ctx = await runtime(server.url, runtimeCap)
  const messages = [user('x'.repeat((contextWindow - maxTokens) * 4))]
  const { finish } = await assemble(ctx, { ...request, messages })
  if (finish.kind !== 'max-tokens') throw new Error('Expected an output limit')
  expect(finish.maxTokens).toBeGreaterThan(1)
  expect(finish.maxTokens).toBeLessThan(maxTokens)
  expect(server.requests[0]).toMatchObject({ max_tokens: finish.maxTokens })
})

it.each([[512, 512], [maxTokens * 2, maxTokens]])('bounds a caller cap of %i by the model maximum', async (requested, expected) => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await runtime(server.url, runtimeCap)
  await assemble(ctx, { ...request, messages: [user('Reply')], maxTokens: requested })
  expect(server.requests[0]).toMatchObject({ max_tokens: expected, reasoning_effort: 'max' })
})

it('uses the selected low effort and the smaller summary budget together', async () => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await runtime(server.url, { ...runtimeCap, reasoningEffort: 'low' })
  await assemble(ctx, { ...request, messages: [user('Summarize')], maxTokens: 8192 })
  expect(server.requests[0]).toMatchObject({ max_tokens: 8192, thinking: { type: 'enabled' }, reasoning_effort: 'low' })
})

it('keeps the endpoint default when the caller selects no effort', async () => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await runtime(server.url, runtimeCap)
  await assemble(ctx, { provider: request.provider, model: request.model, messages: [user('Reply')] })
  expect(server.requests[0]).toMatchObject({ max_tokens: maxTokens })
  expect(server.requests[0]).not.toHaveProperty('reasoning_effort')
  expect(server.requests[0]).not.toHaveProperty('thinking')
})

it('rejects a policy effort the model does not support before dispatch', async () => {
  const server = await mockServer([])
  const ctx = await runtime(server.url, { ...runtimeCap, reasoningEffort: 'xhigh' })
  const { finish } = await assemble(ctx, { ...request, messages: [user('Summarize')] })
  expect(finish).toMatchObject({ kind: 'error', failure: { code: 'UNSUPPORTED_REASONING_EFFORT' } })
  expect(server.requests).toHaveLength(0)
})

it('leaves SDK fitting in place when the profile supplies no model maximum', async () => {
  const server = await mockServer([{ events: textEvents }])
  const ctx = await runtime(server.url, runtimeCap)
  await assemble(ctx, { ...request, model: 'inherited', messages: [user('x'.repeat(contextWindow * 4))], maxTokens })
  expect(server.requests[0]).toMatchObject({ max_tokens: 1 })
})
