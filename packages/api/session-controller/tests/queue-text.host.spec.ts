/** Host plain-text queue admission shared with the phone integration. */
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { createTestAgent, mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import type { SessionRequestId } from '../src/types.ts'
import { createSessionTestController } from './test-remote.ts'

it('queues trimmed plain text under the caller request id and rejects blank input before admission', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(AgentLoop, {})
  const adapter = new MockAdapter([textResponse('done')])
  ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
  const controller = await createSessionTestController(ctx, {
    defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }), cwd: '/workspace',
  })
  const agent = await createTestAgent(ctx, brandString<SessionId>('queue-text'), { provider: 'mock', model: 'mock' })
  const admit = vi.fn<(target: typeof agent) => void>()

  expect(() => controller.queueText(
    agent.id, brandString<SessionRequestId>('blank-request'), ' \n ', admit,
  )).toThrow('A text prompt cannot be empty')
  expect(admit).not.toHaveBeenCalled()
  expect(adapter.requests).toHaveLength(0)

  const requestId = brandString<SessionRequestId>('queue-request')
  await expect(controller.queueText(agent.id, requestId, 'Hello from the phone', admit))
    .resolves.toEqual({ accepted: true })
  expect(admit).toHaveBeenCalledTimes(1)
  expect(admit).toHaveBeenCalledWith(agent)
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(1)
  expect(adapter.requests[0]!.messages.filter(message => message.role === 'user').map(message => message.content))
    .toEqual([[{ type: 'text', text: 'Hello from the phone' }]])
  const recorded = agent.session.snapshotEvents().filter(event => event.type === 'user/message')
  expect(recorded).toHaveLength(1)
  expect(recorded[0]?.data).toMatchObject({
    content: [{ type: 'text', text: 'Hello from the phone' }], source: { kind: 'user', rpcId: requestId },
  })
})
