/** Request metadata and dispatch controls exposed to pi-ai contributors. */

import type { ModelThinkingLevel } from '@earendil-works/pi-ai'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import type { LlmModelDiscoveryRequest } from '@deepseek-ai/dsh-llm'

/** Model-discovery routing facts without the one-shot credential. */
export type PiAiDiscoveryContext = Readonly<Pick<LlmModelDiscoveryRequest, 'provider' | 'baseURL' | 'api'>>

/** Model-hidden routing metadata from the exact prepared adapter call. */
export interface PiAiRequestHeaderContext extends Readonly<Pick<GenerateOptions<string>,
  'provider' | 'model' | 'sessionId' | 'purpose'>> {
  /** Resolved endpoint of the model selected for this call. */
  readonly baseURL: string
}

/** Per-call decisions for an authorized OpenAI Chat Completions route. */
export interface PiAiChatCompletionsPolicy {
  /** Keep the runtime-fitted output cap when the profile declares a maximum. */
  readonly useRuntimeOutputCap?: boolean
  /** Override the requested effort with a level supported by this exact model. */
  readonly reasoningEffort?: ModelThinkingLevel
}
