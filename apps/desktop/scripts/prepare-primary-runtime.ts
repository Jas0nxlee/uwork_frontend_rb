/** Desktop resource locations and signing-aware verification for the shared runtime builder. */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { desktopArtifactStem } from './desktop-product.ts'
import { preparePrimaryRuntime as preparePayload, smokePrimaryRuntime as smokePayload } from '../../../scripts/primary-runtime/prepare.ts'
import { parsePrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/src/index.ts'
import { resolveDesktopBuildTarget, resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { scrubWindowsSigningEnvironment } from './windows-sign.mjs'

/**
 * Prepare Desktop resources for its selected packaging target.
 * @param options - Signed Windows packaging defers execution until its supervised signing stage.
 * @returns Resolves after preparation and, unless deferred, native-target execution checks.
 */
export async function preparePrimaryRuntime(options: { deferSmoke?: boolean } = {}): Promise<void> {
  const paths = resolveDesktopTargetBuildPaths()
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  await preparePayload({ target: resolveDesktopBuildTarget(), output: paths.runtime, cache: paths.downloads, version })
  if (desktopArtifactStem === 'uwork-next') stageExpertBrowser(join(paths.runtime, 'primary-runtime'), paths.downloads)
  if (!options.deferSmoke) smokePrimaryRuntime(join(paths.runtime, 'primary-runtime'))
}

// Ship the same isolated Chromium engine on every Next target. The skill reads paths from load_workspace_dependencies.
function stageExpertBrowser(root: string, downloads: string): void {
  const source = dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json')))
  const version = (JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')) as { version: string }).version
  const cache = join(downloads, 'next-browser-' + version + '-' + process.platform + '-' + process.arch)
  const env = { ...scrubWindowsSigningEnvironment(process.env), PLAYWRIGHT_BROWSERS_PATH: cache }
  execFileSync(process.execPath, [join(source, 'cli.js'), 'install', '--only-shell', 'chromium'], { stdio: 'inherit', env })
  const modules = join(root, 'dependencies', 'node', 'node_modules')
  cpSync(source, join(modules, 'playwright-core'), { recursive: true, filter: path => path !== join(source, 'node_modules') })
  const browsers = join(modules, 'browsers')
  mkdirSync(browsers, { recursive: true })
  const [engine, ...extra] = readdirSync(cache).filter(name => /^chromium_headless_shell-\d+$/u.test(name))
  if (!engine || extra.length) throw new Error('Expected one Chromium headless shell in the Next browser cache')
  cpSync(join(cache, engine), join(browsers, engine), { recursive: true })
  const file = join(root, 'runtime.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as { payloadDigest: string }
  manifest.payloadDigest = createHash('sha256').update([manifest.payloadDigest, version, engine].join('/')).digest('hex')
  writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n')
}

/**
 * Verify Desktop's complete payload after preparation or platform signing.
 * @param root - Final payload directory, including any platform signatures.
 */
export function smokePrimaryRuntime(root: string): void {
  const manifest = parsePrimaryRuntime(JSON.parse(readFileSync(join(root, 'runtime.json'), 'utf8')))
  if (Object.keys(manifest.pythonPackages).length === 0) throw new Error('primary runtime: missing Python distribution versions; prepare the payload before running its smoke checks.')
  const entries = workspaceDependencyPaths(root, manifest)
  if (entries.node === undefined || entries.pnpm === undefined) throw new Error('primary runtime: the Desktop payload must declare node and pnpm components.')
  if (manifest.platform !== process.platform || manifest.arch !== process.arch) {
    console.log('primary runtime: interpreter execution deferred to the target host')
    return
  }
  smokePayload(root, scrubWindowsSigningEnvironment(process.env))
}

if (import.meta.main) await preparePrimaryRuntime()
