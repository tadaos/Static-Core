import React from 'react'
import type { DesktopApi } from '../../packages/protocol'

export const AGENTS = ['claude', 'codex'] as const
export type Agent = typeof AGENTS[number]

// Pre-types the agent's command in the card's shell, never with Enter (L4.4): the user adds flags and runs it. When
// the shell is busy or the user started typing, main gives up and the card says what to type instead.
export async function prefillAgent(api: Pick<DesktopApi, 'prefill'>, sessionId: string, agent: Agent): Promise<string | null> {
  return await api.prefill(sessionId, `${agent} `) ? null : `O terminal não estava livre: digite ${agent} quando o prompt voltar.`
}

// The chips of an idle shell card. Until the active invocation reaches the renderer (F3), idle means a live pwsh card.
export function AgentChips({ onPick }: { onPick(agent: Agent): void }) {
  return <span className="agent-chips" role="group" aria-label="Pré-digitar um agente">{AGENTS.map(agent =>
    <button key={agent} className="agent-chip nodrag" title={`Digita "${agent} " no terminal, sem Enter`} onClick={() => onPick(agent)}>{agent}</button>)}</span>
}
