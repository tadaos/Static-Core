import type { Workspace } from '../../../packages/protocol'

export function WorkspaceNav({ workspaces, active, onSelect, onCreate }: { workspaces: Workspace[]; active: string; onSelect(id: string): void; onCreate(): void }) {
  return <aside><h1>staticCore <small>dev · M1</small></h1><p>Seus projetos, no mesmo lugar.</p>
    <button onClick={onCreate}>+ Abrir projeto</button>
    <nav>{workspaces.map(w => <button className={active === w.id ? 'active' : ''} key={w.id} onClick={() => onSelect(w.id)} title={w.cwd}>{w.name}</button>)}</nav>
    <small>Fechar o app encerra os terminais.<br/>Recarregar a interface mantém as sessões.</small>
  </aside>
}
