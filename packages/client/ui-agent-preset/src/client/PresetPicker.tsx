/**
 * One preset chip: its trigger, the menu of selectable presets, the Toast for
 * a refused selection, and the composer chip's notice above the trigger. The
 * new-session chip and the composer chip share it and supply their own
 * trigger classes, label node, and menu side.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  IconAgentPresetOutlineRegular, IconChevronDownOutlineRegular, IconWarningOutlineRegular, IconCheckOutlineRegular,
  Menu, MenuItemButton, Toast, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ComposerPresetNotice, type ComposerPresetNoticeProps } from './ComposerPresetNotice.tsx'
import type { AgentPresetSeatState } from './seat-store.ts'
import { presetDisplayText } from './locales.ts'
import { requiresCodingTools } from './settings-store.ts'
import css from './PresetPicker.module.css'

/** Duration of a selection-refusal banner, including a revision becoming unavailable during a pick. */
const REFUSAL_HOLD_MS = 8000

/** Classes of one chip's trigger, from the chip's own CSS module. */
export interface PresetPickerClasses {
  /** The Menu anchor wrapper around the trigger. */
  readonly anchor?: string | undefined
  /** The trigger button. */
  readonly trigger: string | undefined
  /** The preset glyph. */
  readonly icon: string | undefined
  /** The span holding the shown preset name. */
  readonly label: string | undefined
  /** The trailing chevron. */
  readonly chevron: string | undefined
}

/** Props of one preset chip. */
export interface PresetPickerProps extends PropsLocale<'settings.agentPreset'> {
  /** Chip snapshot: options, the shown preset, pending work, and the last refusal. */
  readonly state: AgentPresetSeatState
  /** Shared Developer tools preference; off hides the PTC and Minimal menu choices. */
  readonly developerTools: boolean
  /** Select one preset; resolves to a refusal, or undefined. */
  readonly select: (id: string) => Promise<string | undefined>
  /** Request confirmation from the expert library. */
  readonly recall?: ((preset: string) => void) | undefined
  /** Acknowledge the refusal whose Toast finished. */
  readonly dismissRefusal: (error: AgentPresetSeatState['error']) => void
  /** Trigger title while no refusal is pending. */
  readonly hint: string
  /** Accessible name of the trigger; omit when its visible label always names it. */
  readonly triggerLabel?: string
  /** A recorded expert stays fixed. Choosing another preset opens a separate conversation. */
  readonly newConversation?: boolean
  /** Side of the trigger the menu opens on. */
  readonly side?: 'top' | 'bottom'
  /** Trigger classes. */
  readonly classes: PresetPickerClasses
  /** Content of the label span; the caller owns any animation of it. */
  readonly label: ReactNode
  /**
   * Copy and dismissal of the notice above the trigger; omit for a chip without one. The notice renders with the
   * trigger and leaves while the menu is open, since the menu opens over the same place.
   */
  readonly notice?: ComposerPresetNoticeProps | undefined
}

/**
 * Render one preset chip.
 * @param props - chip state, callbacks, and trigger chrome.
 * @returns the trigger with its menu once the roster and the shown preset are known, and any pending refusal Toast.
 */
export function PresetPicker({
  state, developerTools, select, recall, dismissRefusal, hint, triggerLabel, newConversation, side, classes, label, notice, t,
}: PresetPickerProps) {
  const [open, setOpen] = useState(false)
  // The seq keys the banner, so picking the same broken preset twice replays
  // it rather than leaving the first one silently in place.
  const toastSeq = useRef(0)
  const [toast, setToast] = useState<{ seq: number; error: Exclude<AgentPresetSeatState['error'], string | null> } | null>(null)

  useEffect(() => {
    if (state.error !== null && typeof state.error === 'object') {
      toastSeq.current += 1
      setToast({ seq: toastSeq.current, error: state.error })
    } else setToast(null)
  }, [state.error])

  const options = useMemo(
    () => state.options.filter(option => developerTools || !requiresCodingTools(option)),
    [state.options, developerTools],
  )

  useEffect(() => {
    setOpen(false)
  }, [developerTools, options.length])

  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectPreset = useCallback((id: string): void => {
    setOpen(false)
    void select(id)
  }, [select])

  const ready = state.options.length > 0 && state.current !== ''
  const menuOpen = open && options.length > 0
  const entries: MenuEntry[] = []
  const expertRows: ReactNode[] = []
  if (newConversation) entries.push({ type: 'label', id: 'hint:switch', text: t('switchStartsConversation') })
  const firstExpert = options.findIndex(option => option.expert)
  if (firstExpert > 0) entries.push({ type: 'label', id: 'group:modes', text: t('generalModes') })
  for (const [index, option] of options.entries()) {
    if (index === firstExpert) {
      if (index > 0) entries.push({ type: 'separator', id: 'divider:experts' })
      entries.push({ type: 'label', id: 'group:experts', text: t('myExperts') })
    }
    const text = presetDisplayText(option, t)
    const content = (
      <span className={css.item}>
        <span className={css.itemName}>{text.name}</span>
        <span className={css.itemDesc}>{text.description ?? t('noDescription')}</span>
      </span>
    )
    if (!option.expert || !recall) entries.push({ id: option.id, label: content })
    else expertRows.push(
      <ExpertRow key={option.id} id={option.id} name={text.name} selected={state.current === option.id}
        content={content} choose={selectPreset} close={closeMenu} recall={recall} recallLabel={t('recallExpert')} />,
    )
  }

  return (
    <>
      {ready && <Menu
        open={menuOpen}
        onClose={closeMenu}
        items={entries}
        selectedId={state.current}
        onSelect={selectPreset}
        align="start"
        {...side === undefined ? {} : { side }}
        portal
        {...classes.anchor === undefined ? {} : { className: classes.anchor }}
        anchor={(
          <>
            <button
              type="button"
              className={classes.trigger}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              {...triggerLabel === undefined ? {} : { 'aria-label': triggerLabel }}
              title={(typeof state.error === 'object' ? state.error?.reason : state.error) ?? hint}
              disabled={state.busy || options.length === 0}
              onClick={() => { setOpen(value => !value) }}
            >
              <IconAgentPresetOutlineRegular className={classes.icon} />
              <span className={classes.label}>{label}</span>
              <IconChevronDownOutlineRegular className={classes.chevron} />
            </button>
            {!menuOpen && notice !== undefined && <ComposerPresetNotice {...notice} />}
          </>
        )}
      >{expertRows}</Menu>}
      {toast !== null && (
        <RefusalToast key={toast.seq} error={toast.error} t={t} dismiss={dismissRefusal} />
      )}
    </>
  )
}

/** Sibling actions keep recall in the menu's keyboard order without selecting the expert. */
function ExpertRow({ id, name, selected, content, choose, close, recall, recallLabel }: {
  id: string
  name: string
  selected: boolean
  content: ReactNode
  choose: (id: string) => void
  close: () => void
  recall: (id: string) => void
  recallLabel: string
}) {
  const pick = useCallback(() => { choose(id) }, [choose, id])
  const ask = useCallback(() => { close(); recall(id) }, [close, id, recall])
  return <div className={css.expertRow} role="group" aria-label={name}>
    <MenuItemButton current={selected} onSelect={pick}>
      <span className={css.expertChoice}>{content}{selected && <IconCheckOutlineRegular size={14} />}</span>
    </MenuItemButton>
    <MenuItemButton onSelect={ask}>
      <span className={css.recall}>{recallLabel}</span>
    </MenuItemButton>
  </div>
}

/** The toast of one refused selection, acknowledging it once it has been shown. */
function RefusalToast({ error, t, dismiss }: {
  readonly error: Exclude<AgentPresetSeatState['error'], string | null>
  readonly t: PresetPickerProps['t']
  readonly dismiss: (error: AgentPresetSeatState['error']) => void
}) {
  const done = useCallback((): void => { dismiss(error) }, [dismiss, error])
  return (
    <Toast
      text={t('switchRefused', { name: presetDisplayText(error.preset, t).name, reason: error.reason })}
      icon={<IconWarningOutlineRegular />}
      holdMs={REFUSAL_HOLD_MS}
      // The composer card, which is the content column both chips belong
      // to — hence a page query, not `closest`. Absent, the banner centers
      // on the window, which is off-center whenever the sidebar is open.
      anchor={document.querySelector<HTMLElement>('[data-composer-card]')}
      onDone={done}
    />
  )
}
