import { useContext, useEffect, useRef, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import { api } from '../api'
import { CardTitle } from '../card-title'
import { CardToolbar } from '../menus/CardToolbar'
import { Context, Ports, Shield, useDropTarget, type CardBodyProps } from './context'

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
  const save = async () => {
    setSaving(true)
    try { const result = await api.saveNote(context.workspace, id, text, revision); setRevision(result.revision); context.noteSaved(id, text, result.revision); setMessage('Salva'); setConflict(false) }
    catch (error) { setMessage(String(error)); setConflict(true) }
    finally { setSaving(false) }
  }
  const readCurrent = async () => {
    try {
      const rows = await api.workspaces()
      const saved = rows.find(w => w.id === context.workspace)?.layout.nodes.find(n => n.id === id)
      if (saved) { setRevision(Number(saved.data.revision ?? 0)); setMessage(`Salva no servidor: ${String(saved.data.content ?? '')}. Seu rascunho foi preservado; revise antes de salvar.`) }
    } catch (error) { setMessage(String(error)) }
  }
  return <article className={`card note${dropTarget ? ' drop-target' : ''}`} data-color={typeof data.color === 'string' && data.color ? data.color : undefined}>
    <CardToolbar id={id} title={String(data.title)} active={active} end={{ label: 'Remover', confirm: true, run: () => void context.remove(id) }} onRename={() => setRenaming(true)}/>
    <header><span className="card-icon" aria-hidden>≡</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/> <small className="card-state" title={conflict ? 'Conflito de revisão' : saving ? 'Salvando' : 'Salvo'}><i className={`state-dot tone-${conflict ? 'error' : saving ? 'progress' : 'ok'}`} aria-hidden/>r{revision}</small></header>{ports}
    <div className="card-body"><textarea ref={field} className="nodrag nowheel" value={text} onChange={e => setText(e.target.value)} placeholder="Nota em Markdown" aria-label="Conteúdo da nota"/><Shield active={active}/></div>
    <footer><button className="nodrag" disabled={saving} onClick={() => void save()}>Salvar</button><small>{message}</small>{conflict && <button className="nodrag" onClick={() => void readCurrent()}>Ler revisão atual</button>}</footer>
  </article>
}
export function NoteNode({ id, data, selected }: NodeProps) {
  return <NoteBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
