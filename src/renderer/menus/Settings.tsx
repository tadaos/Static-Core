import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { UsageProviderSetting, Workspace } from '../../../packages/protocol'
import { api } from '../api'
import { withoutNoteText } from '../note-layout'
import { PRESETS, applyTheme, loadTheme } from '../theme'
import { Modal } from './Modal'

// Configurações (spec §10): Temas and Conexões. Templates stay out (an open decision, §13). The theme
// editor opens its own dialog from here.
const TABS = [['themes', 'Temas'], ['connections', 'Conexões'], ['usage', 'Uso das IAs'], ['notifications', 'Notificações']] as const
type Tab = typeof TABS[number][0]
export function Settings({ workspace, onClose, onThemeEditor, onConnectionsChanged }: { workspace?: Workspace; onClose(): void; onThemeEditor(): void; onConnectionsChanged(workspaceId: string, layout: Workspace['layout']): void }) {
  const [tab, setTab] = useState<Tab>('themes')
  const [theme, setTheme] = useState(loadTheme)
  const tabs = useRef<(HTMLButtonElement | null)[]>([])
  // The prototype's layout (.sbox): the tabs in a 170 px column on the left, the open section on the right under its
  // name. Arrows (up/down, also left/right) move between the tabs (the focused one is selected), Home/End to the ends.
  const keys = (event: KeyboardEvent, at: number) => {
    const next = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : null
    if (next === null) return
    event.preventDefault(); const index = (next + TABS.length) % TABS.length
    setTab(TABS[index][0]); tabs.current[index]?.focus()
  }
  return <Modal label="Configurações" onClose={onClose} onSubmit={onClose}>
    <div role="tablist" aria-label="Seções das configurações" aria-orientation="vertical" className="settings-tabs">
      {TABS.map(([id, label], at) => <button key={id} type="button" role="tab" id={`settings-tab-${id}`} aria-controls={`settings-panel-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
        ref={element => { tabs.current[at] = element }} onClick={() => setTab(id)} onKeyDown={event => keys(event, at)}>{label}</button>)}
    </div>
    {tab === 'themes' && <div role="tabpanel" id="settings-panel-themes" aria-labelledby="settings-tab-themes" className="settings-panel">
      <h3 className="settings-title">Temas</h3>
      <div className="theme-cards">{PRESETS.map(preset => <button key={preset.name} type="button" className="theme-card" aria-pressed={theme.name === preset.name} onClick={() => { applyTheme(preset); setTheme(preset) }}
        style={{ background: preset.bg, color: preset.accent, borderColor: theme.name === preset.name ? preset.accent : undefined }}>
        <span>{preset.name}</span><i style={{ background: preset.accent }}/><i style={{ background: preset.accent2 }}/></button>)}</div>
      <div className="settings-row"><button type="button" onClick={onThemeEditor}>Editor de tema…</button></div>
    </div>}
    {tab === 'connections' && <div role="tabpanel" id="settings-panel-connections" aria-labelledby="settings-tab-connections" className="settings-panel">
      <h3 className="settings-title">Conexões</h3>
      <Connections workspace={workspace} onChanged={onConnectionsChanged}/>
    </div>}
    {tab === 'usage' && <div role="tabpanel" id="settings-panel-usage" aria-labelledby="settings-tab-usage" className="settings-panel">
      <h3 className="settings-title">Uso das IAs</h3>
      <UsageProviders/>
    </div>}
    {tab === 'notifications' && <div role="tabpanel" id="settings-panel-notifications" aria-labelledby="settings-tab-notifications" className="settings-panel">
      <h3 className="settings-title">Notificações</h3>
      <Notifications/>
    </div>}
    <div className="modal-actions"><button type="submit">Fechar</button></div>
  </Modal>
}

// U3: which AI CLIs the Uso das IAs component reads (the usage registry, preference kept in main, shared by every
// instance). Off: neither detected nor read.
function UsageProviders() {
  const [providers, setProviders] = useState<UsageProviderSetting[] | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { void api.usageProviders().then(setProviders, () => setError('Não foi possível ler as preferências.')) }, [])
  const toggle = (id: string, enabled: boolean) => {
    setError('')
    void api.usageProviderSet(id, enabled).then(setProviders, () => setError('A preferência não foi salva; nada mudou.'))
  }
  if (!providers) return error ? <p className="modal-error" role="alert">{error}</p> : <p>Carregando…</p>
  return <>{error && <p className="modal-error" role="alert">{error}</p>}
    <p>Quais CLIs de IA o componente Uso das IAs lê. Desligada, a CLI não é detectada nem consultada.</p>
    <ul className="settings-connections">{providers.map(provider => <li key={provider.id}>
      <label><input type="checkbox" checked={provider.enabled} onChange={event => toggle(provider.id, event.target.checked)}/> <b>{provider.name}</b></label>
    </li>)}</ul></>
}

// D2: the one preference of every system notification the app gives, kept in main.
function Notifications() {
  const [enabled, setEnabled] = useState<boolean | null>(null), [error, setError] = useState('')
  useEffect(() => { void api.notificationsEnabled().then(setEnabled, () => setError('Não foi possível ler a preferência.')) }, [])
  const toggle = (value: boolean) => { setError(''); void api.notificationsSet(value).then(setEnabled, () => setError('A preferência não foi salva; nada mudou.')) }
  return <>{error && <p className="modal-error" role="alert">{error}</p>}
    {enabled !== null && <label><input type="checkbox" checked={enabled} onChange={event => toggle(event.target.checked)}/> <b>Notificações do sistema</b></label>}
    <p>Avisa pelo Windows quando um agente espera a sua resposta fora da sua vista ou quando você pediu para ser avisado. Desligadas, tudo fica só na caixa de entrada.</p></>
}

// The current workspace's connections (5.34: each one is the whole permission between its two cards) and Remover,
// which takes the edge out of the saved layout; onChanged carries the new layout back to the app's state.
function Connections({ workspace, onChanged }: { workspace?: Workspace; onChanged(workspaceId: string, layout: Workspace['layout']): void }) {
  const [error, setError] = useState('')
  if (!workspace) return <p>Abra um projeto para ver suas conexões.</p>
  const title = (id: string) => String(workspace.layout.nodes.find(node => node.id === id)?.data.title ?? id)
  const edges = workspace.layout.edges
  if (!edges.length) return <p>Nenhuma conexão neste projeto. No canvas, arraste da alça de um card até outro card (ou use Conectar no menu do card) para ligar os dois; cards ligados interagem livremente.</p>
  const remove = (edgeId: string) => {
    const layout = { ...workspace.layout, edges: workspace.layout.edges.filter(edge => edge.id !== edgeId) }
    void api.saveLayout(workspace.id, withoutNoteText(layout)).then(() => onChanged(workspace.id, layout), failure => setError(String(failure)))
  }
  return <>{error && <p className="modal-error" role="alert">{error}</p>}
    <ul className="settings-connections">{edges.map(edge => <li key={edge.id}><b>{title(edge.source)} ↔ {title(edge.target)}</b>
      <small>Conectados: interagem livremente</small>
      <button type="button" aria-label={`Remover ${title(edge.source)} ↔ ${title(edge.target)}`} onClick={() => remove(edge.id)}>Remover</button></li>)}</ul></>
}
