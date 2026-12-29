/** Unpack both installers on their native runner and rehearse an offline UWork Next data rollback. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, mkdirSync, mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const previous = '0.3.0-rc.4.20261223.1'
const baselines = {
  darwin: ['mac-arm64', 'dmg', 'fcec01591a57ce538823ead4d01cca333e5af3089d605d6dc3a20316c06f5c52'],
  win32: ['win-x64', 'exe', '9384c351868968d3151e2a639fed17634faa2c7b4bae386d1ddd75b60c533b42'],
  linux: ['linux-x64', 'AppImage', '49191d282c5dc7c060e6180c1e3e342acc7f5a53bde0b32126d88c8bf25aaabe'],
}
const [target, ext, expected] = baselines[process.platform]
const filename = version => `uwork-next-${version}-${target}-unsigned.${ext}`
const candidate = resolve('.artifacts/uwork-preview', filename(process.env.BUILD_VERSION))
const scratch = mkdtempSync(join(tmpdir(), 'uwork-packages-'))

function execute(file, args, cwd = scratch) {
  execFileSync(file, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] })
}

function unpack(image, name, check) {
  const dir = join(scratch, name)
  mkdirSync(dir)
  if (process.platform === 'darwin') {
    execute('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', dir, image])
    try {
      check(join(dir, 'UWork Next.app', 'Contents'))
    } finally {
      execute('hdiutil', ['detach', dir])
    }
  } else if (process.platform === 'linux') {
    chmodSync(image, 0o755)
    execute(image, ['--appimage-extract'], dir)
    check(join(dir, 'squashfs-root'))
  } else {
    execute('7z', ['x', '-y', '-o' + dir, image, '$PLUGINSDIR/app-64.7z'])
    const root = join(dir, 'application')
    execute('7z', ['x', '-y', '-o' + root, join(dir, '$PLUGINSDIR', 'app-64.7z')])
    check(root)
  }
}

try {
  const baseline = join(scratch, filename(previous))
  execute('gh', ['release', 'download', 'uwork-v' + previous, '--repo', process.env.GITHUB_REPOSITORY,
    '--pattern', filename(previous), '--dir', scratch])
  delete process.env.GH_TOKEN
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(baseline)) hash.update(chunk)
  assert.equal(hash.digest('hex'), expected, 'Unexpected baseline installer digest')
  console.log('Verified baseline', filename(previous), expected)
  unpack(baseline, 'previous', oldRoot => unpack(candidate, 'candidate', newRoot => {
    execFileSync(process.execPath, [join(import.meta.dirname, 'uwork-preview-migration.mjs'), oldRoot, newRoot],
      { stdio: 'inherit', env: { ...process.env, PREVIOUS_VERSION: previous } })
  }))
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
