import { useAgentCount } from '../agent-count'

// The topbar (spec §3, 38 px): the mark, the workspace's breadcrumb (name / folder, its modal: A4 name, folder,
// Fechar), the active agents, the visible canvas's mode switch (portaled into the slot by its Flow; the component
// dock floats over the canvas), and the search that opens the command palette.
export const TOPBAR_SLOT = 'topbar-slot'
export function Toolbar({ collapsed, onSidebar, workspace, name, cwd, onOptions }: { collapsed: boolean; onSidebar(): void; workspace?: string; name?: string; cwd?: string; onOptions?(): void }) {
  const agents = useAgentCount(workspace)
  return <div className="toolbar topbar">
    <button className="topbar-sidebar" aria-label={collapsed ? 'Mostrar workspaces' : 'Recolher workspaces'} title={collapsed ? 'Mostrar workspaces' : 'Recolher workspaces'} aria-pressed={!collapsed} onClick={onSidebar}>☰</button>
    <span className="topbar-mark" aria-hidden="true">sc<i>_</i></span>
    <nav className="topbar-crumb" aria-label="Workspace atual">{name ? <><b>{name}</b><span title={cwd}>{cwd}</span></> : <span>Abra uma pasta para começar</span>}</nav>
    {workspace && <small className="topbar-agents" role="status" title="Terminais com um agente ativo neste workspace"><i className={`state-dot tone-${agents ? 'ok' : 'muted'}`} aria-hidden/>{agents} {agents === 1 ? 'agente' : 'agentes'}</small>}
    <div id={TOPBAR_SLOT} className="topbar-slot"/>
    <button className="topbar-search" title="Paleta de comandos (Ctrl/Cmd+K fora do terminal, Ctrl/Cmd+Shift+P em qualquer lugar)" onClick={() => window.dispatchEvent(new Event('stcore:palette'))}>Buscar <kbd>Ctrl K</kbd></button>
    {onOptions && <button onClick={onOptions}>Projeto…</button>}
  </div>
}
