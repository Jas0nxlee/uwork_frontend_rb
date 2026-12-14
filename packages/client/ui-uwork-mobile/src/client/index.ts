/** Register phone controls in desktop settings, sharing the signed-in account's lifetime. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import mobileRemote from '@deepseek-ai/dsh-uwork-mobile/remote'
export type {} from '@deepseek-ai/dsh-uwork-mobile/remote'
import { MobileSection } from './Section.tsx'
import { dictionaries } from './locales.ts'
import { MobileStore } from './store.ts'

/** The section follows connection changes and never retains a previous login's switch state. */
export const inject = ['slots', 'locale', 'connection', 'remote']

/**
 * Publish the settings section when its Host Remote is available.
 * @param ctx - Owner of the current client connection.
 * @returns Remote namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(mobileRemote)
  ctx.inject(['remote.uworkMobile'], (scope) => {
    scope.effect(() => scope.locale.register('uworkMobile', dictionaries), 'uwork.mobile.copy')
    const controller = new MobileStore(scope)
    scope.effect(() => () => { controller.dispose() }, 'uwork.mobile.requests')
    const t = scope.locale.bind('uworkMobile')
    scope.effect(() => scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section', id: 'uwork-mobile', order: -19, locale: 'uworkMobile',
      label: () => t('title'), inject: () => controller.face,
    }, MobileSection)), 'uwork.mobile.section')
  })
  return unmount
}
