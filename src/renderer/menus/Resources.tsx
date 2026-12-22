import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ResourceSample, ResourceUsage } from '../../../packages/protocol/resources'
import { api } from '../api'
import { canUnload, unloadCard, unloaded } from '../unload'
import { Modal } from './Modal'
import './resources.css'

const TYPES: Record<string, string> = { terminal: 'Terminal', agent: 'Agente', portal: 'Portal', component: 'Componente', file: 'Arquivo' }
const number = (value: number, digits: number) => value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
export const cpuText = (usage: ResourceUsage | null) => !usage || usage.cpu === null ? '—' : `${number(usage.cpu, 1)}%`
export const memoryText = (usage: ResourceUsage | null) => !usage ? '—' : usage.bytes >= 1024 ** 3 ? `${number(usage.bytes / 1024 ** 3, 2)} GB` : `${number(usage.bytes / 1024 ** 2, 0)} MB`
const Usage = ({ usage }: { usage: ResourceUsage | null }) => <><td>{cpuText(usage)}</td><td>{memoryText(usage)}</td></>

// Recursos (F2): what each card's processes use, by workspace, and Descarregar (F1). Read only while it is open: the
// second reading soon after the first (CPU is the difference between two), then every 5 s.
export function Resources({ onClose, onShow }: { onClose(): void; onShow(workspace: string, nodeId: string): void }) {
  const [sample, setSample] = useState<ResourceSample | null>(null)
  const [error, setError] = useState(''), [refused, setRefused] = useState<string[]>([])
  const off = useSyncExternalStore(unloaded.subscribe, unloaded.all)
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined
    const read = async (next: number) => {
      try { const result = await api.resources(); if (alive) { setSample(result); setError('') } }
      catch { if (alive) setError('Não foi possível medir os processos.') }
      if (alive) timer = setTimeout(() => void read(5000), next)
    }
    void read(1000)
    return () => { alive = false; clearTimeout(timer) }
  }, [])
  const unload = async (workspace: string, cards: { id: string; title: string }[], until: 'return' | 'click') => {
    const reasons = await Promise.all(cards.map(async card => {
      const reason = await unloadCard(workspace, card.id, until).catch(() => 'não foi possível verificar o card')
      return reason && `${card.title}: ${reason}.`
    }))
    setRefused(reasons.filter(reason => reason !== null))
  }
  return <Modal label="Recursos" onClose={onClose} onSubmit={onClose}>
    {error && <p className="modal-error" role="alert">{error}</p>}
    {refused.length > 0 && <p className="modal-warning" role="status">Continua carregado — {refused.join(' ')}</p>}
    {!sample ? !error && <p>Medindo…</p> : <div className="resources"><table>
      <thead><tr><th>Card</th><th>PID</th><th title="Porcentagem da máquina inteira">CPU</th><th title="Memória privada dos processos">RAM</th><th/></tr></thead>
      <tbody>
        <tr className="resources-sum"><th scope="row">staticCore (total)</th><td/><Usage usage={sample.total}/><td/></tr>
        <tr><td>Processo principal</td><td/><Usage usage={sample.main}/><td/></tr>
        <tr><td>Interface</td><td/><Usage usage={sample.renderer}/><td/></tr>
        <tr><td title="GPU, rede, motor de agentes e outros processos do app">Outros processos</td><td/><Usage usage={sample.other}/><td/></tr>
      </tbody>
      {sample.workspaces.map(workspace => {
        const loaded = workspace.cards.filter(card => canUnload(card.type) && !off.has(card.id))
        return <tbody key={workspace.id}>
          <tr className="resources-sum"><th scope="row">{workspace.name}</th><td/><Usage usage={workspace.usage}/>
            <td>{loaded.length > 0 && <button type="button" title="Portais, componentes e arquivos deste workspace; voltam ao reaparecer na tela. O que foi digitado numa página e não salvo se perde" onClick={() => void unload(workspace.id, loaded, 'return')}>Descarregar workspace</button>}</td></tr>
          {workspace.cards.map(card => <tr key={card.id}>
            <td><button type="button" className="resources-card" title="Ir para o card" onClick={() => onShow(workspace.id, card.id)}>{card.title}</button> <small>{TYPES[card.type] ?? card.type}{card.shared && ' · processo compartilhado'}</small></td>
            {card.type === 'agent' && !card.pids.length ? <td colSpan={3} title="Sem sessão aberta: nenhum processo rodando">ocioso</td> : <><td title={card.pids.join(', ')}>{off.has(card.id) || !card.pids.length ? '—' : card.pids.length > 1 ? `${card.pids[0]} +${card.pids.length - 1}` : card.pids[0]}</td>
            <Usage usage={off.has(card.id) ? null : card.usage}/></>}
            <td>{canUnload(card.type) && (off.has(card.id)
              ? <button type="button" onClick={() => unloaded.load(card.id)}>Recarregar</button>
              : <button type="button" onClick={() => void unload(workspace.id, [card], 'click')}>Descarregar</button>)}</td>
          </tr>)}
        </tbody>
      })}
    </table></div>}
    <div className="modal-actions"><button type="submit">Fechar</button></div>
  </Modal>
}
