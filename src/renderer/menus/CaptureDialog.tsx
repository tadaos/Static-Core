import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { DeliveryBinding } from '../../../packages/protocol'
import { api } from '../api'
import { Modal } from './Modal'

// Dev only (6.2 real fixtures): main reads the card's agent screen twice, keeps only the allowlisted readiness chrome
// and shows it here; nothing is saved until the user confirms this preview (its digest). The version is the one the
// user read from the CLI; main fixes where the file goes. Nothing is typed into the agent. The diagnostic capture (5.8)
// takes the screen even when the agent is not ready (a footer the adapter rejects): same sanitized preview and
// confirmation, saved as diagnostic only, never as readiness evidence.
export function CaptureDialog({ binding, diagnostic = false, onClose }: { binding: DeliveryBinding; diagnostic?: boolean; onClose(): void }) {
  const [version, setVersion] = useState('')
  const [captured, setCaptured] = useState<{ captureId: string; digest: string; preview: string } | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<void>) => { setBusy(true); setMessage(''); try { await action() } catch (error) { setMessage(String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')) } finally { setBusy(false) } }
  const capture = () => run(async () => { const { captureId, digest, preview } = await api.captureDelivery({ workspaceId: binding.workspaceId, nodeId: binding.nodeId, binding, version: version.trim(), ...(diagnostic ? { diagnostic: true } : {}) }); setCaptured({ captureId, digest, preview }) })
  const save = () => run(async () => { const { filename } = await api.saveDeliveryCapture({ captureId: captured!.captureId, confirmed: true, digest: captured!.digest }); setCaptured(null); setMessage(`Fixture salva: ${filename}`) })
  // Opened from a card: out of the canvas's transform (portal), its keys its own (React events still bubble to the node).
  return createPortal(<div className="nokey nodrag nowheel"><Modal label={diagnostic ? 'Captura diagnóstica' : 'Capturar fixture de entrega'} onClose={onClose} onSubmit={() => void (captured ? save() : capture())}>
    {diagnostic
      ? <p className="modal-warning">Captura a tela como está, mesmo com o agente não pronto. Não valida entrega: serve só para diagnóstico.</p>
      : <p className="modal-note">Deixe o agente parado com a caixa vazia. Só o contorno de prontidão é guardado; o histórico é apagado.</p>}
    <label>Versão do CLI<input aria-label="Versão do CLI" className="mono" value={version} placeholder="2.1.306" disabled={!!captured} onChange={event => setVersion(event.target.value)}/></label>
    {captured && <><pre className="capture-preview" aria-label="Prévia sanitizada">{captured.preview}</pre><p className="modal-note">sha256 {captured.digest.slice(0, 16)}…</p></>}
    {message && <p className={message.startsWith('Fixture salva') ? 'modal-note' : 'modal-error'} role="alert">{message}</p>}
    <div className="modal-actions"><button type="button" onClick={onClose}>Fechar</button>
      {captured ? <><button type="button" disabled={busy} onClick={() => setCaptured(null)}>Descartar</button><button type="submit" disabled={busy}>Salvar esta prévia</button></>
        : <button type="submit" disabled={busy || !version.trim()}>Capturar</button>}</div>
  </Modal></div>, document.body)
}
