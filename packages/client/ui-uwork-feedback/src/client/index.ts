/** Register help and feedback in desktop settings, backed by the Host feedback Remote. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import feedbackRemote from '@deepseek-ai/dsh-uwork-feedback/remote'
export type {} from '@deepseek-ai/dsh-uwork-feedback/remote'
import { FeedbackSection } from './Section.tsx'
import { dictionaries } from './locales.ts'
import { createFeedbackFace } from './store.ts'

export const inject = ['slots', 'locale', 'remote']

/**
 * Publish the help and feedback settings section when its Host Remote is available.
 * @param ctx - Owner of the current client connection.
 * @returns Remote namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(feedbackRemote)
  ctx.inject(['remote.uworkFeedback'], (scope) => {
    scope.effect(() => scope.locale.register('uworkFeedback', dictionaries), 'uwork.feedback.copy')
    const face = createFeedbackFace(scope.remote.uworkFeedback)
    const t = scope.locale.bind('uworkFeedback')
    scope.effect(() => scope.slots.inject('settings.section', () => scope.slots.register({
      name: 'settings.section', id: 'uwork-feedback', order: 30, locale: 'uworkFeedback', label: () => t('title'), inject: () => face,
    }, FeedbackSection)), 'uwork.feedback.section')
  })
  return unmount
}
