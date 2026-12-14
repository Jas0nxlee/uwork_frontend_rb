/** Renderer-safe status for one user-authorized WeCom device. */
import type {} from '@deepseek-ai/dsh-typert-protocol'

/** Connection phases supported by the deployed mobile page. */
export const MobileStatus = {
  Off: 'off',
  Connecting: 'connecting',
  Waiting: 'waiting',
  Verifying: 'verifying',
  Connected: 'connected',
  Reconnecting: 'reconnecting',
  Failed: 'failed',
} as const
/** One connection phase. */
export type MobileStatus = typeof MobileStatus[keyof typeof MobileStatus]

/** Safe phase-specific error categories. */
export const MobileFailure = {
  Identity: 'identity',
  Directory: 'directory',
  Relay: 'relay',
  Session: 'session',
} as const
/** One failure category. */
export type MobileFailure = typeof MobileFailure[keyof typeof MobileFailure]

/** Token-free desktop status. */
export interface MobileState {
  status: MobileStatus
  deviceName: string
  generation: string | null
  enabled: boolean
  detail?: MobileFailure
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Account, issuer directory or relay access failed. */
    'uwork-mobile/unavailable': { readonly reason: MobileFailure }
  }
}
