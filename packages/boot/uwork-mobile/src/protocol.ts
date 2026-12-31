/** Values shared with the deployed WeCom mobile client. Only sanitized display rows cross this adapter. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Controlled rejection. Only protocol reason codes are sent to the device. */
export class MobileError extends HarnessError {
  constructor(message: string) { super(message, 'UWORK_MOBILE_REJECTED') }
}

/** Verified, Host-only employee credentials and same-origin pairing directory. */
export interface VerifiedIdentity {
  readonly origin: string
  readonly orgId: string
  readonly userId: string
  readonly token: string
  readonly expiresAt: number
  readonly name: string
}

/** The active capability's lifetime, invalidated synchronously by revocation. */
export interface MobileGrant {
  readonly identity: VerifiedIdentity
  readonly generation: string
  readonly signal: AbortSignal
}

/** The transport must not follow redirects with credentials. */
export type DirectoryFetch = (url: string, init: RequestInit) => Promise<Response>

/** Canonical mobile alias for managed routes only. */
export const UWORK_PROVIDER_ID = 'uwork-ucas'
/** UTF-16 limit for one visible phone row. */
export const MOBILE_MESSAGE_CHARS = 32 * 1024
/** The WeCom terminal uses the locale advertised by the desktop settings channel. */
export const phoneCopy = {
  locale: 'zh-CN',
  continuing: '已达到单次输出上限，正在自动续写…',
  outputLimit: '已达到输出上限，发送“继续”可让模型接着输出',
  outputLimitNoText: '已达到输出上限，未返回正文，请缩小任务范围或在电脑上切换模型后重试',
  partialReply: '手机仅显示部分回复，请在电脑上查看完整内容',
} as const
/** Direct chats share one mobile assistant channel, including existing expert chats. */
export const AgentId = { Main: 'main' } as const
/** Recognized command admission presets. */
export const DshPermissionPreset = {
  FullAccess: 'danger-full-access', WorkspaceWrite: 'workspace-write', ReadOnly: 'read-only', Blocked: 'blocked',
} as const
/** Effective mode, with unknown and custom permissions mapped to blocked. */
export type DshPermissionPreset = typeof DshPermissionPreset[keyof typeof DshPermissionPreset]
/** Visible task sources in the enterprise protocol. */
export const CoworkSessionSource = { Desktop: 'desktop', Im: 'im' } as const
/** Task states the current project sidebar can display. */
export const CoworkSessionStatusValue = {
  Idle: 'idle', Running: 'running', Completed: 'completed', Error: 'error',
} as const
/** Completion states used for the user input and its associated final text. */
export const CoworkTurnOutcome = { Completed: 'completed', Stopped: 'stopped', Failed: 'failed' } as const

/** The upstream model's reasoning-effort id. */
export type ModelThinkingLevel = string
/** Projection of an active, enterprise-provisioned model. */
export interface UworkModel {
  readonly id: string
  readonly name: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly supportsImage?: boolean
  readonly thinkingConfig?: {
    readonly options: readonly { level: string }[]
    readonly defaultLevel: string
  }
}

/** Minimal text row, with the Session sequence used as its stable ordinal. */
export interface CoworkMessage {
  id: string
  ordinal?: number
  timestamp: number
  type: string
  content: string
  metadata?: {
    requestId?: string
    turnOutcome?: string
    isThinking?: boolean
    hidden?: boolean
    toolUseId?: string
    isError?: boolean
    isStreaming?: boolean
    /** Display-only progress, valid only while the corresponding turn runs. */
    continuing?: true
  }
}

/** Only direct, employee-owned Sessions with active project membership are eligible. */
export interface CoworkSessionSummary {
  id: string
  title: string
  cwd: string
  createdAt: number
  updatedAt: number
  status: typeof CoworkSessionStatusValue[keyof typeof CoworkSessionStatusValue]
  pinned: boolean
  agentId: string
  source?: string
  imPlatform?: string
  parentSessionId?: string
  scheduledTaskId?: string | null
}

/** Mutable phone draft or read-only snapshot used by the command and conversation adapters. */
export interface CoworkSession extends CoworkSessionSummary {
  /** Null while the current turn has no verified human input to target. */
  foregroundExecutionId?: string | null
  messages: CoworkMessage[]
  messagesOffset?: number
  modelOverride?: string
  thinkingLevel?: string | undefined
  modelPresetId?: string
}

/**
 * Map a validated phone command to its matching desktop prompt receipt.
 * @param submissionId - Client command UUID.
 * @returns Stable id for optimistic input reconciliation.
 */
export function desktopRequestId(submissionId: string): string { return 'desktop-' + submissionId }
