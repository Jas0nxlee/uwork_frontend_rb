/**
 * Stage the viewer's Remote faces and two Client entries from source in a private directory.
 * The caller passes the directory as the first argument and runs Node at the workspace root.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { WorkspaceTypertGenerator } from '../../../typert/generator/src/index.ts'

/** Remote access mounts its own contribution separately from the assembly. */
const REMOTE_ACCESS_PACKAGE = '@deepseek-ai/dsh-api-remote-access'

const dir = process.argv[2]
if (dir === undefined) throw new Error('viewer page: expected the staging directory')
const workspaceRoot = process.cwd()
const generator = new WorkspaceTypertGenerator(workspaceRoot, { checkDiagnostics: false })
const assemblySource = readFileSync(join(workspaceRoot, 'packages/api/remotes/src/client/index.ts'), 'utf8')
const remoteImport = /^(import \w+ from )'(@deepseek-ai\/[^']+)\/remote'$/gmu
// generate() merges all Host declarations. Only emit the contributions that the viewer imports.
const packages = [REMOTE_ACCESS_PACKAGE]
for (const [, , name] of assemblySource.matchAll(remoteImport)) {
  if (name !== undefined) packages.push(name)
}
const faces = new Map<string, string>()
// Generated faces use the current source factory without requiring built workspace artifacts.
const factoryPath = relative(dir, join(workspaceRoot, 'packages/typert/protocol/src/remote-info.ts')).split(sep).join('/')
const factorySpecifier = factoryPath.startsWith('.') ? factoryPath : `./${factoryPath}`
for (const artifact of generator.generate(packages, ['host'])) {
  if (artifact.remote === undefined) continue
  const file = join(dir, `${artifact.package.replaceAll('/', '__')}.js`)
  const source = artifact.remote.js.replace(
    /from (['"])@deepseek-ai\/dsh-typert-protocol\/remote-info\1/g,
    `from ${JSON.stringify(factorySpecifier)}`,
  )
  writeFileSync(file, source)
  faces.set(artifact.package, file)
}
const assembly = assemblySource.replace(remoteImport, (_line, head: string, name: string) => {
  const file = faces.get(name)
  if (file === undefined) throw new Error(`viewer page: no generated Remote face for ${name}`)
  return `${head}${JSON.stringify(file)}`
})
writeFileSync(join(dir, 'api-remotes-client.ts'), assembly)
const accessFace = faces.get(REMOTE_ACCESS_PACKAGE)
if (accessFace === undefined) throw new Error(`viewer page: no generated Remote face for ${REMOTE_ACCESS_PACKAGE}`)
// The plugin's own `/remote` import must name the generated face in its source: module resolution
// runs while the entry is transformed, before a mock of that specifier could answer it. The staged
// copy keeps its relative imports on the plugin's own modules.
const accessClientDir = join(workspaceRoot, 'packages/api/remote-access/src/client')
const accessClientSource = readFileSync(join(accessClientDir, 'index.ts'), 'utf8')
const accessRemoteImport = `from '${REMOTE_ACCESS_PACKAGE}/remote'`
if (!accessClientSource.includes(accessRemoteImport)) {
  throw new Error(`viewer page: ${REMOTE_ACCESS_PACKAGE}/client no longer imports its Remote face`)
}
const accessClient = accessClientSource
  .replace(accessRemoteImport, `from ${JSON.stringify(accessFace)}`)
  .replace(/from '(\.\.?\/[^']+)'/gu, (_clause, path: string) => `from ${JSON.stringify(resolve(accessClientDir, path))}`)
writeFileSync(join(dir, 'api-remote-access-client.ts'), accessClient)
