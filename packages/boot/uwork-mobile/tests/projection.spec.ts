import { describe, expect, test } from 'vitest'

import {
  CoworkSessionStatusValue as Status, desktopRequestId, CoworkTurnOutcome as Outcome, UWORK_PROVIDER_ID,
  type CoworkMessage, type CoworkSession,
} from '../src/protocol.ts'
import { conversationSnapshot } from '../src/projection.ts'

const modelId = 'ucas-deepseek-flash'
const user: CoworkMessage = { id: 'prompt', timestamp: 1, content: 'hello', type: 'user' }
const reply: CoworkMessage = { id: 'answer', timestamp: 2, content: '你好', type: 'assistant' }
const session: CoworkSession = {
  id: 'session', title: '', status: Status.Idle, cwd: '/private/path',
  modelOverride: modelId, messages: [], messagesOffset: 0, agentId: 'agent',
  pinned: false,
  scheduledTaskId: null, createdAt: 0, updatedAt: 0,
}
const snapshot = (overrides: Partial<CoworkSession>) =>
  conversationSnapshot({ ...session, ...overrides }, modelId, 'epoch', 4, false)

describe('UWork phone conversation projection', () => {
  test('projects the selected enterprise model and its actual reasoning options on an empty draft', () => {
    const draft = conversationSnapshot(session, modelId, 'epoch', 1, true, {
      id: modelId, name: 'Flash', thinkingConfig: {
        defaultLevel: 'high', options: [{ level: 'off' }, { level: 'high' }],
      },
    })
    expect(draft).toMatchObject({
      protocolVersion: 1, sessionId: session.id, logEpoch: 'epoch', seq: 1, revision: 1,
      meta: { title: '', titleSource: 'default' },
      control: { phase: 'draft', canStop: false, sessionEnded: false },
      availability: { switchModelConfig: { allowed: true } },
      config: {
        provider: UWORK_PROVIDER_ID, model: modelId, mode: 'build', thoughtLevels: ['off', 'high'],
        modelSelection: { providerId: UWORK_PROVIDER_ID, modelId, options: { reasoningLevel: 'high' } },
      },
      inputRouting: { mode: 'startNow' }, rows: { window: [], firstRowId: null, totalCount: 0 },
    })
    expect(snapshot({}).config.modelSelection?.options.reasoningLevel).toBe('none')
  })

  test('exposes stop only for the most recent user command, never for a historical turn', () => {
    const active = snapshot({
      status: Status.Running, messagesOffset: 4,
      messages: [{ ...user, id: 'prior', metadata: { turnOutcome: Outcome.Stopped } }, user,
        { ...reply, metadata: { isStreaming: true } }],
    })
    expect(active.control).toMatchObject({
      phase: 'running', sessionEnded: false, canStop: true, stopState: 'stoppable',
      activeWorks: [{ kind: 'primaryTurn', foregroundExecutionId: user.id, sourceCommandId: user.id }],
    })
    expect(active.inputRouting.mode).toBe('reject')
    expect(Object.values(active.availability).every(action => !action.allowed)).toBe(true)
    expect(active.rows.window).toMatchObject([
      { kind: 'turnHeader', state: 'completedInterrupted', rowId: 9 },
      { kind: 'userInput', sourceCommandId: 'prior', rowId: 10 },
      { kind: 'turnHeader', state: 'running', sourceCommandId: user.id, rowId: 11 },
      { kind: 'userInput', sourceCommandId: user.id, origin: 'realUser', text: user.content, rowId: 12 },
      { kind: 'assistantText', state: 'streaming', turnId: user.id, text: reply.content, rowId: 14 },
    ])
    const tail = snapshot({ status: Status.Running, messages: [reply], messagesOffset: 6 })
    expect(tail.control).toMatchObject({ canStop: false, activeWorks: [] })
    expect(tail.rows).toMatchObject({ firstRowId: 14, totalCount: 1 })
    const settled = snapshot({ status: Status.Completed, messages: [user, { ...reply, metadata: { isStreaming: true } }] })
    expect(settled.rows.window.at(-1)).toMatchObject({ state: 'complete', text: reply.content })
  })

  test('matches first and follow-up UUIDv7 submissions without changing the stop target', () => {
    const first = '0195de00-75f4-76d9-8484-4eedd59ccd58'
    const next = '0195de00-75f5-7fe1-87a9-3bdf1fd0a246'
    const result = snapshot({
      status: Status.Running, messages: [
        { ...user, id: 'sqlite-one', metadata: { requestId: desktopRequestId(first) } },
        { ...user, id: 'sqlite-two', metadata: { requestId: desktopRequestId(next) } },
      ],
    })
    expect(result.rows.window).toMatchObject([
      { sourceCommandId: first }, { sourceCommandId: first },
      { sourceCommandId: next }, { sourceCommandId: next },
    ])
    expect(result.control.activeWorks).toMatchObject([{ foregroundExecutionId: 'sqlite-two', sourceCommandId: next }])
    for (const requestId of [next, desktopRequestId('not-a-uuid')]) {
      const legacy = snapshot({ messages: [{ ...user, metadata: { requestId } }] })
      expect(legacy.rows.window).toMatchObject([{ sourceCommandId: user.id }, { sourceCommandId: user.id }])
    }
  })

  test('keeps thought blocks, tool results, system details and credentials off the phone', () => {
    const projected = snapshot({
      title: 'secret=internal',
      messages: [
        { ...user, content: 'password=internal' },
        { ...reply, type: 'system', content: 'internal' },
        { ...reply, type: 'tool_use', content: 'internal' },
        { ...reply, type: 'tool_result', content: 'internal' },
        { ...reply, metadata: { isThinking: true }, content: 'internal' },
        { ...reply, content: 'NO_REPLY' },
        { ...reply, content: '<think>internal</think>ok Bearer internal' },
        { ...reply, content: '<thinking>internal' },
      ],
    })
    expect(projected.rows.window).toMatchObject([
      { kind: 'turnHeader' }, { text: 'password=[redacted]' }, { text: 'ok Bearer [redacted]' },
    ])
    expect(JSON.stringify(projected)).not.toMatch(/internal|NO_REPLY|private\/path/u)
  })

  test.each([
    [Outcome.Completed, 'completedSuccess', 'complete'],
    [Outcome.Stopped, 'completedInterrupted', 'interrupted'],
    [Outcome.Failed, 'error', 'failed'],
  ] as const)('supports a follow-up after a %s turn', (turnOutcome, phase, state) => {
    const messages = [user, reply].map(message => ({ ...message, metadata: { turnOutcome } }))
    const result = snapshot({ messages })
    expect(result.control).toMatchObject({ phase, canStop: false, activeWorks: [] })
    expect(result.inputRouting.mode).toBe('startNow')
    expect(result.rows.window.at(-1)).toMatchObject({ kind: 'assistantText', state })
  })

  test('caps both row count and visible text, preferring recent turns', () => {
    const messages = Array.from({ length: 1000 }, (_, i) => ({
      ...(i % 2 ? reply : user), id: String(i),
    }))
    expect(snapshot({ messages }).rows.totalCount).toBeLessThanOrEqual(160)
    const long = 'x'.repeat(32767) + '🦞'
    const { window } = snapshot({ messages: messages.map(message => ({ ...message, content: long })) }).rows
    const notice = '手机仅显示部分回复，请在电脑上查看完整内容\n\n'
    expect(window.at(-1)).toMatchObject({ entityId: '999', text: notice + long.slice(notice.length + 1) })
    const total = window.reduce((sum, row) => sum + ('text' in row ? row.text.length : 0), 0)
    expect(total).toBeLessThanOrEqual(96 * 1024)
  })
})

describe('UWork phone projection edge cases', () => {
  test('reports an error phase and omits an empty model selection', () => {
    const failed = snapshot({ status: Status.Error, messages: [user, reply] })
    expect(failed.control).toMatchObject({ phase: 'error', sessionEnded: false, canStop: false })
    expect(failed.rows.window.at(-1)).toMatchObject({ kind: 'assistantText', state: 'complete' })
    const unconfigured = conversationSnapshot(session, '', 'epoch', 2, false)
    expect(unconfigured.config).not.toHaveProperty('modelSelection')
  })

  test('stops without a turn id when the message page has no identifiable row', () => {
    const anonymous: CoworkMessage = { ...reply }
    Reflect.deleteProperty(anonymous, 'id')
    const result = snapshot({ messages: [anonymous] })
    expect(result.rows).toEqual({ window: [], totalCount: 0, firstRowId: null })
  })
})
