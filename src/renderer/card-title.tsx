import React, { useRef, useState } from 'react'

import { cleanName, duplicateNameError, nameError, nameKey, uniqueName } from '../../packages/protocol/card-names'

// The title is what agents type in `stcore ask <name>`: one line, at most 80 code points, never mistaken for an id,
// unique in the workspace by nameKey (plano-nomes-unicos; main refuses the same). `others`: the other cards' titles.
export function normalizeTitle(input: string, others: string[]): { title: string } | { error: string } {
  const title = cleanName(input)
  const error = nameError(title)
  if (error) return { error }
  const key = nameKey(title)
  return others.some(other => nameKey(other) === key) ? { error: duplicateNameError(title) } : { title }
}

// An automatic name (new note/portal/component, Duplicar): `base` itself when free, else numbered " #N" (uniqueName).
// Shown at once; layout:save may still return main's choice if another card took it meanwhile.
export const freeName = (layout: { nodes: { data: { title?: unknown } }[] }, base: string) => uniqueName(base, layout.nodes.map(node => String(node.data.title ?? '')))

// The IPC error prefix ("Error invoking remote method 'x': Error: ") says nothing to the user.
export const ipcMessage = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
// Terminal cards from before data.program carry the program only in their title: keep it before the title changes,
// or the Fila button and Reabrir would follow the new name.
export function renamedData(type: string, data: Record<string, unknown>, title: string): Record<string, unknown> {
  const legacy = type === 'terminal' && data.program === undefined && ['pwsh', 'claude', 'codex'].includes(String(data.title))
  return { ...data, ...(legacy ? { program: data.title } : {}), title }
}

// The pencil or Renomear in the card menu opens the field (editing is the card's state, so the menu can open it too);
// Enter or leaving the field saves, Esc cancels. A double click on the name is the header's (maximizar), not a rename.
// The name itself stays a drag handle.
export function CardTitle({ title, editing, onEditing, onRename, label = 'Nome do card' }: { label?: string; title: string; editing: boolean; onEditing(editing: boolean): void; onRename(title: string): void }) {
  if (!editing) return <><span className="card-title nopan" title={title}>{title}</span>
    <button className="card-rename nodrag" title="Renomear" aria-label={`Renomear ${title}`} onClick={() => onEditing(true)}>✎</button></>
  return <TitleField label={label} title={title} onClose={draft => { onEditing(false); if (draft !== null && draft !== title) onRename(draft) }}/>
}
function TitleField({ label, title, onClose }: { label: string; title: string; onClose(draft: string | null): void }) {
  const [draft, setDraft] = useState(title)
  // The input may still blur while unmounting after Enter or Esc; only the first close counts.
  const closed = useRef(false)
  const close = (save: boolean) => { if (closed.current) return; closed.current = true; onClose(save ? draft : null) }
  return <input className="card-title nodrag" aria-label={label} autoFocus value={draft} onChange={event => setDraft(event.target.value)} onBlur={() => close(true)}
    onKeyDown={event => { if (event.key === 'Enter') close(true); else if (event.key === 'Escape') close(false) }}/>
}

// An item either acts or opens a list of its own (children, computed when opened), with a way back.
export type CardMenuItem = { label: string; onSelect?(): void; children?(): CardMenuItem[]; disabled?: boolean; hint?: string }
// The card's "⋯" menu (also the toolbar's "▾"); closes on choosing, Esc or focus leaving it.
export function CardMenu({ items, label = '⋯', name = 'Menu do card', hint = 'Mais ações', disabled }: { items: CardMenuItem[]; label?: string; name?: string; hint?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const [sub, setSub] = useState<{ label: string; items: CardMenuItem[] } | null>(null)
  const close = () => { setOpen(false); setSub(null) }
  const shown = sub ? sub.items : items
  return <div className="card-menu nodrag" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) close() }} onKeyDown={event => { if (event.key === 'Escape') close() }}>
    <button aria-label={name} title={hint} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => open ? close() : setOpen(true)}>{label}</button>
    {open && <div role="menu" aria-label={sub?.label}>
      {sub && <button role="menuitem" className="card-menu-back" onClick={() => setSub(null)}>← {sub.label}</button>}
      {sub && !shown.length && <p>Nenhum outro card neste projeto.</p>}
      {shown.map((item, index) => <button role="menuitem" key={index} disabled={item.disabled} title={item.hint}
        onClick={() => { if (item.children) setSub({ label: item.label, items: item.children() }); else { close(); item.onSelect?.() } }}>{item.label}{item.hint && <small>{item.hint}</small>}</button>)}
    </div>}
  </div>
}
