/** In-turn continuation input for providers that stop at their output limit. */
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'

/**
 * Keep automatic work out of the durable inbox. Only an accepted step records
 * the reminder, so cancellation and restart cannot replay an unstarted request.
 * @returns The next step's model input with a distinct non-human source.
 */
export function outputContinuation(): UserMessage {
  return createUserMessage({
    source: { kind: 'output-continuation' },
    content: [{
      type: 'text',
      text: 'Your previous response reached the output limit. Continue from where it ended without repeating prior text '
        + 'or completed actions. Tool calls from that truncated response did not run. If needed, issue them again '
        + 'with complete arguments in smaller steps.',
    }],
  })
}
