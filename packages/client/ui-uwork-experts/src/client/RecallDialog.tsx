/** Confirm withdrawal before changing the expert roster or the active conversation. */
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { RecallFace } from './store.ts'
import type {} from './locales.ts'

type Props = PropsRuntime<'shell.overlay'> & PropsLocale<'uworkExperts'> & InjectFace<RecallFace>

/**
 * Render the shared expert confirmation or a localized failure.
 * @param props - Current request, account library actions and translations.
 * @returns One portal while a recall is pending.
 */
export function RecallDialog({ useRecallState, close, confirm, chinese, t }: Props) {
  const state = useRecallState(value => value)
  if (state.phase === 'closed') return null
  function offerName(): string | undefined {
    if (!('offer' in state)) return undefined
    return chinese() ? state.offer.name : state.offer.nameEn
  }
  const name = offerName()
  const busy = state.phase === 'saving'
  function descriptionKey(): Parameters<typeof t>[0] {
    if (state.phase === 'error') return state.reason
    if (state.phase === 'loading') return 'loading'
    return 'recallHint'
  }
  return <Modal open onClose={close} closeLabel={t('close')}
    title={name ? t('recallTitle', { name }) : t('recall')}
    description={t(descriptionKey())}
    footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t(state.phase === 'error' ? 'close' : 'keepSummoned')}</Button>
      {name && <Button variant="primary" disabled={busy} onClick={confirm}>{t(busy ? 'waiting' : 'confirmRecall')}</Button>}
    </>} />
}
