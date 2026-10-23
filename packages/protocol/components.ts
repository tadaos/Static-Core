import { z } from 'zod'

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
