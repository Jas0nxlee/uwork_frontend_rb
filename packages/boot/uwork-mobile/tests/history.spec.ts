import { describe, expect, test } from 'vitest'
import type { SessionHistoryRecord } from '@deepseek-ai/dsh-api-session-controller'
import { phoneHistory } from '../src/history.ts'
import { conversationSnapshot } from '../src/projection.ts'
import { CoworkSessionStatusValue as Status, MOBILE_MESSAGE_CHARS, phoneCopy } from '../src/protocol.ts'
import { phoneReplyText } from '../src/redact.ts'

function record(seq: number, type: string, data: SessionHistoryRecord['event']['data']): SessionHistoryRecord {
  return { type: 'event', event: { type, data, seq, time: seq } }
}
const human = record(1, 'user/message', {
  role: 'user', id: 'prompt', source: { kind: 'user' }, content: [{ type: 'text', text: '写报告' }],
})
const internal = (seq: number, kind = 'output-continuation') => record(seq, 'user/message', {
  role: 'user', id: `internal-${seq}`, source: { kind }, content: [{ type: 'text', text: 'private instruction' }],
})
const answer = (seq: number, text: string) => record(seq, 'assistant/message', {
  message: { role: 'assistant', id: `answer-${seq}`, source: { kind: 'model' },
    content: [{ type: 'reasoning', text: 'private reasoning' }, { type: 'text', text }, { type: 'text', text: 'private', hidden: true }] },
})
const end = (kind: string) => record(12, 'turn/end', { reason: { kind } })
const pending = [human, internal(2, 'runtime-context'), internal(3, 'skill-catalog'), internal(4, 'time-context'),
  answer(5, '前言'), internal(6)]

function snapshot(records: SessionHistoryRecord[], running = false) {
  return conversationSnapshot({
    id: 'session', title: '', cwd: '/workspace', agentId: 'main', pinned: false, createdAt: 0, updatedAt: 12,
    status: running ? Status.Running : Status.Completed, foregroundExecutionId: running ? 'prompt' : null,
    messages: phoneHistory(records),
  }, 'model', 'epoch', 1, false)
}

describe('Phone output continuation', () => {
  test('keeps the same stop target and replaces the progress row with the joined reply', () => {
    const running = snapshot(pending, true)
    expect(running.control).toMatchObject({ phase: 'running', canStop: true,
      activeWorks: [{ foregroundExecutionId: 'prompt', sourceCommandId: 'prompt' }] })
    expect(running.inputRouting.mode).toBe('reject')
    expect(running.rows.window).toMatchObject([
      { kind: 'turnHeader' }, { kind: 'userInput', text: '写报告' }, { entityId: 'answer-5', text: '前言' },
      { kind: 'assistantText', state: 'streaming', text: '已达到单次输出上限，正在自动续写…' },
    ])
    expect(JSON.stringify(snapshot(pending))).not.toContain('正在自动续写')
    const done = snapshot([...pending, answer(7, '正文'), internal(8), internal(9, 'latest-reminder'),
      answer(10, '结论'), end('completed')])
    expect(done.control).toMatchObject({ phase: 'completedSuccess', canStop: false })
    expect(done.rows.window).toMatchObject([
      { kind: 'turnHeader' }, { kind: 'userInput' }, { entityId: 'answer-5', text: '前言正文结论', state: 'complete' },
    ])
    expect(JSON.stringify([running, done])).not.toContain('private')
  })

  test('offers continuation for a visible segment or a history page without the reply', () => {
    for (const records of [[human], [...pending, answer(7, '正文')], [...pending, answer(7, '  ')]]) {
      const limited = snapshot([...records, end('max-tokens')])
      expect(limited.control).toMatchObject({ phase: 'completedInterrupted', sessionEnded: true, canStop: false })
      expect(limited.inputRouting.mode).toBe('startNow')
      expect(limited.rows.window.at(-1)).toMatchObject({
        kind: 'assistantText', text: '已达到输出上限，发送“继续”可让模型接着输出',
      })
      expect(JSON.stringify(limited)).not.toMatch(/正在自动续写|failed/u)
    }
  })

  test('suggests a smaller task when the final reply has no visible text', () => {
    const empty = record(2, 'assistant/message', {
      message: { role: 'assistant', id: 'empty', source: { kind: 'model' }, content: [] },
    })
    const reasoning = record(2, 'assistant/message', {
      message: { role: 'assistant', id: 'thinking', source: { kind: 'model' },
        content: [{ type: 'reasoning', text: 'private' }] },
    })
    for (const replies of [[empty], [reasoning], [answer(2, ' \n\t ')],
      [answer(2, '<think>private'), internal(3), answer(4, ' thought</think>')]]) {
      const limited = snapshot([human, ...replies, end('max-tokens')])
      expect(limited.control).toMatchObject({ phase: 'completedInterrupted', sessionEnded: true, canStop: false })
      expect(limited.inputRouting.mode).toBe('startNow')
      expect(limited.rows.window).toMatchObject([
        { kind: 'turnHeader' }, { kind: 'userInput' },
        { kind: 'assistantText', text: '已达到输出上限，未返回正文，请缩小任务范围或在电脑上切换模型后重试' },
      ])
      expect(JSON.stringify(limited)).not.toMatch(/private|正在自动续写|发送“继续”/u)
    }
  })

  test('does not count unrelated text as a segment of the final reply', () => {
    const history = phoneHistory([human, answer(2, '中间结果'), answer(3, ''), internal(4), answer(5, ''), end('max-tokens')])
    expect(history.map(row => row.content)).toEqual(['写报告', '中间结果', phoneCopy.outputLimitNoText])
  })

  test.each([['aborted', 'completedInterrupted'], ['interrupted', 'completedInterrupted'], ['error', 'error']])(
    'clears continuation status for %s and keeps the visible fragment', (reason, phase) => {
      const stopped = snapshot([...pending, end(reason)])
      expect(stopped.control).toMatchObject({ phase, canStop: false })
      expect(stopped.rows.window.at(-1)).toMatchObject({ text: '前言' })
      expect(JSON.stringify(stopped)).not.toMatch(/正在自动续写|发送“继续”/u)
    },
  )

  test('keeps unrelated replies separate and excludes background work and detached continuations', () => {
    const history = phoneHistory([internal(0), human, answer(2, 'A'), answer(3, 'B'), internal(4, 'background'),
      internal(5), answer(6, 'private'), record(7, 'turn/start', {}), internal(8), answer(9, 'private'), end('max-tokens')])
    expect(history.map(row => row.content)).toEqual(['写报告', 'A', 'B'])
  })

  test('does not attach another principal’s response to the active phone request', () => {
    const other = record(7, 'user/message', {
      role: 'user', id: 'other', source: { kind: 'output-continuation', principal: 'another' }, content: [],
    })
    const history = phoneHistory([...pending, other, answer(8, 'private'), end('max-tokens')])
    expect(history.map(row => row.content)).toEqual(['写报告', '前言'])
  })

  test('redacts across segments before shortening a reply and preserves the follow-up notice', () => {
    const result = snapshot([human, answer(2, '甲'.repeat(65536) + '<think>private'), internal(3),
      answer(4, ' thought</think>pass'), internal(5), answer(6, 'word=private\n最终结论'), end('max-tokens')])
    expect(result.rows.window).toMatchObject([
      { kind: 'turnHeader' }, { kind: 'userInput' },
      { entityId: 'answer-2', state: 'interrupted' },
      { text: phoneCopy.outputLimit },
    ])
    const row = result.rows.window[2]
    expect(row?.kind === 'assistantText' && row.text).toContain('password=[redacted]\n最终结论')
    expect(JSON.stringify(result)).toContain(phoneCopy.partialReply)
    expect(JSON.stringify(result)).not.toContain('private')
  })

  test('honors exact and tiny preview budgets without splitting a surrogate pair or exposing a structured credential', () => {
    const max = MOBILE_MESSAGE_CHARS
    const exact = '甲'.repeat(max)
    expect(phoneReplyText(exact, max)).toBe(exact)
    const n = phoneCopy.partialReply.length
    expect(phoneReplyText(exact, n - 1)).toBe('')
    expect(phoneReplyText(exact, n)).toBe(phoneCopy.partialReply)
    expect(phoneReplyText(exact + '🦞尾', n + 4)).toBe(phoneCopy.partialReply + '\n\n尾')
    const nested = JSON.stringify({ value: JSON.stringify({ token: 'private'.repeat(100) }) })
    expect(phoneReplyText(nested, 100)).toBe(phoneCopy.partialReply)
  })
})

describe('Phone history edge cases', () => {
  test('keeps the source rpc id and skips malformed assistant and invisible replies', () => {
    const withRpc = record(2, 'user/message', {
      role: 'user', id: 'rpc-prompt', source: { kind: 'user', rpcId: 'request-1' },
      content: [{ type: 'text', text: '写报告' }],
    })
    const malformed = record(3, 'assistant/message', {
      message: { role: 'assistant', id: 'bad', source: { kind: 'user' }, content: [{ type: 'text', text: 'private' }] },
    })
    const invisible = record(4, 'assistant/message', {
      message: { role: 'assistant', id: 'hidden', source: { kind: 'model' },
        content: [{ type: 'text', text: 'private', hidden: true }] },
    })
    const history = phoneHistory([withRpc, malformed, invisible, end('completed')])
    expect(history).toMatchObject([{ type: 'user', id: 'rpc-prompt', metadata: { requestId: 'request-1' } }])
    expect(history).toHaveLength(1)
  })
})
