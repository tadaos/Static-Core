import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ComponentCredentialInfo, ComponentGrant, ComponentStatus } from '../../../packages/protocol'
import { api } from '../api'
import { Modal } from './Modal'

const clean = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
const failure = (error: unknown) => {
  const text = clean(error)
  if (text.includes('component_document_changed')) return 'O componente mudou desde que este diálogo abriu (recarregou ou trocou de manifesto). Feche e abra de novo.'
  if (text.includes('component_credential_unavailable')) return 'O armazenamento seguro do sistema não está disponível ou a credencial não serve para este componente; nada foi salvo.'
  if (/ZodError|invalid|Invalid/.test(text)) return 'Confira os campos: o endereço é só a origem (https://empresa.atlassian.net) e Jira Cloud pede o e-mail.'
  return 'A operação falhou; nada mudou.'
}
const CAPABILITIES: Record<string, [string, string]> = {
  agents: ['Agentes', 'Ver os terminais deste projeto: nome, preset e se estão ocupados.'],
  context: ['Contexto dos agentes', 'Ver o estado de contexto de cada agente.'],
  git: ['Git', 'Ver a pasta do projeto e o histórico de commits.'],
  storage: ['Armazenamento', 'Guardar dados deste componente neste projeto (até 1 MiB).']
}
export const capabilityLabel = (capability: string) => capability.startsWith('http:') ? `Rede: ${capability.slice(5)}` : CAPABILITIES[capability]?.[0] ?? capability
const describe = (capability: string) => capability.startsWith('http:') ? `Fazer requisições a ${capability.slice(5)}, sem os seus logins nem cookies; as respostas chegam ao componente.` : CAPABILITIES[capability]?.[1] ?? ''
const KINDS = { 'jira-cloud': 'Jira Cloud', 'jira-dc': 'Jira Data Center' } as const

// A component card's permissions (§6.4, B2 part 2), opened from the card with the proof frozen (the instance the user is
// looking at): each capability its manifest asks for is allowed or denied on its own, saved for this version of the
// component in this project. Main refuses once the instance changed. A denial or revocation cuts what is in flight.
// The credential profile (for recipes such as Jira) is chosen here, among the saved ones for its origins.
export function ComponentGrants({ workspaceId, nodeId, initial, onClose }: { workspaceId: string; nodeId: string; initial: ComponentStatus; onClose(): void }) {
  const proof = initial.proof
  const [status, setStatus] = useState(initial)
  const [view, setView] = useState<'grants' | 'credentials'>('grants')
  const [problem, setProblem] = useState('')
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<ComponentStatus | void>) => {
    setBusy(true); setProblem('')
    try { const next = await action(); if (next) setStatus(next) } catch (error) {
      setProblem(failure(error)); if (clean(error).includes('component_document_changed')) setStale(true)
    } finally { setBusy(false) }
  }
  const decide = (grant: ComponentGrant, allowed: boolean) => run(() => allowed ? api.componentAuthorize(workspaceId, nodeId, proof, grant.capability, true)
    : grant.decision === 'allowed' ? api.componentRevoke(workspaceId, nodeId, proof, grant.capability) : api.componentAuthorize(workspaceId, nodeId, proof, grant.capability, false))
  const network = status.grants.some(grant => grant.capability.startsWith('http:'))
  const back = () => { setView('grants'); void run(() => api.componentStatus(workspaceId, nodeId, proof.instance)) }
  return createPortal(<div className="nokey nodrag nowheel">
    {view === 'grants' ? <Modal label={`Permissões: ${status.name}`} onClose={onClose} onSubmit={onClose}>
      <p className="modal-note">Vale para esta versão do componente neste projeto; um manifesto novo pede de novo. Negar ou revogar corta na hora o que estiver em andamento.</p>
      <ul className="component-grants" aria-label="Capacidades pedidas">
        {status.grants.map(grant => <li key={grant.capability} data-decision={grant.decision}>
          <div><strong>{capabilityLabel(grant.capability)}</strong><small>{describe(grant.capability)}</small></div>
          <div className="component-grant-actions" role="group" aria-label={capabilityLabel(grant.capability)}>
            <button type="button" aria-pressed={grant.decision === 'allowed'} disabled={busy || stale} onClick={() => void decide(grant, true)}>Permitir</button>
            <button type="button" aria-pressed={grant.decision === 'denied'} disabled={busy || stale} onClick={() => void decide(grant, false)}>{grant.decision === 'allowed' ? 'Revogar' : 'Negar'}</button>
          </div>
        </li>)}
      </ul>
      {network && <label>Credencial (receitas como o Jira)
        <select aria-label="Credencial do componente" value={status.credential ?? ''} disabled={busy || stale || !status.credentials.length && !status.credential}
          onChange={event => void run(() => event.target.value ? api.componentCredential(workspaceId, nodeId, proof, event.target.value) : api.componentCredentialUnselect(workspaceId, nodeId, proof))}>
          <option value="">{status.credentials.length || status.credential ? 'Nenhuma' : 'Nenhuma credencial para estas origens'}</option>
          {status.credentials.map(each => <option key={each.ref} value={each.ref}>{each.label} · {each.origin}</option>)}
        </select></label>}
      {problem && <p className="modal-error" role="alert">{problem}</p>}
      <div className="modal-actions">{network && <button type="button" disabled={stale} onClick={() => { setProblem(''); setView('credentials') }}>Credenciais…</button>}<button type="submit">Concluir</button></div>
    </Modal> : <CredentialManager onBack={back}/>}
  </div>, document.body)
}

// The user's credential profiles (B2(d)): created here, kept encrypted by main (safeStorage); the token is never shown
// again, only its label, origin and kind. Deleting one takes it from every component that used it.
// back: Voltar from a component's permissions, Fechar from the components menu.
export function CredentialManager({ onBack, back = 'Voltar' }: { onBack(): void; back?: string }) {
  const [list, setList] = useState<ComponentCredentialInfo[]>([])
  const [form, setForm] = useState({ label: '', origin: '', kind: 'jira-cloud' as keyof typeof KINDS, email: '', token: '' })
  const [deleting, setDeleting] = useState<string | null>(null)
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => api.credentialsList().then(setList, error => setProblem(failure(error)))
  useEffect(() => { void load() }, [])
  const field = (name: keyof typeof form) => (event: { target: { value: string } }) => setForm(value => ({ ...value, [name]: event.target.value }))
  const create = async () => {
    setBusy(true); setProblem('')
    try {
      await api.credentialsCreate({ label: form.label.trim(), origin: form.origin.trim().replace(/\/+$/, ''), kind: form.kind, ...(form.kind === 'jira-cloud' ? { email: form.email.trim() } : {}), token: form.token })
      setForm(value => ({ ...value, label: '', origin: '', email: '', token: '' })); await load()
    } catch (error) { setProblem(failure(error)) } finally { setBusy(false) }
  }
  const remove = async (ref: string) => {
    setBusy(true); setProblem('')
    try { await api.credentialsDelete(ref); setDeleting(null); await load() } catch (error) { setProblem(failure(error)) } finally { setBusy(false) }
  }
  return <Modal label="Credenciais" onClose={onBack} onSubmit={() => void create()}>
    <ul className="credential-list" aria-label="Credenciais salvas">
      {!list.length && <li className="modal-note">Nenhuma credencial salva.</li>}
      {list.map(each => <li key={each.ref}><div><strong>{each.label}</strong><small>{each.origin} · {KINDS[each.kind]}</small></div>
        {deleting === each.ref ? <button type="button" disabled={busy} onClick={() => void remove(each.ref)}>Confirmar: apagar {each.label}</button>
          : <button type="button" disabled={busy} onClick={() => setDeleting(each.ref)}>Apagar {each.label}</button>}</li>)}
    </ul>
    <label>Nome<input aria-label="Nome da credencial" value={form.label} maxLength={128} onChange={field('label')}/></label>
    <label>Endereço<input aria-label="Endereço da credencial" className="mono" value={form.origin} placeholder="https://empresa.atlassian.net" onChange={field('origin')}/></label>
    <label>Tipo<select aria-label="Tipo da credencial" value={form.kind} onChange={field('kind')}>{Object.entries(KINDS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
    {form.kind === 'jira-cloud' && <label>E-mail<input aria-label="E-mail da credencial" type="email" value={form.email} onChange={field('email')}/></label>}
    <label>Token<input aria-label="Token da credencial" type="password" autoComplete="off" value={form.token} onChange={field('token')}/></label>
    <p className="modal-note">O token fica cifrado pelo sistema e não é mostrado de novo; só o app o usa, e nunca o entrega ao componente.</p>
    {problem && <p className="modal-error" role="alert">{problem}</p>}
    <div className="modal-actions"><button type="button" onClick={onBack}>{back}</button>
      <button type="submit" disabled={busy || !form.label.trim() || !form.origin.trim() || !form.token || form.kind === 'jira-cloud' && !form.email.trim()}>Salvar credencial</button></div>
  </Modal>
}
