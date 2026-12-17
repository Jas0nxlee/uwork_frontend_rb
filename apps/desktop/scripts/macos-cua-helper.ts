/** Prepare the macOS Computer Use application for Desktop and check its on-disk payload. */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CUA_MANIFEST, readCuaApplication } from '../../../scripts/cua-helper/payload.ts'
import { matchingArchitecture } from './native-package-builds.mjs'

const provider = 'node_modules/@deepseek-ai/dsh-cua-macos'

/**
 * Build an ad-hoc helper only in the unsigned Desktop runtime. Release builds keep their staged applications.
 * @param root - Materialized Desktop runtime, separate from the source checkout and package store.
 * @param arch - Target Mac architecture.
 * @param scratch - Temporary Swift build directory for unsigned packaging, absent for release signing.
 */
export function prepareMacOSCuaHelper(root: string, arch: 'arm64' | 'x64', scratch?: string): void {
  const plugin = join(root, provider)
  if (!existsSync(join(plugin, 'package.json'))) throw new Error(`desktop runtime: missing Computer Use provider at ${plugin}`)
  if (scratch !== undefined) {
    const bin = join(plugin, 'native/bin')
    rmSync(bin, { recursive: true, force: true })
    rmSync(join(plugin, CUA_MANIFEST), { force: true })
    const builder = resolve(import.meta.dirname, '../../../packages/computer-use/cua-macos/native/build_app.py')
    execFileSync('/usr/bin/xcrun', ['python3', builder, '--arch', arch === 'x64' ? 'x86_64' : 'arm64',
      '--scratch-path', scratch, '--output-directory', join(bin, `darwin-${arch}`), '--identity', '-'], { stdio: 'inherit' })
  }
  verifyMacOSCuaHelper(root, arch)
}

/**
 * Check the selected application, both executable architectures and the receipt digest.
 * @param root - Prepared runtime or the physical dsh directory under app.asar.unpacked.
 * @param arch - Target Mac architecture.
 */
export function verifyMacOSCuaHelper(root: string, arch: 'arm64' | 'x64'): void {
  const { application } = readCuaApplication(join(root, provider, 'native/bin', `darwin-${arch}`))
  for (const path of ['MacOS/dsh-cua-native', 'Helpers/dsh-app-cast-helper']) {
    const executable = join(application, 'Contents', path)
    if (!matchingArchitecture(readFileSync(executable), { platform: 'darwin', arch })) {
      throw new Error(`desktop runtime: expected a macOS ${arch} executable at ${executable}`)
    }
  }
}
