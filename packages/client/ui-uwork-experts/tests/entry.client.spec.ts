// @vitest-environment jsdom
/** The package root stays an empty browser entry registered through the Client bundle. */
import { expect, it } from 'vitest'
import { apply } from '../src/index.ts'

it('exports an empty root apply for the Client bundle', () => {
  expect(typeof apply).toBe('function')
  apply()
})
