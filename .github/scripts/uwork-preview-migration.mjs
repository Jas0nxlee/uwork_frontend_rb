/** Exercise backup, upgrade and rollback with the storage plugins inside two verified UWork Next packages. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const workspaceId = '00000000-0000-4000-8000-000000000040'
const sessionId = 'preview-session'
const taskId = 'preview-task'
const title = 'Preview workspace'
const projectDirectory = 'Preview project'
const prompt = 'Preview schedule'
const createdAt = '2026-09-16T00:00:00.000Z'
const events = [
  { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } },
  { type: 'user/message', seq: 1, time: 2, surfaceOp: 'append', data: {
    role: 'user', id: 'preview-message', content: [{ type: 'text', text: 'Preview history' }], source: { kind: 'user' },
  } },
  { type: 'turn/end', seq: 2, time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
]
const resumed = [
  { type: 'turn/start', seq: 3, time: 4, data: { turn: 2 } },
  { type: 'turn/end', seq: 4, time: 5, data: { turn: 2, reason: { kind: 'completed' } } },
]

function installation(root) {
  const binary = { darwin: 'MacOS/UWork Next', linux: 'uwork-next', win32: 'UWork Next.exe' }[process.platform]
  assert.ok(binary, 'Run on the native macOS, Linux or Windows target')
  return {
    executable: realpathSync(join(root, binary)),
    archive: realpathSync(join(root, process.platform === 'darwin' ? 'Resources' : 'resources', 'app.asar')),
  }
}

function migrate(previous, candidate, storage) {
  assert.notEqual(previous.archive, candidate.archive, 'Expected two different application packages')
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'uwork-migration-')))
  const home = join(root, 'home')
  const backup = join(root, 'backup')
  try {
    mkdirSync(home)
    mkdirSync(join(root, projectDirectory))
    const script = join(root, 'fixture.mjs')
    cpSync(import.meta.filename, script)
    const env = {
      ELECTRON_RUN_AS_NODE: '1', HOME: home, USERPROFILE: home, DSH_HOME: home, DSH_DESKTOP_HOME: home,
      APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_STATE_HOME: home,
      XDG_DATA_HOME: home, TMPDIR: root, TEMP: root, TMP: root,
    }
    if (process.platform === 'win32') {
      env.SystemRoot = process.env.SystemRoot
      env.WINDIR = process.env.WINDIR
      env.SystemDrive = process.env.SystemDrive
    }
    function run(app, phase) {
      const output = execFileSync(app.executable, ['--expose-internals', script, phase, app.archive, storage], {
        cwd: root, env, windowsHide: true, timeout: 60_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
      })
      const result = JSON.parse(output)
      assert.equal(result.phase, phase)
      console.log(result)
      return result
    }

    const before = run(previous, 'seed')
    if (process.env.PREVIOUS_VERSION) assert.equal(before.version, process.env.PREVIOUS_VERSION)
    assert.equal(run(previous, 'baseline').version, before.version)
    cpSync(home, backup, { recursive: true })
    const after = run(candidate, 'upgrade')
    assert.notEqual(after.version, before.version, 'The candidate must differ from the previous release')
    if (process.env.BUILD_VERSION) assert.equal(after.version, process.env.BUILD_VERSION)
    assert.equal(run(candidate, 'reopen').environmentId, after.environmentId)
    renameSync(home, join(root, 'upgraded'))
    cpSync(backup, home, { recursive: true })
    assert.equal(run(previous, 'rollback').version, before.version)
    assert.equal(run(previous, 'resume').version, before.version)
    console.log('UWork Next migration passed for workspaces, scheduled tasks and session history')
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

async function seed(ctx, workspace, schedule, folder, legacy, version) {
  const writer = await ctx.sessionPersistence.create({ id: sessionId, version, createdAt: 0, cwd: folder, isSeeded: false })
  try {
    await writer.append(events)
  } finally {
    await writer.close()
  }
  const projects = await ctx.storageDomain.open(workspace.workspaceDomainSpec)
  const tasks = await ctx.storageDomain.open(schedule.scheduleDomain)
  const timestamps = { createdAt, updatedAt: createdAt }
  const defaultEnvironmentId = '00000000-0000-4000-8000-000000000041'
  if (!legacy) {
    await projects.table('environments').put(defaultEnvironmentId, { resources: [{ kind: 'dir', path: folder }], ...timestamps })
  }
  await projects.table('workspaces').put(workspaceId, {
    ...(legacy ? { path: folder } : { defaultEnvironmentId }), title, sessionIds: [sessionId], ...timestamps,
  })
  await projects.global.set({ initialized: true, workspaceIds: [workspaceId], archivedSessionIds: [], pinnedSessionIds: [] })
  const record = schedule.createDailyScheduleRecord(taskId, prompt, { time: '09:00:00', time_zone: 'UTC' },
    Date.parse('2090-01-01T00:00:00.000Z'), 'Daily preview')
  const create = legacy ? { cwd: folder } : { destination: { kind: 'workspace', workspaceId } }
  await tasks.table('tasks').put(taskId, { record, target: { kind: 'new', create } })
}

async function check(ctx, workspace, schedule, folder, legacy, phase, load) {
  await ctx.plugin(workspace.default)
  const registry = ctx.workspaceRegistry
  const project = registry.get(workspaceId)
  assert.equal(project.title, title)
  assert.deepEqual(project.sessionIds, [sessionId])
  assert.equal(legacy ? project.path : registry.environments.mainDirectory(project.defaultEnvironmentId), folder)
  for (const name of ['session-store', 'session-data-persisted', 'session-projection', 'agent']) {
    await ctx.plugin((await load('dsh-' + name)).default)
  }
  // The first delivery pass resolves legacy directory targets after the registry is ready.
  const changed = new Promise(resolve => { ctx.on('schedule/changed', resolve) })
  await ctx.plugin(schedule.default)
  let task = await ctx.schedule.view({ id: taskId })
  if (phase === 'upgrade' && !legacy && task.target.create.cwd !== undefined) {
    await changed
    task = await ctx.schedule.view({ id: taskId })
  }
  assert.equal(task.prompt, prompt)
  assert.equal(task.scheduledAt, '2090-01-01T09:00:00.000Z')
  assert.deepEqual(task.target, { kind: 'new', create: legacy ? { cwd: folder } : { workspaceId } })
  const handle = await ctx.sessionPersistence.open(sessionId, 'write')
  try {
    assert.equal(handle.header.cwd, folder)
    const change = { type: 'environment/change', seq: events.length, time: 4, data: { id: project.defaultEnvironmentId } }
    const expected = [...events]
    if (phase === 'reopen') expected.push(change)
    if (phase === 'resume') expected.push(...resumed)
    assert.deepEqual((await handle.read()).events, expected)
    if (phase === 'upgrade') await handle.append([change])
    if (phase === 'rollback') await handle.append(resumed)
  } finally {
    await handle.close()
  }
  return project.defaultEnvironmentId
}

async function fixture(phase, archive, storage) {
  const home = join(process.cwd(), 'home')
  assert.equal(homedir(), home)
  assert.equal(process.env.DSH_DESKTOP_HOME, home)
  const version = JSON.parse(readFileSync(join(archive, 'package.json'), 'utf8')).version
  const load = name => import(pathToFileURL(join(archive, 'dsh', 'node_modules', '@deepseek-ai', name, 'lib', 'index.js')))
  const { Context } = await load('cordis')
  const workspace = await load('dsh-workspace')
  // On Windows the runner's temporary path can use a short name. Seed the same path the registry stores.
  const folder = await workspace.realpathNormalize(resolve(projectDirectory))
  const schedule = await load('dsh-schedule')
  const session = await load('dsh-session')
  const domainVersion = workspace.workspaceDomainSpec.version
  assert.equal(schedule.scheduleDomain.version, domainVersion)
  const legacy = domainVersion === 2
  if (['upgrade', 'reopen'].includes(phase) || !legacy) assert.equal(domainVersion, 3)
  const ctx = new Context()
  let environmentId
  try {
    await ctx.plugin((await load('dsh-storage')).default)
    await ctx.plugin(await load('dsh-storage-json'), { root: join(home, 'storages') })
    await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
    const root = join(home, 'sessions')
    if (storage === 'sqlite') {
      await ctx.plugin(await load('dsh-session-persistence-sqlite'), { root, recovery: 'report' })
    } else {
      assert.equal(storage, 'jsonl')
      await ctx.plugin(await load('dsh-session-persistence-jsonl'), { root })
    }
    if (phase === 'seed') {
      await seed(ctx, workspace, schedule, folder, legacy, session.SESSION_FORMAT_VERSION)
    } else {
      environmentId = await check(ctx, workspace, schedule, folder, legacy, phase, load)
    }
  } finally {
    await ctx.fiber.dispose()
  }
  const saved = name => JSON.parse(readFileSync(join(home, 'storages', name + '.json'), 'utf8'))
  const projects = saved('workspace')
  const tasks = saved('schedule')
  assert.equal(projects.unit.version, domainVersion)
  assert.equal(tasks.unit.version, domainVersion)
  assert.deepEqual(tasks.tables.tasks[taskId].target.create, legacy ? { cwd: folder } : { destination: { kind: 'workspace', workspaceId } })
  if (!legacy && phase !== 'seed') {
    assert.ok(environmentId)
    assert.equal(projects.tables.workspaces[workspaceId].defaultEnvironmentId, environmentId)
  }
  console.log(JSON.stringify({ phase, version, domainVersion, sessionVersion: session.SESSION_FORMAT_VERSION, environmentId }))
}

if (process.versions.electron) {
  await fixture(process.argv[2], process.argv[3], process.argv[4])
} else {
  assert.equal(process.argv.length, 4, 'Usage: node uwork-preview-migration.mjs <previous root> <candidate root>')
  for (const storage of ['jsonl', 'sqlite']) {
    console.log('Checking packaged session storage', storage)
    migrate(installation(process.argv[2]), installation(process.argv[3]), storage)
  }
}
