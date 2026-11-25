import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ComponentCredentialInfo, ComponentGrant, ComponentStatus } from '../../../packages/protocol'
import { COMPONENT_MESSAGE_SEEN_LIMIT, componentSecretHelpUrl, type ComponentExposedView, type ComponentMessageSeen, type ComponentSecretsState, type ComponentSettingsState } from '../../../packages/protocol/components'
import { api } from '../api'
import { lineTime } from '../studio/preview'
import { CONNECTED_NOTE, NOT_LIVE, addSeen, messageStatusLabel, messagesLabel } from './component-exposed'
import { ExposedTable } from './ExposedTable'
import { settingDefaultLabel, settingDraft, settingsValues, type SettingDraft } from './component-settings'
import { Modal } from './Modal'
import { ActionGrantsSection } from './ActionGrants'
import { PRESET_NOTE, helpOpenFailure, presetDone, presetFailure } from './action-grants-view'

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
  storage: ['Armazenamento', 'Guardar dados deste componente neste projeto (até 1 MiB).'],
  dispatch: ['Entregar a agentes', 'Ver os terminais ligados a este card (nome e se estão ocupados) e propor um texto curto a um deles. Cada envio aparece numa faixa sobre o card e só é entregue se você aprovar.'],
  notes: ['Anexar a notas', 'Ver o nome das notas ligadas a este card e propor um texto para anexar ao fim de uma delas. Cada anexo aparece numa faixa sobre o card com a prévia exata e só é gravado se você aprovar; nada é substituído.'],
  usage: ['Uso das IAs', 'Ver plano e uso das suas CLIs de IA: nome, versão, plano, percentual usado e horário de reset. Nunca contas, e-mails nem credenciais.']
}
// labels: the manifest's secret labels by key (secret:<key> shows as its label).
export const capabilityLabel = (capability: string, labels: Record<string, string> = {}) => capability.startsWith('http:') ? `Rede: ${capability.slice(5)}`
  : capability.startsWith('open:') ? `Abrir links: ${capability.slice(5)}`
  : capability.startsWith('secret:') ? `Chave: ${labels[capability.slice(7)] ?? capability.slice(7)}`
  : capability.startsWith('action:') ? `Ação: ${capability.slice(7)}` : CAPABILITIES[capability]?.[0] ?? capability
// The revised promise (§6.4 §10, plan decision 5), word for word.
export const SECRET_PROMISE = 'O app não entrega a chave ao componente; o servidor da origem pode refleti-la na resposta.'
const describe = (capability: string) => capability.startsWith('http:') ? `Fazer requisições a ${capability.slice(5)}, sem os seus logins nem cookies; as respostas chegam ao componente.`
  : capability.startsWith('open:') ? `Abrir páginas de ${capability.slice(5)} no seu navegador quando você clicar num link do componente.`
  : capability.startsWith('secret:') ? `Enviar esta chave, definida em Chaves, nas requisições às origens dela. ${SECRET_PROMISE}`
  : capability.startsWith('action:') ? 'Deixar os agentes ligados, e o próprio componente quando você clica nele, proporem esta escrita declarada no manifesto. Cada uso aparece numa faixa sobre o card e só é enviado se você aprovar.' : CAPABILITIES[capability]?.[1] ?? ''
const KINDS = { 'jira-cloud': 'Jira Cloud', 'jira-dc': 'Jira Data Center' } as const
// What the Configurações and Chaves tabs say for each closed code (§6.4 §9 §10).
const valuesFailure = (error: unknown) => {
  const code = clean(error).match(/\bcomponent_[a-z_]+/)?.[0]
  if (code === 'component_manifest_invalid' || code === 'component_not_found') return 'O pacote do componente está ausente ou com o manifesto inválido; corrija-o no estúdio.'
  if (code === 'component_settings_quota') return 'As configurações passam de 4 KiB no total; encurte os textos.'
  if (code === 'component_settings_invalid') return 'Algum valor não serve para este manifesto (ele pode ter mudado); feche e abra de novo.'
  if (code === 'component_secret_invalid') return 'A chave tem até 8 KiB, sem quebras de linha nem caracteres de controle; numa chave em partes, preencha as obrigatórias, sem aspas nem barra invertida.'
  if (code === 'component_credential_unavailable') return 'O armazenamento seguro do sistema não está disponível; nada foi salvo.'
  return 'A operação falhou; nada mudou.'
}

export type ComponentDialogTab = 'grants' | 'settings' | 'secrets' | 'agents'
const TAB_LABELS: Record<ComponentDialogTab, string> = { grants: 'Permissões', settings: 'Configurações', secrets: 'Chaves', agents: 'Agentes' }
// A component's dialog (plan T7): Permissões, from a card with its live instance's proof frozen (§6.4, B2 part 2; only
// there), and Configurações and Chaves, by component and project with no proof: they open from the card's menu even
// when it failed or was cut off, and from the studio for the component being edited. Agentes (v1.2 §13, v1.3) only
// from a card (node): who is connected, what its live instance exposes and the messages agents sent to it.
// card: the card and its connected instance's status (none: no Permissões tab). node: the card's node, also without it.
export function ComponentDialog({ workspaceId, componentId, name, card, node, tab: initialTab, onClose }: {
  workspaceId: string; componentId: string; name: string; card?: { nodeId: string; initial: ComponentStatus }; node?: string; tab?: ComponentDialogTab; onClose(): void
}) {
  const tabs: ComponentDialogTab[] = [...(card ? ['grants' as const] : []), 'settings', 'secrets', ...(node ? ['agents' as const] : [])]
  const [tab, setTab] = useState<ComponentDialogTab>(initialTab && tabs.includes(initialTab) ? initialTab : tabs[0])
  const [credentials, setCredentials] = useState(false)
  const [labels, setLabels] = useState<Record<string, string>>({})
  const [refresh, setRefresh] = useState(0)
  // v1.3 (plan decision 7): Mensagens recebidas, watched for as long as this dialog is open (any tab) and kept only
  // here: they go when it closes. main sends only this node's, payloads already cut at 1 KiB.
  const [seen, setSeen] = useState<ComponentMessageSeen[]>([])
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const submit = useRef<() => void>(() => {})
  useEffect(() => {
    void api.componentSecretsState(workspaceId, componentId).then(state => setLabels(Object.fromEntries(state.secrets.map(each => [each.key, each.label]))), () => {})
  }, [workspaceId, componentId])
  useEffect(() => {
    if (!node) return
    let alive = true
    const off = api.onComponentMessagesSeen(next => { if (alive && next.workspaceId === workspaceId && next.nodeId === node) setSeen(current => addSeen(current, next.items)) })
    void api.componentMessagesWatch(workspaceId, node).catch(() => {})
    return () => { alive = false; off(); setSeen([]); void api.componentMessagesUnwatch(workspaceId, node).catch(() => {}) }
  }, [workspaceId, node])
  if (credentials) return <CredentialManager onBack={() => { setCredentials(false); setRefresh(value => value + 1) }}/>
  const keys = (event: KeyboardEvent, at: number) => {
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null
    if (next === null) return
    event.preventDefault(); const index = (next + tabs.length) % tabs.length
    setTab(tabs[index]); buttons.current[index]?.focus()
  }
  submit.current = tab === 'grants' ? onClose : () => {}
  return <Modal label={`Componente: ${name}`} onClose={onClose} onSubmit={() => submit.current()}>
    <div role="tablist" aria-label={`Seções de ${name}`} aria-orientation="vertical" className="settings-tabs">
      {tabs.map((id, at) => <button key={id} type="button" role="tab" id={`component-tab-${id}`} aria-controls={`component-panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        ref={element => { buttons.current[at] = element }} onClick={() => setTab(id)} onKeyDown={event => keys(event, at)}>{TAB_LABELS[id]}</button>)}
    </div>
    <div role="tabpanel" id={`component-panel-${tab}`} aria-labelledby={`component-tab-${tab}`} className="settings-panel">
      <h3 className="settings-title">{TAB_LABELS[tab]}</h3>
      {tab === 'grants' && card && <GrantsTab key={refresh} workspaceId={workspaceId} nodeId={card.nodeId} initial={card.initial} labels={labels} onCredentials={() => setCredentials(true)}/>}
      {tab === 'settings' && <SettingsTab workspaceId={workspaceId} componentId={componentId} submit={submit}/>}
      {tab === 'secrets' && <SecretsTab workspaceId={workspaceId} componentId={componentId} onLabels={setLabels}/>}
      {tab === 'agents' && node && <AgentsTab workspaceId={workspaceId} nodeId={node} seen={seen}/>}
    </div>
    <div className="modal-actions"><button type="button" onClick={onClose}>Concluir</button></div>
  </Modal>
}

// The card's permissions: each capability its manifest asks for is allowed or denied on its own, saved for this
// version of the component in this project. Main refuses once the instance changed. A denial or revocation cuts what
// is in flight. The credential profile (for recipes such as Jira) is chosen here, among the saved ones for its origins.
// Reopened after Credenciais (a new key), it reads the status again.
function GrantsTab({ workspaceId, nodeId, initial, labels, onCredentials }: { workspaceId: string; nodeId: string; initial: ComponentStatus; labels: Record<string, string>; onCredentials(): void }) {
  const proof = initial.proof
  const [status, setStatus] = useState(initial)
  const [problem, setProblem] = useState('')
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const run = async (action: () => Promise<ComponentStatus | void>) => {
    setBusy(true); setProblem('')
    try { const next = await action(); if (next) setStatus(next) } catch (error) {
      setProblem(failure(error)); if (clean(error).includes('component_document_changed')) setStale(true)
    } finally { setBusy(false) }
  }
  useEffect(() => { void run(() => api.componentStatus(workspaceId, nodeId, proof.instance)) }, [])
  const decide = (grant: ComponentGrant, allowed: boolean) => run(() => allowed ? api.componentAuthorize(workspaceId, nodeId, proof, grant.capability, true)
    : grant.decision === 'allowed' ? api.componentRevoke(workspaceId, nodeId, proof, grant.capability) : api.componentAuthorize(workspaceId, nodeId, proof, grant.capability, false))
  const network = status.grants.some(grant => grant.capability.startsWith('http:'))
  // W3 (decision 7): a factory package offers its preset in one click (main refuses any other package).
  const [factory, setFactory] = useState(false)
  const [preset, setPreset] = useState('')
  const [grantsKey, setGrantsKey] = useState(0)
  useEffect(() => { void api.componentsList().then(list => setFactory(!!list.find(each => each.id === proof.componentId)?.factory), () => {}) }, [proof.componentId])
  const applyPreset = () => run(async () => {
    try {
      const result = await api.componentPresetApply(workspaceId, nodeId, proof)
      setPreset(presetDone(result)); setGrantsKey(value => value + 1)
      return await api.componentStatus(workspaceId, nodeId, proof.instance)
    } catch (error) { setPreset(presetFailure(clean(error))) }
  })
  return <>
    {factory && <div className="component-preset">
      <button type="button" disabled={busy || stale} onClick={() => void applyPreset()}>Permitir o que o {status.name} precisa</button>
      <small>{PRESET_NOTE}</small>
      {preset && <small role="status">{preset}</small>}
    </div>}
    <p className="modal-note">Vale para esta versão do componente neste projeto; um manifesto novo pede de novo. Negar ou revogar corta na hora o que estiver em andamento.</p>
    {!status.grants.length && <p className="modal-note">Este componente não pede nenhuma capacidade.</p>}
    <ul className="component-grants" aria-label="Capacidades pedidas">
      {status.grants.map(grant => <li key={grant.capability} data-decision={grant.decision}>
        <div><strong>{capabilityLabel(grant.capability, labels)}</strong><small>{describe(grant.capability)}</small></div>
        <div className="component-grant-actions" role="group" aria-label={capabilityLabel(grant.capability, labels)}>
          <button type="button" aria-pressed={grant.decision === 'allowed'} disabled={busy || stale} onClick={() => void decide(grant, true)}>Permitir</button>
          <button type="button" aria-pressed={grant.decision === 'denied'} disabled={busy || stale} onClick={() => void decide(grant, false)}>{grant.decision === 'allowed' ? 'Revogar' : 'Negar'}</button>
        </div>
      </li>)}
    </ul>
    <ActionGrantsSection key={grantsKey} workspaceId={workspaceId} nodeId={nodeId} proof={proof} disabled={stale}/>
    {network && <label>Credencial (receitas como o Jira)
      <select aria-label="Credencial do componente" value={status.credential ?? ''} disabled={busy || stale || !status.credentials.length && !status.credential}
        onChange={event => void run(() => event.target.value ? api.componentCredential(workspaceId, nodeId, proof, event.target.value) : api.componentCredentialUnselect(workspaceId, nodeId, proof))}>
        <option value="">{status.credentials.length || status.credential ? 'Nenhuma' : 'Nenhuma credencial para estas origens'}</option>
        {status.credentials.map(each => <option key={each.ref} value={each.ref}>{each.label} · {each.origin}</option>)}
      </select></label>}
    {problem && <p className="modal-error" role="alert">{problem}</p>}
    {network && <div className="settings-row"><button type="button" disabled={stale} onClick={onCredentials}>Credenciais…</button></div>}
  </>
}

// The manifest's settings (§6.4 §9) for this project: one field per setting by type, its default shown; Salvar sends
// the whole set (Enter in a field too). No proof: it works with the card failing or cut off.
function SettingsTab({ workspaceId, componentId, submit }: { workspaceId: string; componentId: string; submit: { current: () => void } }) {
  const [state, setState] = useState<ComponentSettingsState | null>(null)
  const [drafts, setDrafts] = useState<Record<string, SettingDraft>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState(''), [saved, setSaved] = useState(false), [busy, setBusy] = useState(false)
  const load = (next: ComponentSettingsState) => { setState(next); setDrafts(Object.fromEntries(next.settings.map(setting => [setting.key, settingDraft(setting, next.values)]))) }
  useEffect(() => { void api.componentSettingsGet(workspaceId, componentId).then(load, error => setProblem(valuesFailure(error))) }, [workspaceId, componentId])
  const save = async () => {
    if (!state || busy) return
    const result = settingsValues(state.settings, drafts)
    setSaved(false)
    if (!result.ok) { setErrors(result.errors); setProblem(result.quota ? 'As configurações passam de 4 KiB no total; encurte os textos.' : 'Confira os campos marcados.'); return }
    setErrors({}); setProblem(''); setBusy(true)
    try { load(await api.componentSettingsSet(workspaceId, componentId, result.values)); setSaved(true) } catch (error) { setProblem(valuesFailure(error)) } finally { setBusy(false) }
  }
  submit.current = () => void save()
  const change = (key: string, value: SettingDraft) => { setDrafts(current => ({ ...current, [key]: value })); setSaved(false); setErrors(({ [key]: _, ...rest }) => rest) }
  if (!state) return problem ? <p className="modal-error" role="alert">{problem}</p> : <p className="modal-note">Lendo…</p>
  return <>
    <p className="modal-note">Valores deste componente neste projeto; o componente só os lê. Um campo igual ao padrão segue o padrão do manifesto.</p>
    {!state.settings.length && <p className="modal-note">Este componente não declara configurações.</p>}
    {state.settings.map(setting => {
      const draft = drafts[setting.key], error = errors[setting.key]
      const hint = `${setting.key} · ${settingDefaultLabel(setting)}${setting.required ? state.missing.includes(setting.key) ? ' · obrigatória, falta preencher' : ' · obrigatória' : ''}`
      return <div key={setting.key} className="component-setting" data-invalid={error ? true : undefined}>
        {setting.type === 'boolean'
          ? <label className="component-setting-check"><input type="checkbox" checked={draft === true} disabled={busy} onChange={event => change(setting.key, event.target.checked)}/>{setting.label}</label>
          : <label>{setting.label}
            {setting.type === 'select'
              ? <select value={String(draft)} disabled={busy} onChange={event => change(setting.key, event.target.value)}>
                {setting.default === undefined && <option value="">(nenhum)</option>}
                {setting.options.map(option => <option key={option} value={option}>{option}</option>)}
              </select>
              : <input value={String(draft)} disabled={busy} inputMode={setting.type === 'number' ? 'decimal' : undefined} maxLength={setting.type === 'text' ? 1024 : 64} aria-invalid={error ? true : undefined}
                onChange={event => change(setting.key, event.target.value)}/>}
          </label>}
        <small>{hint}</small>
        {error && <small className="modal-error">{error}</small>}
      </div>
    })}
    {problem && <p className="modal-error" role="alert">{problem}</p>}
    {saved && <p className="modal-note" role="status">Salvo. O componente recebe os valores novos.</p>}
    {state.settings.length > 0 && <div className="settings-row"><button type="submit" disabled={busy}>Salvar configurações</button></div>}
  </>
}

// The manifest's secrets (§6.4 §10) for this project: whether each is set, a write-only field (the value never comes
// back, the field empties once it is defined) and Remover. No proof. Using a key still needs Chave: <label> allowed
// in Permissões.
function SecretsTab({ workspaceId, componentId, onLabels }: { workspaceId: string; componentId: string; onLabels(labels: Record<string, string>): void }) {
  const [state, setState] = useState<ComponentSecretsState | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState(''), [done, setDone] = useState(''), [busy, setBusy] = useState(false)
  const load = (next: ComponentSecretsState) => { setState(next); onLabels(Object.fromEntries(next.secrets.map(each => [each.key, each.label]))) }
  useEffect(() => { void api.componentSecretsState(workspaceId, componentId).then(load, error => setProblem(valuesFailure(error))) }, [workspaceId, componentId])
  const run = async (key: string, action: () => Promise<ComponentSecretsState>, message: string) => {
    setBusy(true); setProblem(''); setDone('')
    try { load(await action()); setValues(current => Object.fromEntries(Object.entries(current).filter(([each]) => each !== key && !each.startsWith(`${key}\n`)))); setDone(message) } catch (error) { setProblem(valuesFailure(error)) } finally { setBusy(false) }
  }
  // T1, a secret in parts: one write-only field per part (draft key "<secret>\n<field>"); the host joins and checks them.
  const partsOf = (secret: ComponentSecretsState['secrets'][number]) => Object.fromEntries((secret.fields ?? []).map(field => [field.key, values[`${secret.key}\n${field.key}`] ?? '']))
  const ready = (secret: ComponentSecretsState['secrets'][number]) => secret.fields ? secret.fields.every(field => !field.required || (values[`${secret.key}\n${field.key}`] ?? '').trim()) : Boolean(values[secret.key])
  const define = (secret: ComponentSecretsState['secrets'][number]) => {
    if (!ready(secret)) return
    const value = secret.fields ? { parts: partsOf(secret) } : values[secret.key]
    void run(secret.key, () => api.componentSecretSet(workspaceId, componentId, secret.key, value), `${secret.label}: definida.`)
  }
  const field = (secret: ComponentSecretsState['secrets'][number], draft: string, label: string, placeholder: string) =>
    <input key={draft} type="password" autoComplete="new-password" spellCheck={false} aria-label={label} placeholder={placeholder}
      value={values[draft] ?? ''} disabled={busy} onChange={event => setValues(current => ({ ...current, [draft]: event.target.value }))}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); define(secret) } }}/>
  if (!state) return problem ? <p className="modal-error" role="alert">{problem}</p> : <p className="modal-note">Lendo…</p>
  return <>
    <p className="modal-note component-secret-promise">{SECRET_PROMISE} A chave fica cifrada pelo sistema e não é mostrada de novo; para usá-la, o componente precisa também da permissão Chave em Permissões.</p>
    {!state.secrets.length && <p className="modal-note">Este componente não declara chaves.</p>}
    <ul className="component-grants" aria-label="Chaves do componente">
      {state.secrets.map(secret => <li key={secret.key} data-decision={secret.set ? 'allowed' : 'undecided'}>
        <div><strong>{secret.label}</strong><small>{secret.key} · {secret.set ? 'definida' : secret.required ? 'obrigatória, não definida' : 'não definida'}</small>
          {secret.fields
            ? secret.fields.map(part => <label key={part.key} className="component-secret-part">{part.label}{part.required ? '' : ' (opcional)'}
              {field(secret, `${secret.key}\n${part.key}`, `${part.label} de ${secret.label}`, secret.set ? 'Novo valor (substitui o atual)' : 'Cole o valor')}
              {part.help && <HelpLink label={part.help.label} url={componentSecretHelpUrl(part.help.url, partsOf(secret))} onProblem={setProblem}/>}</label>)
            : field(secret, secret.key, `Valor de ${secret.label}`, secret.set ? 'Nova chave (substitui a atual)' : 'Cole a chave')}</div>
        <div className="component-grant-actions" role="group" aria-label={secret.label}>
          <button type="button" disabled={busy || !ready(secret)} onClick={() => define(secret)}>Definir</button>
          <button type="button" disabled={busy || !secret.set} onClick={() => void run(secret.key, () => api.componentSecretRemove(workspaceId, componentId, secret.key), `${secret.label}: removida.`)}>Remover</button>
          {(secret.legacy ?? []).map(from => <button key={from} type="button" disabled={busy} title={`Copia para ${secret.label} o valor salvo em ${from} e apaga ${from}`}
            onClick={() => void run(secret.key, () => api.componentSecretAdopt(workspaceId, componentId, secret.key, from), `${secret.label}: agora usa a chave de escrita já salva.`)}>Usar a chave de escrita já salva</button>)}
        </div>
      </li>)}
    </ul>
    {problem && <p className="modal-error" role="alert">{problem}</p>}
    {done && <p className="modal-note" role="status">{done}</p>}
  </>
}

// W3 (decision 8): a field's help link, filled by the host from what was typed (null: a part it needs is still empty);
// it opens in the system browser by the app's link path (https only, checked again in main).
function HelpLink({ label, url, onProblem }: { label: string; url: string | null; onProblem(text: string): void }) {
  return <button type="button" className="component-secret-help" disabled={!url} title={url ?? 'Preencha antes o campo de que o link precisa'}
    onClick={() => { if (url) void api.openNoteLink(url).then(result => { if (!result.ok) onProblem(helpOpenFailure(result.reason)) }, () => onProblem(helpOpenFailure('open-failed'))) }}>{label} ↗</button>
}

// Agentes (v1.3, plan decision 7): Conectados (one list: the same edge reads and writes), Exposto (what the card's live
// instance exposes, v1.2 §13) and Mensagens recebidas (the dialog's, newest first). The view is watched only while this
// tab is shown: main sends this node's new view at most twice a second, and stops when the tab or the dialog closes.
// Everything is text: names, values and payloads never become HTML.
function AgentsTab({ workspaceId, nodeId, seen }: { workspaceId: string; nodeId: string; seen: readonly ComponentMessageSeen[] }) {
  const [view, setView] = useState<ComponentExposedView | null>(null)
  const [problem, setProblem] = useState('')
  useEffect(() => {
    let alive = true
    const off = api.onComponentExposedChanged(next => { if (alive && next.workspaceId === workspaceId && next.nodeId === nodeId) setView(next) })
    void api.componentExposedGet(workspaceId, nodeId).then(next => { if (alive) setView(next) }, () => { if (alive) setProblem('Não foi possível ler o que o componente expõe; feche e abra de novo.') })
    return () => { alive = false; off(); void api.componentExposedUnwatch().catch(() => {}) }
  }, [workspaceId, nodeId])
  if (!view) return problem ? <p className="modal-error" role="alert">{problem}</p> : <p className="modal-note">Lendo…</p>
  return <>
    <section className="component-agents-section" aria-label="Conectados">
      <h4>Conectados</h4>
      <p className="modal-note">{CONNECTED_NOTE}</p>
      <div className="component-exposed-readers">
        {view.readers.length ? <ul aria-label="Agentes conectados">{view.readers.map(reader => <li key={reader.nodeId}>{reader.title || 'Terminal sem nome'}</li>)}</ul>
          : <small>Nenhum terminal ligado a este card. Ligue um por aresta para o agente dele ler e enviar mensagens.</small>}
        <small role="status">{messagesLabel(view.messages)}{view.messages?.description ? ` · ${view.messages.description}` : ''}</small>
      </div>
    </section>
    <section className="component-agents-section" aria-label="Exposto">
      <h4>Exposto</h4>
      <p className="modal-note">Valores que o componente publica com staticcore.expose, enquanto está aberto; são dados do componente, não instruções.</p>
      {view.instance === null ? <p className="modal-note" role="status">{NOT_LIVE}</p>
        : view.keys.length ? <ExposedTable keys={view.keys} label="Valores expostos"/>
          : <p className="modal-note">O componente ainda não expôs nada.</p>}
    </section>
    <section className="component-agents-section" aria-label="Mensagens recebidas">
      <h4>Mensagens recebidas</h4>
      <p className="modal-note">As últimas {COMPONENT_MESSAGE_SEEN_LIMIT} que os agentes conectados enviaram desde que este diálogo abriu; somem ao fechar. Entregue = o app passou ao componente, não que ele processou. O conteúdo é dado do agente, cortado em 1 KiB.</p>
      {seen.length ? <ol className="component-messages" aria-label="Mensagens recebidas">{seen.map((item, at) => <li key={`${item.at}:${at}`} data-status={item.status}>
        <div><strong>{item.agent.name || 'Agente sem nome'}</strong> <small>{item.agent.provider} · {lineTime(item.at)} · {item.kind === 'json' ? 'JSON' : 'texto'} · {messageStatusLabel(item)}{item.reason ? ` (${item.reason})` : ''}</small></div>
        <pre>{item.payload}</pre>
        {item.truncated && <small>… cortado em 1 KiB</small>}
      </li>)}</ol> : <p className="modal-note">Nenhuma mensagem desde que este diálogo abriu.</p>}
    </section>
  </>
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
