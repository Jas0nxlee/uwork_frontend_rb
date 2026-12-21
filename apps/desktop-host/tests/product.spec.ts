import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DESKTOP_HOME_ENV, desktopProduct, initializeDesktopHome, productDefaultHome, resolveProductHome } from '../src/product.ts'

const product = {
  name: 'UWork Next Preview', appId: 'io.github.jas0nxlee.uwork.next',
  userData: 'UWork Next Preview', defaultHome: '~/.uwork/harness-preview',
  protocol: 'uwork-next', artifactStem: 'uwork-next',
}

describe('desktop distribution identity', () => {
  it('reports invalid manifest fields with the host product error code', () => {
    expect(() => desktopProduct({ dshDesktopProduct: null })).toThrow(expect.objectContaining({
      code: 'DESKTOP_PRODUCT_INVALID',
    }))
  })

  it('keeps an ordinary dsh manifest and environment unchanged', () => {
    const environment = {}
    expect(desktopProduct({ name: '@deepseek-ai/dsh-desktop' })).toBeUndefined()
    initializeDesktopHome({}, environment)
    expect(environment).toEqual({})
  })

  it('resolves the distribution home before either Desktop or its CLI loads a profile', () => {
    const environment: NodeJS.ProcessEnv = { DSH_HOME: '  ' }
    initializeDesktopHome({ dshDesktopProduct: product }, environment)
    expect(environment.DSH_HOME).toBe(join(homedir(), '.uwork', 'harness-preview'))
    expect(desktopProduct({ dshDesktopProduct: product })).toEqual(product)
  })

  it('ignores an inherited DSH_HOME from another distribution and keeps unrelated shared agent configuration', () => {
    const environment = { DSH_HOME: '/native/distribution/home', DSH_AGENTS_HOME: '/shared/agents' }
    initializeDesktopHome({ dshDesktopProduct: product }, environment)
    expect(environment).toEqual({
      DSH_HOME: join(homedir(), '.uwork', 'harness-preview'), DSH_AGENTS_HOME: '/shared/agents',
    })
  })

  it('honors only the product-scoped home override and expands its tilde', () => {
    const environment: NodeJS.ProcessEnv = { DSH_HOME: '/native/distribution/home', DSH_DESKTOP_HOME: '~/uwork-alt' }
    initializeDesktopHome({ dshDesktopProduct: product }, environment)
    expect(environment).toEqual({ DSH_HOME: join(homedir(), 'uwork-alt'), DSH_DESKTOP_HOME: '~/uwork-alt' })

    const blank: NodeJS.ProcessEnv = { DSH_HOME: '/native/distribution/home', DSH_DESKTOP_HOME: '   ' }
    initializeDesktopHome({ dshDesktopProduct: product }, blank)
    expect(blank.DSH_HOME).toBe(join(homedir(), '.uwork', 'harness-preview'))
  })

  it('resolves the product default and product-scoped overrides', () => {
    const decoded = desktopProduct({ dshDesktopProduct: product })
    if (decoded === undefined) throw new Error('expected product metadata')
    const expected = join(homedir(), '.uwork', 'harness-preview')
    expect(productDefaultHome(decoded)).toBe(expected)
    expect(resolveProductHome(decoded, {})).toBe(expected)
    expect(resolveProductHome(decoded, { DSH_HOME: '/native/home' })).toBe(expected)
    expect(resolveProductHome(decoded, { DSH_DESKTOP_HOME: '/products/home' })).toBe(resolve('/products/home'))
    expect(resolveProductHome(decoded, { [DESKTOP_HOME_ENV]: '  ' })).toBe(expected)
  })

  it('retains ordered product bundles without adding them to an ordinary distribution', () => {
    const bundles = ['@company/desktop', '@company/branding']
    expect(desktopProduct({ dshDesktopProduct: { ...product, bundles } }))
      .toEqual({ ...product, bundles })
    expect(desktopProduct({ dshDesktopProduct: { ...product, bundles: [] } }))
      .toEqual({ ...product, bundles: [] })
  })

  it.each([
    null, 'plugin', [42], ['../plugin'], ['@company/desktop@1'], [' plugin'],
    ['@company/desktop', '@company/desktop'],
  ])('rejects malformed or repeated product bundle names: %j', (bundles) => {
    expect(() => desktopProduct({ dshDesktopProduct: { ...product, bundles } })).toThrow('bundles')
  })

  it.each([
    { userData: '../UWork' }, { defaultHome: '~/.uwork/../.dsh' },
    { protocol: 'https:' }, { appId: '' }, { artifactStem: '../package' }, { name: '' },
  ])('refuses malformed packaged distribution fields: %j', (change) => {
    expect(() => desktopProduct({ dshDesktopProduct: { ...product, ...change } })).toThrow('desktop product')
  })
})
