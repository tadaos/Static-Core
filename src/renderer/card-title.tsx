import React, { useRef, useState } from 'react'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// The title is what agents type in `stcore ask <name>`: one line, never mistaken for an id. Uniqueness is not
// enforced here; the dispatcher refuses an ambiguous name, so a repeated one only gets a warning.
export function normalizeTitle(input: string, others: string[]): { title: string; warning?: string } | { error: string } {
  const title = input.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!title) return { error: 'O nome não pode ficar vazio.' }
  if (title.length > 80) return { error: 'Use até 80 caracteres no nome.' }
  if (UUID.test(title)) return { error: 'O nome não pode ter o formato de um id.' }
  return others.includes(title) ? { title, warning: `Já existe outro card chamado "${title}" neste projeto: pedidos por esse nome vão falhar até você renomear um deles.` } : { title }
}

// Terminal cards from before data.program carry the program only in their title: keep it before the title changes,
// or the Fila button and Reabrir would follow the new name.
export function renamedData(type: string, data: Record<string, unknown>, title: string): Record<string, unknown> {
  const legacy = type === 'terminal' && data.program === undefined && ['pwsh', 'claude', 'codex'].includes(String(data.title))
  return { ...data, ...(legacy ? { program: data.title } : {}), title }
}

// Click the name to edit it; Enter or leaving the field saves, Esc cancels.
export function CardTitle({ title, onRename }: { title: string; onRename(title: string): void }) {
  const [draft, setDraft] = useState<string | null>(null)
  // The input may still blur while unmounting after Enter or Esc; only the first close counts.
  const closed = useRef(false)
  if (draft === null) return <button className="card-title nodrag" title="Renomear" aria-label={`Renomear ${title}`} onClick={() => { closed.current = false; setDraft(title) }}>{title}</button>
  const close = (save: boolean) => { if (closed.current) return; closed.current = true; setDraft(null); if (save && draft !== title) onRename(draft) }
  return <input className="card-title nodrag" aria-label="Nome do card" autoFocus maxLength={80} value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => close(true)}
    onKeyDown={event => { if (event.key === 'Enter') close(true); else if (event.key === 'Escape') close(false) }}/>
}
