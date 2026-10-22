import { z } from 'zod'

// Shared with renderer: no node:path dependency.
const absolute = (s: string) => !s.includes('\0') && (/^[A-Za-z]:[\\/]/.test(s) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(s) || s.startsWith('/'))
const path = z.string().min(1).max(32767).refine(absolute)
const bounded = <T>(value: T) => new TextEncoder().encode(JSON.stringify(value)).length <= 262144
export const AgentProviderSchema = z.enum(['claude', 'codex'])
export const InvocationArgSchema = z.string().max(65536).refine(s => !s.includes('\0'))
export const InvocationReserveSchema = z.object({ provider: AgentProviderSchema, argv: z.array(InvocationArgSchema).max(256), cwd: path }).strict().refine(bounded)
export const InvocationStartedSchema = z.object({ invocationId: z.string().uuid(), pid: z.number().int().positive().max(0xffffffff) }).strict()
export const InvocationEndedSchema = z.object({ invocationId: z.string().uuid(), exitCode: z.number().int().nullable(), signal: z.string().max(64).nullable() }).strict()
export const InvocationLaunchSchema = z.object({
  file: path, args: z.array(InvocationArgSchema).max(512), env: z.object({ DISABLE_AUTOUPDATER: z.literal('1').optional() }).strict(),
  preparedFiles: z.array(path).max(16), version: z.string().max(200).nullable(), sha256: z.string().regex(/^[0-9a-f]{64}$/i).nullable(),
}).strict().refine(bounded)
export const InvocationReserveResultSchema = z.object({ invocationId: z.string().uuid(), generation: z.number().int().positive(), token: z.string().regex(/^[0-9a-f]{64}$/), launch: InvocationLaunchSchema }).strict().refine(bounded)
export type InvocationInput = z.infer<typeof InvocationReserveSchema>
export type InvocationLaunch = z.infer<typeof InvocationLaunchSchema>
export type InvocationReserveResult = z.infer<typeof InvocationReserveResultSchema>
