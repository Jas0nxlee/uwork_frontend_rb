/** Repeated posting searches over a growing SQLite index. @module */
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionSearchQuery, SessionSearchSessionHit } from '@deepseek-ai/dsh-session-search'
import { openSearchDatabase, transaction } from '../src/database.ts'
import { compileQuery } from '../src/match.ts'
import { compileSessionPredicate, resolveSessionSearchQuery } from '../src/query-plan.ts'
import { SessionSearcher } from '../src/searcher.ts'
import { SearchSqlFiles } from '../src/sql.ts'
import { TextFolder } from '../src/text.ts'
import { IndexWriter } from '../src/writer.ts'
import { jsonlStore, turns } from './fixtures.ts'

/** Drive one poll at a time, independently of how long the background build slice takes. */
async function index(path = ':memory:') {
  const sql = new SearchSqlFiles()
  const db = await openSearchDatabase(path, 'wal', sql, 5_000)
  onTestFinished(() => { db.close() })
  const folder = new TextFolder()
  const searcher = new SessionSearcher(db, sql, {
    weights: { title: 4, prompt: 3, response: 2, thinking: 1, toolCall: 1.5, toolResult: 0.5 },
    snippetChars: 160, candidateLimit: 2, candidateDepth: 3, candidateWindow: 2,
  }, folder)
  const writer = new IndexWriter(db, sql, folder, 2048, () => { searcher.invalidatePostings() })
  // Only matchText checks this, once per scored document. Building excerpts does not.
  const scored = vi.spyOn(folder, 'foldsBeyondLowercase')

  function add(id: string, time: number, text = 'lantern', seq = 2, field: 'response' | 'prompt' = 'response') {
    const owner = writer.addSession({ sessionId: id, cwd: '/w/' + id, createdAt: time, origin: null, parentSession: null })
    writer.setPaths(owner, [{ owner, endSeq: Number.MAX_SAFE_INTEGER }])
    writer.addEvent(owner, seq, time, [{ field, text }])
    return owner
  }

  function poll(options: Partial<SessionSearchQuery> = {}, building = true, preferContent = false) {
    const spec = resolveSessionSearchQuery({ query: 'lantern', ...options }, {
      indexedFields: ['title', 'prompt', 'response'], defaultFields: ['prompt', 'response'], defaultLimit: 10, maxLimit: 100,
    })
    const query = compileQuery(spec.query, folder)!
    const batches = searcher.sessions(spec, query, compileSessionPredicate(spec), building, preferContent)
    const items: SessionSearchSessionHit[] = []
    for (;;) {
      const batch = batches.next()
      if (batch.done) return { items, ids: items.map(item => item.sessionId), hasMore: batch.value }
      items.push(...batch.value)
    }
  }

  return { add, poll, db, writer, scored }
}

describe('posting searches while the index is building', () => {
  it('rechecks the full result on the first complete poll of the mounted service', async () => {
    const store = await jsonlStore()
    for (const id of ['first', 'second', 'third']) await store.store(id, turns(0, 'lantern'))
    const search = await store.mount({ buildSessions: 1 })
    const scored = vi.spyOn(TextFolder.prototype, 'foldsBeyondLowercase')
    onTestFinished(() => { scored.mockRestore() })
    const query = { query: 'lantern' }
    const first = await search.search(query)
    expect(first.complete).toBe(false)
    expect(first.items).toHaveLength(1)
    scored.mockClear()
    const second = await search.search(query, { continuation: true })
    expect(second.complete).toBe(false)
    expect(second.items).toHaveLength(2)
    expect(scored.mock.calls).toEqual([['lantern']])
    scored.mockClear()
    const final = await search.search(query, { continuation: true })
    expect(final.complete).toBe(true)
    expect(final.items).toHaveLength(3)
    expect(scored).toHaveBeenCalledTimes(3)
  })

  it.each(['lantern', '灯塔'])('merges interleaved times, breaking the depth tie by newer rowid for %s', async (query) => {
    const s = await index()
    expect(s.poll({ query }).items).toEqual([])
    s.add('first', 90, query)
    s.add('old-tie', 70, query)
    expect(s.poll({ query }).ids).toEqual(['first', 'old-tie'])
    expect(s.scored).toHaveBeenCalledTimes(2)
    s.scored.mockClear()
    s.add('late-but-old', 55, query)
    s.add('middle', 85, query)
    s.add('new-tie', 70, query)
    s.add('unrelated', 100, 'sextant')
    const merged = s.poll({ query })
    expect(merged.ids).toEqual(['first', 'middle', 'new-tie'])
    expect(s.scored).toHaveBeenCalledTimes(2)
    s.scored.mockClear()
    expect(s.poll({ query })).toEqual(merged)
    expect(s.scored).not.toHaveBeenCalled()
    expect(s.poll({ query }, false)).toEqual(merged)
    expect(s.scored).toHaveBeenCalledTimes(3)
    s.scored.mockClear()
    expect(s.poll({ query })).toEqual(merged)
    expect(s.scored).toHaveBeenCalledTimes(3)
  })

  it('checks previously skipped candidates when a later poll asks for more hits', async () => {
    const s = await index()
    s.add('one', 10)
    s.add('two', 20)
    s.add('three', 30)
    expect(s.poll({ limit: 1 })).toMatchObject({ ids: ['three'], hasMore: true })
    expect(s.scored).toHaveBeenCalledTimes(2)
    s.scored.mockClear()
    expect(s.poll({ limit: 3 })).toMatchObject({ ids: ['three', 'two', 'one'], hasMore: false })
    expect(s.scored).toHaveBeenCalledTimes(1)
  })

  it('keeps a rejected trigram candidate out of later results without rescoring it', async () => {
    const s = await index()
    s.add('false-positive', 30, 'lan ant nte ter ern')
    expect(s.poll().ids).toEqual([])
    expect(s.scored).toHaveBeenCalledTimes(1)
    s.scored.mockClear()
    s.add('exact', 10)
    expect(s.poll().ids).toEqual(['exact'])
    expect(s.scored.mock.calls).toEqual([['lantern']])
  })

  it('rechecks the batch after verification fails instead of caching empty results', async () => {
    const s = await index()
    s.add('one', 10)
    s.add('two', 20)
    s.scored.mockImplementationOnce(() => { throw new Error('verification interrupted') })
    expect(() => s.poll()).toThrow()
    expect(s.poll().ids).toEqual(['two', 'one'])
  })

  it('binds matches to the query, fields, event ranges and Session predicate values', async () => {
    const s = await index()
    s.add('a', 10, 'lantern amber', 2, 'prompt')
    s.add('b', 20, 'lantern violet', 3)
    expect(s.poll({ query: 'amber' }).ids).toEqual(['a'])
    expect(s.poll({ query: 'violet' }).ids).toEqual(['b'])
    expect(s.poll({ fields: ['response'] }).ids).toEqual(['b'])
    expect(s.poll({ fields: ['prompt'] }).ids).toEqual(['a'])
    expect(s.poll({ eventTime: { to: 10 } }).ids).toEqual(['a'])
    expect(s.poll({ eventTime: { to: 20 } }).ids).toEqual(['a', 'b'])
    expect(s.poll({ eventSeq: { from: SessionSeq(3) } }).ids).toEqual(['b'])
    expect(s.poll({ eventSeq: { from: SessionSeq(2) } }).ids).toEqual(['a', 'b'])
    expect(s.poll({ scope: { kind: 'workspace', paths: ['/w/a'] } }).ids).toEqual(['a'])
    expect(s.poll({ scope: { kind: 'workspace', paths: ['/w/b'] } }).ids).toEqual(['b'])
    expect(s.poll({ excludeSessionIds: [SessionId('b')] }).ids).toEqual(['a'])
  })

  it('reads the new title and reapplies excerpt preference to an already scored body', async () => {
    const s = await index()
    const owner = s.add('a', 10, 'lantern body')
    const query = { fields: ['title', 'response'] } as const
    expect(s.poll(query).items[0]?.match.field).toBe('response')
    s.writer.addEvent(owner, 3, 20, [{ field: 'title', text: 'lantern' }])
    expect(s.poll(query).items[0]?.match.field).toBe('title')
    expect(s.poll(query, true, true).items[0]).toMatchObject({
      title: 'lantern', match: { field: 'response', snippet: 'lantern body' },
    })
    expect(s.scored.mock.calls.filter(([text]) => text === 'lantern body')).toHaveLength(1)
  })

  it('discards verified rows when a fork gains shared history without new postings', async () => {
    const s = await index()
    const parent = s.add('parent', 10)
    expect(s.poll().ids).toEqual(['parent'])
    const child = s.writer.addSession({ sessionId: 'fork', cwd: '/w/fork', createdAt: 40, origin: 'rewind', parentSession: 'parent' })
    s.writer.setPaths(child, [{ owner: parent, endSeq: 3 }, { owner: child, endSeq: Number.MAX_SAFE_INTEGER }])
    const shared = s.poll()
    expect(shared.ids).toEqual(['parent', 'fork'])
    expect(shared.items[1]).toMatchObject({ parentSession: 'parent', match: { seq: 2 } })
    expect(s.poll()).toEqual(shared)
    s.writer.removeSession(parent)
    expect(s.poll().ids).toEqual(['fork'])
  })

  it.each(['local', 'peer'])('detects %s deletion and rowid reuse by a different Session', async (mode) => {
    const store = await jsonlStore()
    const path = join(store.root, 'postings.sqlite')
    const reader = await index(path)
    const editor = mode === 'peer' ? await index(path) : reader
    const old = reader.add('old', 10, 'old lantern')
    const document = reader.db.prepare('SELECT doc_id FROM docs')
    const previous = document.all()
    expect(previous).toHaveLength(1)
    expect(reader.poll().ids).toEqual(['old'])
    const version = reader.db.prepare('PRAGMA data_version')
    const before = version.get()
    transaction(editor.db, () => {
      editor.writer.removeDocs(old, 0)
      editor.add('new', 20, 'new lantern')
    })
    expect(document.all()).toEqual(previous)
    expect(version.get()?.data_version === before?.data_version).toBe(mode === 'local')
    const result = reader.poll()
    expect(result.ids).toEqual(['new'])
    expect(result.items[0]?.match).toMatchObject({ time: 20, snippet: 'new lantern' })
    expect(reader.poll({}, false)).toEqual(result)
  })
})
