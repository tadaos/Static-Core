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
// v1.1 (compatible: schemaVersion stays 1, settings is optional): values the user fills per (component, workspace) in
// the host, never by the component; the iframe only reads them (settings.get, on('settings')).
export const ComponentSettingKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/)
const settingBase = { key: ComponentSettingKey, label: z.string().min(1).max(80) }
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
    http: z.array(ComponentOrigin).max(16).optional()
  }).strict(),
  settings: z.array(ComponentSetting).max(16).optional()
}).strict().refine(value => !value.requests.context || value.requests.agents === true)
  .refine(value => !value.settings || new Set(value.settings.map(setting => setting.key)).size === value.settings.length, { message: 'settings keys must be unique', path: ['settings'] })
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
  nonce: z.string().regex(/^[a-f0-9]{64}$/)
}).strict()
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
export const ComponentEventName = z.enum(['theme', 'agents', 'workspace', 'settings'])
// The host's settings IPC (main frame only, core.handle), no proof: by component and workspace, so the user can fill
// them even while the card fails. The component must be an installed or factory package with a valid manifest.
export const ComponentSettingsTarget = z.object({ workspaceId: z.string().uuid(), componentId: ComponentId }).strict()
export const ComponentSettingsSet = ComponentSettingsTarget.extend({ values: ComponentSettingValues }).strict()
export const ComponentSettingsState = z.object({
  componentId: ComponentId,
  settings: z.array(ComponentSetting),
  // Saved values still valid for the installed manifest (filled keys only).
  values: ComponentSettingValues
}).strict()
export type ComponentSettingsState = z.infer<typeof ComponentSettingsState>
export const ComponentReadCapability = z.enum(['agents', 'context', 'git', 'storage'])
export type ComponentReadCapability = z.infer<typeof ComponentReadCapability>
const empty = z.object({}).strict()
const agentParams = z.object({ id: z.string().uuid() }).strict()
export const ComponentStorageKey = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_.-]+$/)
export const ComponentDecisionKey = z.object({
  componentId: ComponentId,
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
  workspaceId: z.string().uuid(),
  capability: z.string().max(2100).refine(value => ['agents', 'context', 'git', 'storage'].includes(value) || value.startsWith('http:') && ComponentOrigin.safeParse(value.slice(5)).success)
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
const request = z.object({ version: z.literal(1), kind: z.literal('request'), requestId: z.string().uuid() })
export const ComponentRequest = z.discriminatedUnion('method', [
  request.extend({ method: z.literal('workspace.info'), params: empty }).strict(),
  request.extend({ method: z.literal('settings.get'), params: empty }).strict(),
  request.extend({ method: z.literal('theme.get'), params: empty }).strict(),
  request.extend({ method: z.literal('agents.list'), params: empty }).strict(),
  request.extend({ method: z.literal('agents.status'), params: agentParams }).strict(),
  request.extend({ method: z.literal('agents.context'), params: agentParams }).strict(),
  request.extend({ method: z.literal('git.log'), params: ComponentGitInput }).strict(),
  request.extend({ method: z.literal('storage.get'), params: z.object({ key: ComponentStorageKey }).strict() }).strict(),
  request.extend({ method: z.literal('storage.set'), params: z.object({ key: ComponentStorageKey, value: z.json() }).strict() }).strict(),
  request.extend({ method: z.literal('storage.remove'), params: z.object({ key: ComponentStorageKey }).strict() }).strict(),
  request.extend({ method: z.literal('http.request'), params: ComponentHttpInput }).strict(),
  request.extend({ method: z.literal('jira.search'), params: ComponentJiraInput }).strict(),
  request.extend({ method: z.literal('on'), params: z.object({ event: ComponentEventName }).strict() }).strict(),
  request.extend({ method: z.literal('off'), params: z.object({ event: ComponentEventName }).strict() }).strict()
])
export type ComponentRequest = z.infer<typeof ComponentRequest>
export const ComponentReadError = z.enum([
  'component_permission_denied', 'component_document_changed', 'component_protocol_invalid',
  'component_limit_exceeded', 'component_busy', 'component_timeout', 'component_git_unavailable',
  'component_git_not_repo', 'component_not_found', 'component_transport_failed',
  'component_storage_quota', 'component_storage_key', 'component_http_denied',
  'component_http_failed', 'component_credential_unavailable', 'component_jira_unavailable'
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
  head: z.object({ ref: z.string().max(512).nullable(), detached: z.boolean() }).strict()
}).strict()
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
  version: z.literal(1), kind: z.literal('event'), seq: z.number().int().positive(), event: ComponentEventName, value: z.unknown()
}).strict()
