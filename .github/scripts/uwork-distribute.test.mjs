/** Keep release triggers, signing credentials and independent distribution jobs aligned. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { load } from 'js-yaml'

function workflow(name) {
  return load(readFileSync(new URL('../workflows/' + name + '.yml', import.meta.url), 'utf8'))
}

const preview = workflow('uwork-preview-release')
const pipeline = workflow('uwork-distribute')
const pages = workflow('uwork-download')
const wecom = workflow('wecom-release-sync')
const mirror = pipeline.jobs['mirror-next']
const drive = pipeline.jobs['sync-wecom']

test('only published releases are dispatched to master from either entry point', () => {
  assert.deepEqual(pipeline.on.release.types, ['published'])
  assert.equal(pipeline.on.workflow_dispatch.inputs.tag.required, true)
  assert.equal(wecom.on.release, undefined)
  assert.equal(preview.jobs.distribute.needs, 'publish')
  assert.match(preview.jobs.distribute.if, /!inputs.build_only/)
  assert.match(pipeline.jobs.dispatch.if, /github.event_name == 'release'/)
  assert.match(pipeline.jobs.dispatch.if, /startsWith\(github.event.release.tag_name, 'uwork-v'\)/)
  for (const job of [preview.jobs.distribute, pipeline.jobs.dispatch]) {
    assert.deepEqual(job.permissions, { actions: 'write' })
    assert.match(job.steps[0].run, /gh workflow run uwork-distribute.yml .*--ref master/)
    execFileSync('bash', ['-n'], { input: job.steps[0].run })
  }
})

test('WeCom and OSS run independently with separate credentials, Pages waits for OSS', () => {
  for (const job of [drive, mirror]) {
    assert.equal(job.needs, undefined)
    assert.match(job.if, /github.event_name == 'workflow_dispatch'/)
    assert.match(job.if, /github.ref == 'refs\/heads\/master'/)
  }
  assert.match(drive.if, /WECOM_SYNC_ENABLED/)
  assert.match(mirror.if, /UWORK_NEXT_OSS_ENABLED/)
  assert.equal(drive.uses, './.github/workflows/wecom-release-sync.yml')
  assert.deepEqual(Object.keys(drive.secrets).sort(), Object.keys(wecom.on.workflow_call.secrets).sort())
  assert.ok(Object.keys(drive.secrets).every(name => name.startsWith('WECOM_')))
  assert.equal(drive.with.tag, '${{ inputs.tag }}')
  assert.equal(wecom.jobs.sync.env.RELEASE_TAG, '${{ inputs.tag }}')
  assert.equal(pipeline.jobs['download-page'].needs, 'mirror-next')
  assert.equal(pipeline.jobs['download-page'].uses, './.github/workflows/uwork-download.yml')
})

test('preview release prose is passed as data and both public pages are verified on deployment', () => {
  const publish = preview.jobs.publish.steps.at(-1)
  assert.equal(preview.on.workflow_dispatch.inputs.release_notes.required, false)
  assert.equal(publish.env.RELEASE_NOTES, '${{ inputs.release_notes }}')
  assert.doesNotMatch(publish.run, /\$\{\{.*inputs\.release_notes/u)
  assert.match(publish.run, /### 本版更新[\s\S]*"\$RELEASE_NOTES"[\s\S]*### 安装与校验/u)
  execFileSync('bash', ['-n'], { input: publish.run })
  for (const file of ['download.html', 'release-notes.html', 'site.css']) {
    assert.ok(pages.on.push.paths.includes('.github/scripts/uwork-oss/' + file))
  }
  assert.ok(pages.on.push.paths.includes('apps/desktop/resources/uwork/icon.svg'))
  const verify = pages.jobs.deploy.steps.at(-1)
  assert.equal(pages.jobs.generate.outputs.notes, '${{ steps.generate.outputs.notes }}')
  assert.equal(verify.env.NOTES, '${{ needs.generate.outputs.notes }}')
  assert.match(verify.run, /\$EXPECTED  index\.html.*sha256sum -c -/u)
  assert.match(verify.run, /\$NOTES  release-notes\.html.*sha256sum -c -/u)
  execFileSync('bash', ['-n'], { input: verify.run })
})

test('OSS verifies a released tag before signing and uses its commit independently of the workflow commit', () => {
  const release = mirror.steps.find(step => step.id === 'release')
  assert.match(release.run, /git merge-base --is-ancestor/)
  assert.match(release.run, /gh release download/)
  assert.match(release.run, /node .github\/scripts\/uwork-published-release.mjs/)
  execFileSync('bash', ['-n'], { input: release.run })
  const auth = mirror.steps.findIndex(step => step.id === 'sts')
  assert.ok(mirror.steps.indexOf(release) < auth && auth < mirror.steps.length - 1)
  const publisher = mirror.steps.at(-1)
  assert.equal(publisher.env.ASSET_DIR, release.env.ASSET_DIR)
  assert.equal(publisher.env.RELEASE_COMMIT, '${{ steps.release.outputs.commit }}')
  assert.equal(publisher.env.BUILD_VERSION, '${{ steps.release.outputs.version }}')
  assert.equal(publisher.env.UWORK_NEXT_UPDATE_PUBLIC_KEY, '${{ vars.UWORK_NEXT_UPDATE_PUBLIC_KEY }}')
  assert.equal(publisher.env.UWORK_NEXT_UPDATE_PRIVATE_KEY, '${{ secrets.UWORK_NEXT_UPDATE_PRIVATE_KEY }}')
  assert.doesNotMatch(JSON.stringify(mirror.steps.slice(0, -1)), /UPDATE_PRIVATE_KEY/)
})
