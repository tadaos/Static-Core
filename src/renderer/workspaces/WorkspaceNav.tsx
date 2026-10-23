import type { Workspace } from '../../../packages/protocol'

// The open projects, each hidden one with how many terminals keep running in it (A4), and the closed ones, which
// open again or are removed from here.
export function WorkspaceNav({ workspaces, active, live, onSelect, onCreate, onReopen, onRemove }: { workspaces: Workspace[]; active: string; live: Record<string, number>; onSelect(id: string): void; onCreate(): void; onReopen(id: string): void; onRemove(id: string): void }) {
  const open = workspaces.filter(w => !w.closed), closed = workspaces.filter(w => w.closed)
  return <aside><h1 className="logo">staticCore<i aria-hidden="true">_</i> <small>dev · M1</small></h1><p>Seus projetos, no mesmo lugar.</p>
    <button onClick={onCreate}>+ Abrir projeto</button>
    <nav>{open.map(w => {
      const running = active !== w.id ? live[w.id] ?? 0 : 0
      // The project's name stays the button's name; the count is its description.
      const described = `live-${w.id}`, says = `${running} ${running === 1 ? 'terminal rodando' : 'terminais rodando'}`
      return <button className={active === w.id ? 'active' : ''} key={w.id} onClick={() => onSelect(w.id)} title={w.cwd} aria-label={w.name} aria-describedby={running > 0 ? described : undefined}>{w.name}
        {running > 0 && <span id={described} className="live-count" title={says}><span aria-hidden="true">{running}</span><span className="sr-only">{says}</span></span>}</button>
    })}</nav>
    {closed.length > 0 && <details className="closed-workspaces"><summary>Fechados ({closed.length})</summary>
      <ul>{closed.map(w => <li key={w.id}><span title={w.cwd}>{w.name}</span><button onClick={() => onReopen(w.id)}>Abrir</button><button aria-label={`Remover ${w.name}`} onClick={() => onRemove(w.id)}>Remover…</button></li>)}</ul>
    </details>}
    <small>Fechar o app encerra os terminais.<br/>Recarregar a interface mantém as sessões.</small>
  </aside>
}
