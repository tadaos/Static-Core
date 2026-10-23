import type { Capability, EdgeStatus } from '../../packages/protocol'

export const CAPABILITY_LABELS: Record<Capability, string> = { ask: 'Enviar pedidos (ask)', 'read-note': 'Ler a nota', 'edit-note': 'Editar a nota', portal: 'Dirigir o Portal' }
const short = (id: string) => id.slice(0, 8)
// capabilities.ts's problem for a live destination that is a shell without an agent.
const IDLE_TARGET = 'Shell comum não recebe pedidos'

// The edge label (L4.4 F3): what is in effect for the concrete ends bound now (binding), or why nothing is. A grant
// binds an agent's invocation, not its card: another agent in the card starts without it until main grants the
// remembered selection again. A Terminal with no agent holds the remembered ask until one runs.
export function edgeLabel(status: EdgeStatus | undefined, remembered: Capability[]): { text: string; title?: string; granted: boolean } {
  const granted = status?.granted ?? []
  if (granted.length && status?.binding) return { text: granted.map(capability => CAPABILITY_LABELS[capability]).join(' · '), title: `Concedida a ${short(status.binding.originId)} → ${short(status.binding.targetId)} (identidades atuais)`, granted: true }
  if (!remembered.length) return { text: 'Sem permissões', ...(status?.problem ? { title: status.problem } : {}), granted: false }
  // A live Terminal with no agent (main's edge status for it), holding a remembered ask.
  if (status?.problem === IDLE_TARGET && remembered.includes('ask')) return { text: 'Aguardando agente no destino', title: 'Concedida quando um agente rodar no terminal de destino', granted: false }
  // A Portal is never granted again by itself (B3.3b): each agent and each Portal page asks for the user's confirmation.
  if (remembered.includes('portal')) return { text: 'Requer confirmação', title: status?.problem ?? 'Dirigir o Portal pede a sua confirmação para cada agente e cada Portal aberto: clique para confirmar', granted: false }
  return { text: 'Requer nova autorização', ...(status?.problem ? { title: status.problem } : {}), granted: false }
}
