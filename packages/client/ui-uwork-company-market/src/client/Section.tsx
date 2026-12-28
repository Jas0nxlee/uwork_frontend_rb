/** Public company skill browsing and isolated content installation management. */
import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode, type SubmitEvent } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MarketFace } from './store.ts'
import css from './Section.module.css'

/** Company catalog tab props bound by the slot renderer. */
export type CompanyMarketProps = PropsRuntime<'plugins.tab'> & PropsLocale<'uworkCompanyMarket'> & InjectFace<MarketFace>

function InstalledActions({ slug, enabled, disabled, t, setSkillEnabled, uninstallSkill }:
  Pick<CompanyMarketProps, 't' | 'setSkillEnabled' | 'uninstallSkill'> & {
    slug: string
    enabled: boolean
    disabled: boolean
  }): ReactNode {
  const toggle = useCallback(() => { setSkillEnabled(slug, !enabled) }, [enabled, setSkillEnabled, slug])
  const remove = useCallback(() => { uninstallSkill(slug) }, [slug, uninstallSkill])
  return <>
    <Button variant="outline" size="sm" disabled={disabled} onClick={toggle}>{t(enabled ? 'disable' : 'enable')}</Button>
    <Button variant="ghost" size="sm" disabled={disabled} onClick={remove}>{t('uninstall')}</Button>
  </>
}

function InstallAction({ slug, version, disabled, children, installSkill }:
  Pick<CompanyMarketProps, 'installSkill'> & {
    slug: string
    version: string
    disabled: boolean
    children: ReactNode
  }): ReactNode {
  const install = useCallback(() => { installSkill(slug, version) }, [installSkill, slug, version])
  return <Button variant="outline" size="sm" disabled={disabled} onClick={install}>{children}</Button>
}

/**
 * Browse a public catalog, retaining its last result after a failed refresh.
 * @param props - injected query state, actions and localized copy.
 * @returns search, catalog rows and result pagination.
 */
export function CompanyMarketSection({
  t, useMarket, useInstallations, start, load, refreshInstallations, installSkill, setSkillEnabled, uninstallSkill,
}: CompanyMarketProps): ReactNode {
  const state = useMarket(snapshot => snapshot)
  const installation = useInstallations(snapshot => snapshot)
  const managed = installation.value
  const busy = installation.loading || installation.pending !== null
  const canInstall = managed?.available === true && !busy && installation.failure !== 'installationRead'

  const [draft, setDraft] = useState(state.text)
  useEffect(start, [start])
  const value = state.value
  const nextPage = value?.nextPage ?? null
  const page = value?.page ?? 0
  const search = useCallback((event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    load(draft, 0)
  }, [draft, load])
  const edit = useCallback((event: ChangeEvent<HTMLInputElement>) => { setDraft(event.target.value) }, [])
  const refresh = useCallback(() => { load(state.text, state.page) }, [load, state.page, state.text])
  const previous = useCallback(() => { load(state.text, page - 1) }, [load, page, state.text])
  const next = useCallback(() => {
    /* v8 ignore if -- the next-page button stays disabled while no next page exists. */
    if (nextPage !== null) load(state.text, nextPage)
  }, [load, nextPage, state.text])
  return <section className={css.section} aria-label={t('title')} aria-busy={state.status === 'loading'}>
    {installation.failure !== null && <div className={css.failure} role="alert">
      <span>{t(installation.failure)}</span>
      <Button variant="ghost" size="sm" disabled={busy} onClick={refreshInstallations}>{t('refreshInstallations')}</Button>
    </div>}
    {installation.loading && managed === null && <p role="status" className={css.meta}>{t('installationLoading')}</p>}
    {managed?.available === false && <p className={css.meta}>{t('installationUnavailable')}</p>}
    {managed?.available === true && <section aria-label={t('installed')}>
      <div className={css.toolbar}><h2 className={css.title}>{t('installed')}</h2>
        <Button variant="ghost" size="sm" disabled={busy} onClick={refreshInstallations}>{t('refreshInstallations')}</Button>
      </div>
      {managed.skills.length === 0 ? <p className={css.meta}>{t('installedEmpty')}</p> : <ul className={css.list}>
        {managed.skills.map(skill => <li className={css.card} key={skill.slug}>
          <div className={css.heading}><span className={css.title}>{skill.slug}</span><span className={css.meta}>{t('version', { version: skill.version })}</span></div>
          <p className={css.meta}>{t(skill.enabled ? 'enabled' : 'disabled')}</p>
          <div className={css.toolbar}>
            <InstalledActions t={t} slug={skill.slug} enabled={skill.enabled} disabled={!canInstall}
              setSkillEnabled={setSkillEnabled} uninstallSkill={uninstallSkill} />
            {installation.pending === skill.slug && <span role="status" className={css.meta}>{t('installing')}</span>}
          </div>
        </li>)}
      </ul>}
    </section>}
    <form className={css.toolbar} onSubmit={search}>
      <Input className={css.search as string} value={draft} aria-label={t('search')} placeholder={t('search')}
        onChange={edit} />
      <Button type="submit" variant="outline" size="sm">{t('submit')}</Button>
      <Button type="button" variant="ghost" size="sm" onClick={refresh}>{t('refresh')}</Button>
    </form>
    {state.status === 'error' && <div className={css.failure} role="alert">
      <span>{t(state.failure)}</span>
      <Button variant="ghost" size="sm" onClick={refresh}>{t('retry')}</Button>
    </div>}
    {value !== null && state.status !== 'ready' && <p className={css.meta}>{t('retained')}</p>}
    {value === null && (state.status === 'idle' || state.status === 'loading') && <div role="status" aria-label={t('loading')}>
      {[0, 1, 2].map(key => <div key={key} className={css.skeleton} aria-hidden="true" />)}
    </div>}
    {value !== null && <>
      <p className={css.meta}>{t('source', { source: value.source })}</p>
      <p className={css.meta}>{t('total', { count: value.total })}</p>
      {value.items.length === 0 ? <p className={css.meta}>{t('empty')}</p> : <ul className={css.list}>
        {value.items.map((skill) => {
          const installed = managed?.skills.find(item => item.slug === skill.slug)
          const current = installed !== undefined && installed.version === skill.version
          const action = installed ? 'update' : 'install'
          return <li key={skill.slug} className={css.card}>
            <div className={css.heading}><span className={css.title}>{skill.title}</span><span className={css.meta}>{t('version', { version: skill.version })}</span></div>
            <p className={css.meta}>{skill.slug}</p>
            <p className={css.summary}>{skill.summary}</p>
            {managed?.available === true && <div className={css.toolbar}>
              <InstallAction slug={skill.slug} version={skill.version} disabled={!canInstall || current}
                installSkill={installSkill}>{t(current ? 'upToDate' : action)}</InstallAction>
              {installation.pending === skill.slug && <span role="status" className={css.meta}>{t('installing')}</span>}
            </div>}
          </li>
        })}
      </ul>}
      <nav className={css.toolbar} aria-label={t('page', { page: value.page + 1 })}>
        <Button variant="ghost" size="sm" disabled={value.page === 0 || state.status !== 'ready'} onClick={previous}>{t('previous')}</Button>
        <span className={css.meta}>{t('page', { page: value.page + 1 })}</span>
        <Button variant="ghost" size="sm" disabled={nextPage === null || state.status !== 'ready'} onClick={next}>{t('next')}</Button>
      </nav>
    </>}
  </section>
}
