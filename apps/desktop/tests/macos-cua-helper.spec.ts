/** Desktop must ship the helper selected by the installed macOS provider. */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { CUA_APPLICATION, CUA_MANIFEST, sealCuaApplication } from '../../../scripts/cua-helper/payload.ts'
import { prepareMacOSCuaHelper, verifyMacOSCuaHelper } from '../scripts/macos-cua-helper.ts'

const build = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFileSync: build,
}))
afterEach(() => { build.mockReset() })

function runtime() {
  const root = mkdtempSync(join(tmpdir(), 'desktop-mac-cua-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const plugin = join(root, 'node_modules/@deepseek-ai/dsh-cua-macos')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'package.json'), '{}')
  return { root, plugin, scratch: join(root, 'scratch') }
}

function stage(directory: string, arch: 'arm64' | 'x64', wrongCapture = false) {
  const app = join(directory, 'build', CUA_APPLICATION)
  const arm = Buffer.from('cffaedfe0c000001', 'hex')
  const intel = Buffer.from('cffaedfe07000001', 'hex')
  const executable = arch === 'arm64' ? arm : intel
  for (const [file, bytes] of Object.entries({
    'Info.plist': 'identity', 'Resources/DSHComputerUse.icns': 'icon', '_CodeSignature/CodeResources': 'signature',
    'MacOS/dsh-cua-native': executable, 'Helpers/dsh-app-cast-helper': wrongCapture ? intel : executable,
  })) {
    const path = join(app, 'Contents', file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, bytes, { mode: Buffer.isBuffer(bytes) ? 0o755 : 0o644 })
  }
  sealCuaApplication(directory, app)
}

it('rejects a missing provider before invoking Swift', () => {
  const { root, plugin, scratch } = runtime()
  rmSync(join(plugin, 'package.json'))
  expect(() => { prepareMacOSCuaHelper(root, 'arm64', scratch) }).toThrow('missing Computer Use provider')
  expect(build).not.toHaveBeenCalled()
})

it('rejects a missing release helper without substituting an ad-hoc build', () => {
  const { root } = runtime()
  expect(() => { prepareMacOSCuaHelper(root, 'arm64') }).toThrow('darwin-arm64')
  expect(build).not.toHaveBeenCalled()
})

// Windows filesystems do not preserve the POSIX executable bits in a macOS receipt.
it.skipIf(process.platform === 'win32').each([['arm64', 'arm64'], ['x64', 'x86_64']] as const)(
  'builds only the selected %s application for an unsigned runtime', (arch, swiftArch) => {
    const { root, plugin, scratch } = runtime()
    const output = join(plugin, 'native/bin', `darwin-${arch}`)
    const manifest = join(plugin, CUA_MANIFEST)
    writeFileSync(manifest, 'previous release')
    mkdirSync(join(output, 'stale'), { recursive: true })
    build.mockImplementationOnce(() => { stage(output, arch) })
    prepareMacOSCuaHelper(root, arch, scratch)
    expect(build).toHaveBeenCalledExactlyOnceWith('/usr/bin/xcrun', [
      'python3', expect.stringContaining('build_app.py'), '--arch', swiftArch, '--scratch-path', scratch,
      '--output-directory', output, '--identity', '-',
    ], { stdio: 'inherit' })
    expect(existsSync(manifest)).toBe(false)
    rmSync(join(output, 'current.json'))
    expect(() => { verifyMacOSCuaHelper(root, arch) }).toThrow('current.json')
  },
)

it.skipIf(process.platform === 'win32')('uses the staged release helper without rebuilding it', () => {
  const { root, plugin } = runtime()
  stage(join(plugin, 'native/bin/darwin-arm64'), 'arm64')
  prepareMacOSCuaHelper(root, 'arm64')
  expect(build).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')('rejects a capture companion built for another Mac CPU even with a valid digest', () => {
  const { root, plugin } = runtime()
  stage(join(plugin, 'native/bin/darwin-arm64'), 'arm64', true)
  expect(() => { verifyMacOSCuaHelper(root, 'arm64') }).toThrow('dsh-app-cast-helper')
})
