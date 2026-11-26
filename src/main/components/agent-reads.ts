import {
  COMPONENT_READ_RESPONSE_BYTES, ComponentActInput, ComponentReadInput, type ComponentAction, type ComponentActResult, componentSafeText, ComponentSendInput, type ComponentBinding, type ComponentExpose, type ComponentListed,
  type ComponentMessages, type ComponentMessagesStatus, type ComponentReadResult, type ComponentSendResult
} from '../../../packages/protocol/components'
import { z } from 'zod'
import type { ComponentExposed } from './exposed'
import type { ComponentInbox } from './messages'
import type { ComponentActions } from './actions'
import type { ReportLinkActivity } from '../link-activity'

// v1.2 §13 (plan decision 5): what an agent reads of the components its card is connected to. Only live card instances
// (never a preview: it has no node) whose node is in the current layout of the agent's own, open workspace; the actor
// is the live, current agent of its card (the Portal's rule); the edge agent↔component node is checked when the answer
// is built. Everything here is synchronous: nothing is awaited between the checks and the answer, so the answer is the
// state at the moment it is handed to the pipe. A refusal never says whether the component, its name or its keys exist.
export type ComponentReadActor = { workspaceId: string, agentId: string, generation: number }
// A component node of the workspace's current layout (its card title is the name agents see).
export type ComponentReadNode = { nodeId: string, title: string, componentId: string }
// A live card instance of the bridge, with what its manifest documents.
export type ComponentReadCard = { binding: ComponentBinding, exposes: readonly ComponentExpose[], messages?: ComponentMessages, actions?: readonly ComponentAction[] }
export type ComponentReadsDeps = {
  // The component nodes of an open workspace's current layout; none for a closed or unknown workspace.
  nodes(workspaceId: string): ComponentReadNode[]
  // The bridge's live card instances only.
  cards(): ComponentReadCard[]
  exposed: Pick<ComponentExposed, 'snapshot'>
  live(actor: ComponentReadActor): boolean
  connected(agentId: string, nodeId: string): boolean
  linkActivity?: ReportLinkActivity
  // v1.3: the router's inbox (its live connections, listening state and limits).
  messages: Pick<ComponentInbox, 'send' | 'status'>
  // v2 V2: the proposals and the live decision action:<key> of this binding's (component, hash, workspace).
  actions?: Pick<ComponentActions, 'propose' | 'status' | 'receipts' | 'grants'>
  permits?: (binding: ComponentBinding, capability: string) => boolean
}
// v1.3: the labels of the sender's own card (never from the arguments); identity is the actor's agentId.
export type ComponentSendLabel = { name: string, provider: string }
const NOT_CONNECTED = 'component_not_connected'
const TOO_LARGE = `component_limit_exceeded: the values exceed ${COMPONENT_READ_RESPONSE_BYTES / 1024} KiB; read one key with --key <key>`
export class ComponentReads {
  constructor(private deps: ComponentReadsDeps) {}
  // The connected nodes of the actor's workspace, each with its attached card instances, newest generation first.
  private visible(actor: ComponentReadActor) {
    if (!this.deps.live(actor)) return []
    const cards = this.deps.cards()
    return this.deps.nodes(actor.workspaceId).filter(node => this.deps.connected(actor.agentId, node.nodeId)).map(node => ({
      node,
      instances: cards.flatMap(card => {
        const binding = card.binding
        if (binding.workspaceId !== actor.workspaceId || binding.nodeId !== node.nodeId || binding.componentId !== node.componentId) return []
        const snapshot = this.deps.exposed.snapshot(binding.instance)
        // Attached (its state is open only between attach and detach) and still this very connection.
        if (!snapshot || snapshot.kind !== 'card' || snapshot.binding.generation !== binding.generation) return []
        return [{ card, snapshot }]
      }).sort((a, b) => b.card.binding.generation - a.card.binding.generation)
    }))
  }
  list(actor: ComponentReadActor): ComponentListed[] {
    return this.visible(actor).flatMap(({ node, instances }): ComponentListed[] => {
      if (!instances.length) return [{ nodeId: node.nodeId, name: node.title, componentId: node.componentId, instance: null, generation: null, state: 'disconnected' as const, keys: [], messages: null }]
      return instances.map(({ card, snapshot }) => {
        const declared = new Map(card.exposes.map(expose => [expose.key, expose]))
        const keys = [...new Set([...declared.keys(), ...Object.keys(snapshot.values)])].map(key => {
          const doc = declared.get(key), value = snapshot.values[key]
          return { key, label: doc?.label ?? null, description: doc?.description ?? null, declared: !!doc, bytes: value?.bytes ?? null, updatedAt: value?.updatedAt ?? null }
        })
        return { nodeId: node.nodeId, name: node.title, componentId: node.componentId, instance: card.binding.instance, generation: card.binding.generation, state: 'connected' as const, keys, messages: this.messages(card) }
      })
    })
  }
  // v1.3: what an instance says about messages; a connection the router no longer holds is not listening.
  private messages(card: ComponentReadCard): ComponentMessagesStatus {
    try {
      return this.deps.messages.status(card.binding, 'card')
    } catch {
      return { accepted: !!card.messages, listening: false, ...(card.messages?.description ? { description: card.messages.description } : {}) }
    }
  }
  // The rows `stcore list` shows: one per connected node, its newest instance.
  summary(actor: ComponentReadActor) {
    return this.visible(actor).map(({ node, instances }) => ({ id: node.nodeId, nodeId: node.nodeId, title: node.title, type: 'component' as const, componentId: node.componentId,
      state: instances.length ? 'connected' as const : 'disconnected' as const, keys: instances.length ? Object.keys(instances[0].snapshot.values).length : 0,
      messages: instances.length > 0 && !!instances[0].card.messages }))
  }
  // The exact binding asked for, checked now: the live, current actor, the edge, the node in the current layout, its
  // componentId and the attached instance. A node the actor cannot see is the generic refusal (nothing says whether it
  // exists); a stale binding is never redirected to the node's newer instance.
  private exact(actor: ComponentReadActor, target: { nodeId: string, instance: string, generation: number }) {
    const entry = this.visible(actor).find(each => each.node.nodeId === target.nodeId)
    if (!entry) throw new Error(NOT_CONNECTED)
    const current = entry.instances.find(each => each.card.binding.instance === target.instance)
    if (!current || current.card.binding.generation !== target.generation) throw new Error('component_document_changed')
    return { node: entry.node, ...current }
  }
  // v1.3 (plan decision 2): component.send. The read's authorization (exact) runs first, so a refusal before it reveals
  // neither the listener nor the limits; then the inbox checks, against the router's live connection, this very binding
  // and kind 'card' (a preview is never a target), the declaration, the listener, the payload and the limits, and
  // posts. Nothing is awaited from the first check to the post, so nothing can change between them.
  send(actor: ComponentReadActor, label: ComponentSendLabel, input: unknown): ComponentSendResult {
    const parsed = ComponentSendInput.parse(input)
    const { card } = this.exact(actor, parsed)
    const result = this.deps.messages.send(card.binding, 'card', { agentId: actor.agentId, name: label.name, provider: label.provider }, { kind: parsed.kind, data: parsed.data })
    this.deps.linkActivity?.(actor.agentId, card.binding.nodeId)
    return result
  }
  // v2 V2 (§6.4 §21): stcore component act. The read's authorization first (live actor and generation, edge, node,
  // exact instance and generation, kind card: a studio preview is never a target), then the live manifest's
  // declaration, the user's decision action:<key> for this hash, and the typed params. Records a pending proposal;
  // nothing is sent.
  act(actor: ComponentReadActor, name: string, input: unknown) {
    const parsed = ComponentActInput.parse(input)
    const { card } = this.exact(actor, parsed)
    if (!this.deps.actions || !this.deps.permits) throw new Error('component_permission_denied')
    const action = (card.actions ?? []).find(each => each.key === parsed.action)
    if (!action) throw new Error('component_action_unknown')
    if (!this.deps.permits(card.binding, `action:${action.key}`) && !this.deps.actions.grants.allowsProposal(card.binding, action, 'agent')) throw new Error('component_permission_denied')
    const result = this.deps.actions.propose({ kind: 'agent', ...actor, name }, card.binding, action, parsed.requestId, parsed.params)
    this.deps.linkActivity?.(actor.agentId, card.binding.nodeId)
    return result
  }
  // v2 V3: the receipt of the actor's own requestId (stcore component act --status), any state.
  actStatus(actor: ComponentReadActor, input: unknown): ComponentActResult {
    const parsed = z.object({ requestId: z.string().uuid() }).strict().parse(input)
    if (!this.deps.live(actor) || !this.deps.actions) throw new Error('component_action_unknown')
    return this.deps.actions.status(actor.workspaceId, { kind: 'agent', ...actor, name: '' }, '', parsed.requestId)
  }
  // The actor's own receipts in its workspace (never another agent's; never the params).
  actions(actor: ComponentReadActor): ComponentActResult[] {
    if (!this.deps.live(actor) || !this.deps.actions) return []
    return this.deps.actions.receipts(actor.workspaceId, { agentId: actor.agentId })
  }
  // v2 V3, right before a send: the agent is still the live actor of this generation, with its edge to this very
  // instance (same node, instance and generation, kind card).
  holds(actor: ComponentReadActor, binding: ComponentBinding) {
    try { return this.exact(actor, binding).card.binding.manifestHash === binding.manifestHash } catch { return false }
  }
  read(actor: ComponentReadActor, input: unknown): ComponentReadResult {
    const parsed = ComponentReadInput.parse(input)
    const current = this.exact(actor, parsed)
    const { card, snapshot } = current
    const declared = new Map(card.exposes.map(expose => [expose.key, expose]))
    const keys = parsed.key === undefined ? Object.keys(snapshot.values) : Object.hasOwn(snapshot.values, parsed.key) ? [parsed.key] : []
    const values = Object.fromEntries(keys.map(key => {
      const value = snapshot.values[key], doc = declared.get(key)
      return [key, { value: value.value, updatedAt: value.updatedAt, declared: !!doc, ...(doc ? { label: doc.label } : {}) }]
    }))
    const binding = card.binding
    const result: ComponentReadResult = {
      component: { workspaceId: binding.workspaceId, nodeId: binding.nodeId, name: current.node.title, componentId: binding.componentId, instance: binding.instance, generation: binding.generation },
      untrusted: true,
      revision: snapshot.revision,
      values
    }
    // Measured as the CLI prints it (--json): the escaped serialization, envelope included. Escaping turns each C1 or
    // format character into six bytes, so a state within the instance limits can exceed this once escaped.
    if (Buffer.byteLength(componentSafeText(JSON.stringify(result))) > COMPONENT_READ_RESPONSE_BYTES) throw new Error(TOO_LARGE)
    this.deps.linkActivity?.(actor.agentId, binding.nodeId)
    return result
  }
}
