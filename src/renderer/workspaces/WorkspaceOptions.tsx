import { useState } from 'react'
import type { Workspace } from '../../../packages/protocol'
import { api } from '../api'
import { Modal } from '../menus/Modal'

const clean = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

// The workspace's modal (A4): its name and folder (where its new terminals start; a card's own folder wins, running
// terminals stay where they are), and Fechar, which ends its terminals and takes it off the sidebar without deleting
// anything (it comes back from "Fechados" or by opening the same folder).
export function WorkspaceOptions({ workspace, live, onSaved, onClosed, onWorktrees, onClose }: { workspace: Workspace; live: number; onSaved(workspace: Workspace): void; onClosed(): void; onWorktrees(): void; onClose(): void }) {
  const [name, setName] = useState(workspace.name)
  const [cwd, setCwd] = useState(workspace.cwd)
  const [closing, setClosing] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(''); try { await action() } catch (error) { setError(clean(error)) } finally { setBusy(false) } }
  const save = () => run(async () => { onSaved(await api.updateWorkspace(workspace.id, { name, cwd })); onClose() })
  const pick = () => run(async () => { const folder = await api.pickWorkspaceFolder(workspace.id); if (folder) setCwd(folder) })
  const close = () => run(async () => { await api.closeWorkspace(workspace.id); onClosed(); onClose() })
  return <Modal label="Opções do projeto" onClose={onClose} onSubmit={() => void save()}>
    <label>Nome<input aria-label="Nome do projeto" value={name} maxLength={80} onChange={event => setName(event.target.value)}/></label>
    <label>Pasta<input aria-label="Pasta do projeto" className="mono" value={cwd} onChange={event => setCwd(event.target.value)}/></label>
    <p className="modal-note">Terminais novos começam nesta pasta (a pasta própria de um card vence); os que estão rodando continuam onde estão.</p>
    <div className="modal-actions"><button type="button" title="Pastas deste repositório com branch própria, para mais de uma feature ao mesmo tempo" onClick={onWorktrees}>Cópias separadas (worktrees)…</button><button type="button" disabled={busy} onClick={() => void pick()}>Escolher pasta…</button></div>
    {closing
      ? <div role="group" aria-label="Confirmar fechamento do projeto" className="modal-warning"><p>Fechar encerra {live === 1 ? 'o terminal' : `os ${live} terminais`} deste projeto e os agentes neles; nada é apagado. Ele fica em Fechados.</p>
          <div className="modal-actions"><button type="button" onClick={() => setClosing(false)}>Manter aberto</button><button type="button" disabled={busy} onClick={() => void close()}>Confirmar: fechar projeto</button></div></div>
      : null}
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" disabled={busy || closing} onClick={() => setClosing(true)}>Fechar projeto…</button><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={busy}>Salvar</button></div>
  </Modal>
}

// Remover (A4): only a closed workspace, and only once its name is typed: its cards, notes, requests and grants go.
export function RemoveWorkspace({ workspace, onRemoved, onClose }: { workspace: Workspace; onRemoved(): void; onClose(): void }) {
  const [typed, setTyped] = useState('')
  const [error, setError] = useState('')
  const remove = async () => { try { await api.removeWorkspace(workspace.id, typed); onRemoved(); onClose() } catch (error) { setError(clean(error)) } }
  return <Modal label="Remover projeto" onClose={onClose} onSubmit={() => void remove()}>
    <p className="modal-warning">Remover apaga os cards, as notas, os pedidos e as permissões de {workspace.name}. A pasta {workspace.cwd} não é tocada. Não dá para desfazer.</p>
    <label>Digite o nome do projeto para confirmar<input aria-label="Nome do projeto a remover" value={typed} onChange={event => setTyped(event.target.value)}/></label>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={typed.trim() !== workspace.name}>Remover projeto</button></div>
  </Modal>
}
