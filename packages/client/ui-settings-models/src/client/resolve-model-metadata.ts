/** Resolve custom model capabilities before committing a provider draft. */
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-api-remotes/client'
import type { ModelDraft, ProbeTarget } from './ModelListEditor.tsx'
import type { ModelsOperations } from './operations.ts'
import type { ModelsKey } from './locales.ts'

/** Translate disclosed provider effort values into native pi-ai level mappings.
 * @param levels - exact provider effort values, false for unsupported, or undefined when undisclosed.
 * @returns a native reasoning declaration, without inventing undisclosed levels.
 */
export function discoveredReasoningEfforts(levels: LlmDiscoveredModel['reasoningLevels']): false | Record<string, string> | undefined {
  if (levels === undefined || (levels !== false && levels.length === 0)) return undefined
  if (levels === false) return false
  const supported = levels.filter(level => ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level))
  if (!supported.some(level => level !== 'none')) return undefined
  return Object.fromEntries(supported.map(level => [level === 'none' ? 'off' : level, level]))
}

/** Fill a draft's missing capabilities from the model list or public directory.
 * @param model - existing model declaration, including manual overrides.
 * @param candidate - model returned by discovery.
 * @returns the draft with any disclosed defaults applied.
 */
export function withDiscoveredCapabilities(model: ModelDraft, candidate: LlmDiscoveredModel): ModelDraft {
  const next = { ...model }
  if (model.contextWindow === undefined && candidate.contextWindow !== undefined) next.contextWindow = candidate.contextWindow
  if (model.maxTokens === undefined && candidate.maxTokens !== undefined) next.maxTokens = candidate.maxTokens
  if (!hasInput(model) && candidate.inputModalities?.length) next.input = [...candidate.inputModalities]
  if (model.reasoningEfforts === undefined) {
    const efforts = discoveredReasoningEfforts(candidate.reasoningLevels)
    if (efforts !== undefined) next.reasoningEfforts = efforts
  }
  return next
}

/** Pi-ai inherits input types when the list is omitted or empty. */
function hasInput(model: ModelDraft): boolean {
  return Array.isArray(model.input) && model.input.length > 0
}

function needsMetadata(model: ModelDraft): boolean {
  return model.contextWindow === undefined || model.maxTokens === undefined || !hasInput(model)
}

/** Fill missing model capabilities without forwarding credentials to the public directory.
 * @param operations - Host discovery operations.
 * @param probe - draft provider address and protocol.
 * @param models - selected model rows. Their declared values take precedence over discovery.
 * @param t - localized failure copy.
 * @returns complete model rows or an actionable failure; never partial rows.
 */
export async function resolveModelMetadata(
  operations: ModelsOperations, probe: ProbeTarget, models: readonly ModelDraft[], t: (key: ModelsKey) => string,
): Promise<{ models: ModelDraft[]; error?: never } | { error: string; models?: never }> {
  const ids = models.filter(needsMetadata).map(model => String(model.id))
  if (ids.length === 0) return { models: [...models] }
  const missingMessage = (modelIds: string[]): string => t('metadataMissing').replace('{models}', () => modelIds.join(', '))
  const answer = await operations.discoverModels(probe.settingsNs, {
    ...probe.provider === undefined ? {} : { provider: probe.provider },
    ...probe.baseURL === undefined ? {} : { baseURL: probe.baseURL },
    ...probe.api === undefined ? {} : { api: probe.api },
    modelIds: ids,
  })
  if (answer.kind === 'refused') return { error: `${missingMessage(ids)} ${answer.message}` }
  const found = new Map(answer.models.map(model => [model.id, model]))
  const resolved = models.map((model) => {
    const metadata = found.get(String(model.id))
    return metadata === undefined ? model : withDiscoveredCapabilities(model, metadata)
  })
  const missing = resolved.filter(needsMetadata).map(model => String(model.id))
  return missing.length > 0 ? { error: missingMessage(missing) } : { models: resolved }
}
