/** Workbench account page reads safe resources and receives mutation actions only. */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Button, Modal, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { EMPTY_MUTATIONS, enterpriseOwner, type EnterpriseFace, type ManagedKeyBinding } from './store.ts'
import { ACCOUNT_ADDRESS, MODEL_ADDRESS } from './resource.ts'
import css from './Section.module.css'

/** Standard settings, localization, resources and mutation shares. */
export type EnterpriseSectionProps = PropsRuntime<'settings.section'> & PropsLocale<'uworkEnterprise'> & InjectFace<EnterpriseFace>

function SignIn({ t, openSignIn, busy }: PropsLocale<'uworkEnterprise'> & {
  openSignIn: EnterpriseSectionProps['openSignIn']
  busy: boolean
}): ReactNode {
  const [state, setState] = useState<'idle' | 'opening' | 'failed'>('idle')
  const signIn = useCallback(() => {
    /* v8 ignore if -- this control renders only with the desktop bridge and stays disabled while busy or opening. */
    if (openSignIn === undefined || busy || state === 'opening') return
    setState('opening')
    void openSignIn().then(() => { setState('idle') }, () => { setState('failed') })
  }, [busy, openSignIn, state])
  return <>
    {state === 'failed' ? <p role="alert" className={css.failure}>{t('signInOpenFailed')}</p>
      : <p className={css.meta}>{t('returnToSignIn')}</p>}
    {openSignIn !== undefined && <div className={css.actions}>
      <Button variant="outline" size="sm" disabled={busy || state === 'opening'} onClick={signIn}>{t('signIn')}</Button>
    </div>}
  </>
}

/**
 * @param props - Localized account resources and actions for the current connection.
 * @returns Account and organization settings with sign-out during offline recovery.
 * Only a verified account can view models or confirm key creation.
 */
export function EnterpriseSection({
  t, useResource, useMutations, useEnterpriseConnection, signOut, createManagedKey, enterOwner, openSignIn,
}: EnterpriseSectionProps): ReactNode {
  const [revision, setRevision] = useState(0)
  const [confirmation, setConfirmation] = useState<{ owner: string; binding: ManagedKeyBinding } | null>(null)
  const generation = useEnterpriseConnection(value => value?.id)
  const resource = useResource<'uwork-enterprise'>(`${ACCOUNT_ADDRESS}?connection=${generation}&revision=${revision}`)
  const data = resource.value
  const identity = data?.identity
  const authenticated = resource.status === 'live' && identity?.status === 'authenticated'
  const identityGeneration = identity?.status === 'authenticated' ? identity.generation : ''
  const binding = useMemo(() => identity?.status === 'authenticated'
    ? { orgId: identity.orgId, userId: identity.userId, generation: identity.generation } : null, [identity])
  const owner = enterpriseOwner(generation, binding)
  const mutations = useMutations(value => value.owner === owner ? value : EMPTY_MUTATIONS)
  useEffect(() => { enterOwner(owner) }, [enterOwner, owner])
  const modelResource = useResource<'uwork-enterprise-models'>(
    `${MODEL_ADDRESS}?connection=${generation}&authenticated=${authenticated}&generation=${identityGeneration}&revision=${revision}&completed=${mutations.completedCreation}&owner=${encodeURIComponent(owner)}`,
  )
  const model = modelResource.value
  const loading = resource.status === 'loading'
  const busy = loading || mutations.signingOut || mutations.creating
  const failed = resource.status === 'failed' || resource.status === 'none'
  let modelMessageKey: 'keyRequired' | 'keyUnavailable' | 'capabilitiesRequired' | 'modelsFailed' | 'modelsLoading' = 'modelsLoading'
  if (model?.status === 'key-required') modelMessageKey = 'keyRequired'
  else if (model?.status === 'key-unavailable') modelMessageKey = 'keyUnavailable'
  else if (model?.status === 'capabilities-required') modelMessageKey = 'capabilitiesRequired'
  else if (model?.status === 'error') modelMessageKey = 'modelsFailed'
  const canCreate = authenticated && modelResource.status === 'live' && model?.status === 'key-required' && !mutations.createUnknown
  const refresh = useCallback(() => { setRevision(value => value + 1) }, [])
  const disconnect = useCallback(() => { void signOut(owner).then(refresh) }, [owner, refresh, signOut])
  const ask = useCallback(() => {
    /* v8 ignore if -- the create-key button renders only for an authenticated binding. */
    if (binding !== null) setConfirmation({ owner, binding })
  }, [binding, owner])
  const cancel = useCallback(() => { setConfirmation(null) }, [])
  const confirm = useCallback(() => {
    /* v8 ignore if -- the dialog opens for this owner and creation control, and its button disables while busy. */
    if (confirmation?.owner !== owner || !canCreate || busy) return
    setConfirmation(null)
    void createManagedKey(confirmation.owner, confirmation.binding).then(refresh)
  }, [busy, canCreate, confirmation, createManagedKey, owner, refresh])
  return <section className={css.section} aria-label={t('title')} aria-busy={busy}>
    <div className={css.heading}>
      <h2 className={css.title}>{t('title')}</h2>
      <Button variant="ghost" size="sm" disabled={busy} onClick={refresh}>{t('refresh')}</Button>
    </div>
    {(failed || mutations.signOutFailed) && <div role="alert" className={css.failure}>
      <p>{t(mutations.signOutFailed ? 'signOutFailed' : 'readFailed')}</p>
      <Button variant="ghost" size="sm" disabled={busy} onClick={refresh}>{t('retry')}</Button>
    </div>}
    {loading && data === undefined && <div role="status" aria-label={t('loading')} className={css.loading}><StateDot state="ongoing" size={20} /></div>}
    {identity !== undefined && <div className={css.card}>
      {failed && <p className={css.meta}>{t('retained')}</p>}
      {resource.status === 'live' && !mutations.signOutFailed && <p className={css.status} role="status">
        {t(identity.status === 'signed-out' ? 'signedOut' : identity.status)}
      </p>}
      {identity.status === 'authenticated' && <dl className={css.details}>
        <dt>{t('name')}</dt><dd>{identity.name}</dd>
        <dt>{t('userId')}</dt><dd>{identity.userId}</dd>
        <dt>{t('organization')}</dt><dd>{data?.organizations.find(org => org.orgId === identity.orgId)?.label ?? identity.orgId}</dd>
      </dl>}
      {(identity.status === 'authenticated' || identity.status === 'offline') && <div className={css.actions}>
        <Button variant="outline" size="sm" disabled={busy || resource.status !== 'live'} onClick={disconnect}>{t('signOut')}</Button>
        {mutations.signingOut && <span role="status" className={css.meta}>{t('signingOut')}</span>}
      </div>}
      {identity.status === 'signed-out' && <SignIn key={owner} t={t} openSignIn={openSignIn} busy={busy} />}
    </div>}
    {data !== undefined && <section className={css.card} aria-label={t('organizations')}>
      <h3 className={css.title}>{t('organizations')}</h3>
      <p className={css.meta}>{t('organizationHint')}</p>
      <ul className={css.list}>{data.organizations.map(org => <li className={css.organization} key={org.orgId}>
        <span>{org.label}</span>{authenticated && org.orgId === identity.orgId && <span className={css.meta}>{t('current')}</span>}
      </li>)}</ul>
    </section>}
    {authenticated && <section className={css.card} aria-label={t('modelsTitle')}>
      <h3 className={css.title}>{t('modelsTitle')}</h3>
      <p className={css.meta}>{t('managedNotice')}</p>
      {(modelResource.status === 'loading' || mutations.creating) && <div role="status" className={css.actions}><StateDot state="ongoing" /><span className={css.meta}>{t('modelsLoading')}</span></div>}
      {modelResource.status === 'failed' && <p role="alert" className={css.failure}>{t('modelsFailed')}</p>}
      {(mutations.createUnknown || model?.status === 'key-outcome-unknown') && <p role="alert" className={css.failure}>{t('keyUnknown')}</p>}
      {!mutations.createUnknown && modelResource.status === 'live' && model !== undefined && <>
        {model.status === 'ready' ? <>
          <p className={css.status}>{t('modelsReady')}</p>
          <ul className={css.list}>{model.modelIds.map(id => <li className={css.organization} key={id}>{id}</li>)}</ul>
          {model.needsModelSelection && <p className={css.meta}>{t('selectModel')}</p>}
        </> : model.status !== 'key-outcome-unknown' && <p className={css.meta}>{t(modelMessageKey)}</p>}
      </>}
      <div className={css.actions}>
        <Button variant="ghost" size="sm" disabled={busy || modelResource.status === 'loading'} onClick={refresh}>{t('refreshModels')}</Button>
        {canCreate && binding !== null && <Button variant="outline" size="sm" disabled={busy}
          onClick={ask}>{t('createKey')}</Button>}
      </div>
    </section>}
    <Modal open={confirmation?.owner === owner && canCreate} onClose={cancel} title={t('confirmTitle')} closeLabel={t('close')} description={t('confirmDescription')}
      footer={confirmation === null ? undefined : <>
        <Button variant="ghost" size="sm" data-modal-autofocus onClick={cancel}>{t('cancel')}</Button>
        <Button variant="primary" size="sm" disabled={busy} onClick={confirm}>{t('confirmCreate')}</Button>
      </>} />
  </section>
}
