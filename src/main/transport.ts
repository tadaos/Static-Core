import { delimiter } from 'node:path'
import type { Credentials } from '../cli/client'

export type Transport = { pipe: string; cliDirectory: string }
export function transportEnvironment(transport: Transport, credentials: Credentials, source?: NodeJS.ProcessEnv) {
  const pathKey = Object.keys(source ?? {}).find(key => key.toUpperCase() === 'PATH') ?? 'Path'
  return {
    STCORE_PIPE: transport.pipe, STCORE_SESSION: credentials.sessionId,
    STCORE_GENERATION: String(credentials.generation), STCORE_TOKEN: credentials.token,
    ...(source ? { [pathKey]: [transport.cliDirectory, source[pathKey] ?? ''].join(delimiter) } : {})
  }
}
