import type { TurnLocation } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { FinalAssistantChatData } from '../contract/chat-nodes.ts'

/**
 * Collect only the contiguous text of the closing answer, including automatic continuations.
 * @param turn - Owning turn with its loaded steps.
 * @param closing - Final reply selected by the turn footer.
 * @returns Visible answer text in generation order.
 */
export function assistantText(turn: TurnLocation, closing: FinalAssistantChatData): string {
  const parts = [closing.blocks]
  let index = turn.steps.findLastIndex(step => step.step === closing.step)
  while (index > 0 && turn.steps[index]?.data.get('input-message') === 'output-continuation') {
    const earlier = turn.steps[--index]?.data.get('assistant-step')
    if (earlier?.finalNode === undefined || earlier.step !== closing.step - parts.length
      || earlier.blocks.some(block => block.kind === 'tool-call')) break
    parts.push(earlier.blocks)
  }
  return parts.reverse().flatMap(blocks => blocks.flatMap(block => block.kind === 'text' ? [block.text] : [])).join('')
}
