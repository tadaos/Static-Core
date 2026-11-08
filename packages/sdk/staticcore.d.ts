// The component SDK's types (window.staticcore, contract v1.3). A module: nothing here is global, so the app's own code
// never sees a window.staticcore. A component's code can use it as `/** @type {import('./staticcore').StaticCore} */`.

export type ComponentEvent = 'theme' | 'agents' | 'workspace' | 'settings' | 'message'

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
  settings: { get(): Promise<Record<string, unknown>> }
  theme: { get(): Promise<Record<string, string>> }
  secrets: { status(): Promise<{ key: string, set: boolean, allowed: boolean }[]> }
  escape(): void
  // Returns the unsubscribe function. A listener's exception never propagates (for 'message' it goes to console.error).
  on<E extends ComponentEvent>(event: E, listener: (value: ComponentEventValue[E]) => void): () => void
}
