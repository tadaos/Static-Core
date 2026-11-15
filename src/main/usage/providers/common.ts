import type { ResolvedExe } from '../exe'
import type { Runner } from '../run'
import type { ReadResult, UsageWindow } from '../types'

export interface ReadContext { exe: ResolvedExe; runner: Runner; /** A folder of staticCore's own for a CLI's startup state. */ stateDir: string }

export interface UsageProviderDef {
  id: string
  name: string
  binary: string
  intervalSeconds: number
  timeoutMs: number
  /** false: off until the user turns it on (a reader not yet proven free of model calls). Default true. */
  defaultEnabled?: boolean
  extraDirs?: (env: NodeJS.ProcessEnv) => string[]
  read(context: ReadContext): Promise<ReadResult>
}

export class InvalidOutput extends Error { constructor() { super('invalid_output') } }

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function object(value: unknown): Record<string, unknown> {
  if (!isObject(value)) throw new InvalidOutput()
  return value
}

/** A finite percentage, rounded to one decimal; negative or absent is invalid (never an invented number). */
export function percent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new InvalidOutput()
  return Math.round(value * 10) / 10
}

/** ISO string or null; anything else is invalid. */
export function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const time = typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : NaN
  if (!Number.isFinite(time)) throw new InvalidOutput()
  return new Date(time).toISOString()
}

/** "max" → "Max", "plus" → "Plus", "pro_plus" → "Pro Plus". */
export function planName(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  return value.trim().split(/[_\s-]+/).map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ').slice(0, 40)
}

/** Runs a mapping; a shape mismatch becomes invalid_output. */
export function mapped(map: () => ReadResult): ReadResult {
  try { return map() } catch (error) {
    if (error instanceof InvalidOutput) return { ok: false, error: 'invalid_output' }
    throw error
  }
}

export const sessionOrWeekly = (seconds: number | null): UsageWindow['kind'] => seconds !== null && seconds <= 86400 ? 'session' : 'weekly'
export const signInText = /sign.?in|log.?in|logged|auth|credential|unauthori[sz]ed|401/i
