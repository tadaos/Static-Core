import { z } from 'zod'

// Host renderer only (core.handle), not a component-port capability.
export const ComponentThemeInput = z.object({
  accent: z.string().regex(/^#[0-9a-f]{6}$/i),
  accent2: z.string().regex(/^#[0-9a-f]{6}$/i),
  bg: z.string().regex(/^#[0-9a-f]{6}$/i),
  r: z.number().min(0).max(12),
  scan: z.number().min(0).max(0.4)
}).strict()
export type ComponentThemeInput = z.infer<typeof ComponentThemeInput>

export const ComponentId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
export const ComponentOrigin = z.string().max(2048).refine(value => {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && url.origin === value && !url.username && !url.password
  } catch {
    return false
  }
})
// v1.6: an origin a component may open in the system browser: https only (no localhost exception).
export const ComponentOpenOrigin = ComponentOrigin.refine(value => value.startsWith('https://'))
// The url staticcore.open takes: https, no credentials, at most 2048 characters, no control or format characters.
export const ComponentOpenInput = z.object({ url: z.string().max(2048) }).strict()
export function componentOpenUrl(value: string, origins: readonly string[] | undefined): URL | null {
  if (/[\p{Cc}\p{Cf}\s]/u.test(value)) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && (origins ?? []).includes(url.origin) ? url : null
  } catch { return null }
}
// v1.1 (compatible: schemaVersion stays 1, settings is optional): values the user fills per (component, workspace) in
// the host, never by the component; the iframe only reads them (settings.get, on('settings')).
export const ComponentSettingKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/)
// T1 (Trello plan): required marks a key the component cannot work without; the host asks for it when the card is
// created and the card says Falta configurar while it has no value (absent: false, so every older manifest is valid).
const settingBase = { key: ComponentSettingKey, label: z.string().min(1).max(80), required: z.boolean().optional() }
export const ComponentSettingText = z.string().max(1024).regex(/^[^\x00-\x08\x0b-\x1f\x7f]*$/)
export const ComponentSetting = z.discriminatedUnion('type', [
  z.object({ ...settingBase, type: z.literal('text'), default: ComponentSettingText.optional() }).strict(),
  z.object({ ...settingBase, type: z.literal('number'), default: z.number().finite().optional() }).strict(),
  z.object({ ...settingBase, type: z.literal('boolean'), default: z.boolean().optional() }).strict(),
  z.object({ ...settingBase, type: z.literal('select'), options: z.array(z.string().min(1).max(80).regex(/^[^\x00-\x1f\x7f]+$/)).min(1).max(32), default: z.string().max(80).optional() }).strict()
    .refine(value => new Set(value.options).size === value.options.length && (value.default === undefined || value.options.includes(value.default)))
])
export type ComponentSetting = z.infer<typeof ComponentSetting>
export const ComponentSettingValue = z.union([ComponentSettingText, z.number().finite(), z.boolean()])
export type ComponentSettingValue = z.infer<typeof ComponentSettingValue>
// The values saved for one (component, workspace): only filled keys; a key left out uses the manifest's default.
export const ComponentSettingValues = z.record(ComponentSettingKey, ComponentSettingValue)
export type ComponentSettingValues = z.infer<typeof ComponentSettingValues>
export const COMPONENT_SETTINGS_BYTES = 4096
export function componentSettingValid(setting: ComponentSetting, value: unknown): value is ComponentSettingValue {
  switch (setting.type) {
    case 'text': return ComponentSettingText.safeParse(value).success
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'boolean': return typeof value === 'boolean'
    case 'select': return typeof value === 'string' && setting.options.includes(value)
  }
}
// T1: a setting has a value when it resolves to anything but null or a blank text; a required one without is missing.
const settingSet = (value: ComponentSettingValue | null | undefined) => value !== null && value !== undefined && !(typeof value === 'string' && !value.trim())
export function componentSettingsMissing(settings: ComponentSetting[] | undefined, resolved: Record<string, ComponentSettingValue | null>): string[] {
  return (settings ?? []).filter(setting => setting.required && !settingSet(resolved[setting.key])).map(setting => setting.key)
}
// What settings.status() gives the component (T1): each declared key, whether it is required and whether it has a
// value (saved or default); missing = required && !set. Never the value itself (settings.get has it).
export const ComponentSettingStatus = z.array(z.object({ key: ComponentSettingKey, required: z.boolean(), set: z.boolean() }).strict())
export type ComponentSettingStatus = z.infer<typeof ComponentSettingStatus>
export function componentSettingsStatus(settings: ComponentSetting[] | undefined, resolved: Record<string, ComponentSettingValue | null>): ComponentSettingStatus {
  return (settings ?? []).map(setting => ({ key: setting.key, required: setting.required === true, set: settingSet(resolved[setting.key]) }))
}
// What settings.get gives the component: every declared key, the saved value when it is still valid for this manifest,
// else the default, else null. Saved values for keys the manifest no longer declares are not exposed.
export function componentSettingsResolved(settings: ComponentSetting[] | undefined, saved: Record<string, unknown>): Record<string, ComponentSettingValue | null> {
  const result: Record<string, ComponentSettingValue | null> = {}
  for (const setting of settings ?? []) {
    const value = Object.hasOwn(saved, setting.key) ? saved[setting.key] : undefined
    result[setting.key] = value !== undefined && componentSettingValid(setting, value) ? value : setting.default ?? null
  }
  return result
}
// v1.1 secrets (§6.4 §10): keys the user fills per (component, workspace) in the host, encrypted with safeStorage. The
// host never hands the value to the iframe: it only injects it as one header of http.request to the secret's origins,
// with the http grant of that origin AND the per-key decision secret:<key>. The origin's server may reflect it back.
export const ComponentSecretHeader = z.enum(['Authorization', 'X-API-Key'])
// T1 (Trello plan): a secret in parts. fields are what the user types (e.g. API key and token); the host joins them by
// format, where each field appears exactly once as {<field key>} and {value} does not appear, checks every part and
// stores the joined text encrypted as one value. No part ever reaches the iframe, a log or a state.
const fieldIdentifier = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/)
export const ComponentSecretFieldKey = fieldIdentifier.refine(value => value !== 'value')
export const ComponentSecretField = z.object({
  key: ComponentSecretFieldKey,
  label: z.string().min(1).max(80),
  // absent: true (a part may be left empty only when the manifest says required:false).
  required: z.boolean().optional(),
  // W3 (Trello v3, decision 8): a help link the dialog shows beside this field: https, its origin in requests.open, and
  // {other field} placeholders (never this field's own) that the HOST fills, URL-encoded, with what the user typed. The
  // component never sees the link filled. Checked against the manifest by the ComponentManifest refine.
  help: z.object({ label: z.string().min(1).max(80).regex(/^[^\x00-\x1f\x7f]*$/), url: z.string().min(9).max(512).regex(/^[^\x00-\x20\x7f"'<>\\]*$/) }).strict().optional()
}).strict()
export type ComponentSecretField = z.infer<typeof ComponentSecretField>
const helpPlaceholders = (url: string) => [...url.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)].map(match => match[1])
// The host fills a help link (never the component): every {field} becomes encodeURIComponent of the trimmed typed value;
// an empty or unknown part, or a result that is not https on the template's own origin, gives null (no link).
export function componentSecretHelpUrl(template: string, values: Readonly<Record<string, string>>): string | null {
  if (!/^https:\/\/[^/?#{}\s@]+(?:[/?#]|$)/.test(template)) return null
  try {
    const origin = new URL(template.replace(/\{[a-zA-Z][a-zA-Z0-9_]*\}/g, 'x')).origin
    const filled = template.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (_whole, name: string) => {
      const value = Object.hasOwn(values, name) ? values[name].trim() : ''
      if (!value) throw new Error('empty')
      return encodeURIComponent(value)
    })
    const url = new URL(filled)
    return filled.length <= 2048 && url.protocol === 'https:' && url.origin === origin && !url.username && !url.password ? url.href : null
  } catch { return null }
}
const placeholders = (format: string) => [...format.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g)].map(match => match[1])
export const ComponentSecret = z.object({
  key: ComponentSettingKey,
  label: z.string().min(1).max(80),
  required: z.boolean().optional(),
  origins: z.array(ComponentOrigin).min(1).max(16),
  fields: z.array(ComponentSecretField).min(1).max(8).optional(),
  // v2 V2 (§6.4 §21): 'actions' is a write token the host uses only for an approved declared action (V3), never in
  // http.request; absent or 'http': the v1 behaviour (injected into http.request to its origins).
  use: z.enum(['http', 'actions']).optional(),
  // W3 (Trello v3, decision 6): the methods http.request may use with this key (not with use 'actions'). Declared, the
  // same key also serves the action executor (one key for reading and writing); http.request with another method and
  // this key is refused before anything is sent. Absent: the v1 behaviour.
  methods: z.array(z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])).min(1).max(5).optional(),
  // W3 (decision 9): keys of an older manifest this one replaces. The host adopts a saved value of a replaced key as
  // this key's when this one is still empty; the old value is removed only after the new one is written.
  replaces: z.array(ComponentSettingKey).min(1).max(4).optional(),
  inject: z.object({
    header: ComponentSecretHeader,
    // Without fields: {value} exactly once (e.g. "Bearer {value}" or "{value}"); with fields: each {<field>} once and
    // no other placeholder. No control characters.
    format: z.string().min(7).max(256).regex(/^[^\x00-\x1f\x7f]*$/)
  }).strict()
}).strict().refine(value => new Set(value.origins).size === value.origins.length, { message: 'secret origins must be unique', path: ['origins'] })
  .refine(value => !value.methods || value.use !== 'actions' && new Set(value.methods).size === value.methods.length, { message: 'methods: http keys only, each once', path: ['methods'] })
  .refine(value => !value.replaces || !value.replaces.includes(value.key) && new Set(value.replaces).size === value.replaces.length, { message: 'replaces: other keys, each once', path: ['replaces'] })
  .refine(value => !value.fields || value.fields.every(field => !field.help || helpPlaceholders(field.help.url).every(name => name !== field.key && value.fields!.some(other => other.key === name))), { message: 'help placeholders: other fields of this secret', path: ['fields'] })
  .refine(value => {
    if (!value.fields) return value.inject.format.split('{value}').length === 2
    const keys = value.fields.map(field => field.key), found = placeholders(value.inject.format)
    return new Set(keys).size === keys.length && found.length === keys.length && keys.every(key => found.filter(each => each === key).length === 1)
  }, { message: 'format must hold {value} once, or each field once', path: ['inject', 'format'] })
export type ComponentSecret = z.infer<typeof ComponentSecret>
export const COMPONENT_SECRET_BYTES = 8192
export const ComponentSecretValue = z.string().min(1).max(COMPONENT_SECRET_BYTES).regex(/^[^\x00-\x1f\x7f]+$/)
  .refine(value => new TextEncoder().encode(value).length <= COMPONENT_SECRET_BYTES)
// One part as typed: no control characters, quotes or backslashes (a format may quote it).
export const ComponentSecretPart = z.string().max(COMPONENT_SECRET_BYTES).regex(/^[^\x00-\x1f\x7f"\\]*$/)
export const ComponentSecretParts = z.record(ComponentSecretFieldKey, ComponentSecretPart)
// Host only: the text the parts make by the secret's format, or component_secret_invalid (not a secret in parts, an
// unknown part, a required part left blank, a forbidden character, a result past 8 KiB). The error never quotes a part.
export function componentSecretJoin(secret: ComponentSecret, parts: unknown): string {
  const parsed = ComponentSecretParts.safeParse(parts)
  if (!secret.fields || !parsed.success) throw new Error('component_secret_invalid')
  const known = new Set(secret.fields.map(field => field.key))
  if (Object.keys(parsed.data).some(key => !known.has(key))) throw new Error('component_secret_invalid')
  const values = new Map<string, string>()
  for (const field of secret.fields) {
    const part = (Object.hasOwn(parsed.data, field.key) ? parsed.data[field.key] : '').trim()
    if (!part && field.required !== false) throw new Error('component_secret_invalid')
    values.set(field.key, part)
  }
  // One pass over the manifest's format: a part that holds "{other}" stays literal, never read as a placeholder.
  const text = secret.inject.format.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (whole, key: string) => values.get(key) ?? whole)
  const joined = ComponentSecretValue.safeParse(text)
  if (!joined.success) throw new Error('component_secret_invalid')
  return joined.data
}
// What a stored value becomes in its header: a joined secret is already the header's text; a simple one fills {value}.
export const componentSecretHeaderValue = (secret: ComponentSecret, value: string) => secret.fields ? value : secret.inject.format.replace('{value}', () => value)
// v1.2 exposes (compatible: schemaVersion stays 1, exposes is optional): documentation of the keys the component may
// publish with staticcore.expose; an undeclared key is still accepted (declared:false). The host's limits below.
export const COMPONENT_EXPOSE_VALUE_BYTES = 65536
export const COMPONENT_EXPOSE_DEPTH = 32
export const COMPONENT_EXPOSE_KEYS = 32
export const COMPONENT_EXPOSE_INSTANCE_BYTES = 262144
export const COMPONENT_EXPOSE_WORKSPACE_BYTES = 4 * 1024 * 1024
export const COMPONENT_EXPOSE_RATE = 20
// The bridge's own cap for one expose message (the common one is 64 KiB with the envelope).
export const COMPONENT_EXPOSE_MESSAGE_BYTES = 73728
export const ComponentExposeKey = ComponentSettingKey
const exposeText = /^[^\x00-\x1f\x7f]*$/
export const ComponentExpose = z.object({
  key: ComponentExposeKey,
  label: z.string().min(1).max(80).regex(exposeText),
  description: z.string().max(280).regex(exposeText).optional()
}).strict()
export type ComponentExpose = z.infer<typeof ComponentExpose>
// v1.3 messages (compatible: schemaVersion stays 1, messages is optional): the component accepts messages from the
// agents connected to its card. Delivery needs this declaration and a live on('message') listener of the authenticated
// connection; never a queue or a replay. The host's limits below (plan decisions 1, 3 and 4).
export const ComponentMessages = z.object({ description: z.string().max(500) }).strict()
export type ComponentMessages = z.infer<typeof ComponentMessages>
// The raw text a payload arrives as, checked before JSON.parse; then the payload's own JSON text, its depth, and the
// whole message to the iframe (envelope and event wrapper).
export const COMPONENT_MESSAGE_RAW_BYTES = 65536
export const COMPONENT_MESSAGE_PAYLOAD_BYTES = 16384
export const COMPONENT_MESSAGE_DEPTH = 32
export const COMPONENT_MESSAGE_ENVELOPE_BYTES = 65536
// Per second: per (agent, instance), per instance, per agent across instances (fan-out). Excess refused, never queued.
export const COMPONENT_MESSAGE_PAIR_RATE = 10
export const COMPONENT_MESSAGE_INSTANCE_RATE = 60
export const COMPONENT_MESSAGE_AGENT_RATE = 30
// What staticcore.on('message') receives: built by the host only; payload nested, never merged; name and provider are
// labels, agentId is the identity. The studio's test sender is the reserved agentId 'preview', never a real agent's.
export type ComponentMessageSender = { agentId: string, name: string, provider: string }
export type ComponentMessageEnvelope = { id: string, from: ComponentMessageSender, at: number, payload: unknown }
export const COMPONENT_PREVIEW_SENDER: ComponentMessageSender = Object.freeze({ agentId: 'preview', name: 'Teste', provider: 'preview' })
// What an instance says about messages (component list, M2): declared, listening now, the manifest's description.
export type ComponentMessagesStatus = { accepted: boolean, listening: boolean, description?: string }
// v1.2 §13: what the agents connected to a component card read (stcore component list|read, through the pipe). The
// read's result is at most COMPONENT_READ_RESPONSE_BYTES with its envelope; the pipe frame adds the JSON-RPC wrapper.
export const COMPONENT_READ_RESPONSE_BYTES = 524288
export const COMPONENT_READ_FRAME_LIMIT = COMPONENT_READ_RESPONSE_BYTES + 4096
export const ComponentReadInput = z.object({
  nodeId: z.string().uuid(),
  instance: z.string().uuid(),
  generation: z.number().int().positive(),
  key: ComponentExposeKey.optional()
}).strict()
export type ComponentReadInput = z.infer<typeof ComponentReadInput>
export type ComponentListedKey = { key: string, label: string | null, description: string | null, declared: boolean, bytes: number | null, updatedAt: number | null }
// messages: per live instance (null when disconnected), v1.3.
export type ComponentListed = { nodeId: string, name: string, componentId: string, instance: string | null, generation: number | null, state: 'connected' | 'disconnected', keys: ComponentListedKey[], messages: ComponentMessagesStatus | null }
// v1.3 (plan decisions 2, 3 and 6): stcore component send, through the pipe (component.send). The exact binding, never
// an actor: the dispatcher derives it from the authenticated session. data is the payload's text (kind text: the
// string itself; json: JSON text); its caps are the host's, checked only after authorization (the generic refusal
// comes first), so the schema bounds only its type here.
export const ComponentSendInput = z.object({
  nodeId: z.string().uuid(),
  instance: z.string().uuid(),
  generation: z.number().int().positive(),
  kind: z.enum(['text', 'json']),
  data: z.string()
}).strict()
export type ComponentSendInput = z.infer<typeof ComponentSendInput>
// v2 V2 (§6.4 §21): an agent's proposal of a declared action (stcore component act). Values are typed by the host
// against the live manifest's declaration; the CLI passes strings (bool as true/false).
export const ComponentActInput = z.object({
  nodeId: z.string().uuid(),
  instance: z.string().uuid(),
  generation: z.number().int().positive(),
  action: z.string().max(64),
  // v2 V3 (§22): the caller's idempotency id. Same (workspace, actor, requestId) and same digest: the same receipt in
  // any state; another digest: component_action_conflict.
  requestId: z.string().uuid(),
  params: z.record(z.string().max(32), z.union([z.string().max(16384), z.boolean(), z.number()])).refine(value => Object.keys(value).length <= 8)
}).strict()
export type ComponentActInput = z.infer<typeof ComponentActInput>
// v2 V3 (§22): rejected = the service answered a 4xx other than 408/429 (status kept; the host promises nothing about
// its effect); failed_unsent = refused before the send (destination, check, context, credential);
// uncertain = sent and no definite answer (network error, timeout, 5xx, or found sending at boot). No automatic retry.
export const ComponentActionStates = ['pending', 'denied', 'expired', 'sending', 'confirmed', 'rejected', 'failed_unsent', 'uncertain'] as const
export type ComponentActionState = (typeof ComponentActionStates)[number]
export type ComponentActionActorView = { kind: 'agent', agentId: string, generation: number, name: string } | { kind: 'user' }
// Immutable once recorded except state, status and code. params are canonical (declared order, typed); path is the one
// the host built. Only the host (main, its renderer's band) sees params; the iframe and the journal never do.
export type ComponentActionProposal = {
  id: string
  requestId: string
  state: ComponentActionState
  createdAt: number
  expiresAt: number
  actor: ComponentActionActorView
  target: { workspaceId: string, nodeId: string, componentId: string, manifestHash: string, instance: string, generation: number }
  action: { key: string, label: string, method: ComponentAction['method'], origin: string, path: string }
  params: ComponentActInput['params']
  // The declared labels and types, for the band (host only).
  labels: Record<string, { label: string, type: ComponentActionParam['type'] }>
  digest: string
  status: number | null
  code: string | null
  // v2 V5 (§23): 'dispatch' sends params.text to the agent of the card named in recipient (no http, no secret).
  kind: 'http' | 'dispatch' | 'note'
  recipient?: string
}
// The receipt (agent, CLI, the component's own): never the params.
export type ComponentActResult = { id: string, requestId: string, action: string, state: ComponentActionState, digest: string, duplicate: boolean, status: number | null, code: string | null, actorKind?: 'component' | 'agent', body?: unknown }
// v2 V3: what the host's renderer gets to draw the bands and the workspace counter (exact params included: host only).
export type ComponentActionsView = { workspaceId: string, pending: ComponentActionProposal[] }
export const ComponentActionDecision = z.object({ workspaceId: z.string().uuid(), id: z.string().uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) }).strict()
// delivered: the host posted the envelope to the instance's live connection, not that the component processed it.
export type ComponentSendResult = { delivered: true, id: string }
export type ComponentReadValue = { value: unknown, updatedAt: number, declared: boolean, label?: string }
export type ComponentReadResult = {
  component: { workspaceId: string, nodeId: string, name: string, componentId: string, instance: string, generation: number }
  untrusted: true
  revision: number
  values: Record<string, ComponentReadValue>
}
// v1.2 §13, the user's view (plan decision 8): what an instance exposes, for the card's dialog (Exposto) and the studio's
// preview panel. Each value is its pretty JSON text cut at COMPONENT_EXPOSED_VIEW_BYTES (UTF-8); the renderer shows it
// as text, never as HTML. Readers: the terminal cards linked to the component card by an edge.
export const COMPONENT_EXPOSED_VIEW_BYTES = 4096
export const ComponentExposedTarget = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict()
export type ComponentExposedKey = ComponentListedKey & { value: string | null, truncated: boolean }
export type ComponentExposedView = {
  workspaceId: string, nodeId: string
  // null: no live instance (the card is not connected): nothing exposed.
  instance: string | null
  revision: number
  readers: { nodeId: string, title: string }[]
  keys: ComponentExposedKey[]
  // v1.3 (Agentes, plan decision 7): what the live instance says about messages (null: no live instance).
  messages: ComponentMessagesStatus | null
}
// A1 (acabamentos, decision 1): the canvas card indicator's summary for the active workspace's component cards, the
// whole map each time (no diffs). Counts and a boolean only: never key names, readers or values. keyCount: values the
// live card instance publishes; readerCount: terminal cards linked to it by an edge; listening: its on('message').
export const ComponentCardSummaryTarget = z.object({ workspaceId: z.string().uuid().nullable() }).strict()
export type ComponentCardNodeSummary = { keyCount: number, readerCount: number, listening: boolean }
export type ComponentCardSummary = { workspaceId: string, nodes: Record<string, ComponentCardNodeSummary> }
// C1 (acabamentos, decision 4): component:switch, a card of the open workspace's layout to the factory component or
// the user copy it is related to (decision 3). The result is what main saved in the node: the new componentId and,
// for a copy, componentOrigin (the factory id, so Voltar ao original still works once the copy is gone).
export const ComponentSwitchInput = z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid(), componentId: ComponentId }).strict()
export type ComponentSwitchInput = z.infer<typeof ComponentSwitchInput>
export type ComponentSwitchResult = { componentId: string, componentOrigin?: string }
// The node's data after a switch (main saves it, the renderer applies the same): the new componentId and, on a copy,
// the factory id it came from (none on a factory). Everything else (title, grid) stays.
export function componentSwitchedData<T extends Record<string, unknown>>(data: T, result: ComponentSwitchResult): T {
  const { componentOrigin: _origin, ...rest } = data
  return { ...rest, componentId: result.componentId, ...(result.componentOrigin ? { componentOrigin: result.componentOrigin } : {}) } as unknown as T
}
// v1.3 (plan decision 7), Mensagens recebidas in the card's dialog: each message an agent connected by an edge sent to
// the watched node (after the edge check: a refusal before it is never shown), delivered or refused, its payload text
// cut at COMPONENT_MESSAGE_SEEN_BYTES of UTF-8 before main keeps or sends it. Only while that dialog is open; the
// renderer keeps the last COMPONENT_MESSAGE_SEEN_LIMIT and drops them when it closes. Shown as text, never as HTML.
export const COMPONENT_MESSAGE_SEEN_BYTES = 1024
export const COMPONENT_MESSAGE_SEEN_LIMIT = 20
export type ComponentMessageSeen = {
  agent: { name: string, provider: string }
  at: number
  kind: 'text' | 'json'
  payload: string
  truncated: boolean
  status: 'delivered' | 'refused'
  // refused: the closed code (component_not_accepting, component_not_listening, component_limit_exceeded, ...).
  reason?: string
}
export type ComponentMessagesSeen = { workspaceId: string, nodeId: string, items: ComponentMessageSeen[] }
export type StudioPreviewExposed = { instance: string, revision: number, keys: ComponentExposedKey[] }
// Component-provided text shown to an agent: every control, format (bidi), line/paragraph separator, ESC/ANSI/OSC and C1
// character becomes a \uXXXX escape, so it can never forge a line, a header or a terminal sequence. Applied to JSON text
// it stays valid JSON (those characters only occur inside strings there).
export function componentSafeText(text: string) {
  // A character outside the BMP (a tag character is Cf) is written as its two UTF-16 escapes.
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => Array.from({ length: char.length }, (_, index) => `\\u${char.charCodeAt(index).toString(16).padStart(4, '0')}`).join(''))
}
// v2 V2 (§6.4 §21): declared write actions. The host builds the request from the declaration (method, origin, path
// template) and typed params. By default, whole ID placeholders go in the path and other params in the JSON body.
export const COMPONENT_ACTIONS = 32
export const COMPONENT_ACTION_TEXT_BYTES = 4096
export const ComponentActionId = z.string().regex(/^[A-Za-z0-9]{1,64}$/)
const actionParamFields = {
  name: fieldIdentifier.optional(),
  label: z.string().min(1).max(80),
  optional: z.boolean().optional(),
  in: z.enum(['path', 'query', 'body']).optional()
}
export const ComponentActionParam = z.discriminatedUnion('type', [
  z.object({ type: z.literal('id'), ...actionParamFields }).strict(),
  z.object({ type: z.literal('text'), ...actionParamFields, allowEmpty: z.boolean().optional(), max: z.number().int().min(1).max(COMPONENT_ACTION_TEXT_BYTES) }).strict(),
  z.object({ type: z.literal('bool'), ...actionParamFields }).strict(),
  z.object({ type: z.literal('date'), ...actionParamFields }).strict(),
  z.object({ type: z.literal('position'), ...actionParamFields }).strict(),
  z.object({ type: z.literal('enum'), ...actionParamFields, options: z.array(z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/)).min(1).max(16) }).strict()
    .refine(value => new Set(value.options).size === value.options.length, { message: 'enum options must be unique' })
])
export type ComponentActionParam = z.infer<typeof ComponentActionParam>
// "/" then segments of unreserved characters or one whole "{param}"; no dot segments, query, fragment or escapes.
const ACTION_SEGMENT = /^(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*|\{[a-zA-Z][a-zA-Z0-9_]{0,31}\})$/
export const componentActionPlaceholders = (path: string) => [...path.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]{0,31})\}/g)].map(match => match[1])
export const ComponentActionPath = z.string().min(2).max(256).refine(path => path.startsWith('/') && path.slice(1).split('/').every(segment => ACTION_SEGMENT.test(segment) && segment !== '.' && segment !== '..'), { message: 'path must be /segments with whole {param} segments' })
export const ComponentStorageKey = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/)
const scopeField = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/)
const actionScope = z.object({ path: ComponentActionPath, field: scopeField, storageKey: ComponentStorageKey, storageField: scopeField.optional() }).strict()
export type ComponentActionScope = z.infer<typeof actionScope>
export function actionScopes(action: ComponentAction): ComponentActionScope[] {
  return Array.isArray(action.scope) ? action.scope : action.scope ? [action.scope] : []
}
export const ActionGrantChange = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('actions'), keys: z.array(ComponentSettingKey).min(1).max(COMPONENT_ACTIONS) }).strict(),
  z.object({ kind: z.literal('destructive') }).strict()
])
export const ActionGrantEdit = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/), actor: z.enum(['component', 'agent']), allowed: z.boolean(), change: ActionGrantChange
}).strict()
export type ActionGrantEdit = z.infer<typeof ActionGrantEdit>
// W3 (decision 7): the factory preset applied in one click. decisions: the capabilities granted now; intended: the
// grants (action x actor, non destructive, scoped) still waiting for their scope; granted: those granted by this call.
export type ComponentPresetResult = { decisions: string[], intended: number, granted: number, grants: ActionGrantView }
export type ActionGrantFlags = Record<ActionGrantEdit['actor'], boolean>
export type ActionGrantView = {
  revision: string, destructive: ActionGrantFlags,
  actions: { key: string, label: string, method: ComponentAction['method'], risk: 'write' | 'destructive', scopeReady: boolean, allowed: ActionGrantFlags }[]
}
export const ComponentAction = z.object({
  key: ComponentSettingKey,
  label: z.string().min(1).max(80),
  method: z.enum(['POST', 'PUT', 'DELETE']),
  risk: z.enum(['write', 'destructive']).optional(),
  scope: z.union([actionScope, z.array(actionScope).min(1).max(3)]).optional(),
  returns: z.literal('json').optional(),
  origin: ComponentOrigin,
  path: ComponentActionPath,
  params: z.record(ComponentSecretFieldKey, ComponentActionParam).refine(value => Object.keys(value).length <= 8, { message: 'at most 8 params' })
}).strict().refine(value => {
  const found = componentActionPlaceholders(value.path)
  const requiredId = (key: string) => Object.hasOwn(value.params, key) && value.params[key].type === 'id' && !value.params[key].optional
  if (new Set(found).size !== found.length || !found.every(requiredId)) return false
  const checks = Array.isArray(value.scope) ? value.scope : value.scope ? [value.scope] : []
  if (checks.some(scope => !componentActionPlaceholders(scope.path).every(requiredId))) return false
  const entries = Object.entries(value.params)
  if (new Set(entries.map(([key, spec]) => spec.name ?? key)).size !== entries.length) return false
  const reserved = /^(?:_?method|httpMethod|x-http-method-override|key|token|authorization|constructor|prototype)$/i
  return entries.every(([key, spec]) => {
    const destination = spec.in ?? (found.includes(key) ? 'path' : 'body')
    return (destination === 'path') === found.includes(key) && !(value.method === 'DELETE' && destination === 'body')
      && !(destination === 'path' && spec.name !== undefined) && !reserved.test(key) && !reserved.test(spec.name ?? key)
  })
}, { message: 'invalid action parameter destination, scope path or reserved name', path: ['path'] })
export type ComponentAction = z.infer<typeof ComponentAction>
export const ComponentManifest = z.object({
  schemaVersion: z.literal(1),
  id: ComponentId,
  name: z.string().min(1).max(80),
  icon: z.enum(['agents', 'context', 'git', 'storage', 'globe', 'jira', 'component']),
  defaultSize: z.object({ width: z.number().int().min(160).max(2048), height: z.number().int().min(160).max(2048) }).strict(),
  requests: z.object({
    agents: z.boolean().optional(),
    context: z.boolean().optional(),
    git: z.boolean().optional(),
    storage: z.boolean().optional(),
    // v1.5 (Uso das IAs, U2): plan and usage of the user's AI CLIs (usage.get/refresh, on('usage')).
    usage: z.boolean().optional(),
    // v2 V5 (§6.4 §23): send a short text to an agent linked to this card by an edge, each one approved in the band.
    dispatch: z.boolean().optional(),
    // v2 V6 (§6.4 §24): append a text to the end of a note linked to this card, each append approved in the band.
    notes: z.boolean().optional(),
    http: z.array(ComponentOrigin).max(16).optional(),
    // v1.6 (Trello T3/T4): https origins whose pages staticcore.open(url) may open in the system browser, each with its
    // own decision open:<origin>.
    open: z.array(ComponentOpenOrigin).max(16).optional()
  }).strict(),
  settings: z.array(ComponentSetting).max(16).optional(),
  secrets: z.array(ComponentSecret).max(8).optional(),
  exposes: z.array(ComponentExpose).max(COMPONENT_EXPOSE_KEYS).optional(),
  messages: ComponentMessages.optional(),
  actions: z.array(ComponentAction).max(COMPONENT_ACTIONS).optional(),
  // v1.4 (acabamentos, decision 3; compatible: schemaVersion stays 1, optional): the factory component this package is
  // a copy of, written by studio:duplicate. The host lets a card switch only between a factory component and a user
  // package whose origin is that id (both ways); a -copy suffix alone proves nothing. In an exported package it is
  // documentation only: studio:import drops it (the review says so), so only the app's duplicate sets provenance.
  origin: ComponentId.optional()
}).strict().refine(value => !value.requests.context || value.requests.agents === true)
  .refine(value => !value.exposes || new Set(value.exposes.map(expose => expose.key)).size === value.exposes.length, { message: 'exposes keys must be unique', path: ['exposes'] })
  .refine(value => !value.settings || new Set(value.settings.map(setting => setting.key)).size === value.settings.length, { message: 'settings keys must be unique', path: ['settings'] })
  .refine(value => !value.secrets || new Set(value.secrets.map(secret => secret.key)).size === value.secrets.length, { message: 'secrets keys must be unique', path: ['secrets'] })
  // Origins ⊆ requests.http; and one secret per (origin, header), so an injection is never ambiguous.
  .refine(value => (value.secrets ?? []).every(secret => secret.origins.every(origin => (value.requests.http ?? []).includes(origin))), { message: 'secret origins must be in requests.http', path: ['secrets'] })
  // W3: a help link's origin is one the manifest may open (requests.open), and its host part holds no placeholder.
  .refine(value => (value.secrets ?? []).every(secret => (secret.fields ?? []).every(field => {
    if (!field.help) return true
    if (!/^https:\/\/[^/?#{}\s@]+(?:[/?#]|$)/.test(field.help.url)) return false
    try { return (value.requests.open ?? []).includes(new URL(field.help.url.replace(/\{[a-zA-Z][a-zA-Z0-9_]*\}/g, 'x')).origin) } catch { return false }
  })), { message: 'help links must be https on an origin of requests.open', path: ['secrets'] })
  // W3: a replaced key is not declared here, and at most one key per origin and header serves the action executor.
  .refine(value => (value.secrets ?? []).every(secret => (secret.replaces ?? []).every(old => !(value.secrets ?? []).some(other => other.key === old))), { message: 'replaces: keys no longer declared', path: ['secrets'] })
  .refine(value => {
    const serving = (value.secrets ?? []).filter(secret => secret.use === 'actions' || secret.methods).flatMap(secret => secret.origins.map(origin => origin + ' ' + secret.inject.header))
    return new Set(serving).size === serving.length
  }, { message: 'one key per origin serves actions', path: ['secrets'] })
  // Per use: a read token and a write token may share (origin, header), each class is never ambiguous on its own.
  .refine(value => {
    const pairs = (value.secrets ?? []).flatMap(secret => secret.origins.map(origin => `${secret.use ?? 'http'} ${origin} ${secret.inject.header}`))
    return new Set(pairs).size === pairs.length
  }, { message: 'one secret per origin and header', path: ['secrets'] })
  .refine(value => !value.actions || new Set(value.actions.map(action => action.key)).size === value.actions.length, { message: 'actions keys must be unique', path: ['actions'] })
  .refine(value => (value.actions ?? []).every(action => (value.requests.http ?? []).includes(action.origin)), { message: 'action origin must be in requests.http', path: ['actions'] })
  .refine(value => value.requests.storage || !value.actions?.some(action => action.scope), { message: 'scoped actions require requests.storage', path: ['actions'] })
export type ComponentManifest = z.infer<typeof ComponentManifest>
export const ComponentBinding = z.object({
  workspaceId: z.string().uuid(),
  nodeId: z.string().uuid(),
  componentId: ComponentId,
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
  instance: z.string().uuid(),
  generation: z.number().int().positive()
}).strict()
export type ComponentBinding = z.infer<typeof ComponentBinding>
export const ComponentHandshake = z.object({
  version: z.literal(1),
  kind: z.literal('hello'),
  instance: z.string().uuid(),
  nonce: z.string().regex(/^[a-f0-9]{64}$/),
  // §6.4 §12: only the studio's preview instance; a card's hello never carries it, and the echo must match.
  preview: z.literal(true).optional()
}).strict()
// §6.4 §12: the preview's console (console.*, window error, unhandledrejection), sent by the SDK only in preview mode.
// The host accepts it only from a preview instance, truncates to COMPONENT_LOG_BYTES and drops above COMPONENT_LOG_RATE/s.
export const COMPONENT_LOG_BYTES = 2048
export const COMPONENT_LOG_RATE = 50
export const ComponentLogLevel = z.enum(['log', 'info', 'warn', 'error'])
export type ComponentLogLevel = z.infer<typeof ComponentLogLevel>
export const ComponentLog = z.object({ version: z.literal(1), kind: z.literal('log'), level: ComponentLogLevel, text: z.string().max(65536) }).strict()
export const ComponentReady = z.object({ version: z.literal(1), kind: z.literal('ready') }).strict()
export const ComponentChanged = z.object({
  node: z.object({ workspaceId: z.string().uuid(), nodeId: z.string().uuid() }).strict(),
  reason: z.enum(['files', 'manifest'])
}).strict()
export const ComponentEscape = z.object({ version: z.literal(1), kind: z.literal('host.escape') }).strict()

export const ComponentAgentState = z.enum(['idle', 'busy', 'unknown', 'stopped'])
export const ComponentAgent = z.object({
  id: z.string().uuid(),
  name: z.string().max(128),
  preset: z.enum(['shell', 'claude', 'codex', 'opencode', 'antigravity']),
  state: ComponentAgentState,
  agent: z.object({ id: z.string().uuid(), generation: z.number().int().positive() }).strict().nullable()
}).strict()
export type ComponentAgent = z.infer<typeof ComponentAgent>
export const ComponentContext = z.object({ state: z.literal('unknown') }).strict()
export const ComponentWorkspaceInfo = z.object({
  id: z.string().uuid(), name: z.string().max(128), cwd: z.string().optional()
}).strict()
// GT2 (§25.11): 'git' needs the git grant; its value is ComponentGitWatchState.
export const ComponentEventName = z.enum(['theme', 'agents', 'workspace', 'settings', 'usage', 'readers', 'actions', 'git'])
// v2 V1 (Trello, §6.4 §20): basic, no grant. How many terminal cards are linked to this card by an edge of the
// layout (who can read what it exposes): only the count, never ids, names or agents. A preview has no node: 0.
export const ComponentReaders = z.object({ count: z.number().int().min(0) }).strict()
export type ComponentReaders = z.infer<typeof ComponentReaders>
// v1.5 (Uso das IAs, U2): what usage.get/usage.refresh return and on('usage') receives. Only counters and metadata:
// never a path, account, e-mail or raw CLI output (strict objects, the main parses before sending).
export const ComponentUsageWindow = z.object({
  id: z.string().min(1).max(128),
  kind: z.enum(['session', 'weekly', 'extra']),
  label: z.string().max(64).optional(),
  usedPercent: z.number().finite().min(0).max(100000),
  resetsAt: z.string().datetime().nullable(),
  durationSeconds: z.number().int().positive().nullable()
}).strict()
export const ComponentUsageHistory = z.object({
  since: z.string().datetime().nullable(),
  session: z.object({
    windowId: z.string().min(1).max(128),
    points: z.array(z.object({ at: z.string().datetime(), usedPercent: z.number().finite().min(0).max(100000) }).strict().nullable()).max(240)
  }).strict().nullable(),
  days: z.object({
    windowId: z.string().min(1).max(128),
    items: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), rise: z.number().finite().min(0).max(100000).nullable(), partial: z.boolean() }).strict()).max(7)
  }).strict().nullable()
}).strict()
export const ComponentUsageProvider = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  name: z.string().min(1).max(64),
  state: z.enum(['ready', 'stale', 'unavailable', 'not_signed_in', 'error', 'reading']),
  version: z.string().max(64).optional(),
  plan: z.string().max(64).optional(),
  limitsApply: z.boolean(),
  windows: z.array(ComponentUsageWindow).max(16),
  sampledAt: z.string().datetime().nullable(),
  error: z.enum(['timeout', 'output_too_large', 'invalid_output', 'spawn_failed', 'exit_failed', 'not_signed_in']).optional(),
  // U5: what staticCore observed from its own readings (no source gives history). since: the oldest sample kept;
  // session: the short window's line since its last reset (null = a gap); days: the last 7 local days of the weekly
  // window, rise = sum of the increases that day (null = no sample that day, never zero), partial = covered in part.
  history: ComponentUsageHistory.optional()
}).strict()
export const ComponentUsageState = z.object({ providers: z.array(ComponentUsageProvider).max(16), scannedAt: z.string().datetime().nullable() }).strict()
export type ComponentUsageState = z.infer<typeof ComponentUsageState>
// v1.3: on/off also take 'message' (the connection's listening state); its events are the host's message envelopes.
export const ComponentTopic = z.enum([...ComponentEventName.options, 'message'])
export type ComponentTopic = z.infer<typeof ComponentTopic>
// The host's settings IPC (main frame only, core.handle), no proof: by component and workspace, so the user can fill
// them even while the card fails. The component must be an installed or factory package with a valid manifest.
export const ComponentSettingsTarget = z.object({ workspaceId: z.string().uuid(), componentId: ComponentId }).strict()
export const ComponentSettingsSet = ComponentSettingsTarget.extend({ values: ComponentSettingValues }).strict()
export const ComponentSettingsState = z.object({
  componentId: ComponentId,
  settings: z.array(ComponentSetting),
  // Saved values still valid for the installed manifest (filled keys only).
  values: ComponentSettingValues,
  // T1: required keys without a value (saved or default).
  missing: z.array(ComponentSettingKey)
}).strict()
export type ComponentSettingsState = z.infer<typeof ComponentSettingsState>
// The host's secrets IPC (main frame only), no proof, same target rule as settings. State never carries a value.
export const ComponentSecretsTarget = ComponentSettingsTarget
// value for a simple secret, parts for a secret in parts (T1); never both.
export const ComponentSecretSet = z.union([
  ComponentSecretsTarget.extend({ key: ComponentSettingKey, value: ComponentSecretValue }).strict(),
  ComponentSecretsTarget.extend({ key: ComponentSettingKey, parts: ComponentSecretParts }).strict()
])
// T1, the host's view for the card: the required settings and secrets of the installed manifest still without a value.
// T1: main tells the window a (workspace, component)'s settings or secrets changed; the card reads component:missing.
export type ComponentConfigChanged = { workspaceId: string, componentId: string }
export const componentConfigApplies = (change: ComponentConfigChanged, workspaceId: string, componentId: string | null) =>
  change.workspaceId === workspaceId && change.componentId === componentId
export type ComponentMissing = { settings: { key: string, label: string }[], secrets: { key: string, label: string }[] }
// W3: the user's choice when both the new key and a replaced one hold a value: the replaced one's value becomes the new key's.
export const ComponentSecretAdopt = ComponentSecretsTarget.extend({ key: ComponentSettingKey, from: ComponentSettingKey }).strict()
export const ComponentSecretRemove =ComponentSecretsTarget.extend({ key: ComponentSettingKey }).strict()
export const ComponentSecretsState = z.object({
  componentId: ComponentId,
  secrets: z.array(z.object({
    key: ComponentSettingKey, label: z.string(), set: z.boolean(), required: z.boolean(),
    // W3 (decision 9): replaced keys that still hold a saved value (both set): componentSecretAdopt picks the old one.
    legacy: z.array(ComponentSettingKey).optional(),
    // A secret in parts: the fields the dialog asks for (labels only, never a part's value). help: the declared link
    // template; the dialog fills it with componentSecretHelpUrl from what the user typed.
    fields: z.array(z.object({ key: ComponentSecretFieldKey, label: z.string(), required: z.boolean(), help: z.object({ label: z.string(), url: z.string() }).strict().optional() }).strict()).optional()
  }).strict())
}).strict()
export type ComponentSecretsState = z.infer<typeof ComponentSecretsState>
// What secrets.status() gives the component: declared keys, whether the user filled one, whether this hash may use it.
// T1: required too; missing = required && !set.
export const ComponentSecretStatus = z.array(z.object({ key: ComponentSettingKey, set: z.boolean(), allowed: z.boolean(), required: z.boolean() }).strict())
export type ComponentSecretStatus = z.infer<typeof ComponentSecretStatus>
export const ComponentReadCapability = z.enum(['agents', 'context', 'git', 'storage', 'usage', 'dispatch', 'notes'])
// v2 V6 (§24): a note linked to this card (opaque id per instance, its card label); an append is at most this.
export const COMPONENT_NOTE_APPEND_BYTES = 8192
export type ComponentNoteTarget = { id: string, label: string }
// v2 V5 (§23): a target of dispatch: an agent card linked to this card. id is opaque (per instance), never a session.
export const COMPONENT_DISPATCH_BYTES = 1024
export type ComponentDispatchTarget = { id: string, label: string, state: 'idle' | 'busy' | 'unknown' }
export type ComponentReadCapability = z.infer<typeof ComponentReadCapability>
const empty = z.object({}).strict()
const agentParams = z.object({ id: z.string().uuid() }).strict()
export const ComponentDecisionKey = z.object({
  componentId: ComponentId,
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
  workspaceId: z.string().uuid(),
  capability: z.string().max(2100).refine(value => (ComponentReadCapability.options as readonly string[]).includes(value) || value.startsWith('http:') && ComponentOrigin.safeParse(value.slice(5)).success
    || value.startsWith('open:') && ComponentOpenOrigin.safeParse(value.slice(5)).success
    || value.startsWith('secret:') && ComponentSettingKey.safeParse(value.slice(7)).success
    || value.startsWith('action:') && ComponentSettingKey.safeParse(value.slice(7)).success)
}).strict()
export type ComponentDecisionKey = z.infer<typeof ComponentDecisionKey>
export const ComponentHttpInput = z.object({
  url: z.string().max(8192),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  headers: z.record(z.string().max(128), z.string().max(4096)).default({}),
  body: z.string().max(262144).optional()
}).strict()
export const ComponentJiraInput = z.object({
  jql: z.string().max(2000).regex(/^[^\x00-\x1f\x7f]*$/),
  fields: z.array(z.enum(['key', 'summary', 'status', 'assignee', 'priority', 'updated', 'issuetype'])).max(7),
  startAt: z.number().int().min(0).max(1000000).default(0),
  maxResults: z.number().int().min(1).max(50).default(20)
}).strict()
export const ComponentCredentialCreate = z.object({
  label: z.string().min(1).max(128),
  origin: ComponentOrigin.refine(value => {
    try {
      const url = new URL(value)
      return url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    } catch {
      return false
    }
  }),
  kind: z.enum(['jira-cloud', 'jira-dc']),
  email: z.string().email().max(320).optional(),
  token: z.string().min(1).max(8192).regex(/^[^\x00-\x1f\x7f]+$/)
}).strict().refine(value => value.kind !== 'jira-cloud' || Boolean(value.email))
export const ComponentCredentialRef = z.string().uuid()
export const ComponentCredentialMetadata = z.object({
  ref: ComponentCredentialRef,
  label: z.string().min(1).max(128),
  origin: ComponentOrigin,
  kind: z.enum(['jira-cloud', 'jira-dc'])
}).strict()
export const ComponentCredentialDelete = z.object({ ref: ComponentCredentialRef }).strict()
// The main resolves the live binding from workspace/node and checks the frozen proof before unselect.
export const ComponentCredentialUnselect = z.object({
  workspaceId: z.string().uuid(),
  nodeId: z.string().uuid(),
  proof: ComponentBinding.pick({ componentId: true, manifestHash: true, instance: true, generation: true }).strict()
}).strict()
export const ComponentCredentialList = z.array(ComponentCredentialMetadata)
export const ComponentGitInput = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(100).default(20)
}).strict()
export type ComponentGitInput = z.input<typeof ComponentGitInput>
// GT1 (§6.4 §25): read-only status and diff. A file is named only by the opaque id the host returned (status or a
// commit's file list); a commit only by its full object id. No path, ref, option or patch ever comes from the caller.
export const ComponentGitFileId = z.string().regex(/^[a-f0-9]{32}$/)
export const ComponentGitOid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
export const ComponentGitDiffInput = z.union([
  z.object({ id: ComponentGitFileId, side: z.enum(['worktree', 'index']) }).strict(),
  z.object({ commit: ComponentGitOid, id: ComponentGitFileId.optional() }).strict()
])
export type ComponentGitDiffInput = z.input<typeof ComponentGitDiffInput>
const request =z.object({ version: z.literal(1), kind: z.literal('request'), requestId: z.string().uuid() })
export const ComponentRequest = z.discriminatedUnion('method', [
  request.extend({ method: z.literal('workspace.info'), params: empty }).strict(),
  request.extend({ method: z.literal('settings.get'), params: empty }).strict(),
  request.extend({ method: z.literal('settings.status'), params: empty }).strict(),
  request.extend({ method: z.literal('theme.get'), params: empty }).strict(),
  request.extend({ method: z.literal('readers.get'), params: empty }).strict(),
  // v2 V3 (§22): the user's own proposal from inside the component (a user gesture; the host's band approves) and the
  // receipts of this component's card (no params).
  request.extend({ method: z.literal('actions.propose'), params: z.object({ requestId: z.string().uuid(), key: z.string().max(64), params: ComponentActInput.shape.params }).strict() }).strict(),
  request.extend({ method: z.literal('actions.receipts'), params: empty }).strict(),
  // v2 V5 (§23): staticcore.agents.targets() / agents.dispatch(target, text) under the dispatch grant.
  request.extend({ method: z.literal('dispatch.targets'), params: empty }).strict(),
  // v2 V6 (§24): staticcore.notes.targets() / notes.append(target, text) under the notes grant.
  request.extend({ method: z.literal('notes.targets'), params: empty }).strict(),
  request.extend({ method: z.literal('notes.append'), params: z.object({ requestId: z.string().uuid(), target: z.string().regex(/^[a-f0-9]{24}$/), text: z.string().max(32768) }).strict() }).strict(),
  request.extend({ method: z.literal('dispatch.send'), params: z.object({ requestId: z.string().uuid(), target: z.string().regex(/^[a-f0-9]{24}$/), text: z.string().max(4096) }).strict() }).strict(),
  request.extend({ method: z.literal('secrets.status'), params: empty }).strict(),
  request.extend({ method: z.literal('open'), params: ComponentOpenInput }).strict(),
  request.extend({ method: z.literal('agents.list'), params: empty }).strict(),
  request.extend({ method: z.literal('agents.status'), params: agentParams }).strict(),
  request.extend({ method: z.literal('agents.context'), params: agentParams }).strict(),
  request.extend({ method: z.literal('git.log'), params: ComponentGitInput }).strict(),
  request.extend({ method: z.literal('git.status'), params: empty }).strict(),
  request.extend({ method: z.literal('git.diff'), params: ComponentGitDiffInput }).strict(),
  // GT2 (§25.12): the terminals linked to this card by an edge, and the card's explicit choice (null = workspace).
  request.extend({ method: z.literal('git.targets'), params: empty }).strict(),
  request.extend({ method: z.literal('git.bind'), params: z.object({ target: z.string().regex(/^[a-f0-9]{24}$/).nullable() }).strict() }).strict(),
  request.extend({ method: z.literal('usage.get'), params: empty }).strict(),
  request.extend({ method: z.literal('usage.refresh'), params: empty }).strict(),
  request.extend({ method: z.literal('storage.get'), params: z.object({ key: ComponentStorageKey }).strict() }).strict(),
  request.extend({ method: z.literal('storage.set'), params: z.object({ key: ComponentStorageKey, value: z.json() }).strict() }).strict(),
  request.extend({ method: z.literal('storage.remove'), params: z.object({ key: ComponentStorageKey }).strict() }).strict(),
  request.extend({ method: z.literal('http.request'), params: ComponentHttpInput }).strict(),
  request.extend({ method: z.literal('jira.search'), params: ComponentJiraInput }).strict(),
  request.extend({ method: z.literal('on'), params: z.object({ event: ComponentTopic }).strict() }).strict(),
  request.extend({ method: z.literal('off'), params: z.object({ event: ComponentTopic }).strict() }).strict(),
  // v1.2: key and value are checked by the host's exposed state (closed errors, never a protocol detach), so the
  // schema only bounds their shape here.
  request.extend({ method: z.literal('expose'), params: z.object({ key: z.string().max(256), value: z.unknown() }).strict() }).strict(),
  request.extend({ method: z.literal('unexpose'), params: z.object({ key: z.string().max(256) }).strict() }).strict(),
  request.extend({ method: z.literal('expose.list'), params: empty }).strict()
])
export type ComponentRequest = z.infer<typeof ComponentRequest>
export const ComponentReadError = z.enum([
  'component_permission_denied', 'component_document_changed', 'component_protocol_invalid',
  'component_limit_exceeded', 'component_busy', 'component_timeout', 'component_git_unavailable',
  'component_git_not_repo', 'component_git_refused', 'component_git_binding_refused', 'component_not_found', 'component_transport_failed',
  'component_storage_quota', 'component_storage_key', 'component_http_denied',
  'component_http_failed', 'component_credential_unavailable', 'component_jira_unavailable', 'component_cancelled',
  'component_invalid_key', 'component_invalid_value',
  // v1.3 messages (component.send, studio:preview-message): never sent to an iframe as a response.
  'component_not_accepting', 'component_not_listening'
])
export type ComponentReadError = z.infer<typeof ComponentReadError>
export const ComponentGitResult = z.object({
  commits: z.array(z.object({
    hash: z.string().regex(/^[a-f0-9]{40,64}$/),
    short: z.string().regex(/^[a-f0-9]{4,64}$/),
    author: z.string().max(256),
    at: z.string().max(64),
    subject: z.string().max(2048)
  }).strict()).max(100),
  next: z.string().uuid().nullable(),
  // GT2: oid = the commit the listing started from (HEAD when the first page was read); null on an unborn branch.
  head: z.object({ ref: z.string().max(512).nullable(), detached: z.boolean(), oid: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).nullable() }).strict()
}).strict()
// GT2 (§25.11): what the 'git' event and its snapshot carry. watching false = no live watch (not visible, not a
// repository, or the watch failed): the card falls back to its manual refresh. revision is status's, null if unknown.
export const ComponentGitWatchState = z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/).nullable(), watching: z.boolean() }).strict()
export type ComponentGitWatchState = z.infer<typeof ComponentGitWatchState>
// The event's value: the watch state plus the card's current binding (the target id from git.targets, null = the
// workspace's root). A changed target means every id, cursor and pending query of the card is void: call status again.
export const ComponentGitEvent = ComponentGitWatchState.extend({ target: z.string().regex(/^[a-f0-9]{24}$/).nullable() }).strict()
export type ComponentGitEvent = z.infer<typeof ComponentGitEvent>
export const ComponentGitTarget = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/), label: z.string().max(80), bound: z.boolean() }).strict()
export const ComponentGitTargets = z.object({ targets: z.array(ComponentGitTarget).max(64), bound: z.string().regex(/^[a-f0-9]{24}$/).nullable() }).strict()
export type ComponentGitTargets = z.infer<typeof ComponentGitTargets>
// Paths and names are display text: control and format characters are replaced by U+FFFD (the id is the handle).
const gitText = (max: number) => z.string().max(max)
export const GIT_STATUS_ENTRIES = 1000
export const GIT_DIFF_LINES = 6000
export const GIT_DIFF_FILES = 1000
export const ComponentGitEntryStatus = z.enum(['added', 'modified', 'deleted', 'renamed', 'copied', 'typechange', 'unmerged', 'untracked'])
export const ComponentGitEntry = z.object({
  id: ComponentGitFileId,
  path: gitText(4096),
  origPath: gitText(4096).optional(),
  status: ComponentGitEntryStatus,
  kind: z.enum(['file', 'directory', 'submodule'])
}).strict()
export type ComponentGitEntry = z.infer<typeof ComponentGitEntry>
export const ComponentGitRepo = z.object({
  root: gitText(4096),
  // Opaque: hash of the common git dir (the repository) and of the effective git dir (this worktree).
  repoId: z.string().regex(/^[a-f0-9]{16}$/),
  worktreeId: z.string().regex(/^[a-f0-9]{16}$/),
  linked: z.boolean()
}).strict()
export const ComponentGitHead = z.object({
  ref: gitText(512).nullable(), oid: ComponentGitOid.nullable(), detached: z.boolean(), unborn: z.boolean()
}).strict()
const counts = z.number().int().nonnegative()
export const ComponentGitStatusResult = z.object({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  repo: ComponentGitRepo,
  head: ComponentGitHead,
  upstream: z.object({ ref: gitText(512), ahead: counts.nullable(), behind: counts.nullable() }).strict().nullable(),
  operation: z.enum(['merge', 'rebase', 'am', 'cherry-pick', 'revert', 'bisect']).nullable(),
  staged: z.array(ComponentGitEntry).max(GIT_STATUS_ENTRIES),
  modified: z.array(ComponentGitEntry).max(GIT_STATUS_ENTRIES),
  untracked: z.array(ComponentGitEntry).max(GIT_STATUS_ENTRIES),
  conflicted: z.array(ComponentGitEntry).max(GIT_STATUS_ENTRIES),
  counts: z.object({ staged: counts, modified: counts, untracked: counts, conflicted: counts }).strict(),
  truncated: z.boolean()
}).strict()
export type ComponentGitStatusResult = z.infer<typeof ComponentGitStatusResult>
export const ComponentGitLine = z.object({
  type: z.enum(['context', 'add', 'del']),
  old: z.number().int().positive().nullable(),
  new: z.number().int().positive().nullable(),
  text: z.string().max(4096),
  // The line was longer than 4096 characters and was cut.
  cut: z.literal(true).optional(),
  noNewline: z.literal(true).optional()
}).strict()
export const ComponentGitHunk = z.object({
  hunkId: z.string().regex(/^[a-f0-9]{32}$/),
  header: z.string().max(128),
  section: gitText(256),
  oldStart: counts, oldLines: counts, newStart: counts, newLines: counts,
  lines: z.array(ComponentGitLine).max(GIT_DIFF_LINES)
}).strict()
export const ComponentGitFileDiff = z.object({
  id: ComponentGitFileId,
  path: gitText(4096),
  source: z.union([z.object({ side: z.enum(['worktree', 'index']) }).strict(), z.object({ commit: ComponentGitOid }).strict()]),
  kind: z.enum(['text', 'binary', 'large', 'directory', 'submodule', 'conflict', 'missing']),
  hunks: z.array(ComponentGitHunk).max(GIT_DIFF_LINES),
  truncated: z.boolean()
}).strict()
export const ComponentGitCommitFiles = z.object({
  commit: ComponentGitOid,
  parent: ComponentGitOid.nullable(),
  files: z.array(ComponentGitEntry).max(GIT_DIFF_FILES),
  truncated: z.boolean()
}).strict()
export const ComponentGitDiffResult = z.union([ComponentGitFileDiff, ComponentGitCommitFiles])
export type ComponentGitDiffResult = z.infer<typeof ComponentGitDiffResult>
export const ComponentResponse = z.object({
  version: z.literal(1),
  kind: z.literal('response'),
  requestId: z.string().uuid(),
  result: z.union([
    z.object({ ok: z.literal(true), value: z.unknown(), mayHaveActed: z.boolean().optional() }).strict(),
    z.object({ ok: z.literal(false), code: ComponentReadError, mayHaveActed: z.boolean().optional() }).strict()
  ])
}).strict()
export const ComponentEvent = z.object({
  version: z.literal(1), kind: z.literal('event'), seq: z.number().int().positive(), event: ComponentTopic, value: z.unknown()
}).strict()

// The studio (§6.4 §11): the host's file IPC on the user's packages (main frame only, no proof). Flat names only:
// component.json plus exactly the extensions the host serves; the main checks every name and every quota itself.
export const STUDIO_FILES = 64
export const STUDIO_FILE_BYTES = 2 * 1024 * 1024
export const STUDIO_PACKAGE_BYTES = 16 * 1024 * 1024
// The raw import text, before JSON.parse.
export const STUDIO_IMPORT_BYTES = 24 * 1024 * 1024
export const StudioEncoding = z.enum(['utf8', 'base64'])
export type StudioEncoding = z.infer<typeof StudioEncoding>
export const StudioFileKind = z.enum(['text', 'binary'])
export const StudioFileName = z.string().min(1).max(128)
export const StudioFileInfo = z.object({ name: StudioFileName, bytes: z.number().int().nonnegative(), kind: StudioFileKind }).strict()
export type StudioFileInfo = z.infer<typeof StudioFileInfo>
export const StudioFileContent = z.object({ name: StudioFileName, kind: StudioFileKind, encoding: StudioEncoding, data: z.string() }).strict()
export type StudioFileContent = z.infer<typeof StudioFileContent>
export const StudioTarget = z.object({ componentId: ComponentId }).strict()
export const StudioFileTarget = StudioTarget.extend({ name: StudioFileName }).strict()
export const StudioFileWrite = StudioFileTarget.extend({ encoding: StudioEncoding, data: z.string() }).strict()
export const StudioFileCreate = StudioFileTarget.extend({ encoding: StudioEncoding.default('utf8'), data: z.string().default('') }).strict()
export const StudioFileRename = StudioTarget.extend({ from: StudioFileName, to: StudioFileName }).strict()
export const StudioCreate = z.object({ id: ComponentId, name: z.string().min(1).max(80) }).strict()
export const StudioImport = z.object({ text: z.string(), replace: z.boolean().default(false) }).strict()
// The exported file: manifest is the only authority (the main writes component.json from it); files never carry
// component.json, settings, secrets or decisions.
export const StudioExportFile = z.object({ encoding: StudioEncoding, data: z.string() }).strict()
export const StudioPackage = z.object({
  format: z.literal('stcore-component'),
  version: z.literal(1),
  manifest: ComponentManifest,
  files: z.record(z.string(), StudioExportFile)
}).strict()
export type StudioPackage = z.infer<typeof StudioPackage>
export const StudioImportPreview = z.object({
  manifest: ComponentManifest,
  files: z.array(z.object({ name: StudioFileName, bytes: z.number().int().nonnegative() }).strict()),
  replaces: z.boolean(),
  // C1: the origin the package declared, which the import drops (only the app's duplicate sets provenance).
  droppedOrigin: ComponentId.optional()
}).strict()
export type StudioImportPreview = z.infer<typeof StudioImportPreview>

// The studio's preview (§6.4 §12): one ephemeral instance per window, for a valid user or factory package, in an open
// project. Its grants are the preview session's (memory only, never SQLite); grant takes a capability the live
// instance's manifest asks for (asked: the closed ones, http:<origin>, secret:<key>).
export const StudioPreviewReserve = z.object({ workspaceId: z.string().uuid(), componentId: ComponentId }).strict()
export const StudioPreviewHello = z.object({ instance: z.string().uuid() }).strict()
export const StudioPreviewGrant = z.object({ capability: z.string().min(1).max(2100), allowed: z.boolean() }).strict()
// v1.3 (plan decision 7): the studio's test message to its own live preview only (studio:preview-message). text: the
// payload is that string; json: data is JSON text. Both bounded by the raw cap before anything else.
export const StudioPreviewMessage = z.object({ instance: z.string().uuid(), kind: z.enum(['text', 'json']), data: z.string().max(COMPONENT_MESSAGE_RAW_BYTES) }).strict()
// B1 (acabamentos, decisions 6 and 7): the studio's unsaved text buffers over its own live preview (instance: the one
// it holds now). Each call replaces the whole draft (files: every dirty text buffer, by flat name; {} or draft-clear:
// none) and reloads the preview with a new instance. The main checks every name, byte and quota itself.
export const StudioPreviewDraft = z.object({ instance: z.string().uuid(), files: z.record(z.string(), z.string()) }).strict()
export const StudioPreviewDraftClear = z.object({ instance: z.string().uuid() }).strict()
// ok: the new instance to load (src) and whether a draft is applied. A draft component.json that does not parse or
// validate comes back as zod's issues and blocks the preview: the current instance, port and bridge are ended, the
// protocol and the session grants stop serving it, and no automatic reserve brings the last valid snapshot back
// (only an explicit resume, a clear or a valid draft does).
export type StudioPreviewDraftIssue = { path: (string | number)[], message: string }
export type StudioPreviewDraftResult =
  | { ok: true, instance: string, src: string, draft: boolean }
  | { ok: false, code: 'component_manifest_invalid', issues: StudioPreviewDraftIssue[] }
// What the studio receives: at is the host's epoch milliseconds when it accepted the line.
export const StudioPreviewLogEvent = z.object({ instance: z.string().uuid(), level: ComponentLogLevel, text: z.string(), at: z.number().int() }).strict()
export type StudioPreviewLogEvent = z.infer<typeof StudioPreviewLogEvent>
