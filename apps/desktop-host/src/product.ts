/** Packaged distribution identity shared by Electron, its CLI and packaging. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { decodeDesktopProduct } from './product-fields.ts'

/**
 * Product-scoped home override for builds that declare `dshDesktopProduct`.
 * The generic `DSH_HOME` inherited from another Harness distribution is ignored.
 */
export const DESKTOP_HOME_ENV = 'DSH_DESKTOP_HOME'

/** Public product metadata; never contains credentials or runtime package versions. */
export interface DesktopProduct {
  readonly name: string
  readonly appId: string
  readonly userData: string
  readonly defaultHome: string
  readonly protocol: string
  readonly artifactStem: string
  /** Ordered product layers appended after the standard Web profile. */
  readonly bundles?: readonly string[]
}

/**
 * Decode optional distribution metadata without changing upstream manifests.
 * @param manifest - parsed application manifest.
 * @returns validated identity, or undefined for an uncustomized application.
 * @throws when declared metadata is invalid.
 */
export function desktopProduct(manifest: unknown): DesktopProduct | undefined {
  return decodeDesktopProduct(manifest, message => new HarnessError(message, 'DESKTOP_PRODUCT_INVALID'))
}

/**
 * Expand a leading `~`, `~/` or `~\\` against the current user's home.
 * @param path - configured path.
 * @returns Expanded path, or the original value when no supported prefix is present.
 */
function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

/**
 * Default home directory of a product build, resolved from its manifest metadata.
 * @param product - Decoded product metadata.
 * @returns Absolute default home directory.
 */
export function productDefaultHome(product: DesktopProduct): string {
  return join(homedir(), ...product.defaultHome.slice(2).split('/'))
}

/**
 * Resolve the home of a product build. Only the product-scoped `DSH_DESKTOP_HOME` override applies;
 * the generic `DSH_HOME` is ignored so an environment inherited from another Harness distribution
 * cannot redirect this build into a foreign home.
 * @param product - Decoded product metadata.
 * @param environment - Launch environment carrying the optional product-scoped override.
 * @returns Absolute home directory.
 */
export function resolveProductHome(product: DesktopProduct, environment: NodeJS.ProcessEnv): string {
  const override = environment[DESKTOP_HOME_ENV]?.trim()
  return override !== undefined && override.length > 0 ? resolve(expandHome(override)) : productDefaultHome(product)
}

/**
 * Establish the product home before profile, credentials or plugin loading. A build that declares
 * `dshDesktopProduct` always owns its home: an ambient `DSH_HOME` is replaced by the product default
 * unless `DSH_DESKTOP_HOME` selects a home explicitly. Manifests without product metadata are left unchanged.
 * @param manifest - application manifest carrying optional product metadata.
 * @param environment - launch environment to update.
 */
export function initializeDesktopHome(manifest: unknown, environment: NodeJS.ProcessEnv): void {
  const product = desktopProduct(manifest)
  if (product === undefined) return
  environment.DSH_HOME = resolveProductHome(product, environment)
}
