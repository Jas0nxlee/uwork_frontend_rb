/** Independent Sessions with the same searchable events share only their FTS postings. @module */
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionSearchService } from '@deepseek-ai/dsh-session-search'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { IndexWriter } from '../src/writer.ts'
import { ids, jsonlStore, sqliteStore, title, turn } from './fixtures.ts'

const question = 'harbor 灯塔 question'
const answer = 'harbor 灯塔 answer'
const terms = ['harbor', '灯塔']
const options = { buildSliceMs: 60_000 }

async function pair(open = jsonlStore) {
  const s = await open()
  // Newest history is indexed first, so deletion order can exercise both sides of the shared posting.
  await s.store('original', turn(0, question, answer), { cwd: '/w/original', createdAt: 3000 })
  await s.store('copy', turn(0, question, answer), { cwd: '/w/copy', createdAt: 2000 })
  return s
}

function inspect(root: string) {
  const db = new DatabaseSync(join(root, 'index.sqlite'), { readOnly: true })
  try {
    return {
      counts: db.prepare(`
        SELECT (SELECT count(*) FROM docs) AS docs,
               (SELECT count(*) FROM docs_fts) AS trigrams,
               (SELECT count(*) FROM cjk_fts) AS bigrams`).get(),
      fields: db.prepare(`
        SELECT seq, time, field, text, count(DISTINCT owner) AS owners,
               count(DISTINCT doc_id) AS documents, count(DISTINCT posting_id) AS postings
        FROM docs GROUP BY seq, time, field, text ORDER BY seq`).all(),
    }
  } finally {
    db.close()
  }
}

async function checkHistory(search: SessionSearchService, id: string) {
  for (const query of terms) {
    const result = await search.searchSession({ sessionId: SessionId(id), query })
    expect(result).toMatchObject({
      sessionId: id, complete: true, hasMore: false,
      items: [
        { seq: 2, time: 20, field: 'prompt', snippet: question },
        { seq: 3, time: 30, field: 'response', snippet: answer },
      ],
    })
  }
}

/** Run inside the first copy transaction, after SQLite has written its rows. */
function afterCopy(action: () => void) {
  const writes = vi.spyOn(IndexWriter.prototype, 'copyHistory').mockImplementationOnce(function (this: IndexWriter, ...args) {
    this.copyHistory(...args)
    action()
  })
  onTestFinished(() => { writes.mockRestore() })
}

describe.each([
  { backend: 'JSONL', open: jsonlStore },
  { backend: 'SQLite', open: sqliteStore },
])('repeated histories in $backend persistence', ({ open }) => {
  it('retains independent headers and document ids with one posting per repeated field', async () => {
    const s = await pair(open)
    const search = await s.mount(options)
    for (const query of terms) {
      expect(await search.search({ query })).toMatchObject({
        complete: true, hasMore: false, items: [
          { sessionId: 'original', createdAt: 3000, cwd: '/w/original' },
          { sessionId: 'copy', createdAt: 2000, cwd: '/w/copy' },
        ],
      })
      expect(await ids(search, { query, scope: { kind: 'workspace', paths: ['/w/copy'] } })).toEqual(['copy'])
    }
    expect(inspect(s.root)).toEqual({
      counts: { docs: 4, trigrams: 2, bigrams: 2 },
      fields: [
        { seq: 2, time: 20, field: 1, text: question, owners: 2, documents: 2, postings: 1 },
        { seq: 3, time: 30, field: 2, text: answer, owners: 2, documents: 2, postings: 1 },
      ],
    })
    await checkHistory(search, 'original')
    await checkHistory(search, 'copy')
  })

  it('indexes another response of the same length independently', async () => {
    const s = await pair(open)
    await s.store('other', turn(0, question, 'lagoon 潮汐 answer'))
    const search = await s.mount(options)
    for (const query of terms) expect(await ids(search, { query, fields: ['response'] })).toEqual(['original', 'copy'])
    for (const query of ['lagoon', '潮汐']) expect(await ids(search, { query })).toEqual(['other'])
    expect(await ids(search, { query: 'question' })).toEqual(['original', 'copy', 'other'])
  })

  it('counts logical documents toward candidateDepth and ranks tied survivors in Session order', async () => {
    const s = await pair(open)
    await s.store('third', turn(0, question, answer))
    const search = await s.mount({ ...options, candidateLimit: 1, candidateDepth: 2 })
    for (const query of terms) {
      // The two newest document ids win the time tie. Their scores tie as well.
      expect(await search.search({ query })).toMatchObject({
        items: [{ sessionId: 'copy' }, { sessionId: 'third' }], complete: true, hasMore: false,
      })
      expect(await search.search({ query, limit: 1 })).toMatchObject({ items: [{ sessionId: 'copy' }], hasMore: true })
    }
    expect(inspect(s.root).counts).toEqual({ docs: 6, trigrams: 2, bigrams: 2 })
    await checkHistory(search, 'original')
  })

  it('keeps appends private and exposes only the prefix inherited by a fork of the copy', async () => {
    const s = await pair(open)
    const search = await s.mount(options)
    expect(await ids(search, { query: 'harbor' })).toEqual(['original', 'copy'])
    await s.fork('fork', 'copy', 6, turn(7, 'next', 'branch 独有'))
    await checkHistory(search, 'fork')
    await s.append('original', turn(6, 'next', 'cobalt 钴蓝'))
    await s.append('copy', turn(6, 'next', 'silver 银色'))
    for (const [query, id] of [['branch', 'fork'], ['独有', 'fork'], ['cobalt', 'original'], ['银色', 'copy']] as const) {
      expect(await ids(search, { query })).toEqual([id])
    }
    for (const query of terms) expect(await ids(search, { query })).toEqual(['original', 'copy', 'fork'])
    await checkHistory(search, 'copy')
  })
})

describe('copy transactions', () => {
  it('copies the last persisted title without importing a live suffix from the other Session', async () => {
    const s = await jsonlStore()
    const stored = [...turn(0, question, answer), title(6, 'heading')]
    await s.store('original', stored)
    const search = await s.mount(options)
    expect(await ids(search, { query: 'heading' })).toEqual(['original'])
    s.emit(s.live('original'), title(7, 'renamed'), ...turn(8, 'new', 'unwritten'))
    expect(await ids(search, { query: 'unwritten' })).toEqual(['original'])
    await s.store('copy', stored)
    expect(await ids(search, { query: 'heading' })).toEqual(['copy'])
    expect(await ids(search, { query: 'renamed' })).toEqual(['original'])
    expect(await ids(search, { query: 'unwritten' })).toEqual(['original'])
    expect(inspect(s.root).counts).toEqual({ docs: 9, trigrams: 4, bigrams: 2 })
    await checkHistory(search, 'copy')
  })

  it('rolls back the copied rows on a failed write and retries the pending history', async () => {
    const s = await pair()
    const search = await s.mount(options)
    const failure = new Error('copy interrupted')
    afterCopy(() => { throw failure })
    await expect(search.search({ query: 'harbor' })).rejects.toMatchObject({ code: 'SESSION_SEARCH_INDEX_FAILED', cause: failure })
    expect(inspect(s.root).counts).toEqual({ docs: 2, trigrams: 2, bigrams: 2 })
    expect(await ids(search, { query: 'harbor' })).toEqual(['original', 'copy'])
    expect(inspect(s.root).counts).toEqual({ docs: 4, trigrams: 2, bigrams: 2 })
  })

  it('defers the next Session when copying spends the remaining slice time', async () => {
    const s = await pair()
    await s.store('later', [title(0, 'later heading')])
    const search = await s.mount({ buildSliceMs: 10 })
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
    onTestFinished(() => { clock.mockRestore() })
    afterCopy(() => { clock.mockReturnValue(10) })
    expect(await search.search({ query: 'harbor' })).toMatchObject({
      items: [{ sessionId: 'original' }, { sessionId: 'copy' }], complete: false,
    })
    expect(await ids(search, { query: 'heading' })).toEqual(['later'])
  })
})

describe('deleting independent JSONL histories', () => {
  it.each([['original', 'copy'], ['copy', 'original']])('keeps postings after deleting %s until %s is gone', async (first, last) => {
    const s = await pair()
    const search = await s.mount(options)
    const remove = async (id: string) => {
      await (await s.ctx.sessionPersistence.reserveDeletion(SessionId(id))).delete()
      await s.ctx.sessionPersistence.flush()
    }
    expect(await ids(search, { query: 'harbor' })).toEqual(['original', 'copy'])
    expect(inspect(s.root).counts).toEqual({ docs: 4, trigrams: 2, bigrams: 2 })
    await remove(first)
    for (const query of terms) expect(await ids(search, { query })).toEqual([last])
    await checkHistory(search, last)
    await expect(search.searchSession({ sessionId: SessionId(first), query: 'harbor' }))
      .rejects.toMatchObject({ code: 'SESSION_SEARCH_SESSION_NOT_FOUND' })
    expect(inspect(s.root).counts).toEqual({ docs: 2, trigrams: 2, bigrams: 2 })
    await remove(last)
    for (const query of terms) expect(await ids(search, { query })).toEqual([])
    expect(inspect(s.root).counts).toEqual({ docs: 0, trigrams: 0, bigrams: 0 })
  })
})
