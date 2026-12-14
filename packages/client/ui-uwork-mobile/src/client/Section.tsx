/** Desktop opt-in with explicit mobile visibility, approval and revocation rules. */
import { useEffect, type ReactNode } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from './locales.ts'
import type { MobileFace } from './store.ts'
import css from './Section.module.css'

type Props = PropsRuntime<'settings.section'> & PropsLocale<'uworkMobile'> & InjectFace<MobileFace>

/**
 * Render the active account's switch and safe connection status.
 * @param props - Localized labels, state subscriptions and request actions.
 * @returns Mobile settings for the current connection.
 */
export function MobileSection({ t, usePhone, usePhoneConnection, watch, refresh, change }: Props): ReactNode {
  const connection = usePhoneConnection(value => value?.id)
  const { value, pending, unavailable } = usePhone(state => state)
  useEffect(() => watch(), [watch, connection])
  return <section className={css.section} aria-label={t('title')}>
    <p className={css.body}>{t('instructions')}</p>
    <div className={css.card}>
      <div className={css.row}>
        <div><h3 className={css.title}>{t('access')}</h3>
          {value && <p role="status" className={css.status}>{t(value.status)}</p>}</div>
        <Switch label={t('access')} checked={value?.enabled === true} disabled={!value?.generation || pending === true}
          onChange={change} />
      </div>
      {value && <dl className={css.device}><dt>{t('device')}</dt><dd>{value.deviceName}</dd></dl>}
      {value && !value.generation && <p className={css.body}>{t('signIn')}</p>}
      {value?.detail && <p role="alert" className={css.failure}>{t(value.detail)}</p>}
      {!value && !unavailable && <p role="status" className={css.status}>{t('loading')}</p>}
      {unavailable && <div className={css.row}><p role="alert" className={css.failure}>{t('unavailable')}</p>
        <Button variant="outline" size="sm" onClick={refresh}>{t('retry')}</Button></div>}
    </div>
    <p className={css.body}>{t('scope')}</p>
    <p className={css.status}>{t('privacy')}</p>
  </section>
}
