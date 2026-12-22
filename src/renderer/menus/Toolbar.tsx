import { useAgentCount } from '../agent-count'
import { Inbox } from '../inbox/Inbox'

// The topbar (spec §3, 38 px): the mark, the workspace's breadcrumb (name / folder, its modal: A4 name, folder,
// Fechar), the active agents, the visible canvas's mode switch (portaled into the slot by its Flow; the component
// dock floats over the canvas), and the search that opens the command palette.
export const TOPBAR_SLOT = 'topbar-slot'
export function Toolbar({ collapsed, onSidebar, workspace, name, cwd, onOptions, onReveal, onResources, onConversations }: { collapsed: boolean; onSidebar(): void; workspace?: string; name?: string; cwd?: string; onOptions?(): void; onReveal(workspace: string, node: string | null, conversation?: string): void; onResources(): void; onConversations?(): void }) {
  const agents = useAgentCount(workspace)
  return <div className="toolbar topbar">
    <button className="topbar-sidebar" aria-label={collapsed ? 'Mostrar workspaces' : 'Recolher workspaces'} title={collapsed ? 'Mostrar workspaces' : 'Recolher workspaces'} aria-pressed={!collapsed} onClick={onSidebar}>☰</button>
    <span className="topbar-mark" aria-hidden="true">sc<i>_</i></span>
    <nav className="topbar-crumb" aria-label="Workspace atual">{name ? <><b>{name}</b><span title={cwd}>{cwd}</span></> : <span>Abra uma pasta para começar</span>}</nav>
    {workspace && <small className="topbar-agents" role="status" title="Agentes ativos neste workspace: terminais com agente e cards de agente"><i className={`state-dot tone-${agents ? 'ok' : 'muted'}`} aria-hidden/>{agents} {agents === 1 ? 'agente' : 'agentes'}</small>}
    <Inbox onReveal={onReveal}/>
    <div id={TOPBAR_SLOT} className="topbar-slot"/>
    <button className="topbar-search" title="Paleta de comandos (Ctrl/Cmd+K fora do terminal, Ctrl/Cmd+Shift+P em qualquer lugar)" onClick={() => window.dispatchEvent(new Event('stcore:palette'))}>Buscar <kbd>Ctrl K</kbd></button>
    {onConversations && <button title="Conversas dos agentes deste workspace, também as que ficaram sem card" aria-haspopup="dialog" onClick={onConversations}>Histórico</button>}
    <button title="CPU e memória por card, e descarregar cards" aria-haspopup="dialog" onClick={onResources}>Recursos</button>
    {onOptions && <button onClick={onOptions}>Projeto…</button>}
  </div>
}
