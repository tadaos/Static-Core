import { useContext, useState } from 'react'
import type { NodeProps } from '@xyflow/react'
import { api } from '../api'
import { CardMenu, CardTitle } from '../card-title'
import { Context, Ports, cardMenu, useDropTarget, type CardBodyProps } from './context'

export function NoteBody({ id, data, dropTarget, ports }: CardBodyProps) {
  const context = useContext(Context)
  const [text, setText] = useState(String(data.content ?? ''))
  const [revision, setRevision] = useState(Number(data.revision ?? 0))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [renaming, setRenaming] = useState(false)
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
    <header><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/> <small>r{revision}</small>{confirmRemove
      ? <><button className="nodrag" onClick={() => void context.remove(id)}>Confirmar remoção</button><button className="nodrag" onClick={() => setConfirmRemove(false)}>Manter</button></>
      : <button className="nodrag" onClick={() => setConfirmRemove(true)}>Remover</button>}<CardMenu items={cardMenu(context, id, setRenaming)}/></header>{ports}
    <textarea className="nodrag nowheel" value={text} onChange={e => setText(e.target.value)} placeholder="Nota em Markdown" aria-label="Conteúdo da nota"/>
    <footer><button className="nodrag" disabled={saving} onClick={() => void save()}>Salvar</button><small>{message}</small>{conflict && <button className="nodrag" onClick={() => void readCurrent()}>Ler revisão atual</button>}</footer>
  </article>
}
export function NoteNode({ id, data }: NodeProps) {
  return <NoteBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>}/>
}
