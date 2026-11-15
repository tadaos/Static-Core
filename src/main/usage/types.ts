// Uso das IAs (plano-uso-das-ias U1). Only counters and metadata leave the main process: no path, account, e-mail
// or raw output is part of these types.

import type { UsageHistory } from './history'

export type UsageWindowKind = 'session' | 'weekly' | 'extra'
export type UsageProviderStateName = 'ready' | 'stale' | 'unavailable' | 'not_signed_in' | 'error' | 'reading'
export type UsageErrorCode = 'timeout' | 'output_too_large' | 'invalid_output' | 'spawn_failed' | 'exit_failed' | 'not_signed_in'

export interface UsageWindow {
  id: string
  kind: UsageWindowKind
  label?: string
  usedPercent: number
  resetsAt: string | null
  durationSeconds: number | null
}

export interface UsageProvider {
  id: string
  name: string
  state: UsageProviderStateName
  version?: string
  plan?: string
  limitsApply: boolean
  windows: UsageWindow[]
  sampledAt: string | null
  error?: UsageErrorCode
  /** U5: what staticCore observed (samples of its own readings), for the provider's current windows. */
  history?: UsageHistory
}

export interface UsageState { providers: UsageProvider[]; scannedAt: string | null }

/** What a provider reader returns from one successful run. */
export interface UsageReading { plan?: string; limitsApply: boolean; windows: UsageWindow[] }
export type ReadResult = { ok: true; reading: UsageReading } | { ok: false; error: UsageErrorCode }
