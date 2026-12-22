import { z } from 'zod'

// Contrato 6.10, Conversas: a conversation is one agent of the engine. It belongs to a workspace and may be on an agent
// card (nodeId) or on none; each card shows one of its own (current). Main owns the records (src/main/conversations.ts).
export const ADAPTERS = ['claude', 'codex'] as const
export type Adapter = (typeof ADAPTERS)[number]
// The options of an agent's CLI that the card sets (the others, if the engine has any, are left as they are). Each is
// absent unless the person chose it: the CLI's own default then holds, and none of the defaults stops asking.
export const OPTIONS: Record<Adapter, readonly string[]> = { claude: ['effort', 'permissionMode'], codex: ['effort', 'sandbox', 'approvalPolicy'] }
export type AgentData = { engineAgent: string; adapter: Adapter; model?: string; role?: string; cwd?: string; options?: Record<string, string> }
// How an agent runs, from flat fields: a conversation's settings, or an agent card's node data, which only seeds the
// card's first conversation (and is where layouts from before 6.10 kept it).
export function agentData(data: Record<string, unknown>): AgentData | undefined {
  const { engineAgent, adapter, model, role, cwd } = data
  if (typeof engineAgent !== 'string' || !/^[\w-]+$/.test(engineAgent)) return undefined
  const cli: Adapter = adapter === 'codex' ? 'codex' : 'claude'
  const options = Object.fromEntries(OPTIONS[cli].flatMap(key => { const value = data[key]; return typeof value === 'string' && value.trim() ? [[key, value.trim()]] : [] }))
  return { engineAgent, adapter: cli, ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {}), ...(typeof role === 'string' && role.trim() ? { role: role.trim() } : {}), ...(typeof cwd === 'string' && cwd ? { cwd } : {}), ...(Object.keys(options).length ? { options } : {}) }
}
// A name the engine accepts ([\w-]+) and the other agents can read: the card's title without accents or spaces, and a
// piece of an id, which makes it unique across projects. Never with "--", which marks what an agent started (invoked.ts).
export function agentName(title: string, id: string, piece = 6): string {
  const slug = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '')
  return `${slug || 'agente'}-${id.replace(/-/g, '').slice(0, piece)}`
}

// title: null until the first message of the person gives one or they name it. usedAt: null while no message reached it.
export type Conversation = AgentData & { id: string; workspaceId: string; nodeId: string | null; current: boolean; title: string | null; createdAt: number; usedAt: number | null }
// All conversations of one workspace, sent whenever one of them changes.
export type ConversationsChanged = { workspaceId: string; conversations: Conversation[] }

const Field = (max: number) => z.string().max(max).optional()
// What the person may change of a conversation; an empty text goes back to the CLI's default. The folder is fixed.
export const ConversationPatch = z.object({ adapter: z.enum(ADAPTERS).optional(), model: Field(200), role: Field(20000), effort: Field(64), permissionMode: Field(64), sandbox: Field(64), approvalPolicy: Field(64) }).strict()
export type ConversationPatch = z.infer<typeof ConversationPatch>
export const ConversationTitle = z.string().max(1000).transform(title => [...title.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 200).join(''))
export const MAX_CARD_CONVERSATIONS = 50, MAX_WORKSPACE_CONVERSATIONS = 500
