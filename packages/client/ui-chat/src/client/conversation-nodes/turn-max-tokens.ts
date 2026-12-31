import type { Context } from '@deepseek-ai/cordis'
import type {
  ConversationMatch, ConversationNodeDefinition, TurnLocation, TurnMaxTokensNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { hasAssistantReplyContent } from '../contract/assistant-content.ts'
import { CHAT_SYNTHETIC_SEQ_OFFSETS, chatNode, contextLocation } from './common.ts'

declare module '../contract/chat-nodes.ts' {
  interface ChatNodeDataMap {
    /** Turn ended by the per-request output-token cap. */
    'turn-max-tokens': TurnMaxTokensNode & { readonly emptyReply?: true }
  }
}

interface TurnMaxTokensState {
  readonly turn: number
  readonly seq: number
  readonly time: number
}

/** A partial history page cannot establish that the entire split reply was empty. */
function emptyReply(turn: TurnLocation): boolean {
  const steps = turn.steps
  for (let index = steps.length - 1; index >= 0; index--) {
    const step = steps[index]
    if (step?.start === undefined) return false
    const reply = step.data.get('assistant-step')?.finalNode
    if (reply === undefined || hasAssistantReplyContent(reply.blocks)) return false
    if (step.data.get('input-message') !== 'output-continuation') return true
    if (steps[index - 1]?.step !== step.step - 1) return false
  }
  return false
}

/**
 * Anchor the notice between the closing Assistant and the turn-tail so the
 * tail stays the turn's last Chat node and keeps its branch action enabled.
 * Without a closing text Assistant there is no branch action to protect, and
 * the turn/end seq keeps the notice at the truncation point.
 */
function noticeAnchor(turn: TurnLocation | undefined, seq: number): number {
  const closing = turn?.data.get('turn-tail')?.closing
  return closing === null || closing === undefined
    ? seq
    : closing.finalNode.seq + CHAT_SYNTHETIC_SEQ_OFFSETS.maxTokensNotice
}

function stateFrom(match: ConversationMatch): TurnMaxTokensState | undefined {
  if (match.event.type !== 'turn/end' || match.event.data.reason.kind !== 'max-tokens') return undefined
  return { turn: match.event.data.turn, seq: match.event.seq, time: match.event.time }
}

/** Notice Definition for a turn the provider ended at its output-token cap. */
export const turnMaxTokensDefinition: ConversationNodeDefinition<TurnMaxTokensState> = {
  kind: 'turn-max-tokens',
  target: 'chat',
  match: (event) => {
    if (event.type === 'turn/end' && event.data.reason.kind === 'max-tokens') {
      return { id: String(event.data.turn), role: 'start' }
    }
    return null
  },
  start: (_context, match) => {
    const state = stateFrom(match)
    if (state === undefined) throw new Error('turn-max-tokens start requires a max-tokens turn/end')
    return state
  },
  update: context => context.state,
  buildViewNode: (context) => {
    const state = context.state
    if (state === undefined) return null
    const location = contextLocation(context)
    const turn = location.kind === 'turn' || location.kind === 'step' ? location.turn : undefined
    return chatNode(context, 'turn-max-tokens', noticeAnchor(turn, state.seq), {
      kind: 'turn-max-tokens',
      seq: state.seq,
      time: state.time,
      turn: state.turn,
      step: turn?.steps.at(-1)?.step ?? 0,
      ...turn !== undefined && emptyReply(turn) ? { emptyReply: true } : {},
    }, { groupTree: 'turn' })
  },
}

/**
 * Register the max-tokens turn-end notice contribution.
 * @param ctx - owning UI Conversation context.
 */
export function registerTurnMaxTokensConversationNode(ctx: Context): void {
  ctx.uiConversation.events.register(turnMaxTokensDefinition)
}
