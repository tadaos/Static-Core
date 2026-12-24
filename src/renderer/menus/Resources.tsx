import { Fragment, useEffect, useState, useSyncExternalStore } from 'react'
import type { ResourceCard, ResourceSample, ResourceUsage } from '../../../packages/protocol/resources'
import { api } from '../api'
import { conversations, useWorkspaceConversations } from '../engine/conversations'
import { canUnload, unloadCard, unloaded } from '../unload'
import { CONVERSATION_STATES, atWork, conversationTitle } from './conversations-view'
import { Modal } from './Modal'
import './resources.css'

const TYPES: Record<string, string> = { terminal: 'Terminal', agent: 'Agente', portal: 'Portal', component: 'Componente', file: 'Arquivo', showcase: 'Vitrine' }
const number = (value: number, digits: number) => value.toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })
export const cpuText = (usage: ResourceUsage | null) => !usage || usage.cpu === null ? '—' : `${number(usage.cpu, 1)}%`
export const memoryText = (usage: ResourceUsage | null) => !usage ? '—' : usage.bytes >= 1024 ** 3 ? `${number(usage.bytes / 1024 ** 3, 2)} GB` : `${number(usage.bytes / 1024 ** 2, 0)} MB`
const Usage = ({ usage }: { usage: ResourceUsage | null }) => <><td>{cpuText(usage)}</td><td>{memoryText(usage)}</td></>

const pidText = (pids: number[]) => !pids.length ? '—' : pids.length > 1 ? `${pids[0]} +${pids.length - 1}` : pids[0]

// A conversation with a process: under its card (measured with the card, so without numbers of its own) or, on none,
// with its own usage (contrato 6.10). Parar stops its work; the process of an idle one ends by itself.
function ConversationRow({ workspace, id, pids, usage, onShow, onError }: { workspace: string; id: string; pids: number[]; usage?: ResourceUsage | null; onShow(): void; onError(message: string): void }) {
  const each = useWorkspaceConversations(workspace).find(each => each.id === id), [stopping, setStopping] = useState(false)
  if (!each) return null
  const [tone, label] = CONVERSATION_STATES[each.state], title = conversationTitle(each.title)
  const stop = () => { setStopping(true); onError(''); void conversations.interrupt(id).catch(error => onError(`${title} não parou: ${error instanceof Error ? error.message : String(error)}`)).finally(() => setStopping(false)) }
  return <tr className="resources-conversation">
    <td><i className={`state-dot tone-${tone}`} aria-hidden/> <button type="button" className="resources-card" title={each.nodeId ? 'Ir para a conversa no card' : 'Abrir a conversa em um card novo'} onClick={onShow}>{title}</button> <small>{label}</small></td>
    <td title={pids.join(', ')}>{pidText(pids)}</td>{usage === undefined ? <><td/><td/></> : <Usage usage={usage}/>}
    <td><button type="button" aria-label={`Parar ${title}`} disabled={stopping || !atWork(each.state)} title={atWork(each.state) ? 'Para o turno e o que ela delegou' : 'Nada em andamento: o processo fecha sozinho depois de 10 minutos parado'} onClick={stop}>Parar</button></td>
  </tr>
}

// Recursos (F2): what each card's processes use, by workspace, and Descarregar (F1). Read only while it is open: the
// second reading soon after the first (CPU is the difference between two), then every 5 s.
export function Resources({ onClose, onShow }: { onClose(): void; onShow(workspace: string, nodeId: string | null, conversation?: string): void }) {
  const [sample, setSample] = useState<ResourceSample | null>(null)
  const [error, setError] = useState(''), [stopError, setStopError] = useState(''), [refused, setRefused] = useState<string[]>([])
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
    {stopError && <p className="modal-error" role="alert">{stopError}</p>}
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
        const cardless = workspace.cards.filter(card => card.type === 'conversation')
        const conversation = (id: string, node: string | null, pids: number[], usage?: ResourceCard['usage']) => <ConversationRow key={id} workspace={workspace.id} id={id} pids={pids} usage={usage} onShow={() => onShow(workspace.id, node, id)} onError={setStopError}/>
        const loaded = workspace.cards.filter(card => canUnload(card.type) && !off.has(card.id))
        return <tbody key={workspace.id}>
          <tr className="resources-sum"><th scope="row">{workspace.name}</th><td/><Usage usage={workspace.usage}/>
            <td>{loaded.length > 0 && <button type="button" title="Portais, componentes, arquivos e vitrines deste workspace; voltam ao reaparecer na tela. O que foi digitado numa página e não salvo se perde" onClick={() => void unload(workspace.id, loaded, 'return')}>Descarregar workspace</button>}</td></tr>
          {workspace.cards.filter(card => card.type !== 'conversation').map(card => <Fragment key={card.id}><tr>
            <td><button type="button" className="resources-card" title="Ir para o card" onClick={() => onShow(workspace.id, card.id)}>{card.title}</button> <small>{TYPES[card.type] ?? card.type}{card.shared && ' · processo compartilhado'}</small></td>
            {card.type === 'agent' && !card.pids.length ? <td colSpan={3} title="Sem sessão aberta: nenhum processo rodando">ocioso</td> : <><td title={card.pids.join(', ')}>{pidText(off.has(card.id) ? [] : card.pids)}</td>
            <Usage usage={off.has(card.id) ? null : card.usage}/></>}
            <td>{canUnload(card.type) && (off.has(card.id)
              ? <button type="button" onClick={() => unloaded.load(card.id)}>Recarregar</button>
              : <button type="button" onClick={() => void unload(workspace.id, [card], 'click')}>Descarregar</button>)}</td>
          </tr>{card.conversations?.map(each => conversation(each.id, card.id, each.pids, each.usage))}</Fragment>)}
          {cardless.length > 0 && <tr><th scope="rowgroup" colSpan={5}><small>Sem card</small></th></tr>}
          {cardless.map(card => conversation(card.id, null, card.pids, card.usage))}
        </tbody>
      })}
    </table></div>}
    <div className="modal-actions"><button type="submit">Fechar</button></div>
  </Modal>
}
