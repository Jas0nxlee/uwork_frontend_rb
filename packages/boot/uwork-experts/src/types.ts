/** Public expert cards, without employee credentials, project paths or model inputs. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** Stable catalog identifier shared across revisions. */
export type ExpertId = Branded<'UWorkExpertId'>

/** A translated tag or starter prompt. */
export interface ExpertText {
  readonly zh: string
  readonly en: string
}

/** Display metadata verified against the installed pack on acquisition. */
export interface ExpertCard {
  readonly id: ExpertId
  readonly revision: number
  readonly category: string
  readonly name: string
  readonly nameEn: string
  readonly description: string
  readonly descriptionEn: string
  readonly tags: readonly ExpertText[]
  readonly starterPrompts: readonly ExpertText[]
  readonly skillIds: readonly string[]
}

/** Confirmation refers to the exact previously displayed revision and source. */
export interface ExpertRequest {
  readonly id: ExpertId
  readonly revision: number
  readonly online: boolean
}

/** One local or online offer and the current employee's active revision. */
export interface ExpertOffer extends ExpertCard {
  readonly installedRevision?: number
  readonly preset?: string
}

/** Visible cards in the current account. */
export interface ExpertCatalog {
  readonly experts: readonly ExpertOffer[]
}

/** Stable user-facing failure categories, translated by the page. */
export type ExpertProblem = 'busy' | 'changed' | 'unavailable' | 'integrity' | 'unconfigured' | 'storage' | 'activation'
  | 'signin' | 'entitled' | 'forbidden'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The previous expert remains active if activation or persistence fails. */
    'uwork-experts/failed': { readonly reason: ExpertProblem }
  }
}
