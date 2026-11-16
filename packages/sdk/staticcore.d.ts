// The component SDK's types (window.staticcore, contract v1.3). A module: nothing here is global, so the app's own code
// never sees a window.staticcore. A component's code can use it as `/** @type {import('./staticcore').StaticCore} */`.

export type ComponentEvent = 'theme' | 'agents' | 'workspace' | 'settings' | 'usage' | 'message'

// v1.5 (requests.usage): plan and usage of the user's AI CLIs. Counters and metadata only. usedPercent is 0–100
// (may pass 100 when over the allowance); resetsAt and sampledAt are ISO strings; limitsApply false = API mode
// (no plan limits). Only detected and enabled providers are listed.
export interface ComponentUsageWindow { id: string, kind: 'session' | 'weekly' | 'extra', label?: string, usedPercent: number, resetsAt: string | null, durationSeconds: number | null }
export interface ComponentUsageProvider {
  id: string, name: string
  state: 'ready' | 'stale' | 'unavailable' | 'not_signed_in' | 'error' | 'reading'
  version?: string, plan?: string, limitsApply: boolean, windows: ComponentUsageWindow[], sampledAt: string | null
  error?: 'timeout' | 'output_too_large' | 'invalid_output' | 'spawn_failed' | 'exit_failed' | 'not_signed_in'
  history?: ComponentUsageHistory
}
// v1.5 (U5): what staticCore observed from its own readings, never data from the source. since: the oldest sample;
// session.points: the short window since its last reset, null = a gap; days.items: today and the 6 local days before,
// rise = sum of the weekly percent's increases that day (null = no sample, never zero), partial = covered in part.
export interface ComponentUsageHistory {
  since: string | null
  session: { windowId: string, points: ({ at: string, usedPercent: number } | null)[] } | null
  days: { windowId: string, items: { date: string, rise: number | null, partial: boolean }[] } | null
}
export interface ComponentUsageState { providers: ComponentUsageProvider[], scannedAt: string | null }

// v1.3: what staticcore.on('message') receives. Built by the host only; payload is the sender's data, never trusted:
// validate it before use and render it as text. from.name and from.provider are labels; from.agentId is the identity
// ('preview' for the studio's test sender). id is the host's opaque id; at is the host's epoch milliseconds.
export interface ComponentMessage<T = unknown> {
  id: string
  from: { agentId: string, name: string, provider: string }
  at: number
  payload: T
}

export interface ComponentExposeResult { key: string, bytes: number, revision: number, dropped?: true }
export interface ComponentExposeListed { key: string, bytes: number, updatedAt: number, revision: number }

export interface ComponentEventValue {
  theme: Record<string, string>
  agents: unknown
  workspace: { id: string, name: string, cwd?: string }
  settings: Record<string, unknown>
  usage: ComponentUsageState
  // unknown on purpose: narrow the payload yourself.
  message: ComponentMessage<unknown>
}

export interface StaticCore {
  expose: ((key: string, value: unknown) => Promise<ComponentExposeResult>) & { list(): Promise<ComponentExposeListed[]> }
  unexpose(key: string): Promise<{ key: string, revision: number, dropped?: true }>
  workspace: { info(): Promise<{ id: string, name: string, cwd?: string }> }
  agents: { list(): Promise<unknown>, status(id: string): Promise<unknown>, context(id: string): Promise<unknown> }
  git: { log(options?: { limit?: number, cursor?: string }): Promise<unknown> }
  storage: { get(key: string): Promise<unknown>, set(key: string, value: unknown): Promise<unknown>, remove(key: string): Promise<unknown> }
  http: { request(options: { url: string, method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', headers?: Record<string, string>, body?: string }): Promise<unknown> }
  jira: { search(options: Record<string, unknown>): Promise<unknown> }
  // status (T1): each declared key, whether the manifest marks it required and whether it has a value; required && !set
  // is what is missing.
  settings: { get(): Promise<Record<string, unknown>>, status(): Promise<{ key: string, required: boolean, set: boolean }[]> }
  theme: { get(): Promise<Record<string, string>> }
  secrets: { status(): Promise<{ key: string, set: boolean, allowed: boolean, required: boolean }[]> }
  // v1.6: opens an https url of a requests.open origin in the system browser; only inside a user gesture, with the
  // grant open:<origin>; at most one per second (component_busy).
  open(url: string): Promise<null>
  // refresh respects the 60 s minimum between readings and resolves with the current state; the reading comes as 'usage'.
  usage: { get(): Promise<ComponentUsageState>, refresh(): Promise<ComponentUsageState> }
  escape(): void
  // Returns the unsubscribe function. A listener's exception never propagates (for 'message' it goes to console.error).
  on<E extends ComponentEvent>(event: E, listener: (value: ComponentEventValue[E]) => void): () => void
}
