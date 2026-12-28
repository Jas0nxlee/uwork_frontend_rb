/** Searchable local and online expert plaza, with native conversations and draft-only examples. */
import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type ReactNode } from 'react'
import {
  Button, Input, IconAgentsOutlineRegular, IconApiOutlineRegular, IconBrowseOutlineRegular,
  IconPlanOutlineRegular, IconGlobeOutlineRegular, IconAgentPresetOutlineRegular, IconDataOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ExpertOffer } from '@deepseek-ai/dsh-uwork-experts/types'
import { distinguishingPathSuffixes, workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type {} from './locales.ts'
import type { ExpertFace } from './store.ts'
import css from './Page.module.css'

type Props = PropsRuntime<'main'> & PropsLocale<'uworkExperts'> & InjectFace<ExpertFace>
const icons = [IconBrowseOutlineRegular, IconAgentPresetOutlineRegular, IconDataOutlineRegular,
  IconGlobeOutlineRegular, IconApiOutlineRegular, IconPlanOutlineRegular]
const ids = ['desktop-troubleshooting-guide', 'app-builder', 'workflow-automation-builder',
  'miniapp-advisor', 'api-backend-builder', 'software-test-planner']

function projectOptions(items: readonly WorkspaceView[], defaultName: string) {
  const rows = items.map(item => ({
    item, id: item.workspaceId, path: item.path, title: workspaceDisplayTitle(item.title, defaultName),
  }))
  const suffixes = distinguishingPathSuffixes(rows)
  const labels = rows.map(({ item, id, title, path }) => {
    const suffix = suffixes.get(id)
    const label = suffix === undefined ? title : `${title} — ${suffix}`
    return { item, label, tooltip: `${title} — ${path}` }
  })
  const matching = Map.groupBy(labels, row => row.label)
  for (const group of matching.values()) {
    if (group.length === 1) continue
    const short = new Set(group.map(row => row.item.workspaceId.slice(0, 8))).size === group.length
    for (const row of group) {
      const id = row.item.workspaceId
      row.label = `${short ? id.slice(0, 8) : id} — ${row.label}`
      row.tooltip += ` (${id})`
    }
  }
  return labels
}

function Avatar({ id }: { id: string }): ReactNode {
  const position = ids.indexOf(id)
  const Icon = icons[position] ?? IconAgentsOutlineRegular
  return <span className={css.avatar} data-kind={position} aria-hidden="true"><Icon size={22} /></span>
}

function Actions({ t, item, confirming, preview, busy, pending, workspace, select, confirm, cancel, start, install, recall }:
  Pick<Props, 't' | 'start' | 'install' | 'recall'> & {
    item: ExpertOffer
    confirming: boolean
    preview: boolean
    busy: boolean
    pending: boolean
    workspace: WorkspaceId | undefined
    select: (id: string) => void
    confirm: (id: string) => void
    cancel: () => void
  }): ReactNode {
  const show = useCallback(() => { select(item.id) }, [item, select])
  const ask = useCallback(() => { confirm(item.id) }, [item, confirm])
  const approve = useCallback(() => { cancel(); install(item) }, [cancel, install, item])
  const chat = useCallback(() => {
    /* v8 ignore if -- the chat action stays disabled while no workspace is selected. */
    if (workspace) start(item, workspace)
  }, [start, item, workspace])
  const askRecall = useCallback(() => { recall(item) }, [item, recall])
  const summon = useCallback(() => { install(item) }, [install, item])
  const update = item.installedRevision !== undefined && item.revision > item.installedRevision
  if (confirming && update) return <div className={css.confirm} role="group">
    <p>{t('confirmDetail', { revision: item.revision })}</p>
    <Button size="sm" variant="ghost" onClick={cancel}>{t('cancel')}</Button>
    <Button size="sm" variant="primary" disabled={busy} onClick={approve}>{t('confirm')}</Button>
  </div>
  const summonLabel = t(pending ? 'waiting' : 'summon')
  return <div className={css.actions}>
    {preview && <Button size="sm" variant="ghost" onClick={show}>{t('details')}</Button>}
    {item.preset && <Button size="sm" variant="outline" disabled={busy}
      onClick={askRecall}>{t('recall')}</Button>}
    {update && <Button size="sm" variant="outline" disabled={busy} onClick={ask}>{t('update')}</Button>}
    {item.preset ? <Button size="sm" variant="primary" disabled={busy || !workspace}
      onClick={chat}>{t('chat')}</Button>
      : <Button size="sm" variant="outline" disabled={busy}
        onClick={summon}>{summonLabel}</Button>}
  </div>
}

/**
 * Render selected, installed and downloadable roles without mixing drafts or project histories.
 * @param props - Host actions, state subscriptions and locale.
 * @returns Native main-panel content.
 */
export function ExpertPage({ t, useExperts, useProjects, useHistory, load, install, recall, start, resume, chinese }: Props): ReactNode {
  const state = useExperts(s => s)
  const projects = useProjects(s => s)
  const history = useHistory(s => s)
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState('')
  const [mine, setMine] = useState(false)
  const [selection, select] = useState<string>()
  const [confirming, confirm] = useState<string>()
  const [projectId, setProject] = useState<WorkspaceId>()
  useEffect(() => { load(false) }, [load])
  const zh = chinese()
  const lang = zh ? 'zh' : 'en'
  const defaultName = t('workspace.defaultName')
  const options = useMemo(() => projectOptions(projects.items, defaultName), [projects.items, defaultName])
  const selected = options.find(({ item }) => item.workspaceId === (projectId ?? state.defaultWorkspaceId))
  const current = selected?.item
  const details = state.items.find(item => item.id === selection)
  const busy = state.pending !== undefined
  const title = (item: ExpertOffer) => zh ? item.name : item.nameEn
  const about = (item: ExpertOffer) => zh ? item.description : item.descriptionEn
  const tags = [...new Set(state.items.flatMap(item => item.tags.map(value => value[lang])))]
  const keyword = query.trim().toLocaleLowerCase()
  const shown = state.items.filter(item => (!mine || item.preset) && (!tag || item.tags.some(text => text[lang] === tag))
    && [item.name, item.nameEn, about(item), ...item.skillIds, ...item.tags.flatMap(text => [text.zh, text.en])]
      .some(text => text.toLocaleLowerCase().includes(keyword)))
  const reset = useCallback(() => { setQuery(''); setTag(''); setMine(false) }, [])
  const back = useCallback(() => { select(undefined); confirm(undefined) }, [])
  const local = useCallback(() => { reset(); back(); load(false) }, [back, load, reset])
  const online = useCallback(() => { reset(); back(); load(true) }, [back, load, reset])
  const refresh = useCallback(() => { load(state.online) }, [load, state.online])
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  const cancel = useCallback(() => { confirm(undefined) }, [])
  const conversations = details?.preset && current ? history.ids.map(id => history.byId[id])
    .filter(item => item && !item.blank && !item.origin && item.projectionValues?.agentPreset === details.preset
      && current.sessionIds.includes(item.id) && !projects.archivedSessionIds.includes(item.id)) : []
  const controls = (item: ExpertOffer) => <Actions t={t} item={item} preview={!details} busy={busy}
    pending={state.pending === item.id} confirming={confirming === item.id} workspace={current?.workspaceId}
    select={select} confirm={confirm} cancel={cancel} start={start} install={install} recall={recall} />

  return <section className={css.page} aria-label={t('title')}>
    <header className={css.header}>
      <div><h1>{t('title')}</h1><p>{t('subtitle')}</p></div>
      <label>{t('project')}<select title={selected?.tooltip} value={current?.workspaceId ?? ''}
        onChange={(event) => { setProject(projects.items.find(item => item.workspaceId === event.target.value)?.workspaceId) }}>
        {!current && <option value="" disabled>{t('chooseWorkspace')}</option>}
        {options.map(({ item, label, tooltip }) =>
          <option title={tooltip} key={item.workspaceId} value={item.workspaceId}>{label}</option>)}
      </select></label>
    </header>
    {!busy && !state.failure && projects.phase === 'ready' && !projects.items.length &&
      <p role="status" className={css.warning}>{t('addWorkspace')}</p>}
    {state.failure && !(state.failure === 'workspace' && current) && <div role="alert" className={css.warning}>
      <p>{t(state.failure)}</p>
      <Button variant="outline" size="sm" onClick={state.online ? online : local}>{t('retry')}</Button>
      {state.online && state.failure !== 'signin' && <Button variant="ghost" size="sm" onClick={local}>{t('useLocal')}</Button>}
    </div>}
    {details ? <div className={css.detail}>
      <Button variant="ghost" size="sm" onClick={back}>{t('back')}</Button>
      <div className={css.profile}><Avatar id={details.id} /><h2>{title(details)}</h2>
        <span>{t('rev', { revision: details.revision })}</span>{controls(details)}</div>
      <p>{about(details)}</p>
      <h3>{t('skills')}</h3><div className={css.tags}>{details.skillIds.map(id => <span key={id}>{id}</span>)}</div>
      <h3>{t('examples')}</h3><p>{t('promptHint')}</p>
      {details.starterPrompts.map(prompt => <button key={prompt.en} type="button" className={css.example}
        disabled={!details.preset || busy || !current}
        onClick={() => {
          /* v8 ignore if -- the example button stays disabled while no workspace is selected. */
          if (current) start(details, current.workspaceId, prompt[lang])
        }}>{prompt[lang]}</button>)}
      {conversations.length > 0 && <><h3>{t('tasks')}</h3>{conversations.map(item => item &&
        <button key={item.id} className={css.example} type="button"
          onClick={() => { resume(item.id) }}>{item.title || t('untitled')}</button>)}</>}
    </div> : <>
      <div className={css.toolbar}>
        <div className={css.switcher}>
          <button type="button" aria-pressed={!state.online} disabled={busy} onClick={local}>{t('local')}</button>
          <button type="button" aria-pressed={state.online} disabled={busy} onClick={online}>{t('online')}</button>
        </div>
        <Input className={css.search as string} value={query} aria-label={t('search')} placeholder={t('search')}
          onChange={search} />
        <select aria-label={t('all')} value={tag} onChange={(event) => { setTag(event.target.value) }}>
          <option value="">{t('all')}</option>{tags.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
        <button type="button" className={css.mine} aria-pressed={mine} onClick={() => { setMine(!mine) }}>{t('mine')}</button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>{t('refresh')}</Button>
      </div>
      {state.pending === 'loading' && <p role="status">{t('loading')}</p>}
      {!busy && !state.failure && !shown.length && <div className={css.warning}><p>{t('empty')}</p>
        <Button variant="outline" size="sm" onClick={reset}>{t('clear')}</Button></div>}
      <div className={css.grid}>
        {shown.map(item => <article key={item.id} className={css.card}>
          <div className={css.profile}><Avatar id={item.id} /><h2>{title(item)}</h2>
            {item.preset && <span>{t('joined')}</span>}</div>
          <p>{about(item)}</p>
          <div className={css.tags}>{item.tags.map(text => <span key={text.en}>{text[lang]}</span>)}</div>
          {controls(item)}
        </article>)}
      </div>
    </>}
  </section>
}

/**
 * Reuse the native agents icon.
 * @param props - Sidebar icon size.
 * @returns The role library glyph.
 */
export function ExpertIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconAgentsOutlineRegular size={size} />
}
