import { useState } from 'react'
import { ipcMessage } from '../card-title'
import { useWorktreeOption } from '../worktrees'
import { Modal } from './Modal'
import type { Named } from './TerminalOptions'

// A new agent card in a Git repository: its name and whether it works in a worktree of its own. Its CLI, model and role
// stay in the card's settings. Elsewhere there is nothing to choose, and the card is created without this form.
export function AgentOptions({ title: initial, workspace, cwd, normalize, save, onClose }: { title: string; workspace: string; cwd?: string; normalize(title: string): Named; save(title: string, cwd: string, note: string): void; onClose(): void }) {
  const [title, setTitle] = useState(initial), [error, setError] = useState(''), [saving, setSaving] = useState(false)
  const worktree = useWorktreeOption(workspace, cwd ?? '')
  const submit = async () => {
    const named = normalize(title)
    if ('error' in named) return setError(named.error)
    setSaving(true)
    try { const made = await worktree.prepare(); save(named.title, made.cwd, made.note); onClose() }
    catch (error) { setError(ipcMessage(error)) }
    finally { setSaving(false) }
  }
  return <Modal label="Novo card de agente" onClose={onClose} onSubmit={() => void submit()}>
    <label>Nome<input aria-label="Nome do agente" value={title} onChange={event => setTitle(event.target.value)}/></label>
    {cwd && <p className="modal-note">Pasta: {cwd}</p>}
    {worktree.field}
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={saving}>{saving ? 'Aguarde…' : 'Criar'}</button></div>
  </Modal>
}
