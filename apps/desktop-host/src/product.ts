/** Packaged distribution identity shared by Electron, its CLI and packaging. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { decodeDesktopProduct } from './product-fields.ts'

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
 * Establish a distribution default before profile, credentials or plugin loading.
 * @param manifest - application manifest carrying optional product metadata.
 * @param environment - launch environment to update; an explicit DSH_HOME wins.
 */
export function initializeDesktopHome(manifest: unknown, environment: NodeJS.ProcessEnv): void {
  const product = desktopProduct(manifest)
  if (product === undefined || environment.DSH_HOME?.trim()) return
  environment.DSH_HOME = join(homedir(), ...product.defaultHome.slice(2).split('/'))
}
