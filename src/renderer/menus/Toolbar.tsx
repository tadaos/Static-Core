import { useAgentCount } from '../agent-count'
import { Inbox } from '../inbox/Inbox'

// The topbar (spec §3, 38 px): the mark, the workspace's breadcrumb (name / folder, its modal: A4 name, folder,
// Fechar), the active agents, the visible canvas's mode switch (portaled into the slot by its Flow; the component
// dock floats over the canvas), and the search that opens the command palette.
export const TOPBAR_SLOT = 'topbar-slot'
export function Toolbar({ collapsed, onSidebar, workspace, name, cwd, onOptions, onReveal, onResources, onConversations }: { collapsed: boolean; onSidebar(): void; workspace?: string; name?: string; cwd?: string; onOptions?(): void; onReveal(workspace: string, node: string | null, conversation?: string): void; onResources(): void; onConversations?(): void }) {
  const agents = useAgentCount(workspace)
  return <div className="toolbar topbar">
    <button className="topbar-sidebar" aria-label={collapsed ? 'Mostrar projetos' : 'Recolher projetos'} title={collapsed ? 'Mostrar projetos' : 'Recolher projetos'} aria-pressed={!collapsed} onClick={onSidebar}>☰</button>
    <span className="topbar-mark" aria-hidden="true">sc<i>_</i></span>
    <nav className="topbar-crumb" aria-label="Projeto atual">{name ? <><b>{name}</b><span title={cwd}>{cwd}</span></> : <span>Abra uma pasta para começar</span>}</nav>
    {workspace && <small className="topbar-agents" role="status" title="Agentes ativos neste projeto"><i className={`state-dot tone-${agents ? 'ok' : 'muted'}`} aria-hidden/>{agents} {agents === 1 ? 'agente' : 'agentes'}</small>}
    <Inbox onReveal={onReveal}/>
    <div id={TOPBAR_SLOT} className="topbar-slot"/>
    <button className="topbar-search" title="Paleta de comandos (Ctrl/Cmd+K fora do terminal, Ctrl/Cmd+Shift+P em qualquer lugar)" onClick={() => window.dispatchEvent(new Event('stcore:palette'))}>Buscar <kbd>Ctrl K</kbd></button>
    {onConversations && <button title="Conversas dos agentes deste projeto, também as que ficaram sem card" aria-haspopup="dialog" onClick={onConversations}>Histórico</button>}
    <button className="topbar-resources" aria-label="Recursos" title="Quanta memória e CPU cada card usa, e descarregar cards para liberar memória" aria-haspopup="dialog" onClick={onResources}>Recursos<small> (memória e CPU)</small></button>
    {onOptions && <button title="Nome, pasta e opções deste projeto" onClick={onOptions}>Projeto…</button>}
  </div>
}
