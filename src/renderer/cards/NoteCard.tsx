import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { imageDataUrl, renderNoteMarkdown, toggleTask, type NoteImages, type NoteImageState } from './note-markdown'
import type { NodeProps } from '@xyflow/react'
import type { DesktopApi } from '../../../packages/protocol'
import { api } from '../api'
import { beforeClose } from '../before-close'
import { CardTitle } from '../card-title'
import { useCardMenu } from '../menus/CardToolbar'
import type { MenuEntry } from '../menus/ContextMenu'
import { CardHeader, Context, Ports, Shield, useDropTarget, type CardBodyProps } from './context'

export function NoteBody({ id, data, dropTarget, ports, active = true }: CardBodyProps) {
  const context = useContext(Context)
  const [text, setText] = useState(String(data.content ?? ''))
  const [revision, setRevision] = useState(Number(data.revision ?? 0))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [conflict, setConflict] = useState(false)
  const [renaming, setRenaming] = useState(false)
  // K1: Ler (rendered Markdown) or Editar (the textarea). A note with text opens in Ler, an empty one in Editar; the
  // choice is the note's own (data.mode). The first click only activates the card (A2a), never changes the mode.
  const [mode, setModeState] = useState<'read' | 'edit'>(data.mode === 'read' || data.mode === 'edit' ? data.mode : text ? 'read' : 'edit')
  const setMode = (next: 'read' | 'edit') => { setModeState(next); context.setNoteMode?.(id, next) }
  // Activated by its first click (A2a), a note in Editar is ready to type in, unless the click went to a control of the
  // card (its name field); deactivated, it lets the keys go. In Ler nothing takes the focus.
  const field = useRef<HTMLTextAreaElement>(null)
  const reader = useRef<HTMLDivElement>(null)
  const caretToEnd = useRef(false)
  useEffect(() => {
    if (!active) { field.current?.blur(); return }
    if (mode !== 'edit' || !field.current) return
    if (caretToEnd.current) { caretToEnd.current = false; const end = field.current.value.length; field.current.focus(); field.current.setSelectionRange(end, end) }
    else if (!field.current.closest('.card')?.contains(document.activeElement)) field.current.focus()
  }, [active, mode])
  // Saved by itself (D21, like the Maestri): 500 ms after the last key and when the note loses the focus; one save at a
  // time, the last text wins. A revision conflict stops it until Ler revisão atual.
  const textRef = useRef(text); textRef.current = text
  const revisionRef = useRef(revision); revisionRef.current = revision
  const savedText = useRef(text), chain = useRef(Promise.resolve()), timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const conflictRef = useRef(false); conflictRef.current = conflict
  const savingRef = useRef(false)
  const save = () => { clearTimeout(timer.current); chain.current = chain.current.then(async () => {
    const content = textRef.current
    if (content === savedText.current || conflictRef.current) return
    savingRef.current = true; setSaving(true)
    try { const result = await api.saveNote(context.workspace, id, content, revisionRef.current); savedText.current = content; revisionRef.current = result.revision; setRevision(result.revision); context.noteSaved(id, content, result.revision); setMessage(''); setConflict(false) }
    catch (error) { setMessage(String(error)); conflictRef.current = true; setConflict(true) }
    finally { savingRef.current = false; setSaving(false) }
  }) }
  const edit = (value: string) => { setText(value); clearTimeout(timer.current); timer.current = setTimeout(save, 500) }
  // The app closing waits for what was typed and for a save on its way, also of a note that just left the screen.
  useEffect(() => {
    const forget = beforeClose(() => { save(); return chain.current })
    return () => { clearTimeout(timer.current); if (textRef.current !== savedText.current) save(); void chain.current.finally(forget) }
  }, [])
  // A write from outside (the note_write tool, D22) replaces the text when nothing here is waiting to be saved. The main
  // process announces it on note:changed (onNoteChanged); a newer revision in the card's data is taken the same way.
  const scroll = useRef<{ top: number; atEnd: boolean } | null>(null)
  useLayoutEffect(() => {
    const body = reader.current, kept = scroll.current
    scroll.current = null
    if (body && kept) body.scrollTop = kept.atEnd ? body.scrollHeight : kept.top
  }, [text])
  // K3: a click on a task box flips only that marker of the text it was rendered from, through edit() and the same save
  // (revision CAS); refused in a conflict, while saving, or when the text or the revision changed since that render.
  const toggle = (shown: string, shownRevision: number, offset: number) => {
    if (conflictRef.current || savingRef.current) { setMessage('Marcação recusada: a nota está salvando ou em conflito.'); return }
    if (textRef.current !== shown || revisionRef.current !== shownRevision) { setMessage('Marcação recusada: a nota mudou; tente de novo.'); return }
    const next = toggleTask(shown, offset)
    if (next === null) { setMessage('Marcação recusada: o item não está mais nessa posição.'); return }
    textRef.current = next; edit(next); save()
  }
  // K4: Ctrl+click (or Ctrl+Enter) on an https link asks the main process to open it; a refusal shows in the footer.
  const openLink = (url: string) => {
    const why = { sender: 'pedido fora da janela principal', url: 'endereço não permitido', 'open-failed': 'o sistema não abriu o navegador' } as const
    api.openNoteLink(url).then(result => setMessage(result.ok ? '' : `Link não aberto: ${why[result.reason]}.`), error => setMessage(`Link não aberto: ${String(error)}`))
  }
  // K5: images shown on demand live only here, by URL; they are gone on reload and never enter the layout.
  const [images, setImages] = useState<ReadonlyMap<string, NoteImageState>>(new Map())
  const setImage = (url: string, state: NoteImageState | null) => setImages(previous => { const next = new Map(previous); if (state) next.set(url, state); else next.delete(url); return next })
  const imageReasons: Record<string, string> = {
    sender: 'pedido fora da janela principal', url: 'endereço não permitido', busy: 'outra imagem está sendo buscada; tente de novo',
    destination: 'destino não permitido (rede local ou privada)', redirect: 'o servidor redirecionou', http: 'o servidor recusou',
    type: 'não é PNG, JPEG, GIF ou WebP', size: 'imagem acima de 5 MiB', timeout: 'tempo esgotado (15 s)', network: 'falha de rede',
  }
  const noteImages: NoteImages = {
    state: url => images.get(url),
    hide: url => setImage(url, null),
    show: url => {
      setImage(url, { loading: true })
      api.loadNoteImage(url).then(
        result => setImage(url, result.ok ? (imageDataUrl(result.dataUrl) ? { dataUrl: result.dataUrl } : { error: 'Não exibida: resposta inválida.' }) : { error: `Não exibida: ${imageReasons[result.reason] ?? result.reason}.` }),
        error => setImage(url, { error: `Não exibida: ${String(error)}` }))
    },
  }
  const rendered = useMemo(() => mode === 'read' ? renderNoteMarkdown(text, offset => toggle(text, revision, offset), openLink, noteImages) : null, [mode, text, revision, images])
  const toRead = () => { save(); setMode('read') }
  const toEdit = () => { caretToEnd.current = true; setMode('edit') }
  const adopt = (content: string, next: number) => {
    if (next <= revisionRef.current || textRef.current !== savedText.current) return
    // In Ler the reading position survives the new text; at the end it stays at the end (a note agents append to).
    const body = reader.current
    if (body) scroll.current = { top: body.scrollTop, atEnd: body.scrollTop + body.clientHeight >= body.scrollHeight - 4 }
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
  const textEntries = (): MenuEntry[] => [{ label: 'Copiar conteúdo', disabled: !text, onSelect: () => void navigator.clipboard.writeText(text).catch(() => {}) }]
  const menu = useCardMenu({ id, title: String(data.title), active, end, onRename: () => setRenaming(true), own: textEntries })
  return <article className={`card note${dropTarget ? ' drop-target' : ''}`} data-color={typeof data.color === 'string' && data.color ? data.color : undefined}
    onContextMenu={event => menu.show(event, textEntries())}>
    {menu.element}
    <CardHeader id={id} title={String(data.title)} actions={menu.actions}><span className="card-icon" aria-hidden>≡</span><CardTitle title={String(data.title)} editing={renaming} onEditing={setRenaming} onRename={title => context.rename(id, title)}/> <button type="button" className="nodrag note-mode" aria-pressed={mode === 'edit'} title={mode === 'edit' ? 'Voltar a Ler (Esc)' : 'Editar (duplo clique no texto)'} onClick={() => mode === 'edit' ? toRead() : toEdit()}>{mode === 'edit' ? 'Ler' : 'Editar'}</button> <small className="card-state" title={conflict ? 'Conflito de revisão' : saving ? 'Salvando' : 'Salvo'}><i className={`state-dot tone-${conflict ? 'error' : saving ? 'progress' : 'ok'}`} aria-hidden/>r{revision}</small></CardHeader>{ports}
    <div className="card-body">{mode === 'edit'
      ? <textarea ref={field} className="nodrag nowheel" value={text} onChange={e => edit(e.target.value)} onBlur={save} placeholder="Nota em Markdown" aria-label="Conteúdo da nota"
          onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); toRead() } }}/>
      : <div ref={reader} className="note-md nodrag nowheel" tabIndex={0} aria-label="Nota (leitura)" onDoubleClick={event => { event.stopPropagation(); toEdit() }}>
          {text ? rendered : <p className="note-md-empty">Nota vazia. Duplo clique para editar.</p>}
        </div>}<Shield active={active}/></div>
    {(message || conflict) && <footer><small>{message}</small>{conflict && <button className="nodrag" onClick={() => void readCurrent()}>Ler revisão atual</button>}</footer>}
  </article>
}
export function NoteNode({ id, data, selected }: NodeProps) {
  return <NoteBody id={id} data={data} dropTarget={useDropTarget(id)} ports={<Ports/>} active={selected}/>
}
