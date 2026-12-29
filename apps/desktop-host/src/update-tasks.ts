/** Desktop installation admission and task inspection for the shared Web Host. */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-uwork-mobile'
import type {} from '@deepseek-ai/dsh-client-connection'

/**
 * Work interrupted by stopping the Host: a generating or tool-running
 * agent (including subagents and turns waiting for approval), queued inbox
 * messages, or a running or stopping background job.
 * @param liveAgents - Current agent roster.
 * @param jobs - Job registry queried for the global roster and each agent's own jobs.
 * @returns Session work takes precedence over background jobs. Null means idle.
 */
export function desktopActiveWork(liveAgents: ReturnType<Context['agents']['list']>, jobs: Context['jobs']): 'session' | 'background' | null {
  if (liveAgents.some(agent => agent.status === 'running'
    || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0)) return 'session'
  const background = [undefined, ...liveAgents].some(agent => jobs.list(agent?.id)
    .some(job => job.status === 'running' || job.status === 'stopping'))
  return background ? 'background' : null
}

type RequestKind = 'read' | 'write' | 'mobile'

const REQUEST_DRAIN_MS = 2_000
const IDLE_GRACE_MS = 500

/**
 * Register update admission on the owning Host context.
 * @param ctx - Booted Desktop profile context; disposal removes the request listener.
 * @returns Inspector that counts mobile writes as Session work. Locking also
 * refuses new requests and counts unfinished HTTP writes after the drain deadline.
 */
export function installDesktopUpdateTaskControl(ctx: Context): (action: 'inspect' | 'lock' | 'unlock') => Promise<ReturnType<typeof desktopActiveWork>> {
  let locked = false
  let lockGeneration = 0
  let stopped = false
  ctx.effect(() => () => { stopped = true })
  const pendingRequests = new Map<Promise<void>, RequestKind>()
  const track = async (kind: RequestKind, next: () => Promise<void>) => {
    const finished = Promise.withResolvers<void>()
    pendingRequests.set(finished.promise, kind)
    try { await next() }
    finally { pendingRequests.delete(finished.promise); finished.resolve() }
  }
  ctx.on('uwork-mobile/write', async (next) => {
    if (locked || stopped) throw new HarnessError('desktop update: mobile task admission is closed', 'DESKTOP_UPDATE_LOCKED')
    await track('mobile', next)
  })
  ctx.on('connection/request', async (request, response, next) => {
    if (locked) {
      response.writeHead(503)
      response.end()
      return
    }
    // A POST RPC can enqueue a prompt after the deadline. Only GET and HEAD are read-only.
    await track(request.method === 'GET' || request.method === 'HEAD' ? 'read' : 'write', next)
  })
  return async (action) => {
    if (stopped) throw new Error('desktop update: Host is stopping')
    if (action === 'unlock') { locked = false; lockGeneration++ }
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw new Error('desktop update: task services are unavailable')
    if (action === 'lock') {
      locked = true
      const generation = ++lockGeneration
      // A long-lived response must not consume the shell's entire IPC deadline.
      const idle = pendingRequests.size === 0
      const deadline = Promise.withResolvers<undefined>()
      const timer = setTimeout(() => { deadline.resolve(undefined) }, idle ? IDLE_GRACE_MS : REQUEST_DRAIN_MS)
      try {
        if (idle) await deadline.promise
        else await Promise.race([Promise.all(pendingRequests.keys()), deadline.promise])
      } finally {
        clearTimeout(timer)
      }
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can run while admitted requests drain.
      if (stopped) throw new Error('desktop update: Host is stopping')
      if (generation !== lockGeneration) throw new Error('desktop update: admission lock was superseded')
    }
    for (const kind of pendingRequests.values()) {
      if (kind === 'mobile' || (locked && kind === 'write')) return 'session'
    }
    return desktopActiveWork(agents.list(), jobs)
  }
}
