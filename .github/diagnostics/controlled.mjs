/** Exercise controlled delivery of a worker frame or Git completion on the tagged and patched tests. */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, delimiter, resolve } from 'node:path'

const base = '52cf8a1b6b6af074db85893d9c6eb2d56128a697'
const windows = process.platform === 'win32' || process.argv.includes('windows')
const spec = windows ? 'packages/ptc-runtime/ptc-runtime-node/tests/persistent.spec.ts' : 'packages/deliverables/workspace-changes/tests/plugin.spec.ts'
const pattern = windows ? 'terminates after unacknowledged' : 'places files above the working directory|records inside the turn|keeps an interrupted turn'
const fixed = readFileSync(spec, 'utf8')
const original = execFileSync('git', ['show', base + ':' + spec], { encoding: 'utf8' })
const dir = mkdtempSync(join(tmpdir(), 'uwork-check-'))
const executable = process.execPath
const vitest = resolve('node_modules/vitest/vitest.mjs')

function delayControl(source) {
  const setup = '    await run(\'var kept = 42; var fs = await import("node:fs");\')'
  const file = '      await expect.poll(async () => readFile(join(cwd, \'entered-loop\'), \'utf8\')).toBe(\'ready\')'
  const start = source.indexOf(setup)
  assert(start > 0 && start === source.lastIndexOf(setup))
  const mark = source.indexOf(file, start)
  assert(mark > start)
  return source.slice(0, start) + [
    "    const spawned = vi.spyOn(ctx.subprocess, 'spawn')",
    '    onTestFinished(() => { spawned.mockRestore() })',
    setup,
    '    const control = spawned.mock.results[0].value.control',
    '    control.pause()',
  ].join('\n') + source.slice(start + setup.length, mark + file.length) + [
    '',
    '      await expect.poll(() => control.readableLength).toBeGreaterThan(0)',
    "      console.log('Control bytes queued before release', control.readableLength)",
    '      control.resume()',
  ].join('\n') + source.slice(mark + file.length)
}

function check(label, source, negative) {
  const report = join(dir, label + '.json')
  const env = { ...process.env, DSH_COVERAGE_TEST_TIMEOUT_MS: '90000', NO_COLOR: '1' }
  delete env.FORCE_COLOR
  if (!windows) {
    const git = join(dir, 'git')
    writeFileSync(git, [
      '#!/bin/sh',
      'case "$PWD:$*" in',
      '  *dsh-workspace-changes-repo-*:*"rev-parse --show-toplevel --absolute-git-dir --git-path objects")',
      '    if mkdir "$(/usr/bin/git rev-parse --absolute-git-dir)/delay-once" 2>/dev/null; then',
      '      echo started >> "$CHECK_TRACE"',
      '      sleep 3.4',
      '      echo resumed >> "$CHECK_TRACE"',
      '    fi ;;',
      'esac',
      'exec /usr/bin/git "$@"',
      '',
    ].join('\n'))
    chmodSync(git, 0o700)
    env.PATH = dir + delimiter + env.PATH
    env.CHECK_TRACE = join(dir, label + '.trace')
  }
  writeFileSync(spec, windows ? delayControl(source) : source)
  const run = spawnSync(executable, [vitest, 'run', spec, '-t', pattern, '--reporter=json', '--outputFile=' + report], {
    env, encoding: 'utf8', timeout: 180000, maxBuffer: 16 * 1024 * 1024,
  })
  assert.ifError(run.error)
  assert.equal(run.signal, null)
  if (run.status !== (negative ? 1 : 0)) console.log(run.stdout, run.stderr)
  const cases = JSON.parse(readFileSync(report, 'utf8')).testResults.flatMap(s => s.assertionResults)
    .filter(t => ['passed', 'failed'].includes(t.status))
  const failed = cases.filter(t => t.status === 'failed')
  console.log(label, JSON.stringify(cases.map(t => [t.title, t.status, t.failureMessages?.[0]?.split('\n')[0] ?? ''])))
  assert.equal(cases.length, windows ? 4 : 3)
  const expectedFailures = windows ? 2 : 3
  assert.equal(failed.length, negative ? expectedFailures : 0)
  assert.equal(run.status, negative ? 1 : 0)
  if (windows) {
    for (const t of failed) {
      assert.match(t.title, /unacknowledged abort/)
      assert.match(t.failureMessages.join(' '), /expected \[\] to deeply equal.*before stop/)
    }
  } else {
    const trace = readFileSync(env.CHECK_TRACE, 'utf8')
    console.log('Git delay events', label, trace.trim().split('\n'))
    assert.equal(trace.match(/started/g)?.length, 3)
    if (negative) {
      const msg = failed.map(t => t.failureMessages.join(' ')).join('\n')
      assert.match(msg, /undefined.*seq/)
      assert.match(msg, /undefined.*files/)
      assert.match(msg, /two\.txt.*one\.txt/)
    } else assert.equal(trace.match(/resumed/g)?.length, 3)
  }
}
try {
  assert.notEqual(fixed, original)
  check('released', original, true)
  check('patched', fixed, false)
} finally {
  writeFileSync(spec, fixed)
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
}
console.log('Expected failures reproduced and fixed tests passed under the same conditions.')
