import { useEffect, useRef, useState } from 'react'
import type { FileState } from '../../../packages/protocol/file'
import { OUTDATED_TEXT, RECALCULATE_TEXT, changesLine, proposalOutcome, proposalOutdated, proposalTitle, type ProposalAction, type ProposalResult, type ProposalView, type Tone } from './file-state'

type Props = {
  proposals: readonly ProposalView[]
  revision: FileState['revision']
  // Which source the preview shows: the original (null) or a proposal's id.
  shown: string | null
  onShow(proposal: string | null): void
  // Main's answer; null when the person cancelled (a dialog closed). A rejection is shown with its message.
  act(action: ProposalAction, proposal: ProposalView): Promise<ProposalResult | null>
  // The IPC error as the person reads it.
  message(error: unknown): string
  // F6: a changed cell of an XLSX proposal clicked: the card shows that proposal and goes to the cell.
  onCell?(proposal: string, sheet: string, cell: string): void
}

// The File card's band of pending edit proposals (F4; plano-arquivos, Desenho 5): who proposed and what, a warning when
// the original changed after the agent's copy, Original/Proposta for the preview, and the three actions. Descartar asks
// once more in place (as Remover in the card's menu). The line after an action is a live status; a discard moves the
// focus to it, since the buttons that had it are gone.
export function FileProposals({ proposals, revision, shown, onShow, act, message, onCell }: Props) {
  const [confirming, setConfirming] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<{ text: string; tone: Tone } | null>(null)
  const box = useRef<HTMLElement>(null), status = useRef<HTMLParagraphElement>(null)
  // Clearing the line with no proposal left unmounts the band: the focus inside it goes to the card's node first
  // (never to the page's body).
  const last = useRef(proposals.length); last.current = proposals.length
  const dismiss = () => {
    const element = box.current
    if (!last.current && element?.contains(document.activeElement)) element.closest<HTMLElement>('.react-flow__node, .card')?.focus()
    setOutcome(null)
  }
  useEffect(() => {
    if (outcome?.tone !== 'ok') return
    const timer = setTimeout(dismiss, 8000)
    return () => clearTimeout(timer)
  }, [outcome])
  if (!proposals.length && !outcome) return null
  const focusDiscard = (id: string) => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-discard="${CSS.escape(id)}"]`)?.focus())
  const keep = (id: string) => { setConfirming(null); focusDiscard(id) }
  const run = async (action: ProposalAction, proposal: ProposalView) => {
    setConfirming(null); setBusy(proposal.id)
    let result: ProposalResult | null
    try { result = await act(action, proposal) } catch (error) { result = { ok: false, message: message(error) } }
    setBusy(null)
    if (!result) return
    setOutcome(proposalOutcome(action, result))
    if (!result.ok || action === 'open') return
    if (shown === proposal.id) onShow(null)
    requestAnimationFrame(() => status.current?.focus())
  }
  return <section ref={box} className="file-proposals nodrag nowheel nokey" aria-label="Propostas de edição"
    onKeyDown={event => { if (event.key === 'Escape' && confirming) { event.stopPropagation(); keep(confirming) } }}>
    {proposals.length > 0 && <div className="file-source" role="group" aria-label="Mostrar na prévia">
      <button type="button" aria-pressed={shown === null} onClick={() => onShow(null)}>Original</button>
      {proposals.map(proposal => <button type="button" key={proposal.id} aria-pressed={shown === proposal.id} onClick={() => onShow(proposal.id)}>{proposalTitle(proposal)}</button>)}
    </div>}
    {proposals.map(proposal => {
      const title = proposalTitle(proposal), waiting = busy !== null
      return <div key={proposal.id} className="file-proposal" role="group" aria-label={title}>
        <p className="file-proposal-title" title={proposal.summary || undefined}><strong>{title}</strong>{proposal.summary ? <span>{proposal.summary}</span> : null}</p>
        {proposalOutdated(proposal, revision) && <p className="file-proposal-outdated" role="note">{OUTDATED_TEXT}</p>}
        {proposal.changes && <details className="file-cell-changes" open={proposal.changes.length <= 5}>
          <summary>{changesLine(proposal.changes.length, proposal.changesTotal ?? proposal.changes.length)}</summary>
          <ol>{proposal.changes.map(change => <li key={`${change.sheet}!${change.cell}`}>
            <button type="button" title="Mostrar a proposta na prévia, nesta célula" onClick={() => onCell?.(proposal.id, change.sheet, change.cell)}>
              <strong>{change.sheet}!{change.cell}</strong>
              <span className="file-cell-before"><small>antes</small> {change.before}</span>
              <span className="file-cell-after"><small>depois</small> {change.after}</span>
              {change.recalculate && <em className="file-cell-recalc">{RECALCULATE_TEXT}</em>}
            </button>
          </li>)}</ol>
        </details>}
        <div className="file-proposal-actions">
          <button type="button" className="primary" disabled={waiting} title="Grava a proposta num arquivo novo ao lado do original. O original não muda." onClick={() => void run('save', proposal)}>Salvar como cópia…</button>
          <button type="button" disabled={waiting} title="Abre uma cópia temporária só leitura no aplicativo padrão (fora do isolamento da prévia)" onClick={() => void run('open', proposal)}>Abrir proposta no aplicativo</button>
          {confirming === proposal.id
            ? <><button type="button" className="danger" autoFocus disabled={waiting} onClick={() => void run('discard', proposal)}>Confirmar descarte</button><button type="button" onClick={() => keep(proposal.id)}>Manter</button></>
            : <button type="button" data-discard={proposal.id} disabled={waiting} title="Apaga esta proposta. O original não muda." onClick={() => setConfirming(proposal.id)}>Descartar</button>}
        </div>
      </div>
    })}
    <p ref={status} tabIndex={-1} className={`file-proposal-outcome${outcome ? ` tone-${outcome.tone}` : ''}`} role="status">
      {outcome && <>{outcome.text}<button type="button" aria-label="Fechar aviso" onClick={dismiss}>✕</button></>}
    </p>
  </section>
}
