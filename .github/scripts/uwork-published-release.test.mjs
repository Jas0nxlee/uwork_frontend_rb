/** Exercise the publication CLI with the preview workflow's actual collector and synthetic installers. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const version = '0.3.0-rc.2.20261217.1'
const tag = 'uwork-v' + version
const commit = 'a'.repeat(40)
const other = 'b'.repeat(40)
const linux = `uwork-next-${version}-linux-x64-unsigned.AppImage`

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'uwork-published-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const directory = join(cwd, '.artifacts/uwork-preview')
  const json = join(cwd, 'release.json')
  const output = join(cwd, 'output')
  writeFileSync(output, 'existing=value\n')
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ version: '0.3.0-rc.2' }))
  function build(mode, target = '') {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'uwork-preview-release.mjs'), mode], {
      cwd, encoding: 'utf8', env: { BUILD_VERSION: version, GITHUB_REF: 'refs/heads/master', GITHUB_SHA: commit, PACKAGE_TARGET: target },
    })
    assert.equal(result.status, 0, result.stderr)
  }
  for (const [target, ext] of [['mac-arm64', 'dmg'], ['win-x64', 'exe'], ['linux-x64', 'AppImage']]) {
    const source = join(cwd, 'apps/desktop/.desktop-build/targets', target, 'unsigned-artifacts')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, `uwork-next-${version}-${target}-unsigned.${ext}`), 'Synthetic installer for ' + target)
    build('collect', target)
  }
  build('verify')
  const file = name => join(directory, name)
  function asset(name) {
    const bytes = readFileSync(file(name))
    return { name, state: 'uploaded', size: bytes.length, digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }
  }
  const assets = readdirSync(directory).map(asset)
  const release = { tag_name: tag, target_commitish: commit, draft: false, published_at: '2026-12-17T10:00:00Z', assets }
  function run(changes = {}, env = {}) {
    writeFileSync(json, JSON.stringify({ ...release, ...changes }))
    return spawnSync(process.execPath, [join(import.meta.dirname, 'uwork-published-release.mjs')], {
      cwd, encoding: 'utf8', env: {
        RELEASE_TAG: tag, RELEASE_COMMIT: commit, RELEASE_JSON: json, ASSET_DIR: directory, GITHUB_OUTPUT: output, ...env,
      },
    })
  }
  function reject(pattern, changes, env) {
    const result = run(changes, env)
    assert.equal(result.status, 1, result.stderr)
    assert.match(result.stderr, pattern)
    assert.equal(readFileSync(output, 'utf8'), 'existing=value\n')
  }
  return { cwd, directory, file, output, assets, asset, run, reject }
}

test('appends the complete version only after checking all ten downloads against the resolved commit', t => {
  const { run, output, assets, asset } = fixture(t)
  assert.equal(assets.length, 10)
  for (const target_commitish of [commit, 'master']) {
    const result = run({ target_commitish, assets: assets.toReversed() })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(assets.map(item => asset(item.name)), assets)
  }
  assert.equal(readFileSync(output, 'utf8'), `existing=value\nversion=${version}\nversion=${version}\n`)
})

test('rejects invalid previews, unpublished records and mismatching or unresolved source revisions', t => {
  const { reject } = fixture(t)
  for (const invalid of ['uwork-v1.2.3', tag + '/path', tag + '\nkey=value', tag.replace('1217', '0230'), tag.slice(0, -1) + '0']) {
    reject(/Invalid UWork preview/, { tag_name: invalid }, { RELEASE_TAG: invalid })
  }
  for (const published_at of [null, 'invalid', '0', '2026-02-30T00:00:00Z']) reject(/published GitHub release/, { published_at })
  for (const changes of [{ draft: true }, { tag_name: 'other' },
    { target_commitish: other }, { target_commitish: 'feature' }]) reject(/published GitHub release/, changes)
  reject(/resolved tag commit/, { target_commitish: 'master' }, { RELEASE_COMMIT: '' })
  reject(/metadata mismatch/, { target_commitish: 'master' }, { RELEASE_COMMIT: other })
})

test('rejects extra, missing, duplicate, renamed and altered GitHub downloads', t => {
  const { reject, assets, file } = fixture(t)
  reject(/asset set/, { assets: assets.slice(1) })
  reject(/asset set/, { assets: [...assets, assets[0]] })
  reject(/asset set/, { assets: assets.with(1, assets[0]) })
  for (const changes of [{ name: '../file' }, { name: linux.replace('-unsigned', '') }, { state: 'new' }, { size: 0 }, { digest: null }]) {
    reject(/invalid GitHub asset/, { assets: assets.map(item => item.name === linux ? { ...item, ...changes } : item) })
  }
  for (const name of [linux, 'mac-arm64.json', linux + '.sha256', 'SHA256SUMS']) {
    const bytes = readFileSync(file(name))
    writeFileSync(file(name), bytes.subarray(1))
    reject(/size mismatch/)
    writeFileSync(file(name), Buffer.alloc(bytes.length))
    reject(/digest mismatch/)
    writeFileSync(file(name), bytes)
  }
})

test('rejects inconsistent manifests and checksum files even when their GitHub digests match', t => {
  const { reject, file, assets, asset } = fixture(t)
  function replace(name, data, pattern) {
    const bytes = readFileSync(file(name))
    writeFileSync(file(name), data)
    reject(pattern, { assets: assets.map(item => item.name === name ? asset(name) : item) })
    writeFileSync(file(name), bytes)
  }
  const record = JSON.parse(readFileSync(file('linux-x64.json'), 'utf8'))
  for (const changes of [{ signed: true }, { name: '../' + linux }, { version: 'old' }, { commit: other },
    { target: 'win-x64' }, { size: 1 }, { sha256: '0'.repeat(64) }]) {
    replace('linux-x64.json', JSON.stringify({ ...record, ...changes }), /metadata mismatch/)
  }
  replace(linux + '.sha256', record.sha256 + '  ../' + linux + '\n', /Checksum mismatch/)
  replace('SHA256SUMS', readFileSync(file(linux + '.sha256')), /SHA256SUMS mismatch/)
})

test('rejects extra local files and links even when they resolve to identical bytes', t => {
  const { cwd, directory, file, output, reject } = fixture(t)
  const linkedOutput = join(cwd, 'linked-output')
  symlinkSync(output, linkedOutput)
  reject(/ELOOP/, {}, { GITHUB_OUTPUT: linkedOutput })
  const linkedRecord = join(cwd, 'linked-release')
  symlinkSync(join(cwd, 'release.json'), linkedRecord)
  reject(/regular release record/, {}, { RELEASE_JSON: linkedRecord })
  writeFileSync(file('extra'), '')
  reject(/published regular files/)
  rmSync(file('extra'))
  const link = join(cwd, 'linked-assets')
  symlinkSync(directory, link, 'dir')
  reject(/isolated asset directory/, {}, { ASSET_DIR: link })
  const outside = join(cwd, 'outside')
  renameSync(file(linux), outside)
  reject(/published regular files/)
  symlinkSync(outside, file(linux))
  reject(/published regular files/)
})
