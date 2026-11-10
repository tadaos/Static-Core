import { useState } from 'react'
import { Modal } from './Modal'
import { ipcMessage, type Named } from './TerminalOptions'

// data.color of a note (the renderer's own field); '' is the default look.
export const NOTE_COLORS = [['', 'Padrão'], ['blue', 'Azul'], ['green', 'Verde'], ['yellow', 'Amarelo'], ['red', 'Vermelho'], ['purple', 'Roxo']] as const
export function NoteOptions({ data, normalize, save, onClose }: { data: Record<string, unknown>; normalize(title: string): Named; save(options: { title: string; color: string }): Promise<void>; onClose(): void }) {
  const [title, setTitle] = useState(String(data.title ?? 'Nota'))
  const [color, setColor] = useState(typeof data.color === 'string' ? data.color : '')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // A refusal (here or main's card:rename) stays in the modal, which remains open.
  const submit = async () => {
    const named = normalize(title)
    if ('error' in named) return setError(named.error)
    setSaving(true); setError('')
    try { await save({ title: named.title, color }); onClose() }
    catch (failure) { setError(ipcMessage(failure)) }
    finally { setSaving(false) }
  }
  return <Modal label="Opções da nota" onClose={onClose} onSubmit={() => void submit()}>
    <label>Nome<input aria-label="Nome do componente" value={title} onChange={event => setTitle(event.target.value)}/></label>
    <fieldset className="note-colors"><legend>Cor</legend>
      {NOTE_COLORS.map(([id, label]) => <label key={id} className="note-color" data-color={id}><input type="radio" name="note-color" value={id} checked={color === id} onChange={() => setColor(id)}/><span>{label}</span></label>)}
    </fieldset>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit" disabled={saving}>{saving ? 'Aguarde…' : 'Concluir'}</button></div>
  </Modal>
}
