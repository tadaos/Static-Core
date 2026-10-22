import { useState } from 'react'
import { Modal } from './Modal'
import type { Named } from './TerminalOptions'

// data.color of a note (the renderer's own field); '' is the default look.
export const NOTE_COLORS = [['', 'Padrão'], ['blue', 'Azul'], ['green', 'Verde'], ['yellow', 'Amarelo'], ['red', 'Vermelho'], ['purple', 'Roxo']] as const
export function NoteOptions({ data, normalize, save, onClose }: { data: Record<string, unknown>; normalize(title: string): Named; save(options: { title: string; color: string }): void; onClose(): void }) {
  const [title, setTitle] = useState(String(data.title ?? 'Nota'))
  const [color, setColor] = useState(typeof data.color === 'string' ? data.color : '')
  const [error, setError] = useState('')
  const submit = () => {
    const named = normalize(title)
    if ('error' in named) return setError(named.error)
    save({ title: named.title, color }); onClose()
  }
  return <Modal label="Opções da nota" onClose={onClose} onSubmit={submit}>
    <label>Nome<input aria-label="Nome do componente" value={title} maxLength={80} onChange={event => setTitle(event.target.value)}/></label>
    <fieldset className="note-colors"><legend>Cor</legend>
      {NOTE_COLORS.map(([id, label]) => <label key={id} className="note-color" data-color={id}><input type="radio" name="note-color" value={id} checked={color === id} onChange={() => setColor(id)}/><span>{label}</span></label>)}
    </fieldset>
    {error && <p className="modal-error" role="alert">{error}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit">Concluir</button></div>
  </Modal>
}
