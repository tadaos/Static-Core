import { CardMenu } from '../card-title'
import { AGENTS, type Agent } from '../agent-chips'

// A shell card is a "Terminal" (L4.4); with an agent chosen, its command is pre-typed once the prompt is idle.
export function Toolbar({ cwd, disabled, add }: { cwd?: string; disabled: boolean; add(type: 'note' | 'pwsh', agent?: Agent): void }) {
  return <div className="toolbar"><span title={cwd}>{cwd ?? 'Abra uma pasta para começar'}</span><span className="toolbar-group"><button disabled={disabled} onClick={() => add('pwsh')}>+ Terminal</button>
    <CardMenu label="▾" name="Terminal com agente" hint="Abre um terminal com o comando do agente já digitado, sem Enter" disabled={disabled} items={AGENTS.map(agent => ({ label: `Terminal com ${agent}`, onSelect: () => add('pwsh', agent) }))}/></span>
    <button disabled={disabled} onClick={() => add('note')}>+ Nota</button></div>
}
