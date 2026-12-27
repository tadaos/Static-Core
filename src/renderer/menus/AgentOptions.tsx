import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ipcMessage } from '../card-title'
import { AgentChoices, AgentRole } from '../cards/AgentChoices'
import { changeStart, loadStarts, modelsNote, saveStart, validStart, type AgentStart } from '../engine/agent-start'
import { engine } from '../engine/client'
import { ADAPTERS, type Adapter } from '../engine/model'
import { useWorktreeOption } from '../worktrees'
import { ADAPTER_NAMES } from './conversations-view'
import { Modal } from './Modal'
import type { Named } from './TerminalOptions'

// A new agent card: how its first conversation runs (the card's own controls change it later), its name and, in a Git
// repository, whether it works in a worktree of its own; cwd: in that folder, already chosen. It starts with the last
// choices made here, kept by CLI. suggest: the name of a card of that CLI, followed until the person types one.
export function AgentOptions({ suggest, workspace, cwd, normalize, save, warn, onClose }: { suggest(adapter: Adapter): string; workspace: string; cwd?: string; normalize(title: string): Named; save(title: string, start: AgentStart, cwd: string, note: string): void; warn(message: string): void; onClose(): void }) {
  const [saved] = useState(loadStarts), [chosen, setChosen] = useState(saved.starts[saved.last])
  // The role is not remembered: a new card does the work unless the person asks it to teach.
  const [role, setRole] = useState('')
  const [typed, setTyped] = useState<string | null>(null), [error, setError] = useState(''), [saving, setSaving] = useState(false)
  const worktree = useWorktreeOption(cwd ? undefined : workspace, cwd ?? '')
  const { adapter } = chosen, title = typed ?? suggest(adapter)
  // The models come from the engine, which this starts; the card never waits for them.
  const { state, phase } = useSyncExternalStore(engine.subscribe, engine.view), models = state.models.get(adapter) ?? [], start = validStart(chosen, models)
  useEffect(() => engine.wake(), [])
  useEffect(() => engine.wantModels(adapter, true), [adapter, phase])
  const failure = models.length ? undefined : engine.modelsError(adapter)
  // Cancelled while the worktree was being made: no card.
  const cancelled = useRef(false), cancel = () => { cancelled.current = true; onClose() }
  const submit = async () => {
    const named = normalize(title)
    if ('error' in named) return setError(named.error)
    setSaving(true)
    try {
      const made = await worktree.prepare()
      if (cancelled.current) { if (made.note) warn(`O card não foi criado. ${made.note}`); return }
      save(named.title, role ? { ...start, role } : start, made.cwd, made.note)
      saveStart(start)
      onClose()
    }
    catch (error) { setError(ipcMessage(error)) }
    finally { setSaving(false) }
  }
  return <Modal label="Novo agente de IA" onClose={cancel} onSubmit={() => void submit()}>
    <div className="agent-start">
      <label>IA<select value={adapter} onChange={event => setChosen(saved.starts[event.target.value as Adapter])}>{ADAPTERS.map(each => <option key={each} value={each}>{ADAPTER_NAMES[each]}</option>)}</select></label>
      <AgentChoices config={start} models={models} set={patch => setChosen(changeStart(start, patch))}/>
    </div>
    <p className="modal-note">Modelo é a versão da IA; esforço, quanto ela pensa antes de responder. Na dúvida, deixe em Padrão.</p>
    <div className="agent-start"><AgentRole role={role} save={setRole}/></div>
    {failure && <p className="modal-note" role="status">{modelsNote(ADAPTER_NAMES[adapter], failure)}</p>}
    <label>Nome<input aria-label="Nome do agente" value={title} onChange={event => setTyped(event.target.value)}/></label>
    {cwd && <p className="modal-note">Pasta: {cwd}</p>}
    {worktree.field}
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={cancel}>Cancelar</button><button type="submit" disabled={saving}>{saving ? 'Aguarde…' : 'Criar'}</button></div>
  </Modal>
}
