import { useContext, useEffect, useRef, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import type { DesktopApi } from '../../../packages/protocol'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { CardToolbar, useCardMenu } from '../menus/CardToolbar'
import { CardHeader, Context, Ports, Shield, useDropTarget, type CardBodyProps } from './context'

export function NoteBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context)
  const [text, setText] = useState(String(data.content ?? ''))
  const [revision, setRevision] = useState(Number(data.revision ?? 0))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [renaming, setRenaming] = useState(false)
  // Activated by its first click (A2a), the note is ready to type in, unless the click went to a control of the card
  // (its name field); deactivated, it lets the keys go.
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (!active) field.current?.blur()
    else if (!field.current?.closest('.card')?.contains(document.activeElement)) field.current?.focus()
  }, [active])
  // Saved by itself (D21, like the Maestri): 500 ms after the last key and when the note loses the focus; one save at a
  // time, the last text wins. A revision conflict stops it until Ler revisão atual.
  const textRef = useRef(text); textRef.current = text
  const revisionRef = useRef(revision); revisionRef.current = revision
  const savedText = useRef(text), chain = useRef(Promise.resolve()), timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const conflictRef = useRef(false); conflictRef.current = conflict
  const save = () => { clearTimeout(timer.current); chain.current = chain.current.then(async () => {
    const content = textRef.current
    if (content === savedText.current || conflictRef.current) return
    setSaving(true)
    try { const result = await api.saveNote(context.workspace, id, content, revisionRef.current); savedText.current = content; revisionRef.current = result.revision; setRevision(result.revision); context.noteSaved(id, content, result.revision); setMessage(''); setConflict(false) }
    catch (error) { setMessage(String(error)); conflictRef.current = true; setConflict(true) }
    finally { setSaving(false) }
  }) }
  const edit = (value: string) => { setText(value); clearTimeout(timer.current); timer.current = setTimeout(save, 500) }
  useEffect(() => () => { clearTimeout(timer.current); if (textRef.current !== savedText.current) save() }, [])
  // A write from outside (stcore note write, D22) replaces the text when nothing here is waiting to be saved. The main
  // process announces it on note:changed (onNoteChanged); a newer revision in the card's data is taken the same way.
  const adopt = (content: string, next: number) => {
    if (next <= revisionRef.current || textRef.current !== savedText.current) return
    savedText.current = content; textRef.current = content; revisionRef.current = next; setText(content); setRevision(next); setConflict(false); setMessage('')
  }
  useEffect(() => adopt(String(data.content ?? ''), Number(data.revision ?? 0)), [data.content, data.revision])
  useEffect(() => (api as DesktopApi & { onNoteChanged?(callback: (change: { workspaceId: string; nodeId: string; content: string; revision: number }) => void): () => void }).onNoteChanged?.(change => {
    if (change.workspaceId === context.workspace && change.nodeId === id) adopt(change.content, change.revision)
  }), [context.workspace, id])
  const readCurrent = async () => {
    try {
      const rows = await api.workspaces()
      const saved = rows.find(w => w.id === context.workspace)?.layout.nodes.find(n => n.id === id)
      if (saved) { revisionRef.current = Number(saved.data.revision ?? 0); setRevision(revisionRef.current); conflictRef.current = false; setConflict(false); setMessage(`Salva no servidor: ${String(saved.data.content ?? '')}. Seu rascunho foi preservado; a próxima edição o salva por cima.`) }
    } catch (error) { setMessage(String(error)) }
  }
  const end = { label: 'Remover' as const, confirm: true, run: () => void context.remove(id) }
  // The right-click menu: the note's text first (Copiar conteúdo, as in the Maestri), then the card's actions.
  const menu = useCardMenu({ id, title: String(data.title), end, onRename: () => setRenaming(true) })
  return <article className={`card note${dropTarget ? ' drop-target' : ''}`} data-color={typeof data.color === 'string' && data.color ? data.color : undefined}
    onContextMenu={event => menu.show(event, [{ label: 'Copiar conteúdo', disabled: !text, onSelect: () => void navigator.clipboard.writeText(text).catch(() => {}) }])}>
    {menu.element}
    <CardToolbar id={id} title={String(data.title)} active={active} end={end} onRename={() => setRenaming(true)}/>
    <CardHeader id={id} title={String(data.title)}><span className="card-icon" aria-hidden>≡</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/> <small className="card-state" title={conflict ? 'Conflito de revisão' : saving ? 'Salvando' : 'Salvo'}><i className={`state-dot tone-${conflict ? 'error' : saving ? 'progress' : 'ok'}`} aria-hidden/>r{revision}</small></CardHeader>{ports}
    <div className="card-body"><textarea ref={field} className="nodrag nowheel" value={text} onChange={e => edit(e.target.value)} onBlur={save} placeholder="Nota em Markdown" aria-label="Conteúdo da nota"/><Shield active={active}/></div>
    {(message || conflict) && <footer><small>{message}</small>{conflict && <button className="nodrag" onClick={() => void readCurrent()}>Ler revisão atual</button>}</footer>}
  </article>
}
export function NoteNode({ id, data, selected }: NodeProps) {
  return <NoteBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
