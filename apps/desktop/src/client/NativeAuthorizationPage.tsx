/** Organization selection and safe status surrounding the Main-owned QR browser surface. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { NativeAuthorizationState } from '@deepseek-ai/dsh-native-authorization/types'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives/src/client/Toast.tsx'
import type { WelcomeApi, WelcomeNotice } from '../welcome-api.ts'
import type { NativeAuthorizationApi } from '../native-authorization-api.ts'
import { nativeAuthorizationMessages } from '../native-authorization-locale.ts'

function signInResult(state: NativeAuthorizationState): NativeAuthorizationState {
  return state.status === 'signed-out' && !state.error ? { ...state, error: 'failed' } : state
}

/**
 * @param props - safe native API, initial Host projection, desktop language and this-launch workspace entry.
 * @returns native entry controls; no authorization URL is rendered.
 */
export function NativeAuthorizationPage({ api, initial, welcome }: {
  api: NativeAuthorizationApi
  initial: NativeAuthorizationState
  welcome: Pick<WelcomeApi, 'id' | 'messages' | 'skip' | 'takeNotice'>
}) {
  const locale = welcome.id
  const [notice, setNotice] = useState<WelcomeNotice>()
  const dismissNotice = useCallback(() => { setNotice(undefined) }, [])
  const m = nativeAuthorizationMessages(locale)
  const [state, setState] = useState(initial)
  const [choice, setChoice] = useState(initial.selectedChoiceId ?? initial.choices[0]?.id ?? '')
  const [operation, setOperation] = useState<'start' | 'cancel' | 'skip' | null>(null)
  const busy = operation !== null
  const [skipFailed, setSkipFailed] = useState(false)
  const placeholder = useRef<HTMLDivElement>(null)
  const mounted = useRef(true)
  const attempt = state.attempt
  const waiting = state.status === 'pending' && attempt !== undefined
  useEffect(() => {
    document.documentElement.lang = locale.replace('_', '-')
    document.title = m.title
    mounted.current = true
    void welcome.takeNotice().then((value) => {
      if (mounted.current && value !== undefined) setNotice(value)
    }).catch((_closedChannel: unknown) => {
      // Closing the notice channel must leave sign-in available.
    })
    return () => { mounted.current = false }
  }, [locale, m.title, welcome])
  useEffect(() => {
    if (attempt === undefined || !waiting || busy) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      disposed = true
      clearTimeout(timer)
      clearTimeout(deadline)
    }
    const fail = (error: 'expired' | 'failed') => {
      stop()
      setState({ status: 'signed-out', choices: state.choices, error })
      void api.cancel(attempt.id).catch(() => {
        // Main removes the guest before waiting for Host cleanup. The failure remains visible.
        return undefined
      })
    }
    const deadline = setTimeout(() => { fail('expired') }, Math.max(0, attempt.expiresAt - Date.now()))
    const poll = async () => {
      const next = await api.poll(attempt.id).catch(async () => {
        if (disposed) return null
        const current = await api.state().catch(() => null)
        return current?.status === 'pending' ? null : current
      })
      if (disposed) return
      if (next === null) {
        fail('failed')
        return
      }
      if (next.status !== 'pending') {
        stop()
        setState(signInResult(next))
        return
      }
      timer = setTimeout(() => { void poll() }, 2000)
    }
    timer = setTimeout(() => { void poll() }, 2000)
    return stop
  }, [api, attempt, busy, state.choices, waiting])
  async function start() {
    const element = placeholder.current
    if (busy || element === null || choice === '') return
    // Expand the guest area before measuring the rectangle sent to Main.
    flushSync(() => { setOperation('start'); setSkipFailed(false) })
    const rectangle = element.getBoundingClientRect()
    try {
      const next = await api.start(choice, { x: rectangle.x, y: rectangle.y, width: rectangle.width, height: rectangle.height })
      if (mounted.current) setState(signInResult(next))
    } catch (_error: unknown) {
      if (mounted.current) setState({ status: 'signed-out', choices: state.choices, error: 'failed' })
    }
    finally { if (mounted.current) setOperation(null) }
  }
  async function cancel() {
    if (busy || attempt === undefined) return
    setOperation('cancel')
    try { const next = await api.cancel(attempt.id); if (mounted.current) setState(next) }
    catch (_error: unknown) {
      if (mounted.current) setState({ status: 'signed-out', choices: state.choices, error: 'failed' })
    }
    finally { if (mounted.current) setOperation(null) }
  }
  async function enter() {
    if (busy || waiting) return
    setOperation('skip')
    try { await welcome.skip() }
    catch (_error: unknown) { if (mounted.current) setSkipFailed(true) }
    finally { if (mounted.current) setOperation(null) }
  }
  const progress = busy ? m.loading : '\u00a0'
  const failure = state.error === undefined ? '\u00a0' : m[state.error]
  const message = skipFailed ? welcome.messages.welcomeContinueFailed : failure
  const scanning = waiting || operation === 'start'
  return <>
    <div className="titlebar" aria-hidden="true" />
    <main className="native-authorization" aria-labelledby="native-authorization-title" aria-busy={busy} data-scanning={scanning}>
      <h1 id="native-authorization-title">{m.title}</h1>
      <label htmlFor="native-authorization-choice">{m.organization}</label>
      <select id="native-authorization-choice" value={choice} disabled={waiting || busy} onChange={(event) => { setChoice(event.target.value) }}>
        {state.choices.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <p role="status">{waiting ? m.waiting : progress}</p>
      <div ref={placeholder} className="native-authorization-browser" aria-hidden="true" />
      <p role="alert">{busy ? '\u00a0' : message}</p>
      <div className="native-authorization-actions">
        {waiting ? <button className="secondary" type="button" disabled={busy} onClick={() => { void cancel() }}>{m.cancel}</button>
          : <>
            <button className="primary" type="button" disabled={busy || choice === ''} onClick={() => { void start() }}>{m.start}</button>
            <button className="secondary" type="button" disabled={busy} onClick={() => { void enter() }}>{m.skip}</button>
          </>}
      </div>
    </main>
    {notice !== undefined && <Toast text={notice === 'session-expired' ? welcome.messages.welcomeSessionExpired : m.credentialsReset} onDone={dismissNotice} />}
  </>
}
