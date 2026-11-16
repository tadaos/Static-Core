import { useEffect, useRef, useState } from 'react'
import type { ComponentActionProposal } from '../../../packages/protocol/components'

// v2 V3 (§6.4 §22): the host's approval band over a component card, outside its iframe. Everything shown comes from
// main's proposal (never the page): who asked (the agent's card name, or "você"), the component, the action's label,
// the method and the path main built, each param with its declared label, free text verbatim in a mono block (React
// text, never HTML). One per card (the oldest first); Aprovar uma vez only after a short delay and never focused first,
// so a key already on its way cannot approve; Esc (focus moves into the band) and Negar deny.
export const BAND_ARM_MS = 700
export function ActionBand({ proposal, component, onApprove, onDeny }: {
  proposal: ComponentActionProposal
  component: string
  onApprove: () => Promise<unknown>
  onDeny: () => Promise<unknown>
}) {
  const box = useRef<HTMLDivElement>(null)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setArmed(false); setBusy(false)
    box.current?.focus()
    const timer = setTimeout(() => setArmed(true), BAND_ARM_MS)
    return () => clearTimeout(timer)
  }, [proposal.id])
  const run = (decide: () => Promise<unknown>) => { if (busy) return; setBusy(true); void decide().catch(() => {}).finally(() => setBusy(false)) }
  // A proposal from the iframe proves no gesture to the host: it is the component asking, never "você".
  const who = proposal.actor.kind === 'agent' ? proposal.actor.name || 'Um agente' : `O componente ${component} (a partir do card)`
  const stop = (event: { stopPropagation(): void }) => event.stopPropagation()
  return <div ref={box} className="action-band nodrag nowheel nokey" role="alertdialog" aria-label={`Aprovar ação: ${proposal.action.label}`} tabIndex={-1}
    data-action={proposal.action.key} onPointerDown={stop} onMouseDown={stop}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); run(onDeny) } }}>
    <p className="action-band-title"><strong>{who}</strong> pede: <strong>{proposal.action.label}</strong>{proposal.actor.kind === 'agent' ? <> em {component}</> : null}</p>
    {proposal.kind === 'note'
      ? <p className="action-band-request">Destino: o fim da nota <strong>{proposal.recipient}</strong>. Nada do que já está nela é substituído.</p>
      : proposal.kind === 'dispatch'
      ? <p className="action-band-request">Destino: o agente do card <strong>{proposal.recipient}</strong>, pelas mensagens do stcore.</p>
      : <p className="action-band-request"><code>{proposal.action.method} {proposal.action.origin}{proposal.action.path}</code></p>}
    <dl className="action-band-params">
      {Object.entries(proposal.params).map(([key, value]) => {
        const spec = proposal.labels[key]
        return <div key={key}><dt>{spec?.label ?? key}</dt>
          <dd>{spec?.type === 'text' ? <pre className="action-band-text">{String(value)}</pre> : <code>{typeof value === 'boolean' ? (value ? 'sim' : 'não') : value}</code>}</dd></div>
      })}
    </dl>
    <p className="action-band-note">Só envia se você aprovar. Uma vez; sem repetir sozinho.</p>
    <div className="action-band-buttons">
      <button type="button" onClick={() => run(onDeny)} disabled={busy}>Negar</button>
      <button type="button" className="primary" onClick={() => run(onApprove)} disabled={!armed || busy}>Aprovar uma vez</button>
    </div>
  </div>
}
