import { describe, expect, test } from 'vitest'

import { phoneReplyText, truncateRedactedChars } from '../src/redact.ts'

const notice = '手机仅显示部分回复，请在电脑上查看完整内容'
const pad = 'x'.repeat(40)

describe('Phone reply redaction', () => {
  test('redacts double-quoted, single-quoted and unquoted credentials and Bearer tokens', () => {
    expect(truncateRedactedChars('password="secret"', 100)).toBe('password="[redacted]"')
    expect(truncateRedactedChars("password='secret'", 100)).toBe("password='[redacted]'")
    expect(truncateRedactedChars('password=secret', 100)).toBe('password=[redacted]')
    expect(truncateRedactedChars('token Bearer abc.def', 100)).toBe('token Bearer [redacted]')
    expect(truncateRedactedChars('password="[redacted]"', 100)).toBe('password="[redacted]"')
    expect(truncateRedactedChars('password=', 100)).toBe('password=[redacted]')
  })

  test('cuts a credential assignment that was truncated mid-redaction', () => {
    expect(truncateRedactedChars('hello password=secret', 20)).toBe('hello ')
    expect(truncateRedactedChars('password=secret', 14)).toBe('')
    expect(truncateRedactedChars('password=secret', 10)).toBe('')
    expect(truncateRedactedChars('abc\uD800', 3)).toBe('abc')
    expect(truncateRedactedChars('abc', 100)).toBe('abc')
  })

  test('returns the partial notice when a truncated preview cannot be shown safely', () => {
    const input = 'hello password=secret'
    expect(phoneReplyText(input, 'hello password=[redacted]'.length)).toBe('hello password=[redacted]')
    expect(phoneReplyText(input, 10)).toBe('')
    expect(phoneReplyText(input, notice.length + 2)).toBe(notice)
    expect(phoneReplyText(input, notice.length)).toBe(notice)
    expect(phoneReplyText(input, notice.length - 1)).toBe('')
    const tiny = 'x'
    expect(phoneReplyText(tiny, 10)).toBe(tiny)
  })

  test('inspects credentials decoded from escaped JSON strings, keys and arrays', () => {
    expect(phoneReplyText(`{"v":"password\\u003dsecret","pad":"${pad}"}`, 30)).toBe(notice)
    expect(phoneReplyText(`{"password\\u003dsecret":"safe","pad":"${pad}"}`, 30)).toBe(notice)
    expect(phoneReplyText(`["password\\u003dsecret","${pad}"]`, 30)).toBe(notice)
    expect(phoneReplyText(JSON.stringify(`{"password\\u003dsecret":"safe","pad":"${pad}"}`), 30)).toBe(notice)
    expect(phoneReplyText(`["password\\u003dsecret","${pad}"]`, 30)).toBe(notice)
  })

  test('accepts already masked credentials in decoded JSON strings', () => {
    const cases = [
      'password\\u003d',
      'password\\u003d[redacted]',
      'password\\u003d\\"[redacted]\\"',
      "password\\u003d'[redacted]'",
    ]
    for (const value of cases) {
      const text = `{"v":"${value}","pad":"${pad}"}`
      expect(phoneReplyText(text, 30)).toMatch(/手机仅显示部分回复/u)
    }
  })

  test('reports decoded JSON secret fields and primitives without altering safe output', () => {
    expect(phoneReplyText(`{"tok\\u0065n":5,"pad":"${pad}"}`, 30)).toBe(notice)
    expect(phoneReplyText(`{"tok\\u0065n":"[redacted]","pad":"${pad}"}`, 30)).toMatch(/^手机仅显示部分回复/u)
    expect(phoneReplyText(`[1,2,3,"${pad}"]`, 30)).toMatch(/^手机仅显示部分回复/u)
    expect(phoneReplyText(`{"password":"[redacted]","pad":"${pad}"}`, 30)).toMatch(/^手机仅显示部分回复/u)
  })

  test('stops structured inspection beyond the depth budget', () => {
    expect(phoneReplyText(`${'['.repeat(60)}"${pad}"${']'.repeat(60)}`, 30)).toBe(notice)
    expect(phoneReplyText(`${'['.repeat(47)}"${pad}"${']'.repeat(47)}`, 30)).toMatch(/^手机仅显示部分回复/u)
  })

  test('falls back to plain credential inspection for malformed JSON shapes', () => {
    expect(phoneReplyText(`{not json ${pad}}`, 30)).toMatch(/^手机仅显示部分回复/u)
    expect(phoneReplyText(`[not json ${pad}]`, 30)).toMatch(/^手机仅显示部分回复/u)
    expect(phoneReplyText(`"${pad}"def"`, 30)).toMatch(/^手机仅显示部分回复/u)
    expect(phoneReplyText(`["\\"","${pad}"]`, 30)).toMatch(/^手机仅显示部分回复/u)
    expect(phoneReplyText(`[not json password=secret ${pad}]`, 30)).toBe('[not json password=[redacted]')
  })
  test('masks a JSON password before a decoded secret key forces an empty preview', () => {
    const json = '{"password":"[redacted]","tok\\u0065n":5}'
    expect(truncateRedactedChars(json + ' trailing', json.length)).toBe('')
    expect(phoneReplyText(json + ' trailing', json.length)).toBe(notice + '\n\n' + phoneReplyText(json + ' trailing', json.length).slice(notice.length + 2))
  })

  test('drops a redacted slice that still exposes an escaped secret field', () => {
    const escapedKey = '{"tok\\u0065n":5}'
    const padded = escapedKey + ' '.repeat(30)
    expect(truncateRedactedChars(padded, escapedKey.length)).toBe('')
    expect(phoneReplyText(padded, 30)).toBe(notice)
    const mixed = 'password=[redacted] token=secret ' + 'x'.repeat(30)
    expect(truncateRedactedChars(mixed, 'password=[redacted] token=[redact'.length)).toBe('password=[redacted]')
  })
})
