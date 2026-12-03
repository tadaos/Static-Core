import { useRef, useState } from 'react'
import type { FileComment, FileSelectionInput } from '../../../packages/protocol/file'
import { anchorLabel, anchorRefused, commentAuthor, commentDate, notesError, selectionLine } from './file-notes'

type Props = {
  comments: readonly FileComment[]
  // Where a new note goes: the preview's selection or the unit on screen; and the unit alone, when main refuses the
  // quote. Null when there is no original preview to anchor to (a proposal is shown, or no revision).
  target: FileSelectionInput | null
  unitOnly: FileSelectionInput | null
  blockedReason: string | null
  create(selection: FileSelectionInput, text: string): Promise<void>
  remove(id: string): Promise<void>
  open(comment: FileComment): void
  close(): void
  message(error: unknown): string
}

// The File card's Observações (F5; plano-arquivos, Desenho 7): a side panel over the preview with the notes in date
// order, each with author, date, place, quote and text (all as plain text: an agent's words are data, nothing in them
// becomes markup or a link). A click takes the preview to its place; "de versão anterior" marks a note of an older
// revision. The person adds one at the selection or the unit on screen, seeing the quote first, and removes one with
// a second click.
export function FileComments({ comments, target, unitOnly, blockedReason, create, remove, open, close, message }: Props) {
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ text: string; retryUnit: boolean } | null>(null)
  const [confirming, setConfirming] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const field = useRef<HTMLTextAreaElement>(null), closer = useRef<HTMLButtonElement>(null)
  const save = async (selection: FileSelectionInput) => {
    setSaving(true); setError(null)
    try {
      await create(selection, text.trim())
      setText(''); setStatus('Observação salva.')
    } catch (failure) {
      const raw = message(failure)
      setError({ text: `Não foi possível salvar: ${notesError(raw)}.`, retryUnit: anchorRefused(raw) && !!unitOnly && !!target?.anchor.quote })
    } finally { setSaving(false) }
  }
  const drop = async (id: string) => {
    setConfirming(null)
    // The buttons that had the focus are gone: the field takes it, or the panel's ✕ when the field is disabled.
    try { await remove(id); setStatus('Observação excluída.'); requestAnimationFrame(() => (field.current && !field.current.disabled ? field.current : closer.current)?.focus()) }
    catch (failure) { setStatus(`Não foi possível excluir: ${notesError(message(failure))}.`) }
  }
  return <aside className="file-comments nowheel nokey" aria-label="Observações"
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); if (confirming) setConfirming(null); else close() } }}>
    <header><span>Observações ({comments.length})</span><button type="button" ref={closer} aria-label="Fechar observações" onClick={close}>✕</button></header>
    <form className="file-comment-new" onSubmit={event => { event.preventDefault(); if (target && text.trim()) void save(target) }}>
      <p className="file-comment-target">{blockedReason ?? selectionLine(target)}</p>
      <textarea ref={field} aria-label="Nova observação" placeholder="Escreva uma observação" maxLength={2000} rows={3} value={text} disabled={!target}
        onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && target && text.trim()) { event.preventDefault(); void save(target) } }}/>
      <div className="file-comment-actions">
        <button type="submit" className="primary" disabled={!target || !text.trim() || saving}>{saving ? 'Salvando…' : 'Salvar observação'}</button>
        {error?.retryUnit && unitOnly && <button type="button" disabled={saving || !text.trim()} onClick={() => void save(unitOnly)}>Salvar só com {anchorLabel(unitOnly.anchor).toLowerCase()}</button>}
      </div>
      {error && <p className="file-comment-error" role="alert">{error.text}</p>}
    </form>
    <p className="file-comment-status" role="status">{status}</p>
    {comments.length ? <ol>{comments.map(comment => <li key={comment.id} className={comment.stale ? 'stale' : undefined}>
      <button type="button" className="file-comment-go" title="Ir a este ponto na prévia" onClick={() => open(comment)}>
        <small><strong>{commentAuthor(comment)}</strong> · {commentDate(comment.createdAt)} · {anchorLabel(comment.anchor)}{comment.stale ? <em> · de versão anterior</em> : null}</small>
        {comment.anchor.quote ? <q>{comment.anchor.quote}</q> : null}
        <span className="file-comment-text">{comment.text}</span>
      </button>
      {confirming === comment.id
        ? <span className="file-comment-confirm"><button type="button" className="danger" autoFocus onClick={() => void drop(comment.id)}>Confirmar exclusão</button><button type="button" onClick={() => setConfirming(null)}>Manter</button></span>
        : <button type="button" className="file-comment-delete" aria-label={`Excluir observação de ${commentAuthor(comment)}`} onClick={() => setConfirming(comment.id)}>Excluir</button>}
    </li>)}</ol> : <p className="file-comment-empty">Nenhuma observação ainda.</p>}
  </aside>
}
