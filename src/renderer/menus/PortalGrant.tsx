import { Modal } from './Modal'

// The identity warning before a terminal may drive a Portal (§6.3, B3.3b). It opens with the proof already frozen (the
// agent and the Portal page the user is looking at): Permitir grants exactly those, and a change since is refused by main.
export function PortalGrant({ origin, portal, onAnswer }: { origin: string; portal: string; onAnswer(allowed: boolean): void }) {
  return <Modal label="Dirigir o Portal" onClose={() => onAnswer(false)} onSubmit={() => onAnswer(true)}>
    <p><strong>{origin}</strong> vai poder dirigir o Portal <strong>{portal}</strong>: abrir endereços, ler, clicar e digitar na página.</p>
    <p className="modal-warning" role="note">O agente age com os seus logins deste projeto: pode enviar formulários e comprar.</p>
    <p>Vale só para o agente que está no terminal agora e para esta página aberta; um novo agente, ou o Portal reaberto, pede de novo. Interromper, no Portal, revoga.</p>
    <div className="modal-actions"><button type="button" onClick={() => onAnswer(false)}>Cancelar</button><button type="submit">Permitir</button></div>
  </Modal>
}
