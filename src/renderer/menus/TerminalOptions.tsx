import { useEffect, useState } from 'react'
import type { TerminalOptions as Options } from '../../../packages/protocol'
import { api } from '../api'
import { useWorktreeOption } from '../worktrees'
import { Modal } from './Modal'

export type Named = { title: string } | { error: string }
// The IPC error prefix ("Error invoking remote method 'x': Error: ") says nothing to the user.
export const ipcMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

// A Terminal's options (§6.1, A1b): its name, the startup command (saved verbatim, with a warning, never a block, when it
// looks like it holds a secret) and its folder. Main validates and saves through card:configure (or creates the card,
// A1c); the startup runs when the card is created or reopened, and when the app opens if the person says so.
// workspace: only for a card still to be created, which may work in a worktree of its own (contrato 6.8; note says so).
export function TerminalOptions({ data, workspace, workspaceCwd, normalize, save, onClose }: { data: Record<string, unknown>; workspace?: string; workspaceCwd: string; normalize(title: string): Named; save(options: Options, note: string): Promise<void>; onClose(): void }) {
  const [title, setTitle] = useState(String(data.title ?? 'Terminal'))
  const [startup, setStartup] = useState(typeof data.startup === 'string' ? data.startup : '')
  const [cwd, setCwd] = useState(typeof data.cwd === 'string' ? data.cwd : '')
  const [autoRun, setAutoRun] = useState(data.autoRun === true)
  const [check, setCheck] = useState<{ warning: string | null; error?: string }>({ warning: null })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const worktree = useWorktreeOption(workspace, cwd.trim())
  // Checked by main while typing, so the warning and the refusal are the ones card:configure applies.
  useEffect(() => {
    let live = true
    const timer = setTimeout(() => void api.checkStartup(startup).then(result => { if (live) setCheck(result) }, () => {}), 200)
    return () => { live = false; clearTimeout(timer) }
  }, [startup])
  const submit = async () => {
    const named = normalize(title)
    if ('error' in named) return setError(named.error)
    setSaving(true)
    try {
      const made = await worktree.prepare()
      await save({ title: named.title, startup, autoRun, ...(made.cwd ? { cwd: made.cwd } : {}) }, made.note); onClose()
    }
    catch (error) { setError(ipcMessage(error)) }
    finally { setSaving(false) }
  }
  return <Modal label="Opções do terminal" onClose={onClose} onSubmit={() => void submit()}>
    <label>Nome<input aria-label="Nome do componente" value={title} onChange={event => setTitle(event.target.value)}/></label>
    <label>Comando de inicialização<input aria-label="Comando de inicialização" className="mono" spellCheck={false} value={startup} maxLength={512} placeholder="Vazio: só o PowerShell" onChange={event => setStartup(event.target.value)}/></label>
    {check.error ? <p className="modal-error" role="alert">{check.error}</p> : check.warning && <p className="modal-warning" role="status">{check.warning}</p>}
    <label>Pasta<input aria-label="Pasta do terminal" spellCheck={false} value={cwd} maxLength={1024} placeholder={`Vazio: a do projeto (${workspaceCwd})`} onChange={event => setCwd(event.target.value)}/></label>
    {worktree.field}
    <label className="modal-check"><input type="checkbox" checked={autoRun} onChange={event => setAutoRun(event.target.checked)}/>Rodar o comando ao abrir o app</label>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={saving || Boolean(check.error)}>{saving ? 'Aguarde…' : 'Concluir'}</button></div>
  </Modal>
}
