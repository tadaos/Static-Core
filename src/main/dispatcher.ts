import { z } from 'zod'
import type { Request, Requests } from './requests'
import type { ManagedSession, SessionRegistry } from './session-registry'
import type { Terminals } from './terminals'
import { readScreen, typeInTerminal } from './terminal-typing'
import { PortalCommandInput } from '../../packages/protocol/portal'
import type { PortalBroker } from './portal/broker'
import type { PortalLifecycle } from './portal/lifecycle'
import { publicPortalUrl } from './portal/navigation'
import type { ComponentReads } from './components/agent-reads'
import type { UnloadedCards } from './unloaded-cards'
import type { FileAgentReads } from './files/agent-reads'
import type { FileAgentOpens } from './files/agent-opens'
import { fileCliError, type FileAskAgentInput, type FileCliMethod } from '../../packages/protocol/file'
import { ENGINE_METHODS } from './engine-access'
import { EngineChildren } from './engine-children'
import { EngineRefusal, agentState, engineFrame, engineOrigin, type CardOrigin, type EngineLink } from './engine-client'
import type { Showcases } from './showcase/service'
import type { TaskRecord } from 'staticrelay/protocol'

// engineAgent: the name in the engine of the agent of the conversation an agent card shows (contrato 6.10).
export type WorkspaceName = { nodeId: string; title: string; type: 'terminal'|'note'|'portal'|'file'|'agent'; sessionId?: string; engineAgent?: string }
// What the agent cards do through the pipe (rpc: the stcore MCP server of each conversation, contrato 6.7), and what
// component, File and Vitrine cards ask of agent cards (componentDispatch, fileDispatch, showcaseDispatch: handed to the
// agent engine).
export class Dispatcher {
  private portal?: { broker: PortalBroker; lifecycle: PortalLifecycle }
  usePortal(service: { broker: PortalBroker; lifecycle: PortalLifecycle }): void {
    if (this.portal) throw new Error('portal_already_started')
    this.portal = service
  }
  // v1.2 §13: what connected components expose (component_list, component_read); wired once the components start.
  private components?: ComponentReads
  useComponents(reads: ComponentReads): void {
    if (this.components) throw new Error('components_already_started')
    this.components = reads
  }
  // F1: the cards whose page is unloaded; a connected agent that uses one loads it again.
  private unloaded?: UnloadedCards
  useUnloaded(cards: UnloadedCards): void { this.unloaded = cards }
  private files?: FileAgentReads
  useFiles(reads: FileAgentReads): void {
    this.files = reads
  }
  private fileOpens?: Pick<FileAgentOpens, 'run'>
  useFileOpens(opens: Pick<FileAgentOpens, 'run'>): void { this.fileOpens = opens }
  // Contrato 6.11: the Vitrine cards an agent fills.
  private showcases?: Pick<Showcases, 'show' | 'summary'>
  useShowcases(showcases: Pick<Showcases, 'show' | 'summary'>): void { this.showcases = showcases }
  // Contrato 6.7: main's client of the agent engine; wired with the engine.
  private engine?: EngineLink
  private engineStarting = new Set<string>()
  private engineChildren = new EngineChildren()
  // nodeTitle: any card's title in the saved layout (names leaves components out), for the origin line of the text.
  private nodeTitle?: (workspaceId: string, nodeId: string) => string | undefined
  useEngine(link: EngineLink, nodeTitle?: (workspaceId: string, nodeId: string) => string | undefined): void { this.engine = link; this.nodeTitle = nodeTitle; link.onAgents = () => this.engineChildren.guard(link) }
  private componentActor(session: ManagedSession) { return { workspaceId: session.workspaceId, agentId: session.id, generation: session.generation } }
  constructor(readonly registry: SessionRegistry, readonly requests: Requests, private deps: {
    // The notes and the notices (session-services.ts).
    services?(session: ManagedSession, method: string, params: unknown): unknown | Promise<unknown>
    names?(workspaceId: string): WorkspaceName[]
    terminals?: Pick<Terminals, 'guard' | 'prefill' | 'submit' | 'write' | 'inspect'>
  } = {}) {}
  private names(workspaceId: string) { return this.deps.names?.(workspaceId) ?? [] }
  // A card of the caller's workspace by its id or its exact name. Between agent cards the engine's own relay is the way
  // (contrato 6.7, Servidor MCP stcore).
  private resolve(session: ManagedSession, value: string, type: 'terminal' | 'note'): WorkspaceName {
    const nodes = this.names(session.workspaceId)
    const byId = nodes.filter(n => n.nodeId === value || n.sessionId === value)
    const matches = byId.length ? byId : nodes.filter(n => n.title === value)
    if (matches.length > 1) throw new Error('Ambiguous name; use an id')
    const node = matches[0]
    if (!node) throw new Error('Unknown target in workspace')
    if (node.type === 'agent' && type === 'terminal') throw new Error(`"${node.title}" is an agent card: reach it with the ask, send or delegate tool of your relay server${node.engineAgent ? `, agent "${node.engineAgent}"` : ''}, not stcore`)
    if (node.type !== type) throw new Error('Wrong target type')
    return node
  }
  private cardName(session: ManagedSession) {
    return this.names(session.workspaceId).find(n => n.type === 'agent' && n.nodeId === session.engineNode)?.title ?? 'sem card'
  }
  // A Terminal the caller's card is connected to, with its shell running in this run of the app or ended in it.
  private terminal(session: ManagedSession, value: string) {
    if (!this.deps.terminals) throw new Error('Terminals unavailable')
    const node = this.resolve(session, value, 'terminal')
    if (!this.requests.connected(session.id, node.nodeId)) throw new Error(`${this.cardName(session)} não está conectado a ${node.title}. Peça ao usuário para ligar os dois cards no canvas.`)
    if (!node.sessionId || !this.registry.list(session.workspaceId).some(each => each.id === node.sessionId)) throw new Error('This terminal is not running; ask the user to reopen it')
    return { node, id: node.sessionId, terminals: this.deps.terminals }
  }
  // v2 V5 (§6.4 §23): an approved component dispatch to an agent card linked to the component (its card session as
  // targetAgent): origin is the component's node (the edge is checked by Requests.send and again before the engine gets
  // it), the requestId dedupes (the same id and body return the same request).
  componentDispatch(workspaceId: string, originNode: string, targetAgent: string, body: string, requestId: string) {
    const card = this.engineSession(workspaceId, targetAgent)
    if (!card || !this.requests.connected(originNode, card.id)) throw new Error('component_not_connected')
    const row = this.requests.send(originNode, card.id, body, requestId)
    void this.engineFromCard(row, card, 'component')
    return row.id
  }
  // Where that delivery is: confirmed (the engine has it), failed (it never got it) or still on its way / unknown.
  componentDispatchState(requestId: string): 'delivered' | 'not_sent' | 'pending' | 'uncertain' {
    const row = this.requests.get(requestId)
    if (row.delivery_phase === 'confirmed') return 'delivered'
    if (row.delivery_phase === 'failed' || row.outcome === 'failed') return 'not_sent'
    if (row.delivery_phase === 'unknown' || row.outcome === 'unknown') return 'uncertain'
    return 'pending'
  }
  // A person's request in a File card to an agent card linked to it, as an engine task; the binding names the card's node,
  // so the File card follows the request (and the agent's file_comment_add with request_id answers it).
  fileDispatch(input: FileAskAgentInput, body: string): void {
    const { workspaceId, nodeId, target, requestId } = input
    const card = this.engineSession(workspaceId, target.agentId), node = card?.engineNode
    if (!card || !node || node !== target.nodeId || card.generation !== target.generation) throw new Error('file_agent_changed')
    if (!this.names(workspaceId).some(each => each.nodeId === nodeId && each.type === 'file') || !this.requests.connected(nodeId, card.id)) throw new Error('file_not_connected')
    const row = this.requests.send(nodeId, card.id, body, requestId, { workspaceId, nodeId: node, cardId: card.id, agentId: card.id, generation: card.generation })
    void this.engineFromCard(row, card, 'file')
  }
  // The person's answer in a Vitrine card, to a conversation whose card is linked to it. done: once the engine part ended,
  // whatever came of it (componentDispatchState says it).
  showcaseDispatch(workspaceId: string, nodeId: string, agentId: string, body: string): { requestId: string; done: Promise<void> } {
    const card = this.engineSession(workspaceId, agentId)
    if (!card || !this.requests.connected(nodeId, card.id)) throw new Error('showcase_no_agent')
    const row = this.requests.send(nodeId, card.id, body)
    return { requestId: row.id, done: this.engineFromCard(row, card, 'showcase') }
  }
  // The agent cards linked to the caller's card, with the state of their agent in the engine: idle, working,
  // waiting (for the user), missing (not in the engine), stopped (the engine does not run). relay is the name the
  // caller's relay server knows the other by: the title alone (renamed at will) leads nowhere there.
  private async agentCards(session: ManagedSession) {
    const cards = this.names(session.workspaceId).filter(n => n.type === 'agent' && n.nodeId !== session.engineNode && this.requests.connected(session.id, n.nodeId))
    if (!cards.length) return []
    const engine = this.engine
    let timer: ReturnType<typeof setTimeout> | undefined
    const running = engine ? await Promise.race([engine.connect(false).catch(() => false), new Promise<false>(resolve => { timer = setTimeout(resolve, 3000, false) })]) : false
    clearTimeout(timer)
    return cards.map(n => {
      const record = running && n.engineAgent ? engine!.mirror.agents.get(n.engineAgent) : undefined, model = record?.model ?? record?.status?.model
      return { id: n.nodeId, nodeId: n.nodeId, title: n.title, type: 'agent', state: running ? agentState(engine!.mirror, n.engineAgent) : 'stopped',
        ...(record && !record.removed ? { engine: { adapter: record.adapter, ...(model ? { model } : {}) } } : {}), ...(n.engineAgent ? { relay: n.engineAgent } : {}) }
    })
  }
  // Only the cards connected to the caller's (5.34), plus itself: a connection is the whole permission. The other agent
  // cards come with the name its relay server reaches them by.
  private async listing(session: ManagedSession) {
    const nodes = this.names(session.workspaceId), agentCards = await this.agentCards(session)
    const terminal = (id: string | undefined) => { const state = id ? this.deps.terminals?.guard(id) : undefined; return !state || state.exited ? 'exited' : state.atPrompt ? 'idle' : 'running' }
    return [
      { id: session.id, self: true, title: this.cardName(session), type: 'agent', state: 'ready' },
      ...nodes.filter(n => n.type === 'terminal' && this.requests.connected(session.id, n.nodeId)).map(n => ({ id: n.nodeId, nodeId: n.nodeId, title: n.title, type: 'terminal', state: terminal(n.sessionId) })),
      ...agentCards,
      ...nodes.filter(n=>n.type==='portal').flatMap(n=>{
        if (this.unloaded?.has(n.nodeId)) return this.requests.connected(session.id,n.nodeId) ? [{id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'portal',state:'unloaded'}] : []
        try {
          const snapshot = this.portal?.lifecycle.snapshot({workspaceId:session.workspaceId,portalId:n.nodeId})
          if (!snapshot || snapshot.destroyed) return []
          const permitted = this.portal?.broker.permits({workspaceId:session.workspaceId,agentId:session.id,generation:session.generation,name:''},snapshot.binding) === true
          return permitted ? [{id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'portal',state:'available',binding:snapshot.binding}] : []
        } catch { return [] }
      }),
      ...nodes.filter(n=>n.type==='note' && this.requests.connected(session.id,n.nodeId)).map(n=>({id:n.nodeId,nodeId:n.nodeId,title:n.title,type:'note',state:'available'})),
      ...(this.showcases?.summary(session) ?? []),
      // The same rule as component.list (decision 5): only for a live actor, only the nodes connected to it.
      ...(this.components?.summary(this.componentActor(session)) ?? [])
    ]
  }
  close() { this.portal?.broker.close() }
  // The agent of a conversation, and the card it is on (a session is one conversation, contrato 6.10: its agent never
  // changes, the card may).
  private engineCard(target: ManagedSession) {
    if (!target.engineAgent) return undefined
    return { title: this.cardName(target), name: target.engineAgent }
  }
  // What a component reads as the sender's provider: its adapter in the engine (claude, codex) while the engine's mirror
  // has it, else 'engine'.
  private senderProvider(session: ManagedSession): string {
    const record = session.engineAgent && this.engine?.connected ? this.engine.mirror.agents.get(session.engineAgent) : undefined
    return record && !record.removed ? record.adapter : session.provider
  }
  // The engine part of a request row already queued for an agent card: an ask becomes a task (watched until it ends),
  // a send a message.send. The row says what happened; a failure throws too, for main.log.
  private async engineHandOver(id: string, name: string, ask: boolean, text: string, origin: string) {
    const engine = this.engine!
    // Written before the command leaves: an app that ends before the answer must not call it never sent.
    this.requests.attempted(id)
    this.engineStarting.add(id)
    try {
      if (ask) {
        const { taskId } = await engine.command({ type: 'task.start', to: name, text, origin }) as { taskId: number }
        this.requests.engineStarted(id, `engine-task:${taskId}`)
        engine.watchTask(taskId, task => this.engineSettled(id, task))
      } else {
        const { delivery } = await engine.command({ type: 'message.send', to: name, text, mode: 'auto', origin }) as { delivery: 'started' | 'queued' | 'steered' }
        this.requests.engineDelivered(id, delivery)
      }
    } catch (error) {
      // A refusal of the engine is final; a connection that dropped may have handed it over: uncertain, never resent.
      if (error instanceof EngineRefusal) { this.requests.failDelivery(id, 'engine_refused'); throw new Error(`The agent engine refused it: ${error.message}`) }
      this.requests.uncertain(id, 'engine_unconfirmed')
      throw new Error(`The agent engine did not confirm it (${error instanceof Error ? error.message : error}); requestId=${id}`)
    } finally { this.engineStarting.delete(id) }
  }
  // A component's approved dispatch, a person's request in a File card or answer in a Vitrine card, for an agent card: the
  // row is already there with the edge checked, and the engine part runs after it. What happens is only in the row (failed: engine_unavailable, engine_agent_missing, edge_revoked or engine_refused; unknown:
  // engine_unconfirmed), which each of them reads; the promise only says when, and never rejects.
  private engineSession(workspaceId: string, id: string) {
    let session: ManagedSession
    try { session = this.registry.get(id) } catch { return undefined }
    return session.engineConversation && session.active && session.workspaceId === workspaceId ? session : undefined
  }
  private engineFromCard(row: Request, target: ManagedSession, origin: CardOrigin): Promise<void> {
    if (row.delivery_state !== 'queued' || row.outcome !== 'pending' || this.engineStarting.has(row.id)) return Promise.resolve()
    let from: string | undefined
    try { from = this.nodeTitle?.(target.workspaceId, row.origin) } catch { /* Its workspace is gone: the fallback. */ }
    from ||= this.names(target.workspaceId).find(n => n.nodeId === row.origin)?.title || { file: 'Arquivo', component: 'Componente', showcase: 'Vitrine' }[origin]
    this.engineStarting.add(row.id)
    return (async () => {
      const card = this.engineCard(target), engine = this.engine
      let up = false
      try { up = !!engine && !!card?.name && await engine.connect(true) } catch { /* Not started: said below. */ }
      this.engineStarting.delete(row.id)
      if (!up) { this.requests.failDelivery(row.id, 'engine_unavailable'); return }
      // Starting the engine takes a while: the conversation may have been deleted or taken off the card since.
      if (!this.engineSession(target.workspaceId, target.id)) { this.requests.failDelivery(row.id, 'engine_agent_missing'); return }
      if (!this.requests.connected(row.origin, target.id)) { this.requests.failDelivery(row.id, 'edge_revoked'); return }
      const agent = engine!.mirror.agents.get(card!.name!)
      if (!agent || agent.removed) { this.requests.failDelivery(row.id, 'engine_agent_missing'); return }
      await this.engineHandOver(row.id, card!.name!, origin === 'file', engineFrame(origin, row.body), engineOrigin(from))
      this.requests.linkActivity?.(row.origin, target.id)
    })().catch(error => console.warn('[engine] request from a card', row.id, error instanceof Error ? error.message : error))
  }
  private engineSettled(id: string, task: TaskRecord | undefined) {
    try {
      if (!task) this.requests.engineFailed(id, 'engine_task_lost', 'The agent engine no longer has this task (its state was replaced).')
      else if (task.status === 'completed') this.requests.engineReply(id, task.result ?? '')
      else this.requests.engineFailed(id, `engine_task_${task.status}`, task.result ?? '')
    } catch (error) { console.warn('[engine] request', id, error) }
  }
  async rpc(session: ManagedSession, method: string, input: unknown): Promise<unknown> {
    // The pipe already refuses these; checked again for any other caller.
    if (!session.engineConversation || !ENGINE_METHODS.has(method)) throw new Error('Unknown RPC method')
    // Contrato 6.10: which card a conversation is on is looked up at each call. On none it has no edges, so nothing to
    // reach; the person still hears of it (notify), and the agents it started are its own.
    if (!session.engineNode && method !== 'notify' && !method.startsWith('agent.'))
      throw new Error('This conversation is in no card of the staticCore canvas now, so it is connected to nothing: only notify and the agent_* tools work. Ask the user to open it in a card')
    if (method === 'list') return this.listing(session)
    if (method.startsWith('agent.')) {
      const card = this.engineCard(session)
      if (!this.engine || !card?.name) throw new Error('Your card has no agent in the agent engine')
      return this.engineChildren.run(this.engine, card.name, card.title, method, input)
    }
    if (method.startsWith('file.')) {
      const actor = { workspaceId: session.workspaceId, agentId: session.id, generation: session.generation }
      if (method === 'file.open') return this.fileOpens?.run(actor, input) ?? fileCliError('file_failed')
      return this.files?.run(actor, method as FileCliMethod, input) ?? fileCliError('file_failed')
    }
    await this.unloaded?.wake(session, method, input)
    if (method === 'portal.list') {
      return this.names(session.workspaceId).filter(node => node.type === 'portal').flatMap(node => {
        try {
          const snapshot = this.portal?.lifecycle.snapshot({ workspaceId: session.workspaceId, portalId: node.nodeId })
          if (!snapshot || snapshot.destroyed) return []
          const actor = { workspaceId: session.workspaceId, agentId: session.id, generation: session.generation, name: '' }
          const permitted = this.portal?.broker.permits?.(actor, snapshot.binding) === true
          const dialog = permitted ? this.portal?.broker.dialog?.(snapshot.binding) : undefined
          return [{ binding: snapshot.binding, url: publicPortalUrl(snapshot.url), ...(permitted ? { title: snapshot.title } : {}), ...(dialog ? { dialog } : {}) }]
        } catch { return [] }
      })
    }
    if (method === 'portal.command') {
      if (!this.portal) throw new Error('portal_not_ready')
      const parsed = PortalCommandInput.parse(input)
      const node = this.names(session.workspaceId).find(node => node.nodeId === parsed.portalId && node.type === 'portal')
      if (!node) throw new Error('portal_not_found')
      const result = await this.portal.broker.execute({ workspaceId: session.workspaceId, agentId: session.id, generation: session.generation, name: this.cardName(session) }, {
        binding: { workspaceId: session.workspaceId, portalId: parsed.portalId, instance: parsed.instance, generation: parsed.generation },
        operation: parsed.operation
      })
      if (result.ok) this.requests.linkActivity?.(session.id, parsed.portalId)
      return result
    }
    if (method === 'component.list') {
      z.object({}).strict().parse(input ?? {})
      return this.components?.list(this.componentActor(session)) ?? []
    }
    if (method === 'component.read') {
      if (!this.components) throw new Error('component_not_connected')
      return this.components.read(this.componentActor(session), input)
    }
    // v1.3 (plan decision 2): the actor and its labels come from this authenticated session, never from the input.
    if (method === 'component.send') {
      if (!this.components) throw new Error('component_not_connected')
      return this.components.send(this.componentActor(session), { name: this.cardName(session), provider: this.senderProvider(session) }, input)
    }
    // v2 V2 (§6.4 §21): the actor (workspace, agent, generation) and its label come from this session, never the input.
    if (method === 'component.act') {
      if (!this.components) throw new Error('component_not_connected')
      return this.components.act(this.componentActor(session), this.cardName(session), input)
    }
    if (method === 'component.act-status') {
      if (!this.components) throw new Error('component_action_unknown')
      return this.components.actStatus(this.componentActor(session), input)
    }
    if (method === 'component.actions') {
      z.object({}).strict().parse(input ?? {})
      return this.components?.actions(this.componentActor(session)) ?? []
    }
    if (method === 'send') {
      const p = z.object({ target: z.string().min(1).max(200), text: z.string() }).strict().parse(input)
      if (Buffer.byteLength(p.text) > 32768 || /[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(p.text)) throw new Error('Text must be plain text up to 32 KB: no control characters other than line breaks (\\n)')
      const { node, id, terminals } = this.terminal(session, p.target)
      const typed = await typeInTerminal(terminals, id, p.text, undefined, () => session.active && this.requests.connected(session.id, node.nodeId))
      this.requests.linkActivity?.(session.id, node.nodeId)
      return typed
    }
    if (method === 'check') {
      const p = z.object({ target: z.string().min(1).max(200) }).strict().parse(input)
      const { node, id, terminals } = this.terminal(session, p.target)
      const screen = await readScreen(terminals, id)
      this.requests.linkActivity?.(session.id, node.nodeId)
      return screen
    }
    if (['note.read','note.write','note.edit'].includes(method)) {
      const p=z.object({noteId:z.string().min(1).max(200)}).passthrough().parse(input)
      let noteId: string
      // 5.62: a name that is no note of the workspace is 404 by the name asked; an ambiguous one says so.
      try { noteId=this.resolve(session,p.noteId,'note').nodeId } catch(error) { if(error instanceof Error && error.message.startsWith('Ambiguous')) throw error; throw new Error(`Note "${p.noteId}" not found`) }
      if(!this.requests.connected(session.id,noteId)) throw new Error(`No connection to note "${p.noteId}". Connect to it first in the canvas.`)
      if (!this.deps.services) throw new Error('Unknown RPC method')
      const result = await this.deps.services(session, method, { ...p, noteId })
      this.requests.linkActivity?.(session.id, noteId)
      return result
    }
    if (method === 'showcase.show' && this.showcases) return this.showcases.show(session, input)
    if ((method === 'note.create' || method === 'notify') && this.deps.services) return this.deps.services(session, method, input)
    throw new Error('Unknown RPC method')
  }
}
