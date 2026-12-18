/** Validate UWork preview identity and collect only checksummed unsigned installers. */
import { createHash, createPublicKey } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const version = process.env.BUILD_VERSION ?? ''
const commit = process.env.GITHUB_SHA ?? ''
const product = JSON.parse(readFileSync('package.json', 'utf8')).version
const prefix = product.includes('-') ? product + '.' : product + '-test.'
const suffix = version.startsWith(prefix) ? version.slice(prefix.length) : ''
if (!/^\d{8}\.[1-9]\d*$/.test(suffix)) throw Error('Preview version must extend the product version with YYYYMMDD.number')
if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('A full source commit is required')
const ref = process.env.GITHUB_REF ?? ''
const buildOnly = process.env.UWORK_NEXT_BUILD_ONLY === 'true'
const publishOss = !buildOnly && process.env.UWORK_NEXT_OSS_ENABLED === 'true'
const checkBranch = buildOnly && /^refs\/heads\/codex\/[a-zA-Z0-9_-]+$/.test(ref)
if (!checkBranch && !['refs/heads/master', `refs/heads/integrate/dsh-v${product}`].includes(ref)) {
  throw Error('Preview publication requires master or the matching DSH integration branch')
}
const output = '.artifacts/uwork-preview'
const targets = { 'mac-arm64': ['mac-arm64', 'dmg'], 'win-x64': ['win-x64', 'exe'], 'linux-x64': ['linux-x64', 'AppImage'] }

function filename(target) {
  const spec = targets[target]
  if (spec === undefined) throw Error('Unsupported preview target')
  return `uwork-next-${version}-${spec[0]}-unsigned.${spec[1]}`
}

function digest(path) {
  const data = readFileSync(path)
  return { size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
}

switch (process.argv[2]) {
  case 'verify-keys':
  case 'prepare': {
    const keys = [process.env.UWORK_NEXT_UPDATE_PUBLIC_KEY, process.env.UWORK_NEXT_EXPERT_PUBLIC_KEY]
    for (const value of keys) {
      if (!value && !publishOss) continue
      if (!value) throw Error('Configure the Next update and expert public keys before publishing')
      const key = createPublicKey({ key: Buffer.from(value, 'base64'), type: 'spki', format: 'der' })
      if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== value) {
        throw Error('Expected a base64 DER Ed25519 verification key')
      }
    }
    if (keys[0] && keys[0] === keys[1]) throw Error('Use independent Next release and expert signing keys')
    if (publishOss && ref !== 'refs/heads/master') {
      throw Error('Next OSS publication requires master')
    }
    if (process.argv[2] === 'verify-keys' && keys.some(Boolean)) {
      const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))
      const { readAsar } = require('app-builder-lib/out/asar/asar.js')
      const archive = await readAsar(process.argv[3])
      for (const file of [join('lib', 'main.js'), join('dsh', 'node_modules', '@deepseek-ai', 'dsh-uwork-distribution', 'lib', 'index.js')]) {
        const bytes = await archive.readFile(file)
        if (keys.some(key => key && !bytes.includes(key))) throw Error(`Missing Next verification key in ${file}`)
      }
    }
    console.log(`Validated preview ${version} from ${commit}`)
    break
  }
  case 'collect': {
    const target = process.env.PACKAGE_TARGET
    const name = filename(target)
    const source = join('apps/desktop/.desktop-build/targets', target, 'unsigned-artifacts', name)
    if (!statSync(source).isFile()) throw Error('Installer is not a regular file')
    const record = { version, commit, target, signed: false, name, ...digest(source) }
    if (record.size === 0) throw Error('Installer is empty')
    mkdirSync(output, { recursive: true })
    copyFileSync(source, join(output, name))
    writeFileSync(join(output, `${target}.json`), `${JSON.stringify(record, null, 2)}\n`)
    break
  }
  case 'verify': {
    const sums = []
    for (const target of Object.keys(targets)) {
      const record = JSON.parse(readFileSync(join(output, `${target}.json`), 'utf8'))
      const name = filename(target)
      const actual = digest(join(output, name))
      if (record.version !== version || record.commit !== commit || record.target !== target
        || record.signed !== false || record.name !== name || actual.size === 0
        || record.size !== actual.size || record.sha256 !== actual.sha256) {
        throw Error(`Installer identity or checksum mismatch for ${target}`)
      }
      writeFileSync(join(output, name + '.sha256'), actual.sha256 + '  ' + name + '\n')
      sums.push(`${actual.sha256}  ${name}`)
    }
    writeFileSync(join(output, 'SHA256SUMS'), `${sums.join('\n')}\n`)
    console.log('Verified Mac ARM64, Windows x64 and Linux x64 installers')
    break
  }
  default: throw Error('Expected prepare, verify-keys, collect or verify')
}
