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
  }).strict()
}).strict().refine(value => !value.requests.context || value.requests.agents === true)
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
export const ComponentEventName = z.enum(['theme', 'agents', 'workspace'])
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
