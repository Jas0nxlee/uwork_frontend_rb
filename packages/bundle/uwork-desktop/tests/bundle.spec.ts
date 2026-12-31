/** The declarative carrier must mount on the Host without importing browser presentation. */
import { readFileSync } from 'node:fs'
import { load } from 'js-yaml'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import * as bundle from '../src/index.ts'

it('mounts the profile carrier without a browser or Client services', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  expect('document' in globalThis).toBe(false)
  await ctx.plugin(bundle).await()
})

it('allows five minutes for enterprise sign-in and defaults each UCAS route to 65536 output tokens', () => {
  const patch = load(readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as {
    insert?: {
      id: string
      config?: {
        modelCatalog?: {
          id: string
          maxOutputTokens: number
          useRuntimeOutputCap?: boolean
          compactionReasoningEffort?: string
        }[]
      }
    }[]
  }[]
  expect(patch).toContainEqual({ id: 'agent-loop', config: { maxOutputContinuations: 3 } })
  const entries = patch.flatMap(row => row.insert ?? [])
  expect(entries.find(row => row.id === 'uwork-enterprise')?.config).toMatchObject({ attemptTimeoutMs: 300_000 })
  const catalog = entries.find(row => row.id === 'uwork-model-provisioning')?.config?.modelCatalog
  expect(catalog).toHaveLength(6)
  expect(catalog?.filter(model => model.useRuntimeOutputCap || model.compactionReasoningEffort)).toEqual([
    expect.objectContaining({ id: 'ucas-deepseek-flash', useRuntimeOutputCap: true, compactionReasoningEffort: 'low' }),
  ])
  for (const model of catalog ?? []) {
    expect(model.id).toMatch(/^ucas-/)
    expect(model.maxOutputTokens).toBe(65_536)
  }
})
