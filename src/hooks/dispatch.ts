// `stcore hook <event>`: called by Claude/Codex for every hook of a session we launched. Rules (Plano §7, M0 T6):
// - stdout is always exactly the neutral JSON `{}`: Codex Stop requires JSON, and on UserPromptSubmit any stdout
//   text becomes model context. Nothing else is ever printed there.
// - Without STCORE_* credentials, answer neutral before reading or sending anything.
// - Best effort with a deadline, no retry, short error codes on stderr, never payload text.
// The pipe client is injected (src/cli owns it); this module stays pure.
import { HOOK_EVENTS, type HookEvent } from './settings'

export const NEUTRAL = '{}\n'
export const MAX_PAYLOAD_BYTES = 196608
export type HookCredentials = { pipe: string; sessionId: string; generation: number; token: string }
export type RpcCall = <T>(credentials: HookCredentials, method: string, params: unknown, options?: { timeoutMs?: number; signal?: AbortSignal }) => Promise<T>
export type HookOutcome = { stdout: string; delivered: boolean; error?: string }

export function hookCredentials(env: NodeJS.ProcessEnv): HookCredentials | null {
  const { STCORE_PIPE: pipe, STCORE_SESSION: sessionId, STCORE_GENERATION: generation, STCORE_TOKEN: token } = env
  if (!pipe || !sessionId || !generation || !token) return null
  if (!/^\\\\\.\\pipe\\[\w.-]{1,200}$/.test(pipe) || !/^[0-9a-f-]{36}$/i.test(sessionId) || !/^\d{1,15}$/.test(generation) || !/^[0-9a-f]{64}$/.test(token)) return null
  return { pipe, sessionId, generation: Number(generation), token }
}

export async function dispatchHook(input: { event: string; env: NodeJS.ProcessEnv; readStdin: () => Promise<string>; rpcCall: RpcCall; timeoutMs?: number }): Promise<HookOutcome> {
  const neutral = (error?: string): HookOutcome => ({ stdout: NEUTRAL, delivered: false, ...(error ? { error } : {}) })
  const credentials = hookCredentials(input.env)
  if (!credentials) return neutral()
  if (!(HOOK_EVENTS as readonly string[]).includes(input.event)) return neutral('unknown_event')
  let payload: unknown
  try {
    const text = await input.readStdin()
    if (Buffer.byteLength(text) > MAX_PAYLOAD_BYTES) return neutral('payload_too_large')
    payload = JSON.parse(text)
  } catch { return neutral('invalid_payload') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return neutral('invalid_payload')
  // Both agents name the event in the payload; a mismatch means a misrouted or forged invocation.
  const named = (payload as { hook_event_name?: unknown }).hook_event_name
  if (named !== undefined && named !== input.event) return neutral('event_mismatch')
  try {
    await input.rpcCall(credentials, 'hook.event', { event: input.event as HookEvent, payload }, { timeoutMs: input.timeoutMs ?? 1500 })
    return { stdout: NEUTRAL, delivered: true }
  } catch (error) {
    return neutral(error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'rpc_failed')
  }
}
