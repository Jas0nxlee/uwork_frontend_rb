/** Expert plaza navigation, workspace selection and generated Host actions. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-agent-preset/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { brandString } from '@deepseek-ai/dsh-brand'
import remote from '@deepseek-ai/dsh-uwork-experts/remote'
export type {} from '@deepseek-ai/dsh-uwork-experts/remote'
import { ExpertPage, ExpertIcon } from './Page.tsx'
import { dictionaries } from './locales.ts'
import { RecallDialog } from './RecallDialog.tsx'
import { ExpertController } from './store.ts'

/** Services used for the native panel and workspace navigation. */
export const inject = ['slots', 'locale', 'remote', 'workspaces', 'uiWorkspace', 'sessions']

/**
 * Install the generated expert API and register its panel for this connection.
 * @param ctx - Browser plugin owner.
 * @returns The Remote namespace disposer.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(remote)
  ctx.inject(['remote.uworkExperts'], (scope) => {
    scope.effect(() => scope.locale.register('uworkExperts', dictionaries), 'uwork.experts.copy')
    const t = scope.locale.bind('uworkExperts')
    const controller = new ExpertController(scope)
    scope.effect(() => () => { controller.dispose() }, 'uwork.experts.requests')
    scope.on('agent-preset/recall-requested', (preset) => { void controller.requestRecall(preset) })
    scope.effect(() => scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'uwork-experts.recall', locale: 'uworkExperts', inject: () => controller.dialog,
    }, RecallDialog)), 'uwork.experts.recall')
    scope.effect(() => scope.slots.inject('main', () => scope.slots.register({
      name: 'main', key: brandString<MainPanelId>('uwork-experts'), locale: 'uworkExperts', inject: () => controller.face,
    }, ExpertPage)), 'uwork.experts.panel')
    scope.effect(() => scope.slots.inject('sidebar.panellist', () => scope.slots.register({
      name: 'sidebar.panellist', id: 'uwork-experts', locale: 'uworkExperts', label: () => t('title'), order: 0,
    }, ExpertIcon)), 'uwork.experts.navigation')
  })
  return unmount
}
