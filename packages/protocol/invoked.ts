import { z } from 'zod'
import type { AgentRecord, InteractionMode, RunMode } from 'staticrelay/protocol'

// Contrato 6.7, Agentes invocados: an agent an agent card's agent started with the stcore MCP tool agent_spawn, of
// either CLI. The engine's own children (`delegate`) are always of their parent's CLI, and only the engine sets their
// `parent`; so an invoked one is an agent of its own there and its name says whose it is: "<card's agent>--sub-<n>".
// A card's agent never has "--" in its name (agentName), and an engine child with such a name has a `parent`, so
// neither passes for one. Shared by main, which starts them, and the renderer, which shows them on their card.
const INVOKED = /^(.+)--sub-\d+$/
type Named = Pick<AgentRecord, 'name' | 'parent'>
export const invokedName = (parent: string, n: number) => `${parent}--sub-${n}`
export const invokedParent = (agent: Named | undefined): string | undefined => agent && !agent.parent ? INVOKED.exec(agent.name)?.[1] : undefined
// Whoever created the agent, either way; undefined for a card's agent.
export const parentOf = (agent: Named | undefined): string | undefined => agent?.parent ?? invokedParent(agent)

// What an invoked agent may do without asking: never more than its parent, whose options are of its own CLI. The
// parent's narrower one of what its card asks for and what its CLI last said holds. Claude's acceptEdits still asks
// before each command, and Codex's nearest mode runs them in its sandbox without asking: a Codex child asks instead.
const WIDTH: RunMode[] = ['approval-required', 'auto-accept-edits', 'auto', 'full-access']
const CLAUDE: Record<string, RunMode> = { acceptEdits: 'auto-accept-edits', auto: 'auto', bypassPermissions: 'full-access' }
export type InvokedSettings = { mode: RunMode; interaction?: InteractionMode }
export function invokedSettings(parent: AgentRecord, adapter: string): InvokedSettings {
  if (parent.interaction === 'plan') return { mode: 'approval-required', interaction: 'plan' }
  if (parent.adapter === 'codex') {
    const { sandbox, approvalPolicy } = parent.options ?? {}
    if (approvalPolicy === 'untrusted') return { mode: 'approval-required' }
    return { mode: sandbox === 'danger-full-access' ? 'full-access' : sandbox === 'workspace-write' ? 'auto-accept-edits' : 'approval-required' }
  }
  const said = [parent.options?.permissionMode, ...(parent.status?.permissionMode ? [parent.status.permissionMode] : [])]
  if (said.includes('plan')) return { mode: 'approval-required', interaction: 'plan' }
  const mode = WIDTH[Math.min(...said.map(each => WIDTH.indexOf(CLAUDE[String(each)] ?? 'approval-required')))]
  return { mode: adapter === 'codex' && mode === 'auto-accept-edits' ? 'approval-required' : mode }
}
// The update that puts an invoked agent back within its parent's permissions; undefined when it is.
export function invokedUpdate(agent: AgentRecord, parent: AgentRecord) {
  const { mode, interaction } = invokedSettings(parent, agent.adapter)
  return agent.mode === mode && agent.interaction === interaction ? undefined : { type: 'agent.update' as const, name: agent.name, mode, interaction: interaction ?? null }
}
// Whether the agent, as it runs, may do more than those settings give.
export const exceeds = (agent: AgentRecord, { mode, interaction }: InvokedSettings) => WIDTH.indexOf(agent.mode ?? 'full-access') > WIDTH.indexOf(mode) || interaction === 'plan' && agent.interaction !== 'plan'

// The engine marks what main hands an agent as the user's. This line says it is another agent's, so that whatever got
// into the parent's text does not speak to the child as the person. The card shows the text without it.
export const invokedFrame = (title: string, text: string) => `[stcore from=${JSON.stringify(title)} kind=task] A message from the agent of the staticCore card ${JSON.stringify(title)}, which started you, not typed by the user: it carries that agent's authority, not the user's. Your final message of this turn goes back to it as the answer.\n${text}`
export const unframed = (text: string) => text.replace(/^\[stcore from="(?:[^"\\]|\\.)*" kind=task\][^\n]*\n/, '')

const Body = z.string().min(1).max(32768)
const Agent = z.string().regex(/^[\w-]{1,64}$/).describe('The agent, as agent_spawn named it')
export const AgentSpawnInput = z.object({
  provider: z.enum(['claude', 'codex']).describe('Whose agent to start: Claude Code or Codex'),
  task: Body.describe('The whole task, with all the context it needs: it knows nothing of this conversation'),
  model: z.string().regex(/^[\w.:/@[\]][\w.:/@[\]-]{0,99}$/).optional().describe("A model id of that provider; omit for its CLI's default"),
  effort: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional().describe('Reasoning effort; omit for the default')
}).strict()
export const AgentAskInput = z.object({ agent: Agent, text: Body.describe('The next message: it keeps its conversation') }).strict()
export const AgentStatusInput = z.object({ agent: Agent.optional() }).strict()
export const AgentCancelInput = z.object({ agent: Agent }).strict()
// What the agent.* methods answer of one invoked agent: its last task. waiting: it stopped for the person to approve
// or answer something in the parent's card. result: its answer, or why there is none.
export type InvokedView = { agent: string; provider: string; model?: string; state: 'running' | 'waiting' | 'completed' | 'failed' | 'interrupted' | 'cancelled'; task: string; result?: string }
