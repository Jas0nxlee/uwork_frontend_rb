import { describe, expect, it, vi } from 'vitest'
import type { AttachmentId, ImageVariantId } from '@deepseek-ai/dsh-attachment'
import type { AttachmentStore, ImageAttachmentRef, ImageRequestTarget, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import { createToolResultMessage, createUserMessage, type ToolCallId, CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, createMessage, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { ContentBlock, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { AssistantMessage, AssistantMessageEvent, Usage } from '@earendil-works/pi-ai'
import { transformMessages } from '@earendil-works/pi-ai/api/transform-messages'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { calculateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { toPiContext } from '../src/context.ts'
import { toPiReplayState } from '../src/replay.ts'
import { mapStopReason, mapUsage, toStreamChunks } from '../src/stream.ts'
import { brandString } from '@deepseek-ai/dsh-brand'

function usage(input = 0, output = 0, cacheRead = 0, cacheWrite = 0): Usage {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  }
}

function assistant(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: 'openai-completions',
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    usage: usage(),
    stopReason: 'stop',
    timestamp: 0,
    ...overrides,
  }
}

async function* feed(...events: AssistantMessageEvent[]): AsyncGenerator<AssistantMessageEvent> {
  for (const event of events) yield event
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = []
  for await (const chunk of stream) out.push(chunk)
  return out
}

function requestVersion(ref: ImageAttachmentRef): RequestImageAttachment {
  return {
    variantId: brandString<ImageVariantId>(`sha256:${'e'.repeat(64)}`),
    attachment: ref,
    data: Uint8Array.of(1, 2, 3),
    mediaType: ref.mediaType,
    bytes: 3,
    width: ref.width,
    height: ref.height,
    depth: 'uchar',
    space: 'srgb',
    hasAlpha: true,
  }
}

function attachmentStore(readImageRequest: (
  ref: ImageAttachmentRef,
  policy: ImageRequestTarget,
  signal?: AbortSignal,
) => Promise<RequestImageAttachment>): AttachmentStore {
  return { readImageRequest, imageHostPath: () => undefined } as unknown as AttachmentStore
}

function imageContext(attachments: AttachmentStore) {
  return { attachments, resolveImageAccess: () => undefined }
}

describe('toPiContext', () => {
  it('maps system prompt, user text, and tools', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      system: 'be helpful',
      messages: [createUserMessage({
        content: [{ type: 'text', text: 'hi' }],
        source: { kind: 'test' },
      })],
      tools: [{ name: 'f', description: 'F', parameters: { type: 'object', properties: {} } }],
    })
    expect(context).toEqual({
      systemPrompt: 'be helpful',
      tools: [{ name: 'f', description: 'F', parameters: { type: 'object', properties: {} } }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 0 }],
    })
  })

  it('omits empty tools and absent system prompt', () => {
    const context = toPiContext({ provider: 'deepseek', model: 'm', messages: [], tools: [] })
    expect(context).toEqual({ messages: [] })
  })

  it('resolves durable image references into native pi-ai image content', async () => {
    const attachment = {
      attachmentId: brandString<AttachmentId>(`sha256:${'a'.repeat(64)}`),
      mediaType: 'image/png' as const,
      bytes: 3,
      width: 1,
      height: 1,
    }
    const readImageRequest = vi.fn((value: ImageAttachmentRef, _target: ImageRequestTarget) => (
      Promise.resolve(requestVersion(value))
    ))
    const context = await toPiContext({
      provider: 'openai',
      model: 'gpt-4.1',
      messages: [createUserMessage({
        content: [{ type: 'text', text: 'describe' }, { type: 'image', attachment }],
        source: { kind: 'test' },
      })],
    }, imageContext(attachmentStore(readImageRequest)))

    expect(readImageRequest).toHaveBeenCalledWith(
      attachment,
      { width: 1, height: 1, maxImageBytes: 1024 * 1024, imageTargetBytes: 1024 * 1024 },
      undefined,
    )
    expect(context.messages[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'describe' },
        { type: 'text', text: expect.stringContaining(`Image ${attachment.attachmentId}`) as string },
        { type: 'image', data: 'AQID', mimeType: 'image/png' },
      ],
      timestamp: 0,
    })
  })

  it('limits a tool image and preserves text order when no route policy is supplied', async () => {
    const attachment = {
      attachmentId: brandString<AttachmentId>(`sha256:${'c'.repeat(64)}`),
      mediaType: 'image/png' as const,
      bytes: 3,
      width: 430,
      height: 8192,
    }
    const readImageRequest = (value: ImageAttachmentRef, target: ImageRequestTarget) =>
      Promise.resolve({ ...requestVersion(value), width: target.width, height: target.height })
    const context = await toPiContext({
      provider: 'openai',
      model: 'gpt-4.1',
      messages: [createToolResultMessage({
        callId: brandString<ToolCallId>('outer'),
        content: [
          { type: 'text', text: 'before' },
          { type: 'text', text: 'middle' },
          { type: 'image', attachment },
          { type: 'text', text: 'after' },
        ],
        isError: false,
      })],
    }, imageContext(attachmentStore(readImageRequest)))

    expect(context.messages).toEqual([{
      role: 'toolResult',
      toolCallId: 'outer',
      toolName: 'unknown',
      content: [
        { type: 'text', text: 'before' },
        { type: 'text', text: 'middle' },
        { type: 'text', text: expect.stringContaining(`Image ${attachment.attachmentId}; request preview 105x2000px`) as string },
        { type: 'image', data: 'AQID', mimeType: 'image/png' },
        { type: 'text', text: 'after' },
      ],
      isError: false,
      timestamp: 0,
    }])
  })

  it('rejects structured image history when no durable resolver is supplied', () => {
    expect(() => toPiContext({
      provider: 'openai', model: 'gpt-4.1',
      messages: [createUserMessage({
        content: [{
          type: 'image',
          attachment: {
            attachmentId: brandString<AttachmentId>(`sha256:${'b'.repeat(64)}`),
            mediaType: 'image/png', bytes: 1, width: 1, height: 1,
          },
        }],
        source: { kind: 'test' },
      })],
    })).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTENT' }))
  })

  it('maps assistant text/reasoning/tool-call blocks', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'hmm' },
          { type: 'text', text: 'calling' },
          { type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'f', arguments: '{"a":1}' },
        ],
        source: { kind: 'model', provider: 'deepseek', model: 'm' },
      })],
    })
    const message = context.messages[0] as AssistantMessage
    expect(message.role).toBe('assistant')
    expect(message.stopReason).toBe('toolUse')
    expect(message.content).toEqual([
      { type: 'thinking', thinking: 'hmm' },
      { type: 'text', text: 'calling' },
      { type: 'toolCall', id: 'c1', name: 'f', arguments: { a: 1 } },
    ])
  })

  it('marks tool-call-free assistant messages with stopReason stop', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant', content: [{ type: 'text', text: 'done' }],
        source: { kind: 'model', provider: 'deepseek', model: 'm' },
      })],
    })
    expect((context.messages[0] as AssistantMessage).stopReason).toBe('stop')
  })

  it('preserves provider and model for foreign assistant messages without replay state', () => {
    const context = toPiContext({
      provider: 'openai',
      model: 'new-model',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: { kind: 'model', provider: 'deepseek', model: 'old-model' },
      })],
    })
    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      api: 'dsh-foreign',
      provider: 'deepseek',
      model: 'old-model',
    })
  })

  it('parses malformed tool-call arguments to {}', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'f', arguments: '{broken' }],
        source: { kind: 'model', provider: 'deepseek', model: 'm' },
      })],
    })
    const message = context.messages[0] as AssistantMessage
    expect(message.content[0]).toEqual({ type: 'toolCall', id: 'c1', name: 'f', arguments: {} })
  })

  it('parses non-object argument JSON (arrays, scalars) to {}', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'f', arguments: '[1,2]' }],
        source: { kind: 'model', provider: 'deepseek', model: 'm' },
      })],
    })
    expect((context.messages[0] as AssistantMessage).content[0]).toMatchObject({ arguments: {} })
  })

  it('recovers toolName for tool results from the preceding assistant call', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [
        createMessage({
          role: 'assistant',
          content: [{ type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'get_weather', arguments: '{}' }],
          source: { kind: 'model', provider: 'deepseek', model: 'm' },
        }),
        createToolResultMessage({
          callId: brandString<ToolCallId>('c1'),
          content: [
            { type: 'text', text: 'Sunny' },
            { type: 'text', text: '!' },
            { type: 'chart', data: 'ignored' } as unknown as ContentBlock,
          ],
          isError: false,
        }),
      ],
    })
    expect(context.messages[1]).toEqual({
      role: 'toolResult',
      toolCallId: 'c1',
      toolName: 'get_weather',
      content: [{ type: 'text', text: 'Sunny' }, { type: 'text', text: '!' }],
      isError: false,
      timestamp: 0,
    })
  })

  it('labels unmatched tool results with toolName unknown and keeps isError', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createToolResultMessage({ callId: brandString<ToolCallId>('zz'), content: [], isError: true })],
    })
    expect(context.messages[0]).toMatchObject({
      role: 'toolResult',
      toolName: 'unknown',
      isError: true,
      content: [{ type: 'text', text: '(no output)' }],
    })
  })

  it('preserves the leading system message ahead of user text and tool results', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [
        createMessage({
          role: 'system', content: [{ type: 'text', text: 'rule' }],
          source: { kind: 'system-prompt' },
        }),
        createUserMessage({
          content: [{ type: 'text', text: 'note' }],
          source: { kind: 'model', provider: 'deepseek', model: 'm' },
        }),
        createToolResultMessage({
          callId: brandString<ToolCallId>('c1'),
          content: [{ type: 'text', text: 'ok' }],
          isError: false,
        }),
      ],
    })
    expect(context.systemPrompt).toBe('rule')
    expect(context.messages.map(message => message.role)).toEqual(['user', 'toolResult'])
  })

  it('skips plugin-added (unknown) blocks in assistant content', () => {
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [
          { type: 'chart', data: 'x' } as unknown as ContentBlock,
          { type: 'text', text: 'visible' },
        ],
        source: { kind: 'model', provider: 'deepseek', model: 'm' },
      })],
    })
    expect((context.messages[0] as AssistantMessage).content).toEqual([{ type: 'text', text: 'visible' }])
  })

  it('recombines durable content with pi-ai replay metadata across target providers and models', () => {
    const state = toPiReplayState(assistant({
      api: 'openai-responses',
      provider: 'openai',
      model: 'gpt-5',
      responseModel: 'gpt-5-2026-01-01',
      responseId: 'resp_123',
      stopReason: 'toolUse',
      content: [
        { type: 'thinking', thinking: 'private reasoning', thinkingSignature: 'think-sig', redacted: true },
        { type: 'text', text: 'calling', textSignature: 'text-sig' },
        { type: 'toolCall', id: 'c1', name: 'f', arguments: { a: 1 }, thoughtSignature: 'tool-sig', namespace: 'functions' },
      ],
    }))
    const context = toPiContext({
      provider: 'anthropic',
      model: 'claude-next',
      messages: [createMessage({
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'private reasoning' },
          { type: 'text', text: 'calling' },
          { type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'f', arguments: '{"a":1}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: 'openai', model: 'gpt-5', replayState: state },
        },
      })],
    })

    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      api: 'openai-responses',
      provider: 'openai',
      model: 'gpt-5',
      responseModel: 'gpt-5-2026-01-01',
      responseId: 'resp_123',
      stopReason: 'toolUse',
      content: [
        { type: 'thinking', thinking: 'private reasoning', thinkingSignature: 'think-sig', redacted: true },
        { type: 'text', text: 'calling', textSignature: 'text-sig' },
        { type: 'toolCall', id: 'c1', name: 'f', arguments: { a: 1 }, thoughtSignature: 'tool-sig', namespace: 'functions' },
      ],
    })
  })

  it.each(['high', ''])('preserves provider thinking level %j through durable projection and replay', (providerThinkingLevel) => {
    const state = toPiReplayState(assistant({
      api: 'anthropic-messages',
      provider: 'anthropic',
      model: 'claude-opus-5',
      providerThinkingLevel,
      content: [{ type: 'text', text: 'done' }],
    }))
    expect(state).toEqual({
      response: {
        kind: 'pi-ai',
        version: 2,
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-opus-5',
        providerThinkingLevel,
        stopReason: 'stop',
      },
      blocks: [{ type: 'text' }],
    })
    const replayState: unknown = JSON.parse(JSON.stringify(state))
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'anthropic',
      model: 'claude-opus-5',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: { kind: 'model', provider: 'anthropic', model: 'claude-opus-5', replayState },
      })],
    }, undefined, onDegrade)
    expect(context.messages[0]).toMatchObject({
      api: 'anthropic-messages',
      providerThinkingLevel,
      content: [{ type: 'text', text: 'done' }],
    })
    expect(onDegrade).not.toHaveBeenCalled()
  })

  it('replays saved v2 Anthropic alias metadata with the requested model and signed thinking', () => {
    const requestedModel = 'claude-haiku-4-5'
    const responseModel = 'claude-haiku-4-5-20251001'
    const replayState = {
      response: {
        kind: 'pi-ai', version: 2, api: 'anthropic-messages', provider: 'anthropic',
        model: requestedModel, responseModel, stopReason: 'stop',
      },
      blocks: [{ type: 'reasoning', thinkingSignature: 'saved-signature' }],
    }
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'anthropic', model: requestedModel,
      messages: [createMessage({
        role: 'assistant', content: [{ type: 'reasoning', text: 'saved reasoning' }],
        source: { kind: 'model', provider: 'anthropic', model: requestedModel, replayState },
      })],
    }, undefined, onDegrade)
    const model = getBuiltinModels('anthropic').find(candidate => candidate.id === requestedModel)
    if (model === undefined) throw new Error('missing Anthropic catalog model')
    expect(onDegrade).not.toHaveBeenCalled()
    expect(context.messages[0]).toMatchObject({ model: requestedModel, responseModel })
    expect(transformMessages(context.messages, model)[0]).toMatchObject({
      content: [{ type: 'thinking', thinking: 'saved reasoning', thinkingSignature: 'saved-signature' }],
    })
  })

  it('replays all native block kinds when optional metadata is absent', () => {
    const state = toPiReplayState(assistant({
      content: [
        { type: 'thinking', thinking: 'private reasoning' },
        { type: 'text', text: 'calling' },
        { type: 'toolCall', id: 'c1', name: 'f', arguments: { a: 1 } },
      ],
    }))
    const context = toPiContext({
      provider: 'deepseek',
      model: 'new-model',
      messages: [createMessage({
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'private reasoning' },
          { type: 'text', text: 'calling' },
          { type: 'tool-call', id: brandString<ToolCallId>('c1'), name: 'f', arguments: '{"a":1}' },
        ],
        source: {
          kind: 'model',
          ...{ provider: 'deepseek', model: 'deepseek-v4-flash', replayState: state },
        },
      })],
    })

    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'private reasoning' },
        { type: 'text', text: 'calling' },
        { type: 'toolCall', id: 'c1', name: 'f', arguments: { a: 1 } },
      ],
    })
    expect(context.messages[0]).not.toHaveProperty('responseModel')
    expect(context.messages[0]).not.toHaveProperty('responseId')
    expect(state.response).not.toHaveProperty('providerThinkingLevel')
    expect(context.messages[0]).not.toHaveProperty('providerThinkingLevel')
  })

  it('records and restores the provider usage that anchors pi-ai context estimates', () => {
    const state = toPiReplayState(assistant({
      content: [{ type: 'text', text: 'done' }],
      usage: usage(60, 20, 30, 10),
    }))
    expect(state).toEqual({
      response: {
        kind: 'pi-ai',
        version: 2,
        api: 'openai-completions',
        provider: 'deepseek',
        model: 'deepseek-v4-flash',
        stopReason: 'stop',
        usage: { input: 60, output: 20, cacheRead: 30, cacheWrite: 10, totalTokens: 120 },
      },
      blocks: [{ type: 'text' }],
    })
    const replayState: unknown = JSON.parse(JSON.stringify(state))
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash', replayState },
      })],
    }, undefined, onDegrade)
    expect(onDegrade).not.toHaveBeenCalled()
    expect((context.messages[0] as AssistantMessage).usage).toEqual({
      input: 60,
      output: 20,
      cacheRead: 30,
      cacheWrite: 10,
      totalTokens: 120,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    })
  })

  it('replays zero usage for a legacy replay state without usage counts', () => {
    const replayState = {
      response: validResponse,
      blocks: [{ type: 'text' }],
    }
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash', replayState },
      })],
    }, undefined, onDegrade)
    expect(onDegrade).not.toHaveBeenCalled()
    expect((context.messages[0] as AssistantMessage).usage).toEqual(usage())
  })

  it('replays usage counts that reproduce the original pi-ai context total', () => {
    const original = usage(60, 20, 30, 10)
    const state = toPiReplayState(assistant({ content: [{ type: 'text', text: 'done' }], usage: original }))
    const replayState: unknown = JSON.parse(JSON.stringify(state))
    const context = toPiContext({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash', replayState },
      })],
    })
    const restored = (context.messages[0] as AssistantMessage).usage
    expect(calculateContextTokens(restored)).toBe(calculateContextTokens(original))
    expect(calculateContextTokens(restored)).toBe(120)
  })

  it('records no usage when any provider count cannot be persisted', () => {
    for (const malformed of [
      { ...usage(10, 5), input: -1 },
      { ...usage(10, 5), output: 1.5 },
      { ...usage(10, 5), cacheRead: Number.POSITIVE_INFINITY },
      { ...usage(10, 5), totalTokens: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      const state = toPiReplayState(assistant({ content: [{ type: 'text', text: 'done' }], usage: malformed }))
      expect(state.response).not.toHaveProperty('usage')
    }
    // A reported total keeps the anchor even when the fields alone hold no context count.
    const totalOnly = toPiReplayState(assistant({
      content: [{ type: 'text', text: 'done' }],
      usage: { ...usage(0, 0), totalTokens: 7 },
    }))
    expect(totalOnly.response).toMatchObject({
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 7 },
    })
  })

  it('degrades unsupported replay-state versions to provider-neutral history', () => {
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: {
          kind: 'model',
          ...{
            provider: 'deepseek',
            model: 'old',
            replayState: { response: { kind: 'pi-ai', version: 3 }, blocks: [] },
          },
        },
      })],
    }, undefined, onDegrade)
    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      api: 'dsh-foreign',
      provider: 'deepseek',
      model: 'old',
      content: [{ type: 'text', text: 'done' }],
    })
    expect(onDegrade).toHaveBeenCalledWith(expect.stringContaining('unsupported version 3'))
  })

  it('degrades the flat pre-envelope replay state a legacy session log carries', () => {
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: {
          kind: 'model',
          ...{
            provider: 'deepseek',
            model: 'deepseek-v4-flash',
            replayState: {
              kind: 'pi-ai',
              version: 1,
              api: 'openai-completions',
              provider: 'deepseek',
              model: 'deepseek-v4-flash',
              stopReason: 'stop',
              blocks: [{ type: 'text' }],
            },
          },
        },
      })],
    }, undefined, onDegrade)
    expect(context.messages[0]).toMatchObject({ role: 'assistant', api: 'dsh-foreign' })
    expect(onDegrade).toHaveBeenCalledWith(expect.stringContaining('expected a response object'))
  })

  it('degrades replay metadata whose blocks do not match the durable content', () => {
    const onDegrade = vi.fn()
    const state = toPiReplayState(assistant({ content: [{ type: 'text', text: 'done' }] }))
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'reasoning', text: 'done' }],
        source: {
          kind: 'model',
          ...{ provider: 'deepseek', model: 'deepseek-v4-flash', replayState: state },
        },
      })],
    }, undefined, onDegrade)
    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      api: 'dsh-foreign',
      content: [{ type: 'thinking', thinking: 'done' }],
    })
    expect(onDegrade).toHaveBeenCalledWith(expect.stringContaining('block 0 does not match assistant content'))
  })

  it('degrades replay metadata whose block count differs from durable content', () => {
    const onDegrade = vi.fn()
    const state = toPiReplayState(assistant())
    const context = toPiContext({
      provider: 'deepseek',
      model: 'm',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: {
          kind: 'model',
          ...{ provider: 'deepseek', model: 'deepseek-v4-flash', replayState: state },
        },
      })],
    }, undefined, onDegrade)
    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      api: 'dsh-foreign',
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      content: [{ type: 'text', text: 'done' }],
      stopReason: 'stop',
    })
    expect(onDegrade).toHaveBeenCalledWith(expect.stringContaining('block count does not match assistant content'))
  })

  const validResponse = {
    kind: 'pi-ai',
    version: 2,
    api: 'openai-completions',
    provider: 'deepseek',
    model: 'deepseek-v4-flash',
    stopReason: 'stop',
  }
  const validReplay = { response: validResponse, blocks: [{ type: 'text' }] }

  /** Convert with the given state and assert the message degraded to foreign with the given reason. */
  function expectDegraded(replayState: unknown, message: string): void {
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'deepseek',
      model: 'next-model',
      messages: [createMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'done' }],
        source: {
          kind: 'model',
          ...{ provider: 'deepseek', model: 'deepseek-v4-flash', replayState },
        },
      })],
    }, undefined, onDegrade)
    expect(context.messages[0]).toMatchObject({
      role: 'assistant',
      api: 'dsh-foreign',
      content: [{ type: 'text', text: 'done' }],
    })
    expect(onDegrade).toHaveBeenCalledWith(expect.stringContaining(message))
  }

  it.each([
    ['provider', { ...validReplay, response: { ...validResponse, provider: 'openai' } }],
    ['model', { ...validReplay, response: { ...validResponse, model: 'deepseek-v4-pro' } }],
  ])('degrades replay metadata whose %s differs from assistant source', (field, replayState) => {
    expectDegraded(replayState, `${field} does not match assistant source`)
  })

  it.each([
    ['number state', 1, 'expected a replay envelope'],
    ['null state', null, 'expected a replay envelope'],
    ['array state', [], 'expected a replay envelope'],
    ['missing response', { blocks: [] }, 'expected a response object'],
    ['array response', { ...validReplay, response: [] }, 'expected a response object'],
    ['unknown kind', { ...validReplay, response: { ...validResponse, kind: 'other' } }, 'unknown state kind'],
    ['non-string api', { ...validReplay, response: { ...validResponse, api: 1 } }, 'api must be a non-empty string'],
    ['empty provider', { ...validReplay, response: { ...validResponse, provider: '' } }, 'provider must be a non-empty string'],
    ['missing model', { ...validReplay, response: { ...validResponse, model: undefined } }, 'model must be a non-empty string'],
    ['unknown stop reason', { ...validReplay, response: { ...validResponse, stopReason: 'pause' } }, 'unknown stopReason'],
    ['non-string response model', { ...validReplay, response: { ...validResponse, responseModel: 1 } }, 'responseModel must be a string'],
    ['non-string response id', { ...validReplay, response: { ...validResponse, responseId: 1 } }, 'responseId must be a string'],
    ['non-string provider thinking level', { ...validReplay, response: { ...validResponse, providerThinkingLevel: 1 } }, 'providerThinkingLevel must be a string'],
    ['null provider thinking level', { ...validReplay, response: { ...validResponse, providerThinkingLevel: null } }, 'providerThinkingLevel must be a string'],
    ['non-string prefix digest', { ...validReplay, response: { ...validResponse, prefixDigest: 1 } }, 'prefixDigest must be a string'],
    ['null usage', { ...validReplay, response: { ...validResponse, usage: null } }, 'usage must be an object'],
    ['array usage', { ...validReplay, response: { ...validResponse, usage: [] } }, 'usage must be an object'],
    ['number usage', { ...validReplay, response: { ...validResponse, usage: 1 } }, 'usage must be an object'],
    ['negative usage input', {
      ...validReplay,
      response: { ...validResponse, usage: { input: -1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } },
    }, 'usage input must be a non-negative safe integer'],
    ['fractional usage output', {
      ...validReplay,
      response: { ...validResponse, usage: { input: 0, output: 1.5, cacheRead: 0, cacheWrite: 0, totalTokens: 0 } },
    }, 'usage output must be a non-negative safe integer'],
    ['missing usage cache read', {
      ...validReplay,
      response: { ...validResponse, usage: { input: 0, output: 0, cacheWrite: 0, totalTokens: 0 } },
    }, 'usage cacheRead must be a non-negative safe integer'],
    ['unsafe usage total', {
      ...validReplay,
      response: { ...validResponse, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: Number.MAX_SAFE_INTEGER + 1 } },
    }, 'usage totalTokens must be a non-negative safe integer'],
    ['missing blocks', { response: validResponse }, 'blocks must be an array'],
    ['non-array blocks', { ...validReplay, blocks: 'text' }, 'blocks must be an array'],
    ['number block', { ...validReplay, blocks: [1] }, 'block 0 must be an object'],
    ['null block', { ...validReplay, blocks: [null] }, 'block 0 must be an object'],
    ['array block', { ...validReplay, blocks: [[]] }, 'block 0 must be an object'],
    ['unknown block type', { ...validReplay, blocks: [{ type: 'audio' }] }, 'block 0 has an unknown type'],
    ['non-string namespace', { ...validReplay, blocks: [{ type: 'tool-call', namespace: 1 }] }, 'namespace must be a string'],
    ['non-string signature', { ...validReplay, blocks: [{ type: 'text', textSignature: 1 }] }, 'textSignature must be a string'],
    ['non-boolean redaction', { ...validReplay, blocks: [{ type: 'reasoning', redacted: 'yes' }] }, 'redacted must be boolean'],
  ])('degrades malformed replay state: %s', (_name, replayState, message) => {
    expectDegraded(replayState, message)
  })
})

describe('toStreamChunks', () => {
  it.each([
    ['claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
    ['claude-opus-5', 'kimi-for-coding'],
    ['claude-opus-5', undefined],
  ])('retains signed thinking for Anthropic request %s reported as %s', async (requestedModel, reportedModel) => {
    const native = assistant({
      api: 'anthropic-messages', provider: 'anthropic', model: requestedModel,
      ...reportedModel === undefined ? {} : { responseModel: reportedModel },
      providerThinkingLevel: 'high',
      content: [{ type: 'thinking', thinking: 'reason', thinkingSignature: 'signed' }],
    })
    const chunks = await collect(toStreamChunks(feed(
      { type: 'done', reason: 'stop', message: native },
    ), undefined, undefined, requestedModel))
    const finish = chunks.find(chunk => chunk.type === 'finish')
    const replayState: unknown = JSON.parse(JSON.stringify(finish?.replayState))
    expect(replayState).toMatchObject({ response: { model: requestedModel } })
    if (reportedModel === undefined) {
      expect(finish?.replayState?.response).not.toHaveProperty('responseModel')
    } else {
      expect(replayState).toMatchObject({ response: { responseModel: reportedModel } })
    }
    const onDegrade = vi.fn()
    const context = toPiContext({
      provider: 'anthropic', model: requestedModel,
      messages: [createMessage({
        role: 'assistant', content: [{ type: 'reasoning', text: 'reason' }],
        source: { kind: 'model', provider: 'anthropic', model: requestedModel, replayState },
      })],
    }, undefined, onDegrade)
    expect(onDegrade).not.toHaveBeenCalled()
    expect(context.messages[0]).toMatchObject({
      api: 'anthropic-messages', model: requestedModel, providerThinkingLevel: 'high',
      content: native.content,
    })
    const requested = getBuiltinModels('anthropic').find(model => model.id === requestedModel)
    if (requested === undefined) throw new Error('missing Anthropic catalog model')
    expect(transformMessages(context.messages, requested)[0]).toMatchObject({ content: native.content })
    expect(transformMessages(context.messages, { ...requested, id: 'other-model' })[0]).toMatchObject({
      content: [],
    })
  })

  const partialWithToolCall = assistant({
    content: [{ type: 'toolCall', id: 'call-1', name: 'f', arguments: {} }],
  })

  it('maps text events to text blocks', async () => {
    const done = assistant({ content: [{ type: 'text', text: 'hi' }], usage: usage(3, 2) })
    const chunks = await collect(toStreamChunks(feed(
      { type: 'start', partial: assistant() },
      { type: 'text_start', contentIndex: 0, partial: assistant() },
      { type: 'text_delta', contentIndex: 0, delta: 'hi', partial: assistant() },
      { type: 'text_end', contentIndex: 0, content: 'hi', partial: assistant() },
      { type: 'done', reason: 'stop', message: done },
    )))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'hi' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'hi' } },
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
      {
        type: 'finish',
        reason: { kind: 'stop' },
        replayState: {
          response: {
            kind: 'pi-ai',
            version: 2,
            api: 'openai-completions',
            provider: 'deepseek',
            model: 'deepseek-v4-flash',
            stopReason: 'stop',
            usage: { input: 3, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 5 },
          },
          blocks: [{ type: 'text' }],
        },
      },
    ])
  })

  it('maps thinking events to reasoning blocks', async () => {
    const chunks = await collect(toStreamChunks(feed(
      { type: 'thinking_start', contentIndex: 0, partial: assistant() },
      { type: 'thinking_delta', contentIndex: 0, delta: 'mull', partial: assistant() },
      { type: 'thinking_end', contentIndex: 0, content: 'mull', partial: assistant() },
      { type: 'done', reason: 'stop', message: assistant() },
    )))
    expect(chunks.slice(0, 3)).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'mull' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'mull' } },
    ])
  })

  it('maps tool-call events, re-stringifying parsed arguments', async () => {
    const chunks = await collect(toStreamChunks(feed(
      { type: 'toolcall_start', contentIndex: 0, partial: partialWithToolCall },
      { type: 'toolcall_delta', contentIndex: 0, delta: '{"a"', partial: partialWithToolCall },
      { type: 'toolcall_delta', contentIndex: 0, delta: ':1}', partial: partialWithToolCall },
      {
        type: 'toolcall_end',
        contentIndex: 0,
        toolCall: { type: 'toolCall', id: 'call-1', name: 'f', arguments: { a: 1 } },
        partial: partialWithToolCall,
      },
      { type: 'done', reason: 'toolUse', message: assistant({ content: partialWithToolCall.content, stopReason: 'toolUse' }) },
    )))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'f', argumentsDelta: '{"a"' },
      { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'f', argumentsDelta: ':1}' },
      { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1', name: 'f', arguments: '{"a":1}' } },
      { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } },
      {
        type: 'finish',
        reason: { kind: 'tool-calls' },
        replayState: {
          response: {
            kind: 'pi-ai',
            version: 2,
            api: 'openai-completions',
            provider: 'deepseek',
            model: 'deepseek-v4-flash',
            stopReason: 'toolUse',
          },
          blocks: [{ type: 'tool-call' }],
        },
      },
    ])
  })

  it('tolerates toolcall_start with a missing partial entry', async () => {
    const chunks = await collect(toStreamChunks(feed(
      { type: 'toolcall_start', contentIndex: 0, partial: assistant() },
      { type: 'toolcall_delta', contentIndex: 0, delta: '{}', partial: assistant() },
      { type: 'done', reason: 'stop', message: assistant() },
    )))
    expect(chunks[1]).toEqual({ type: 'tool-call-delta', index: 0, id: '', argumentsDelta: '{}' })
  })

  it('maps error events to error finish chunks (in-stream error style)', async () => {
    const error = assistant({ stopReason: 'error', errorMessage: 'boom', usage: usage(1, 0) })
    const chunks = await collect(toStreamChunks(feed(
      { type: 'error', reason: 'error', error },
    )))
    expect(chunks).toEqual([
      { type: 'usage', usage: { inputTokens: 1, outputTokens: 0, totalTokens: 1 } },
      { type: 'finish', reason: { kind: 'error', failure: { message: 'boom', code: 'PI_AI_ERROR' } } },
    ])
  })

  it('maps aborted error events to aborted finish', async () => {
    const error = assistant({ stopReason: 'aborted' })
    const chunks = await collect(toStreamChunks(feed({ type: 'error', reason: 'aborted', error })))
    expect(chunks.at(-1)).toEqual({
      type: 'finish',
      reason: { kind: 'aborted', failure: { message: 'pi-ai stream aborted', code: 'ABORTED' } },
    })
  })

  it('rejects a stream that ends without done or error', async () => {
    await expect(collect(toStreamChunks(feed({ type: 'start', partial: assistant() }))))
      .rejects.toThrow(/without done\/error/)
  })

  it('preserves an unknown SDK iterator Error exactly', async () => {
    const original = Object.assign(new Error('SDK transport exploded'), { code: 'ECONNRESET' })
    async function* failedSdkStream(): AsyncGenerator<AssistantMessageEvent> {
      throw original
    }

    await expect(collect(toStreamChunks(failedSdkStream()))).rejects.toBe(original)
  })
})

describe('mapStopReason / mapUsage', () => {
  it.each([
    ['stop', { kind: 'stop' }],
    ['length', { kind: 'max-tokens' }],
    ['toolUse', { kind: 'tool-calls' }],
    ['pending', {
      kind: 'error',
      failure: { message: 'pi-ai stream for model "deepseek-v4-flash" ended pending', code: 'PI_AI_ERROR' },
    }],
    ['deferred', {
      kind: 'error',
      failure: { message: 'pi-ai deferred response for model "deepseek-v4-flash" is not supported', code: 'PI_AI_ERROR' },
    }],
    ['aborted', { kind: 'aborted', failure: { message: 'pi-ai stream aborted', code: 'ABORTED' } }],
  ] as const)('maps %s', (stopReason, expected) => {
    expect(mapStopReason(assistant({ stopReason, content: [{ type: 'text', text: 'ok' }] }))).toEqual(expected)
  })

  it('classifies a completed stop with no content as an EMPTY_RESPONSE error', () => {
    expect(mapStopReason(assistant({ stopReason: 'stop' }))).toEqual({
      kind: 'error',
      failure: {
        message: 'model "deepseek-v4-flash" returned a completed response with no content',
        code: EMPTY_RESPONSE_CODE,
      },
    })
  })

  it('keeps a thinking-only stop successful (any block counts as content)', () => {
    expect(mapStopReason(assistant({ stopReason: 'stop', content: [{ type: 'thinking', thinking: 'mull' }] })))
      .toEqual({ kind: 'stop' })
  })

  it('defaults the error message when pi-ai omits it', () => {
    expect(mapStopReason(assistant({ stopReason: 'error' })))
      .toEqual({ kind: 'error', failure: { message: 'pi-ai stream error', code: 'PI_AI_ERROR' } })
  })

  it('maps routable HTTP-ish error messages to stable codes', () => {
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'HTTP 401: bad key' })))
      .toMatchObject({ kind: 'error', failure: { code: 'AUTH' } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'HTTP 429: rate limit' })))
      .toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'HTTP 429: insufficient_quota' })))
      .toMatchObject({ kind: 'error', failure: { code: 'QUOTA' } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'OpenAI API error (429): You exceeded your current quota, please check your plan and billing details.',
    }))).toMatchObject({ kind: 'error', failure: { code: 'QUOTA' } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'HTTP 500: backend down' })))
      .toMatchObject({ kind: 'error', failure: { code: 'SERVER' } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'provider timed out' })))
      .toMatchObject({ kind: 'error', failure: { code: 'TIMEOUT' } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'ECONNRESET socket closed' })))
      .toMatchObject({ kind: 'error', failure: { code: 'TRANSPORT' } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'HTTP 400: input exceeds the model context window limit',
    }))).toMatchObject({ kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'HTTP 400: request too large for model context',
    }))).toMatchObject({ kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'HTTP 400: invalid input: temperature exceeds maximum allowed value',
    }))).toMatchObject({ kind: 'error', failure: { code: 'INVALID_REQUEST' } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'HTTP 413: Payload Too Large' })))
      .toMatchObject({ kind: 'error', failure: { code: 'INVALID_REQUEST' } })
    // pi-ai treats a provider response whose own status is 413 as a request too large for the model.
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: '413 {"error":{"message":"Request Entity Too Large"}}' })))
      .toMatchObject({ kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } })
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage: 'OpenAI API error (413): {"message":"failed to parse request"}' })))
      .toMatchObject({ kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'Failed to buffer the request body: length limit exceeded',
    }))).toMatchObject({ kind: 'error', failure: { code: 'INVALID_REQUEST' } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'vector length limit exceeded',
    }))).toMatchObject({ kind: 'error', failure: { code: 'PI_AI_ERROR' } })
  })

  it.each([
    // The gateway body as the Anthropic SDK renders it: the gateway's own 500 leads.
    ['a gateway 500 relaying an upstream 401', '500 {"error":{"origin":"upstream","message":"upstream returned an error response: User not found.","type":"upstream_error","code":"upstream_response_error","upstream":{"provider":"custom","status":401,"body":{"error":{"type":"<nil>","message":"User not found."},"type":"error"}}}}', 'SERVER'],
    ['a 502 quoting a non-retryable 400', '502 {"error":{"message":"upstream status 400"}}', 'SERVER'],
    ['a 400 quoting a retryable 429', '400 {"error":{"message":"upstream returned 429 Too Many Requests"}}', 'INVALID_REQUEST'],
    ['a 404 quoting a 403', '404 {"error":{"message":"upstream status 403"}}', 'PI_AI_ERROR'],
    ['a leading 401', '401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}', 'AUTH'],
    ['a leading 429', '429 Too Many Requests: slow down', 'RATE_LIMIT'],
    ['a leading 402', '402 Payment Required', 'QUOTA'],
    ['HTTP 402', 'HTTP 402: Payment Required', 'QUOTA'],
    ['a provider API 402', 'OpenAI API error (402): Payment Required', 'QUOTA'],
    ['a 402 ms delay', 'OpenAI API error (429): retry after 402 ms', 'RATE_LIMIT'],
    ['a 429 limit of 402 requests', 'HTTP 429: rate limit of 402 requests reached', 'RATE_LIMIT'],
    ['a leading 500 quoting a provider 402', '500 gateway API error (402): upstream failed', 'SERVER'],
    ['a 500 quoting HTTP 402', 'gateway API error (500): {"message":"upstream returned HTTP 402"}', 'SERVER'],
    ['a timeout after 402 ms', 'request timed out after 402 ms', 'TIMEOUT'],
  ] as const)('classifies %s by its leading response status', (_label, errorMessage, code) => {
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage })))
      .toEqual({ kind: 'error', failure: { message: errorMessage, code } })
  })

  it.each([
    ['Provider stopped with: MALFORMED_RESPONSE', 'MALFORMED_RESPONSE', 'SERVER'],
    // The same Gemini stop relayed by OpenRouter as a completed turn without visible output.
    ['OpenRouter returned an empty response (native_finish_reason: MALFORMED_RESPONSE)', 'stop.MALFORMED_RESPONSE', EMPTY_RESPONSE_CODE],
    ['Provider stopped with: MALFORMED_FUNCTION_CALL', 'MALFORMED_FUNCTION_CALL', 'PI_AI_ERROR'],
    ['Throttling error: Too many tokens, please wait before trying again.', undefined, 'RATE_LIMIT'],
    // Claude 5.6 and later could not match a strict tool schema or output format.
    ['Claude\'s output did not match a strict schema (schema_enforcement_failed); the request can be sent again', 'schema_enforcement_failed', 'SERVER'],
    // A Responses `response.failed` event, a Responses `error` event, and a Chat Completions SSE error.
    ['upstream_error: upstream SSE stream failed', undefined, 'TRANSPORT'],
    ['Error Code upstream_error: upstream SSE stream failed', undefined, 'TRANSPORT'],
    ['upstream SSE stream failed', undefined, 'TRANSPORT'],
    ['400 decoded body exceeds 50331648 bytes', undefined, CONTEXT_WINDOW_EXCEEDED_CODE],
  ] as const)('maps the provider failure %s', (errorMessage, rawStopReason, code) => {
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage, ...rawStopReason === undefined ? {} : { rawStopReason } })))
      .toMatchObject({ kind: 'error', failure: { code } })
  })

  it.each([
    ['Provider stopped with: MALFORMED_RESPONSE', 'MALFORMED_RESPONSE'],
    ['OpenRouter returned an empty response (native_finish_reason: MALFORMED_RESPONSE)', 'stop.MALFORMED_RESPONSE'],
  ])('retries %s under the default policy', (errorMessage, rawStopReason) => {
    const policy = resolveRetryPolicy(undefined, 'llm-pi-ai')
    const reason = mapStopReason(assistant({ stopReason: 'error', errorMessage, rawStopReason }))
    expect(policy.mode === 'normal' && reason.kind === 'error' && policy.retryableCodes.includes(reason.failure.code)).toBe(true)
  })

  describe('with the last HTTP response pi-ai reported', () => {
    const failure = (errorMessage: string, response: { status: number; headers?: Record<string, string> }) =>
      mapStopReason(assistant({ stopReason: 'error', errorMessage }), undefined, { headers: {}, ...response })

    it.each([
      // `openai-responses` puts the status in the middle of the text, so the text alone reads the quoted 401.
      ['an openai-responses 500 relaying an upstream 401', 'gateway API error (500): {"message":"upstream returned an error response: status 401"}', 500, 'SERVER'],
      // Gemini renders the JSON body alone.
      ['a Gemini 500 relaying an upstream 401', '{"error":{"message":"upstream status 401","code":500}}', 500, 'SERVER'],
      ['a 400 carrying an upstream SSE error', 'upstream_error: upstream SSE stream failed', 400, 'INVALID_REQUEST'],
      ['a 429 the body does not name', '{"error":{"message":"slow down"}}', 429, 'RATE_LIMIT'],
      ['a 403 quoting a 500', 'gateway API error (403): {"message":"upstream status 500"}', 403, 'AUTH'],
      ['a 400 quoting a 429', '{"error":{"message":"upstream returned 429 Too Many Requests"}}', 400, 'INVALID_REQUEST'],
      // pi-ai reads a text that names 413 as a context overflow; this body does not name it.
      ['a 413 the body does not name', '{"error":{"message":"body rejected"}}', 413, 'INVALID_REQUEST'],
      ['a 404 quoting a 403', 'gateway API error (404): {"message":"upstream status 403"}', 404, 'PI_AI_ERROR'],
      ['a 429 whose body reports an exhausted quota', 'gateway API error (429): insufficient_quota', 429, 'QUOTA'],
      ['a quota failure followed by counters', '429 Insufficient quota: {"remaining":0}', 429, 'QUOTA'],
      ['a quota failure before JSON with no error message', '403 用户额度不足: {"remaining":0}', 403, 'QUOTA'],
      ['a 403 with ignored JSON metadata', '403 {"param":"insufficient_user_quota"}', 403, 'AUTH'],
      ['a 429 with an explicit rate-limit type', '429 {"error":{"type":"rate_limit_exceeded","message":"用户额度不足"}}', 429, 'RATE_LIMIT'],
      ['a rate limit with no identifier', '429 每分钟请求额度不足，请稍后重试', 429, 'RATE_LIMIT'],
      ['a permission denial mentioning account quota', '403 并非账户额度不足，而是权限不足', 403, 'AUTH'],
      ['a 403 carrying the gateway quota code', '403 {"error":{"message":"用户额度不足, 剩余额度: ＄0.000000","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', 403, 'QUOTA'],
      ['a 402 canonical quota response', '402 {"error":{"type":"quota_exceeded","message":"quota exhausted for day: used 0.0110 of 0.0100 points","retryable":false,"code":"quota_exceeded"}}', 402, 'QUOTA'],
    ] as const)('classifies %s by the reported status', (_label, errorMessage, status, code) => {
      expect(failure(errorMessage, { status })).toEqual({ kind: 'error', failure: { message: errorMessage, code, status } })
    })

    it.each([
      ['the gateway envelope', '403 {"error":{"message":"用户额度不足, 剩余额度: ＄0.000000","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', 403],
      ['a legacy new_api_error envelope', '403 {"error":{"message":"订阅额度不足或未配置订阅: no active subscription","type":"new_api_error","param":"","code":"insufficient_user_quota"}}', 403],
      ['the Chinese quota wording without a code', '403 {"error":{"message":"用户额度不足, 剩余额度: ＄0.000000","type":"gateway_error","param":"","code":""}}', 403],
      ['the missing-code Chinese quota wording', '403 {"error":{"message":"用户额度不足, 剩余额度: 0","type":"gateway_error","param":"","code":""}}', 403],
      ['the missing-code subscription wording', '403 {"error":{"message":"订阅额度不足或未配置订阅","type":"gateway_error","param":"","code":""}}', 403],
      ['the missing-code English subscription wording', '403 {"error":{"message":"subscription quota insufficient, need=123456","type":"gateway_error","param":"","code":""}}', 403],
      ['the missing-code pre-consume wording', '403 {"error":{"message":"Not enough quota to pre-consume for this request: 0 remaining, 100 required","type":"gateway_error","param":"","code":""}}', 403],
      ['the canonical 402 quota response', '402 {"error":{"type":"quota_exceeded","message":"quota exhausted for day: used 0.0110 of 0.0100 points","retryable":false,"code":"quota_exceeded"}}', 402],
      // Without a reported response, the text classification must also read the quota body as QUOTA.
      ['the gateway envelope without a response', '403 {"error":{"message":"用户额度不足, 剩余额度: ＄0.000000","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', undefined],
      ['a structured quota code whose message names no quota', '403 {"error":{"message":"pre-consume rejected","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', 403],
      ['a structured quota type whose message names no quota', '403 {"error":{"message":"pre-consume rejected","type":"quota_exceeded","param":"","code":""}}', 403],
      ['a quota identifier before an access denial', '403 {"error":{"code":"insufficient_user_quota","message":"Access denied"}}', 403],
      ['a quota code in a top-level body', '403 {"code":"insufficient_user_quota"}', 403],
      ['a quota error string', '403 {"error":"用户额度不足"}', 403],
      ['a structured quota code without a type', '403 {"error":{"message":"pre-consume rejected","code":"insufficient_user_quota"}}', 403],
      ['an unclosed JSON body with quota wording', '403 {"error":{"message":"用户额度不足","code":"insufficient_user_quota"', 403],
      ['a JSON body with escaped quotes and a backslash', '403 {"error":{"message":"user \\"quota\\" denied \\\\","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', 403],
      ['a malformed JSON object before the error object', '403 {bad} {"error":{"message":"用户额度不足","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', 403],
      ['a body whose quota wording contains braces', '403 {"error":{"message":"quota {insufficient_quota} denied","type":"gateway_error","param":"","code":""}}', 403],
    ] as const)('classifies a quota rejection (%s) as QUOTA instead of AUTH', (_label, errorMessage, status) => {
      const reason = mapStopReason(
        assistant({ stopReason: 'error', errorMessage }),
        undefined,
        status === undefined ? undefined : { headers: {}, status },
      )
      expect(reason).toEqual({
        kind: 'error',
        failure: { message: errorMessage, code: 'QUOTA', ...status === undefined ? {} : { status } },
      })
    })

    it.each([
      ['a 403 invalid token', '403 {"error":{"message":"Invalid token","type":"gateway_error","param":"","code":""}}', 403, 'AUTH'],
      ['a 403 with a quota identifier in an unrelated field', '403 {"error":{"message":"Invalid token","param":"insufficient_user_quota"}}', 403, 'AUTH'],
      ['a 403 negating the user quota wording', '403 {"error":{"message":"并非用户额度不足，而是权限不足"}}', 403, 'AUTH'],
      ['a 429 describing a per-minute limit', '429 {"error":{"code":"rate_limit_exceeded","message":"每分钟请求额度不足，请稍后重试"}}', 429, 'RATE_LIMIT'],
      ['a 403 model permission denial', '403 {"error":{"message":"This token has no access to model ucas-kimi","type":"gateway_error","param":"","code":""}}', 403, 'AUTH'],
      ['a 403 quota permission denial', '403 {"error":{"message":"insufficient quota permissions","type":"gateway_error","param":"","code":""}}', 403, 'AUTH'],
      ['a 403 negated quota wording', '403 {"error":{"message":"not an insufficient quota error","type":"gateway_error","param":"","code":""}}', 403, 'AUTH'],
      ['a 403 Chinese negated quota wording', '403 {"error":{"message":"并非额度不足，而是权限不足","type":"gateway_error","param":"","code":""}}', 403, 'AUTH'],
      ['a 403 English permission error', '403 {"error":{"message":"insufficient permissions","type":"permission_error","param":"","code":"insufficient_permissions"}}', 403, 'AUTH'],
      ['a 401 invalid token', '401 {"error":{"message":"Invalid token","type":"gateway_error","param":"","code":""}}', 401, 'AUTH'],
      ['a 401 whose body names a quota', '401 {"error":{"message":"用户额度不足","type":"gateway_error","param":"","code":"insufficient_user_quota"}}', 401, 'AUTH'],
      ['a 429 rate limit', '429 {"error":{"message":"rate limit exceeded","type":"rate_limit_error","retryable":true,"code":"rate_limit_exceeded"}}', 429, 'RATE_LIMIT'],
      ['an unknown 403 body', '403 {"error":{"message":"forbidden by policy","type":"gateway_error","param":"","code":""}}', 403, 'AUTH'],
      ['an unknown 400 body', '400 {"error":{"message":"invalid model parameter","type":"invalid_request_error","param":"","code":"invalid_request"}}', 400, 'INVALID_REQUEST'],
      ['an unknown 404 body', '404 {"error":{"message":"not found","type":"not_found_error","param":"","code":"not_found"}}', 404, 'PI_AI_ERROR'],
    ] as const)('keeps %s classified by its HTTP status', (_label, errorMessage, status, code) => {
      expect(failure(errorMessage, { status })).toEqual({ kind: 'error', failure: { message: errorMessage, code, status } })
    })

    it.each([
      ['retry-after-ms in milliseconds', { 'retry-after-ms': '1500', 'retry-after': '9' }, 1500],
      ['retry-after in seconds', { 'retry-after': '7' }, 7000],
      ['retry-after as an HTTP date', { 'retry-after': 'Thu, 01 Jan 2099 00:00:10 GMT' }, 10_000],
      ['a non-positive retry-after-ms', { 'retry-after-ms': '0', 'retry-after': '7' }, undefined],
      ['a retry-after in the past', { 'retry-after': 'Thu, 01 Jan 1970 00:00:00 GMT' }, undefined],
      ['an unreadable retry-after', { 'retry-after': 'soon' }, undefined],
      ['no retry header', {}, undefined],
    ] as const)('reads %s as the provider retry delay', (_label, headers, providerRetryAfterMs) => {
      vi.useFakeTimers({ now: Date.parse('Thu, 01 Jan 2099 00:00:00 GMT') })
      try {
        expect(failure('429 slow down', { status: 429, headers })).toEqual({
          kind: 'error',
          failure: {
            message: '429 slow down',
            code: 'RATE_LIMIT',
            status: 429,
            ...providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs },
          },
        })
      } finally {
        vi.useRealTimers()
      }
    })

    it.each([
      ['request-id', { 'request-id': 'req_anthropic', 'x-request-id': 'req_other' }, 'req_anthropic'],
      ['x-request-id', { 'x-request-id': 'req_openai' }, 'req_openai'],
      ['x-amzn-requestid under its documented capitalization', { 'x-amzn-RequestId': 'req_bedrock' }, 'req_bedrock'],
      ['an empty request-id', { 'request-id': '' }, undefined],
    ] as const)('reads %s as the request identifier', (_label, headers, requestId) => {
      expect(failure('500 down', { status: 500, headers })).toEqual({
        kind: 'error',
        failure: { message: '500 down', code: 'SERVER', status: 500, ...requestId === undefined ? {} : { requestId } },
      })
    })

    it('keeps only the request identifier of a successful response whose stream then failed', () => {
      expect(failure('terminated: other side closed (UND_ERR_SOCKET)', {
        status: 200,
        headers: { 'x-request-id': 'req_ok', 'retry-after': '7' },
      })).toEqual({
        kind: 'error',
        failure: { message: 'terminated: other side closed (UND_ERR_SOCKET)', code: 'TRANSPORT', requestId: 'req_ok' },
      })
    })

    it.each([
      ['a refused connection', 'Connection error.: connect ECONNREFUSED 127.0.0.1:9', 'TRANSPORT'],
      ['an expired deadline', 'Request timed out.', 'TIMEOUT'],
    ] as const)('reads %s after an earlier error response as the later failure', (_label, errorMessage, code) => {
      // The Anthropic thread fallback resends after a 400; the resend then fails without a response.
      expect(failure(errorMessage, { status: 400, headers: { 'request-id': 'req_first', 'retry-after': '7' } }))
        .toEqual({ kind: 'error', failure: { message: errorMessage, code } })
    })

    it('classifies transport wording that names the reported status by that status', () => {
      const errorMessage = '503 upstream connect error or disconnect/reset before headers. reset reason: connection termination'
      expect(failure(errorMessage, { status: 503 }))
        .toEqual({ kind: 'error', failure: { message: errorMessage, code: 'SERVER', status: 503 } })
    })

    it('adds the response facts to an overflow the provider rejected', () => {
      const errorMessage = '413 {"error":{"message":"Request Entity Too Large"}}'
      expect(failure(errorMessage, { status: 413, headers: { 'request-id': 'req_big' } })).toEqual({
        kind: 'error',
        failure: { message: errorMessage, code: CONTEXT_WINDOW_EXCEEDED_CODE, status: 413, requestId: 'req_big' },
      })
    })

    it('adds nothing to an overflow detected from usage', () => {
      const silent = assistant({ stopReason: 'stop', usage: usage(101, 0), content: [{ type: 'text', text: 'x' }] })
      expect(mapStopReason(silent, 100, { status: 200, headers: { 'request-id': 'req_ok' } })).toEqual({
        kind: 'error',
        failure: {
          message: 'pi-ai detected context overflow for model "deepseek-v4-flash"',
          code: CONTEXT_WINDOW_EXCEEDED_CODE,
        },
      })
    })

    it('reads the response when the stream ends in an error event', async () => {
      const error = assistant({ stopReason: 'error', errorMessage: 'gateway API error (500): quoted 401', usage: usage(1, 0) })
      const chunks = await collect(toStreamChunks(
        feed({ type: 'error', reason: 'error', error }),
        undefined, undefined, undefined, undefined,
        () => ({ status: 500, headers: { 'x-request-id': 'req_stream' } }),
      ))
      expect(chunks.at(-1)).toEqual({
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { message: 'gateway API error (500): quoted 401', code: 'SERVER', status: 500, requestId: 'req_stream' },
        },
      })
    })
  })

  it.each([
    'other side closed',
    'HTTP2 request did not get a response',
    'WebSocket closed unexpectedly',
    // undici flattens a mid-stream socket drop to this bare word (its SocketError
    // cause is discarded upstream before it reaches us).
    'terminated',
    'Premature close',
    // pi-ai's per-provider throws when the wire closes before the terminal event.
    'Anthropic stream ended before message_stop',
    'OpenAI Responses stream ended before a terminal response event',
    'openrouter stream ended without a terminal event',
    'Stream ended without finish_reason',
  ])('maps pi-ai transport wording %j', (errorMessage) => {
    expect(mapStopReason(assistant({ stopReason: 'error', errorMessage })))
      .toMatchObject({ kind: 'error', failure: { code: 'TRANSPORT' } })
  })

  it('uses pi-ai provider-specific overflow classification without losing rate-limit exclusions', () => {
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'prompt is too long: 213462 tokens > 200000 maximum',
    }))).toMatchObject({ kind: 'error', failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE } })
    expect(mapStopReason(assistant({
      stopReason: 'error',
      errorMessage: 'ThrottlingException: Too many tokens, rate limit reached',
    }))).toMatchObject({ kind: 'error', failure: { code: 'RATE_LIMIT' } })
  })

  it('uses the resolved context window for silent and length-stop overflows', () => {
    // Non-empty content keeps the no-window branch on the successful stop path
    // (an empty stop is EMPTY_RESPONSE, covered above); overflow wins over both.
    const silent = assistant({ stopReason: 'stop', usage: usage(101, 0), content: [{ type: 'text', text: 'x' }] })
    expect(mapStopReason(silent)).toEqual({ kind: 'stop' })
    expect(mapStopReason(silent, 100)).toEqual({
      kind: 'error',
      failure: {
        message: 'pi-ai detected context overflow for model "deepseek-v4-flash"',
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
      },
    })

    const truncated = assistant({ stopReason: 'length', usage: usage(80, 0, 19) })
    expect(mapStopReason(truncated)).toEqual({ kind: 'max-tokens' })
    expect(mapStopReason(truncated, 100)).toMatchObject({
      kind: 'error',
      failure: { code: CONTEXT_WINDOW_EXCEEDED_CODE },
    })
  })

  it('maps cache fields only when nonzero', () => {
    expect(mapUsage(usage(10, 5, 8, 2))).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 25,
      cacheReadTokens: 8,
      cacheWriteTokens: 2,
    })
    expect(mapUsage(usage(10, 5))).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 })
  })
})

describe('toStreamChunks edge branches', () => {
  it('omits the name field for tool calls whose partial carried an empty name', async () => {
    const blank = assistant({ content: [{ type: 'toolCall', id: 'x', name: '', arguments: {} }] })
    const chunks = await collect(toStreamChunks(feed(
      { type: 'toolcall_start', contentIndex: 0, partial: blank },
      { type: 'toolcall_delta', contentIndex: 0, delta: '{}', partial: blank },
      { type: 'done', reason: 'stop', message: assistant() },
    )))
    expect(chunks[1]).toEqual({ type: 'tool-call-delta', index: 0, id: 'x', argumentsDelta: '{}' })
  })
})

describe('toStreamChunks defensive branches', () => {
  it('tolerates a toolcall_delta with no preceding toolcall_start', async () => {
    const chunks = await collect(toStreamChunks(feed(
      { type: 'toolcall_delta', contentIndex: 0, delta: '{}', partial: assistant() },
      { type: 'done', reason: 'stop', message: assistant() },
    )))
    expect(chunks[0]).toEqual({ type: 'tool-call-delta', index: 0, id: '', argumentsDelta: '{}' })
  })
})
