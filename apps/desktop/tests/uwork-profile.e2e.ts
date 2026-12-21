/** Built Desktop profile startup and recovery without model calls or installed application data. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it, onTestFinished } from 'vitest'
import { loadProfileDirectory } from '@deepseek-ai/dsh-app-boot'
import { desktopProduct } from '../../desktop-host/src/product.ts'
import { prepareDevelopmentProject } from '../scripts/development-project.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../src/host-protocol.ts'
import { DesktopHostProcess } from '../src/host-process.ts'
import { resolveDesktopPaths } from '../src/paths.ts'
import { resolveDesktopProfileBundles } from '../src/profile-bundles.ts'
import { DesktopProjectManager } from '../src/project-manager.ts'
import { connectDesktopWelcome } from '../src/welcome-backend.ts'

const repository = fileURLToPath(new URL('../../../', import.meta.url))

it('boots the configured UWork layer and preserves it after external-plugin recovery', { retry: 0 }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'uwork-desktop-profile-')))
  const resources: { host?: DesktopHostProcess } = {}
  onTestFinished(async () => {
    try { await resources.host?.stop() } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 })
    }
  })
  const appManifest = join(repository, 'apps/desktop/package.json')
  const manifest = JSON.parse(readFileSync(appManifest, 'utf8')) as { version: string }
  const bundles = resolveDesktopProfileBundles(desktopProduct(manifest))
  expect(bundles).toEqual(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-desktop-host',
    '@deepseek-ai/dsh-uwork-desktop'])
  const userHome = join(root, '用户 home')
  const home = join(userHome, '.uwork/harness-preview')
  const legacyFiles = ['.uwork/v2/settings.json', '.uwork/cli/settings.json', '.dsh/settings.json']
    .map(name => join(userHome, name))
  for (const file of legacyFiles) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '{"legacy":"must remain unchanged"}\n')
  }
  const legacySnapshot = () => legacyFiles.map(file => ({
    hash: createHash('sha256').update(readFileSync(file)).digest('hex'),
    mtime: statSync(file).mtimeMs,
  }))
  const originalLegacy = legacySnapshot()
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest))
  const runtime = prepareDevelopmentProject({ projectDir: join(root, 'project'),
    cliDir: join(repository, 'apps/cli'), hostDir: join(repository, 'apps/desktop-host'),
    dependencyDir: join(repository, 'node_modules/.pnpm/node_modules'),
    release: { schemaVersion: 1, version: manifest.version, nodeVersion: process.versions.node,
      pnpmVersion: (JSON.parse(readFileSync(join(repository, 'apps/desktop/node_modules/pnpm/package.json'), 'utf8')) as { version: string }).version,
      hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION },
    target: process.platform === 'win32' ? 'win-x64' : 'mac-arm64', bundles, bundleAnchor: appManifest,
  })
  cpSync(join(repository, 'packages/skill/skill-office/assets'), join(root, 'runtime/office-skills'), { recursive: true })
  const nodeBin = join(root, 'runtime/primary-runtime/dependencies/node/bin')
  mkdirSync(nodeBin, { recursive: true })
  cpSync(process.execPath, join(nodeBin, process.platform === 'win32' ? 'node.exe' : 'node'))
  const paths = resolveDesktopPaths(home)
  const manager = new DesktopProjectManager(paths, { dsh: runtime }, bundles)
  await manager.applyRelease()
  const anchor = join(runtime, 'node_modules/@deepseek-ai/dsh/package.json')
  const profile = () => loadProfileDirectory('dsh', paths.profile, anchor)
  expect(profile().skippedBundles).toEqual([])
  expect(profile().layers.map(layer => layer.packageName)).toEqual(bundles)
  const userBundle = join(paths.profile, 'node_modules', 'user-addon')
  mkdirSync(userBundle, { recursive: true })
  writeFileSync(join(userBundle, 'package.json'), JSON.stringify({ name: 'user-addon', version: '1.0.0', dsh: { bundle: { patch: './bundle.yml' } } }))
  writeFileSync(join(userBundle, 'bundle.yml'), '[]\n')
  const profileManifest = join(paths.profile, 'package.json')
  const current = JSON.parse(readFileSync(profileManifest, 'utf8')) as { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } }
  current.dependencies['user-addon'] = '1.0.0'
  current.dsh.profile.bundles.push('user-addon')
  writeFileSync(profileManifest, JSON.stringify(current))
  const environment = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(?:path|systemroot|windir|comspec|pathext)$/iu.test(name))),
  HOME: userHome, USERPROFILE: userHome, DSH_TELEMETRY_MODE: 'DISABLED' }
  const bootstrap = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    import { initializeDesktopHome } from ${JSON.stringify(pathToFileURL(join(repository, 'apps/desktop-host/lib/product.js')).href)};
    initializeDesktopHome(${JSON.stringify(manifest)}, process.env);
    console.log(process.env.DSH_HOME);
  `], { env: environment })
  expect(bootstrap.stdout.trim()).toBe(home)
  const proxy = process.env.DSH_WECOM_PROXY === undefined ? {} : { HTTPS_PROXY: process.env.DSH_WECOM_PROXY }
  const liveNetwork = process.env.DSH_WECOM_LIVE === '1'
    ? { ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      /^(?:https?_proxy|all_proxy|no_proxy|node_extra_ca_certs)$/iu.test(name))),
    ...proxy, NODE_USE_ENV_PROXY: '1' }
    : {}
  let reports = 0
  const collector = createServer((req, res) => {
    reports++
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  })
  collector.listen(0, '127.0.0.1')
  await once(collector, 'listening')
  onTestFinished(async () => { await collector[Symbol.asyncDispose]() })
  const address = collector.address()
  if (!address || typeof address === 'string') throw new Error('missing local collector address')
  const hostEnvironment = {
    ...environment, ...liveNetwork, DSH_HOME: home, DSH_CLIENT_VERSION: manifest.version,
    DSH_TELEMETRY_MODE: 'PRODUCT', DSH_PRODUCT_ANALYTICS_OTLP_URL: `http://127.0.0.1:${address.port}/logs`,
  }
  const pnpmDir = join(root, 'runtime/primary-runtime/dependencies/pnpm')
  cpSync(realpathSync(join(repository, 'apps/desktop/node_modules/pnpm')), pnpmDir, { recursive: true })
  const runCli = (launchEnvironment: NodeJS.ProcessEnv) =>
    promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import { runDesktopCli } from ${JSON.stringify(pathToFileURL(join(repository, 'apps/desktop-host/lib/cli.js')).href)};
      process.argv = [process.execPath, 'dsh', 'plugin', '--profile', 'desktop', 'list', '--depth=0', '--json'];
      await runDesktopCli(${JSON.stringify(runtime)}, ${JSON.stringify(join(root, 'runtime'))});
    `], { env: launchEnvironment, maxBuffer: 4 * 1024 * 1024 })
  const checkCli = async () => {
    const result = await runCli(environment)
    expect(JSON.parse(result.stdout)).toMatchObject([{ name: 'dsh-profile-desktop', path: paths.profile }])
    expect(legacySnapshot()).toEqual(originalLegacy)
  }
  await checkCli()
  let liveChecked = false
  const boot = async () => {
    resources.host = new DesktopHostProcess(process.execPath, runtime, paths.profile, { environment: hostEnvironment })
    const ready = await resources.host.start()
    const identity = await resources.host.nativeAuthorizationState()
    expect(identity).toMatchObject({ status: 'signed-out' })
    expect(identity?.choices.map(choice => choice.label)).toEqual(['北京', '南京', '厦门', '天津', '数聚联'])
    expect(identity?.selectedChoiceId).toBe(identity?.choices[0]?.id)
    expect(identity?.choices.at(-1)?.id).toBe('org_e19a2f45')
    expect(identity).not.toHaveProperty('authorizationUrl')
    expect(identity).not.toHaveProperty('token')
    if (process.env.DSH_WECOM_LIVE === '1' && !liveChecked) {
      liveChecked = true
      const provider = resources.host.nativeAuthorizationProvider()
      const attempt = await provider.start(identity!.choices[0]!.id, new AbortController().signal)
      try {
        const descriptor = join(root, 'native-live.json')
        writeFileSync(descriptor, JSON.stringify(attempt), { mode: 0o600 })
        const electron: unknown = createRequire(import.meta.url)('electron')
        if (typeof electron !== 'string') throw new Error('Electron unavailable')
        const result = await promisify(execFile)(electron, [
          join(repository, 'apps/desktop/tests/fixtures/native-authorization-live.mjs'),
          join(repository, 'apps/desktop/lib/types/authorization-view.js'), descriptor,
          join(root, 'electron-live'), join(repository, '.artifacts/wecom-live'),
        ], { env: { ...process.env, ...liveNetwork, ELECTRON_RUN_AS_NODE: undefined }, timeout: 45_000 })
        expect(result.stdout).toContain('WECOM_LIVE_RESULT')
      } finally {
        await provider.cancel(attempt.id)
        expect(await resources.host.nativeAuthorizationState()).toMatchObject({ status: 'signed-out' })
      }
    }
    expect(JSON.stringify(ready.injections)).toContain('@deepseek-ai/dsh-client-ui-uwork')
    expect(JSON.stringify(ready.injections)).not.toContain('@deepseek-ai/dsh-client-ui-brand-official')
    const cookie = ready.authenticationCookie
    const welcome = connectDesktopWelcome(ready.url, cookie)
    expect(await welcome.analyticsEnabled()).toBe(false)
    await welcome.report({ eventName: 'auth_page_view', timestamp: Date.now(), attributes: {} })
    const response = await fetch(new URL('/', ready.url), { headers: { cookie } })
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('@deepseek-ai/dsh-client-ui-uwork')
    await resources.host.stop()
    expect(reports).toBe(0)
  }
  await boot()
  writeFileSync(join(paths.profile, 'cordis.patch.yml'), ': broken profile patch')
  const backup = await manager.disableAllPlugins()
  expect(backup).toBeDefined()
  expect(profile().layers.map(layer => layer.packageName)).toEqual(bundles)
  expect(readFileSync(join(userBundle, 'bundle.yml'), 'utf8')).toBe('[]\n')
  await manager.applyRelease()
  await boot()
  await checkCli()
  // A generic DSH_HOME inherited from another distribution must not redirect the product CLI into ~/.dsh.
  const inherited = await runCli({ ...environment, DSH_HOME: join(userHome, '.dsh') })
  expect(JSON.parse(inherited.stdout)).toMatchObject([{ name: 'dsh-profile-desktop', path: paths.profile }])
  expect(legacySnapshot()).toEqual(originalLegacy)
  // The product-scoped override can still select another home; an uninitialized one is refused.
  const uninitialized = runCli({ ...environment, DSH_DESKTOP_HOME: join(userHome, '.dsh') })
  await expect(uninitialized).rejects.toMatchObject({ code: 1 })
  await expect(uninitialized).rejects.toThrow('initialize its profile')
  expect(legacySnapshot()).toEqual(originalLegacy)
})
