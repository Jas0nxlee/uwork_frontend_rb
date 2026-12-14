/** Manifest validation shared by build scripts and the packaged desktop host. */
import type { DesktopProduct } from './product.ts'

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Read the optional product identity without loading compiled workspace packages.
 * @param manifest - Parsed application manifest.
 * @param invalid - Create the caller's error for a malformed declaration.
 * @returns Validated identity or undefined for an uncustomized application.
 * @throws When declared product metadata is invalid.
 */
export function decodeDesktopProduct(manifest: unknown, invalid: (message: string) => Error): DesktopProduct | undefined {
  if (!object(manifest)) throw invalid('desktop product: expected an application manifest')
  const value = manifest.dshDesktopProduct
  if (value === undefined) return undefined
  if (!object(value)) throw invalid('desktop product: expected dshDesktopProduct fields')
  const text = (key: string): string => {
    const field = value[key]
    if (typeof field !== 'string' || field.trim() !== field || !field || /[\x00-\x1f]/u.test(field)) {
      throw invalid(`desktop product: invalid ${key}`)
    }
    return field
  }
  const name = text('name'), appId = text('appId'), userData = text('userData')
  const defaultHome = text('defaultHome'), protocol = text('protocol'), artifactStem = text('artifactStem')
  if (!/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/u.test(appId)
    || /[<>:"/\\|?*]/u.test(userData) || userData === '.' || userData === '..'
    || !/^~\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+$/u.test(defaultHome)
    || defaultHome.split('/').some(segment => segment === '.' || segment === '..')
    || !/^[a-z][a-z0-9-]+$/u.test(protocol) || !/^[a-z0-9][a-z0-9-]*$/u.test(artifactStem)) {
    throw invalid('desktop product: invalid installation identity or default home')
  }
  const bundles = value.bundles
  if (bundles !== undefined && (!Array.isArray(bundles)
    || !bundles.every((entry): entry is string => typeof entry === 'string'
      && /^(?:@[a-z0-9][a-z0-9._~-]*\/[a-z0-9][a-z0-9._~-]*|[a-z0-9][a-z0-9._~-]*)$/u.test(entry))
    || new Set(bundles).size !== bundles.length)) {
    throw invalid('desktop product: invalid or duplicate bundles')
  }
  return { name, appId, userData, defaultHome, protocol, artifactStem,
    ...(bundles === undefined ? {} : { bundles: [...bundles] }) }
}
