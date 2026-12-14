/** Verified DMG installation adapted from UWork Enterprise macUpdate and appUpdateInstaller. */
import { execFile } from 'node:child_process'
import { lstat, mkdtemp, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { distribution } from '@deepseek-ai/dsh-uwork-distribution'

const run = promisify(execFile)
const name = 'UWork Next'
const commandTimeout = 120_000

/**
 * @param bundle - Source, staged, or current bundle on a local volume.
 * @param version - Expected full desktop build version.
 */
export async function verifyNextBundle(bundle: string, version: string): Promise<void> {
  if (basename(bundle) !== name + '.app' || !(await lstat(bundle)).isDirectory()) {
    throw new HarnessError('Unexpected UWork Next application path', 'UWORK_BUNDLE_PATH')
  }
  const plist = join(bundle, 'Contents', 'Info.plist')
  const fields = {
    CFBundleIdentifier: distribution.product, CFBundleShortVersionString: version, CFBundleExecutable: name,
  }
  for (const [key, expected] of Object.entries(fields)) {
    const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, plist], { timeout: commandTimeout })
    if (stdout.trim() !== expected) throw new HarnessError('Unexpected bundle ' + key, 'UWORK_BUNDLE_IDENTITY')
  }
  const binary = join(bundle, 'Contents', 'MacOS', name)
  const { stdout } = await run('/usr/bin/lipo', ['-archs', binary], { timeout: commandTimeout })
  if (stdout.trim() !== 'arm64') throw new HarnessError('Expected Apple silicon bundle', 'UWORK_BUNDLE_ARCH')
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { timeout: commandTimeout })
}

/**
 * Keep the previous bundle recoverable until the replacement has been accepted.
 * @param staged - Complete verified local copy.
 * @param target - Installed application.
 * @param backup - Fresh sibling on the same volume.
 * @param relaunch - Schedule the replacement executable and quit.
 */
export async function swapNextBundle(staged: string, target: string, backup: string, relaunch: () => void): Promise<void> {
  await rename(target, backup)
  let replaced = false
  try {
    await rename(staged, target)
    replaced = true
    relaunch()
  } catch (cause) {
    try {
      if (replaced) await rename(target, staged)
      await rename(backup, target)
    } catch (rollback) {
      throw new HarnessError('Restore the previous application from ' + backup, 'UWORK_ROLLBACK_FAILED', { cause: rollback })
    }
    throw new HarnessError('Previous application restored', 'UWORK_SWAP_FAILED', { cause })
  }
}

/**
 * Stage before shutting down the Host. A mount or validation error leaves the installed app untouched.
 * @param file - Reverified DMG.
 * @param version - Signed installer version.
 * @param current - Launch path and installed version.
 * @param confirm - Confirm installation and lock task admission.
 * @param relaunch - Schedule the verified executable.
 * @returns Whether the replacement was handed off.
 */
export async function installNextDmg(
  file: string, version: string, current: { bundle: string; version: string },
  confirm: () => Promise<boolean>, relaunch: () => void,
): Promise<boolean> {
  const { bundle } = current
  await verifyNextBundle(bundle, current.version)
  const staging = await mkdtemp(join(dirname(bundle), '.uwork-next-'))
  const mount = join(staging, 'volume')
  const staged = join(staging, basename(bundle))
  const backup = join(staging, 'previous.app')
  let mounted = false
  let preserve = false
  async function cleanup(): Promise<void> {
    if (mounted) await run('/usr/bin/hdiutil', ['detach', mount], { timeout: commandTimeout })
    if (!preserve) await rm(staging, { recursive: true, force: true }).catch((error: unknown) => { console.error(error) })
  }
  try {
    await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, file],
      { timeout: commandTimeout })
    mounted = true
    const source = join(mount, basename(bundle))
    await verifyNextBundle(source, version)
    await run('/usr/bin/ditto', [source, staged], { timeout: 300_000 })
    await verifyNextBundle(staged, version)
    await run('/usr/bin/hdiutil', ['detach', mount], { timeout: commandTimeout })
    mounted = false
    if (!await confirm()) return false
    await verifyNextBundle(bundle, current.version)
    try { await swapNextBundle(staged, bundle, backup, relaunch) }
    catch (error) {
      preserve = error instanceof HarnessError && error.code === 'UWORK_ROLLBACK_FAILED'
      throw error
    }
    return true
  } finally {
    await cleanup()
  }
}
