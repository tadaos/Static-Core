import { useEffect, useState } from 'react'
import type { FileAgentRequestPreviewInput, FileAgentRequestState, FileAgentTarget, FileAskAgentInput, FileSelectionInput } from '../../../packages/protocol/file'
import { anchorRefused, notesError, selectionLine } from './file-notes'

type Ask = Omit<FileAgentRequestPreviewInput, 'workspaceId' | 'nodeId'>
type Props = {
  targets(): Promise<FileAgentTarget[]>
  // The selection or the unit on screen of the original's preview (null: none, or a proposal is shown), and the unit alone.
  selection: FileSelectionInput | null
  unitOnly: FileSelectionInput | null
  preview(input: Ask): Promise<{ body: string; hash: string }>
  send(input: Omit<FileAskAgentInput, 'workspaceId' | 'nodeId'>): Promise<FileAgentRequestState>
  onSent(state: FileAgentRequestState, agent: string): void
  close(): void
  message(error: unknown): string
}

// "Pedir ao <agente>…" (F5; plano-arquivos, Desenho 6): pick a linked agent, write the request, choose whether the
// selected point goes with it, see main's exact message, then send it through the normal queue. Any change after the
// preview needs a new one (main also refuses a send whose preview hash differs).
export function FileAsk({ targets, selection, unitOnly, preview, send, onSent, close, message }: Props) {
  const [agents, setAgents] = useState<FileAgentTarget[] | null>(null)
  const [chosen, setChosen] = useState('')
  const [text, setText] = useState('')
  const [withPoint, setWithPoint] = useState(true)
  const [onlyUnit, setOnlyUnit] = useState(false)
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [shown, setShown] = useState<{ body: string; hash: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ text: string; anchor: boolean } | null>(null)
  useEffect(() => {
    let alive = true
    void targets().then(list => { if (!alive) return; setAgents(list); setChosen(current => list.some(agent => key(agent) === current) ? current : list[0] ? key(list[0]) : '') },
      failure => { if (alive) { setAgents([]); setError({ text: notesError(message(failure)), anchor: false }) } })
    return () => { alive = false }
  }, [])
  const agent = agents?.find(item => key(item) === chosen)
  const point = withPoint ? (onlyUnit ? unitOnly : selection) : null
  // Anything that changes the message drops the preview the person saw.
  useEffect(() => { setShown(null) }, [chosen, text, withPoint, onlyUnit, point?.revision, point?.anchor.number, point?.anchor.quote])
  const input = (): Ask | null => agent && text.trim() ? {
    target: { nodeId: agent.nodeId, agentId: agent.agentId, generation: agent.generation }, requestId, text: text.trim(), ...(point ? { selection: point } : {})
  } : null
  const run = async (step: () => Promise<void>) => {
    setBusy(true); setError(null)
    try { await step() } catch (failure) {
      const raw = message(failure)
      if (raw.trim() === 'file_request_changed') setShown(null)
      setError({ text: `${notesError(raw)}.`, anchor: anchorRefused(raw) })
    } finally { setBusy(false) }
  }
  const look = () => { const ask = input(); if (ask) void run(async () => setShown(await preview(ask))) }
  const go = () => {
    const ask = input()
    if (!ask || !shown || !agent) return
    void run(async () => {
      const state = await send({ ...ask, previewHash: shown.hash })
      onSent(state, agent.name)
      setText(''); setShown(null); setRequestId(crypto.randomUUID())
    })
  }
  return <section className="file-ask nowheel nokey" aria-label="Pedir ao agente"
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
    <header><span>Pedir ao agente</span><button type="button" aria-label="Fechar pedido" onClick={close}>✕</button></header>
    {agents === null ? <p className="file-ask-note">Procurando agentes ligados…</p>
      : !agents.length ? <p className="file-ask-note">Nenhum agente ativo ligado a este card. Conecte um Terminal com Claude ou Codex, ou um card de agente, e tente de novo.</p>
      : <>
        <label className="file-ask-row">Agente<select value={chosen} onChange={event => setChosen(event.target.value)}>
          {agents.map(item => <option key={key(item)} value={key(item)}>{item.name}</option>)}</select></label>
        <textarea aria-label={`O que pedir a ${agent?.name ?? 'o agente'}`} placeholder="O que você quer que o agente faça?" rows={3} maxLength={4000} value={text} autoFocus onChange={event => setText(event.target.value)}/>
        <label className="file-ask-row"><input type="checkbox" checked={withPoint} disabled={!selection} onChange={event => setWithPoint(event.target.checked)}/>
          <span>Incluir {selection ? selectionLine(onlyUnit ? unitOnly : selection) : 'o ponto do arquivo (volte ao Original para escolher)'}</span></label>
        {error?.anchor && withPoint && !onlyUnit && unitOnly && <button type="button" onClick={() => setOnlyUnit(true)}>Enviar só com a unidade, sem o trecho</button>}
        <div className="file-ask-actions">
          <button type="button" disabled={busy || !input()} onClick={look}>{shown ? 'Ver de novo' : 'Ver mensagem'}</button>
          <button type="button" className="primary" disabled={busy || !shown} title={shown ? undefined : 'Veja a mensagem antes de enviar'} onClick={go}>{busy ? 'Aguarde…' : `Enviar a ${agent?.name ?? 'agente'}`}</button>
        </div>
        {shown && <figure className="file-ask-preview"><figcaption>Será enviado exatamente isto:</figcaption><pre tabIndex={0}>{shown.body}</pre></figure>}
      </>}
    {error && <p className="file-ask-error" role="alert">{error.text}</p>}
  </section>
}
const key = (agent: FileAgentTarget) => `${agent.nodeId}:${agent.agentId}:${agent.generation}`
