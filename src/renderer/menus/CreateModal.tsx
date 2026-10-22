import { useState } from 'react'

// Options of a card just drawn (A1a skeleton: its name only; A1b adds the Terminal's presets and startup).
// Closing without confirming keeps the default name.
export function CreateModal({ title, onDone, onClose }: { title: string; onDone(title: string): void; onClose(): void }) {
  const [name, setName] = useState(title)
  const done = () => { if (name.trim() && name !== title) onDone(name); onClose() }
  return <div className="modal-backdrop" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <form role="dialog" aria-modal="true" aria-label="Opções do componente" className="modal" onSubmit={event => { event.preventDefault(); done() }}>
      <h2>Opções do componente</h2>
      <label>Nome<input autoFocus aria-label="Nome do componente" value={name} maxLength={200} onChange={event => setName(event.target.value)}/></label>
      <div className="modal-actions"><button type="button" onClick={onClose}>Cancelar</button><button type="submit">Concluir</button></div>
    </form>
  </div>
}
