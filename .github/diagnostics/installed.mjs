/** Verify the downloaded executable and test a synthetic project in a fresh profile. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, chmodSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const win = process.platform === 'win32'
assert(win || process.platform === 'linux')
const suffix = win ? 'win-x64-unsigned.exe' : 'linux-x64-unsigned.AppImage'
const image = resolve('.artifacts/diagnose', 'uwork-next-' + process.env.UWORK_VERSION + '-' + suffix)
const hash = createHash('sha256')
for await (const chunk of createReadStream(image)) hash.update(chunk)
const digest = hash.digest('hex')
assert.equal(digest, win
  ? '24c54b23736d23436f05841f75fde5e1ed9624663d073095b6201074d0e49261'
  : '733e1953a70b42cc0dd73733b854cc77f8e417c49fe4730d6fc33aea4cf02d42')
console.log('Published SHA-256 verified', digest)
const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uwork-verify-')))
try {
  const extract = (file, args) => execFileSync(file, args, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
  const app = join(root, win ? 'application' : 'squashfs-root')
  if (win) {
    extract('7z', ['x', '-y', image, '$PLUGINSDIR/app-64.7z'])
    extract('7z', ['x', '-y', '-o' + app, join(root, '$PLUGINSDIR', 'app-64.7z')])
  } else {
    chmodSync(image, 0o755)
    extract(image, ['--appimage-extract'])
    const bin = join(root, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), [
      '#!/bin/sh',
      'if [ "$DELAY_ONCE" = 1 ] && [ "$5" = rev-parse ] && mkdir .git/slow-once 2>/dev/null; then',
      '  echo "$*" > .git/slow-once/args',
      '  sleep 3.4',
      'fi',
      'exec /usr/bin/git "$@"',
      '',
    ].join('\n'), { mode: 0o700 })
  }
  const executable = join(app, win ? 'UWork Next.exe' : 'uwork-next')
  const fixture = join(import.meta.dirname, win ? 'packaged-ptc.mjs' : 'packaged-workspace.mjs')
  for (const delay of win ? ['0'] : ['0', '1']) {
    const cwd = join(root, 'project-' + delay)
    const home = join(root, 'home-' + delay)
    mkdirSync(cwd)
    mkdirSync(home)
    const env = {
      HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_DESKTOP_HOME: home,
      APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home,
      XDG_DATA_HOME: home, TMPDIR: root, TEMP: root, TMP: root, XDG_STATE_HOME: home,
      PATH: win ? process.env.PATH : join(root, 'bin') + delimiter + '/usr/bin:/bin',
      DELAY_ONCE: delay, ELECTRON_RUN_AS_NODE: '1',
    }
    if (win) {
      for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive', 'ComSpec', 'PATHEXT']) env[key] = process.env[key]
    }
    execFileSync(executable, ['--expose-internals', fixture, join(app, 'resources', 'app.asar')], {
      env, cwd, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'], timeout: 60000,
    })
  }
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
