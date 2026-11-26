import { app, dialog, MessageChannelMain, protocol, webContents, type MessagePortMain } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { ActionGrantEdit, componentSwitchedData, ComponentCardSummaryTarget, ComponentCredentialRef, ComponentCredentialUnselect, ComponentExposedTarget, ComponentHandshake, ComponentId, type ComponentBinding, type ComponentExposedView, type ComponentMessages, type ComponentMessagesStatus, type ComponentConfigChanged, type ComponentMissing, type StudioPreviewExposed, ComponentActionDecision, type ComponentActionsView } from '../../../packages/protocol/components'
import { ComponentCardSummaries, ComponentMessageFeed, ExposedCardWatch, appendToNote, cardSummary, exposedKeys, exposedReaders, throttled } from '../components/exposed-view'
import { componentSettingsHandlers, componentTarget } from '../components/settings'
import { componentSecretsHandlers } from '../components/secrets'
import type { ComponentStatus, UsageProviderSetting } from '../../../packages/protocol'
import { USAGE_PROVIDERS } from '../usage/registry'
import { ComponentBridge, type ComponentInstance, type ComponentPort } from '../components/bridge'
import { componentProtocol, componentScheme } from '../components/protocol'
import { componentTheme } from '../components/theme'
import { listPackages, loadInstalledPackage } from '../components/packages'
import { watchComponent } from '../components/watch'
import { ComponentPreviews, previewHandlers } from '../components/preview'
import { ComponentReservationGate, ComponentStudio, forgetComponentGrants, packageFiles, studioDialogHandlers, studioHandlers } from '../components/studio'
import { switchComponent } from '../components/switch'
import { asked, decisionKey, grants, proofOf, proven, sameInstance } from './component-grants'
import { createComponentHost } from './component-host'
import { cardProjections } from './component-events'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Services } from './dispatcher'
import { liveAgent } from './portal'
import { ComponentReads } from '../components/agent-reads'

// Before the app is ready: stcore-component is a standard, secure scheme with fetch and CORS (never bypassCSP).
export function registerComponentScheme() { protocol.registerSchemesAsPrivileged([componentScheme]) }

// The theme a component gets in /__sdk/theme.css (§6.4 §6): the renderer's --sc-* tokens (C1), resolved to colors
// because the iframe has no access to the host's custom properties.
const theme = componentTheme.tokens

// Custom components (§6.4, B2): the packages installed under <userData>/components and the factory ones (read only,
// in the app's resources; the checkout's components folder in dev), which always win an id. One reserved instance per
// card, its document served by the stcore-component protocol and bound to its iframe on the first authorized
// navigation, and the handshake through the window's main frame. The port goes from main to the preload, which hands
// it only to the iframe of that instance; the router answers it. A change in the package's files invalidates the
// instance at once and tells the card (reload for files; the manifest asks for review).
export function wireComponents(core: Core, launches: Launches, services: Services) {
  const { store, window, id, handle } = core
  const directory = join(app.getPath('userData'), 'components')
  const factory = app.isPackaged ? join(process.resourcesPath, 'components') : join(app.getAppPath(), 'components')
  const node = (workspace: unknown, nodeId: unknown) => {
    const workspaceId = id.parse(workspace), saved = store.workspace(workspaceId)
    const card = saved.layout.nodes.find(each => each.id === id.parse(nodeId) && each.type === 'component')
    if (saved.closed || !card) throw new Error('component_not_found')
    return { workspaceId, nodeId: card.id, componentId: ComponentId.parse(card.data.componentId) }
  }
  const send = (channel: string, value: unknown) => { if (!window.isDestroyed()) window.webContents.send(channel, value) }
  // Instances ended by the card's own flow (a new reservation, its unmount, a change in the package, which the card
  // learns from component:changed). Any other end (the component navigating itself, a protocol error) is told to the
  // card: it shows Desconectado.
  const expected = new Set<string>()
  const end = (instance: string) => { expected.add(instance); bridge.destroy(instance); expected.delete(instance); host.actions.recheck() }
  // The studio preview's sessions (§6.4 §12), created below the bridge; the host judges a preview binding by them.
  const host = createComponentHost(core, instance => bridge.get(instance), theme, {
    is: binding => previews.is(binding),
    permits: (binding, capability) => previews.permits(binding, capability),
    storage: binding => previews.storage(binding)
  })
  const bridge = new ComponentBridge({
    channel: () => new MessageChannelMain() as unknown as { port1: ComponentPort; port2: ComponentPort },
    transfer: (embedder, message, port) => {
      const contents = webContents.fromId(embedder)
      if (!contents || contents.isDestroyed()) throw new Error('component_transport_failed')
      contents.postMessage('component:port', message, [port as unknown as MessagePortMain])
    },
    escape: (binding, kind) => {
      if (kind === 'preview') previews.escape(binding)
      else send('component:escape', { workspaceId: binding.workspaceId, nodeId: binding.nodeId })
    },
    destroyed: (binding, kind) => {
      if (kind === 'preview') previews.destroyed(binding)
      else if (!expected.has(binding.instance)) send('component:revoked', { node: { workspaceId: binding.workspaceId, nodeId: binding.nodeId }, instance: binding.instance })
    },
    log: (binding, level, text) => previews.log(binding, level, text),
    router: host.router
  })
  bridge.bindWindow(window.webContents)
  // v1.2 §13: the agents connected to a component card read what it exposes (stcore component list|read). Only the
  // component nodes of an open workspace's current layout, only the bridge's card instances, the Portal's live rule.
  const reads = new ComponentReads({
    nodes: workspaceId => {
      try {
        const saved = store.workspace(workspaceId)
        if (saved.closed) return []
        return saved.layout.nodes.flatMap(each => {
          if (each.type !== 'component') return []
          const componentId = ComponentId.safeParse(each.data.componentId)
          return componentId.success ? [{ nodeId: each.id, title: typeof each.data.title === 'string' && each.data.title ? each.data.title : componentId.data, componentId: componentId.data }] : []
        })
      } catch { return [] }
    },
    cards: () => bridge.cards().map(value => ({ binding: value.binding, exposes: value.pkg.manifest.exposes ?? [], messages: value.pkg.manifest.messages, actions: value.pkg.manifest.actions ?? [] })),
    // v2 V2: proposals only (nothing is sent); the decision is the persisted one of the live binding's tuple.
    actions: host.actions,
    permits: (binding, capability) => host.api.permits(binding, capability),
    exposed: host.router.exposed,
    live: liveAgent(core, launches),
    connected: (agentId, nodeId) => core.requests.connected(agentId, nodeId),
    linkActivity: core.linkActivity,
    // v1.3: component.send posts through the router's live connection (kind card only). ComponentReads calls send only
    // after the edge check, so the open dialog's Mensagens recebidas (messageFeed) sees only connected agents' messages,
    // delivered or refused; the outcome is recorded after the inbox has decided, nothing changes on the way.
    messages: {
      status: (binding, kind) => host.router.messages.status(binding, kind),
      send: (binding, kind, from, input) => {
        let result: ReturnType<typeof host.router.messages.send>
        try {
          result = host.router.messages.send(binding, kind, from, input)
        } catch (error) {
          messageFeed.record(binding, from, input, { status: 'refused', reason: String(error instanceof Error ? error.message : error).match(/\bcomponent_[a-z_]+/)?.[0] ?? 'component_failed' })
          throw error
        }
        messageFeed.record(binding, from, input, { status: 'delivered' })
        return result
      }
    }
  })
  services.dispatcher.useComponents(reads)
  // v2 V3 (§6.4 §22): the check right before a send (and for the bands on each event): this very live card instance
  // (never a preview), the grants action:<key> and http:<origin>, and for an agent its live generation and edge.
  host.actions.configure({
    check: ({ binding, action, actor, kind, recipient }) => {
      const card = bridge.card(binding.instance)
      if (!card || !sameInstance(card.binding, binding)) return 'component_document_changed'
      // v2 V5: a dispatch needs requests.dispatch with its grant, and the recipient still linked with a live agent.
      if (kind === 'dispatch') {
        if (card.pkg.manifest.requests.dispatch !== true || !host.permits(binding, 'dispatch')) return 'component_permission_denied'
        return host.dispatchTargets(binding).some(each => each.nodeId === recipient) ? null : 'component_not_connected'
      }
      // v2 V6: an append needs requests.notes with its grant, and the note still linked to the card.
      if (kind === 'note') {
        if (card.pkg.manifest.requests.notes !== true || !host.permits(binding, 'notes')) return 'component_permission_denied'
        return host.noteTargets(binding).some(each => each.nodeId === recipient) ? null : 'component_not_connected'
      }
      if (action.scope && (!card.pkg.manifest.requests.storage || !host.permits(binding, 'storage'))) return 'component_permission_denied'
      if (!(card.pkg.manifest.actions ?? []).some(each => JSON.stringify(each) === JSON.stringify(action))) return 'component_document_changed'
      if (!host.permits(binding, `http:${action.origin}`)) return 'component_permission_denied'
      if (!host.permits(binding, `action:${action.key}`) && !host.actions.grants.allowsProposal(binding, action, actor.kind === 'agent' ? 'agent' : 'component')) return 'component_permission_denied'
      if (actor.kind === 'agent' && !reads.holds(actor, binding)) return 'component_not_connected'
      return null
    },
    // v2 V5: the approved text goes by the normal message path (origin: the component's node), then main waits until
    // the delivery is known (polled every 250 ms until the approval's timeout).
    dispatch: async (binding, recipient, text, requestId, signal) => {
      const target = host.dispatchTargets(binding).find(each => each.nodeId === recipient)
      if (!target) return 'not_sent'
      const id = services.dispatcher.componentDispatch(binding.workspaceId, binding.nodeId, target.agentId, text, requestId)
      while (!signal.aborted) {
        const state = services.dispatcher.componentDispatchState(id)
        if (state !== 'pending') return state
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return 'uncertain'
    },
    // v2 V6: at the end of the note, under its revision CAS (store.saveNote); the note's editor learns by note:changed.
    appendNote: (binding, recipient, text) => appendToNote({
      read: () => {
        if (!host.noteTargets(binding).some(each => each.nodeId === recipient)) return undefined
        const saved = store.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(binding.workspaceId, recipient) as { content: string, revision: number } | undefined
        return saved ?? { content: '', revision: 0 }
      },
      save: (content, revision) => {
        store.saveNote(binding.workspaceId, recipient, content, revision)
        core.noteAppendActivity(binding.workspaceId, binding.nodeId, recipient)
      }
    }, text),
    // The renderer's bands and counter get the workspace's pending proposals (exact params: host only, never the
    // iframe); the component gets its own receipts (on('actions')).
    changed: workspaceId => {
      host.router.actionsChanged(workspaceId)
      const view: ComponentActionsView = { workspaceId, pending: host.actions.pending(workspaceId) }
      send('component:actions', view)
    }
  })
  const ActionsTarget = z.object({ workspaceId: z.string().uuid() }).strict()
  handle('component:actions-list', input => ({ workspaceId: ActionsTarget.parse(input).workspaceId, pending: host.actions.pending(ActionsTarget.parse(input).workspaceId) }))
  handle('component:action-deny', input => { const parsed = ComponentActionDecision.parse(input); return host.actions.deny(parsed.workspaceId, parsed.id, parsed.digest) })
  handle('component:action-approve', input => { const parsed = ComponentActionDecision.parse(input); return host.actions.approve(parsed.workspaceId, parsed.id, parsed.digest) })
  const messageFeed = new ComponentMessageFeed({ send: seen => send('component:messages-seen', seen) })
  protocol.handle(componentScheme.scheme, componentProtocol(bridge, theme))
  const stopTheme = componentTheme.onChange(() => host.router.themeChanged())
  handle('component:theme:set', input => { componentTheme.set(input) })
  // Each card's watcher and its current instance; the watcher lives as long as the card is mounted.
  const cards = new Map<string, { instance: string; componentId: string; workspaceId: string; nodeId: string; stop(): void }>()
  const key = (workspaceId: string, nodeId: string) => `${workspaceId}:${nodeId}`
  // A card's instance only: a preview instance is never owned by a node (its nodeId is no card's).
  const owned = (target: ReturnType<typeof node>, instance: unknown) => {
    const value = typeof instance === 'string' ? bridge.card(instance) : undefined
    if (!value || value.binding.workspaceId !== target.workspaceId || value.binding.nodeId !== target.nodeId) throw new Error('component_handshake_failed')
    return value
  }
  handle('components:list', async () => {
    const { packages, rejected } = await listPackages([directory], factory)
    // factory: read only, the studio's Editar duplicates it (plan decision 9). origin (C1): a user copy's factory id,
    // for the card's Usar cópia / Voltar ao original (main checks the relation again on component:switch).
    return [...packages.map(pkg => {
      const isFactory = dirname(pkg.root) === resolve(factory)
      return { id: pkg.manifest.id, name: pkg.manifest.name, icon: pkg.manifest.icon, factory: isFactory, ...(!isFactory && pkg.manifest.origin ? { origin: pkg.manifest.origin } : {}) }
    }),...rejected.map(id => ({ id, name: id, icon: 'component', error: 'component_manifest_invalid' }))]
  })
  // Each card's epoch: a reservation is valid only while no later reservation or end of the card happened. The package
  // is read with an await; anything since (the card removed, unmounted, its project closed, another reservation) makes
  // the late reservation refused before it creates an instance or a watcher.
  const epochs = new Map<string, number>()
  const epoch = (at: string) => { const next = (epochs.get(at) ?? 0) + 1; epochs.set(at, next); return next }
  let closed = false
  // Studio transactions per component (below): hold ends that component's cards (invalidate) and blocks its reservations.
  const gate = new ComponentReservationGate(componentId => invalidate(componentId))
  handle('component:reserve', async (workspace, nodeId) => {
    const target = node(workspace, nodeId), at = key(target.workspaceId, target.nodeId), mine = epoch(at)
    // The component's ticket before the package is read: a studio transaction running (refused now) or begun or ended
    // since (refused after the read) means the package read may be the old one or a half swap.
    const ticket = gate.ticket(target.componentId)
    const pkg = await loadInstalledPackage(directory, target.componentId, factory).catch(() => { throw new Error('component_manifest_invalid') })
    if (closed || epochs.get(at) !== mine || !gate.valid(target.componentId, ticket) || node(workspace, nodeId).componentId !== target.componentId) throw new Error('component_document_changed')
    const card = cards.get(at)
    // reserve ends the card's previous instance itself: an end the card asked for.
    if (card) expected.add(card.instance)
    let reservation
    try { reservation = bridge.reserve(target.workspaceId, target.nodeId, pkg, window.webContents.id) } finally { if (card) expected.delete(card.instance) }
    host.actions.grants.bindManifest(reservation.binding)
    if (card) { card.instance = reservation.binding.instance; card.componentId = target.componentId }
    else {
      const entry = { instance: reservation.binding.instance, componentId: target.componentId, workspaceId: target.workspaceId, nodeId: target.nodeId, stop: () => {} }
      entry.stop = watchComponent(pkg.root, { workspaceId: target.workspaceId, nodeId: target.nodeId }, changed => send('component:changed', changed), () => end(entry.instance))
      cards.set(at, entry)
    }
    return { binding: reservation.binding, src: reservation.src, name: pkg.manifest.name }
  })
  handle('component:hello', (workspace, nodeId, instance) => { owned(node(workspace, nodeId), instance); return bridge.hello(window.webContents.id, String(instance)) })
  handle('component:echo', (workspace, nodeId, input) => {
    const message = ComponentHandshake.parse(input), value = owned(node(workspace, nodeId), message.instance)
    // The frame main bound at the authorized navigation, never one the renderer names.
    bridge.echo(window.webContents.id, value.frame!, message)
  })
  handle('component:destroy', (workspace, nodeId) => {
    const at = key(id.parse(workspace), id.parse(nodeId)), card = cards.get(at)
    // Also with no entry yet: a reservation still reading its package is superseded.
    epoch(at)
    if (!card) return
    cards.delete(at); card.stop(); end(card.instance)
  })
  // What changes a component's snapshots (§6.4 §8), no polling: the terminals running, named or active in a project
  // (agents), the project itself (workspace: name, cwd, closed); decisions go through router.decisionChanged. The theme
  // is resent by the renderer through component:theme:set. A project closed or removed ends its instances.
  core.links.componentEvent = (workspaceId, topic) => {
    if (topic === 'workspace' && !store.list().some(each => each.id === workspaceId && !each.closed)) {
      for (const [at, card] of cards) if (at.startsWith(`${workspaceId}:`)) { cards.delete(at); epoch(at); card.stop(); end(card.instance) }
      previews.workspaceClosed(workspaceId)
    }
    host.router.notify(workspaceId, topic)
  }
  core.links.componentCards = cardProjections(workspaceId => store.workspace(workspaceId).layout, workspaceId => host.router.notify(workspaceId, 'agents'))
  // B2 part 2: permissions. The card's current instance (the one its watcher follows), checked against the proof the
  // dialog froze; a decision is saved under the projected tuple only, and only for a capability its manifest asks for.
  const current = (workspace: unknown, nodeId: unknown) => {
    const target = node(workspace, nodeId), instance = cards.get(key(target.workspaceId, target.nodeId))?.instance
    return { target, value: instance ? bridge.card(instance) : undefined }
  }
  const status = ({ binding, pkg }: ComponentInstance): ComponentStatus => {
    const origins = pkg.manifest.requests.http ?? []
    return {
      proof: proofOf(binding), name: pkg.manifest.name,
      grants: grants(pkg.manifest, host.decisions.list(binding)),
      credentials: host.credentials.list().filter(each => origins.includes(each.origin)),
      credential: host.credentials.selected(binding)?.ref ?? null
    }
  }
  const decide = (workspace: unknown, nodeId: unknown, proof: unknown, capability: unknown, allowed: boolean) => {
    const { target, value } = current(workspace, nodeId), binding = proven(value?.binding, target, proof)
    const asking = z.string().parse(capability)
    if (!asked(value!.pkg.manifest).includes(asking)) throw new Error('component_permission_denied')
    host.decisions.decide(decisionKey(binding, asking), allowed)
    return status(value!)
  }
  handle('component:status', (workspace, nodeId, instance) => {
    const { value } = current(workspace, nodeId)
    if (!value || value.binding.instance !== instance) throw new Error('component_document_changed')
    return status(value)
  })
  // U3: the card's renderer says whether this instance is on screen (canvas viewport, active workspace, window shown);
  // only the card's current instance counts, and only it may hold the usage service's retain.
  handle('component:visible', (workspace, nodeId, instance, visible) => {
    const { value } = current(workspace, nodeId)
    if (!value || value.binding.instance !== instance) return false
    return host.router.cardVisible(value.binding.instance, z.boolean().parse(visible))
  })
  // U3: Configurações → Uso das IAs. Every provider of the registry with its preference; turning one off stops its
  // detection and reading at once (rescan), turning one on detects it again.
  const usageProviders = (): UsageProviderSetting[] => USAGE_PROVIDERS.map(def => ({ id: def.id, name: def.name, enabled: host.usagePreferences.enabled(def) }))
  handle('usage:providers', () => usageProviders())
  handle('usage:provider-set', async (providerId, enabled) => {
    const def = USAGE_PROVIDERS.find(each => each.id === z.string().parse(providerId))
    if (!def) throw new Error('usage_provider_unknown')
    await host.usagePreferences.set(def.id, z.boolean().parse(enabled))
    host.usage.rescan()
    return usageProviders()
  })
  handle('component:action-grants', (workspace, nodeId, proof) => {
    const { target, value } = current(workspace, nodeId)
    const binding = proven(value?.binding, target, proof)
    return host.actions.grants.list(binding, value!.pkg.manifest.actions ?? [])
  })
  // W3 (decision 7): the factory preset in one click, for the card's live instance with its proof. Only a package of
  // the app's own factory directory (never a copy, an import or a manifest claiming origin) and never a preview.
  handle('component:preset-apply', (workspace, nodeId, proof) => {
    const { target, value } = current(workspace, nodeId)
    const binding = proven(value?.binding, target, proof)
    if (dirname(value!.pkg.root) !== resolve(factory)) throw new Error('component_permission_denied')
    return host.applyPreset(binding, value!.pkg.manifest)
  })
  handle('component:action-grants-edit', (workspace, nodeId, proof, edit) => {
    const { target, value } = current(workspace, nodeId)
    const binding = proven(value?.binding, target, proof)
    const result = host.actions.grants.edit(binding, value!.pkg.manifest.actions ?? [], ActionGrantEdit.parse(edit))
    host.actions.recheck(binding.workspaceId)
    return result
  })
  handle('component:authorize',(workspace, nodeId, proof, capability, allowed) => decide(workspace, nodeId, proof, capability, z.boolean().parse(allowed)))
  handle('component:revoke', (workspace, nodeId, proof, capability) => decide(workspace, nodeId, proof, capability, false))
  // The credential profile a component uses: chosen here by the user, never named by the component; only one whose
  // origin its manifest asks for. A new manifest inherits none.
  handle('component:credential', (workspace, nodeId, proof, ref) => {
    const { target, value } = current(workspace, nodeId), binding = proven(value?.binding, target, proof)
    const chosen = host.credentials.list().find(each => each.ref === ComponentCredentialRef.parse(ref))
    if (!chosen || !(value!.pkg.manifest.requests.http ?? []).includes(chosen.origin)) throw new Error('component_credential_unavailable')
    host.credentials.select(binding, chosen.ref)
    return status(value!)
  })
  // Nenhuma: the component keeps no profile (jira answers component_credential_unavailable). The same proof check; the
  // profile itself stays saved, and other components keep theirs.
  handle('component:credential:unselect', input => {
    const request = ComponentCredentialUnselect.parse(input)
    const { target, value } = current(request.workspaceId, request.nodeId), binding = proven(value?.binding, target, request.proof)
    host.credentials.unselect(binding)
    return status(value!)
  })
  // T1 (§6.4 §17): any card of this (workspace, component) reads component:missing again when its settings are saved or
  // a secret is set or removed, from whichever card or the studio. Ids only, never a value.
  const configChanged = (change: ComponentConfigChanged) => send('component:config-changed', change)
  const stopSecretsWatch = host.secrets.onChange(change => configChanged({ workspaceId: change.workspaceId, componentId: change.componentId }))
  window.once('closed', stopSecretsWatch)
  // Settings (§6.4 §9): by component and workspace, no proof (the user fills them even while the card fails). Only for an
  // installed or factory package whose manifest is valid now; values are checked against that manifest. Saving tells
  // the component's live instances in that workspace (event settings).
  const settingsIpc = componentSettingsHandlers({
    settings: host.settings,
    workspace: workspaceId => store.workspace(workspaceId),
    load: async componentId => (await loadInstalledPackage(directory, componentId, factory)).manifest,
    changed: (workspaceId, componentId) => { host.router.settingsChanged(workspaceId, componentId); configChanged({ workspaceId, componentId }); host.bump(componentId, workspaceId) },
    closed: () => closed
  })
  handle('component:settings-get', input => settingsIpc.get(input))
  handle('component:settings-set', input => settingsIpc.set(input))
  // Secrets (§6.4 §10): the same target rule, no proof. State lists {key, label, set}, never a value; a write or a
  // removal cancels the calls in flight carrying that key (component-host). Using a key still needs secret:<key>.
  const secretsIpc = componentSecretsHandlers({
    secrets: host.secrets,
    workspace: workspaceId => store.workspace(workspaceId),
    load: async componentId => (await loadInstalledPackage(directory, componentId, factory)).manifest,
    closed: () => closed
  })
  handle('component:secrets-state', input => secretsIpc.state(input))
  handle('component:secret-adopt', input => secretsIpc.adopt(input))
  handle('component:secret-set', input => secretsIpc.set(input))
  handle('component:secret-remove', input => secretsIpc.remove(input))
  // T1: what the card says while a required setting or secret of the installed manifest has no value (Falta
  // configurar), and what opens the dialog when the card is created. Keys and labels only, never a value.
  const missingTarget = componentTarget({ workspace: workspaceId => store.workspace(workspaceId), load: async componentId => (await loadInstalledPackage(directory, componentId, factory)).manifest, closed: () => closed }, 'component_settings_invalid')
  handle('component:missing', async (input): Promise<ComponentMissing> => {
    const { workspaceId, manifest } = await missingTarget(input)
    const settings = new Set(host.settings.missing(manifest, workspaceId))
    // W3: a key this manifest replaces is adopted first, so a card that already had its write key is not "missing".
    try { host.secrets.migrateLegacy(manifest, workspaceId) } catch { /* the answer below still holds */ }
    return {
      settings: (manifest.settings ?? []).filter(setting => settings.has(setting.key)).map(setting => ({ key: setting.key, label: setting.label })),
      secrets: host.secrets.missing(manifest, workspaceId).map(secret => ({ key: secret.key, label: secret.label }))
    }
  })
  // v1.2 §13 (plan decisions 8 and 9): what an instance exposes, shown to the user. The card's dialog asks for its node's
  // view (component:exposed-get) and, while it stays open, gets the new view at most twice a second
  // (component:exposed-changed) when its instance's exposed state changes or its workspace's layout is saved (Quem lê);
  // nothing goes out while no dialog watches, and only for the watched node. The studio's panel gets this window's
  // preview's view (studio:preview-exposed). Values are never logged.
  const cardExposed = (workspace: unknown, nodeId: unknown): ComponentExposedView => {
    const target = node(workspace, nodeId)
    const instance = cards.get(key(target.workspaceId, target.nodeId))?.instance
    const value = instance ? bridge.card(instance) : undefined
    const snapshot = value ? host.router.exposed.snapshot(value.binding.instance) : undefined
    // Attached (its state is open only between attach and detach) and still this very connection.
    const live = value && snapshot?.kind === 'card' && snapshot.binding.generation === value.binding.generation ? { value, snapshot } : undefined
    return {
      workspaceId: target.workspaceId, nodeId: target.nodeId, instance: live ? live.value.binding.instance : null, revision: live?.snapshot.revision ?? 0,
      readers: exposedReaders(store.workspace(target.workspaceId).layout, target.nodeId), keys: live ? exposedKeys(live.value.pkg.manifest.exposes ?? [], live.snapshot) : [],
      messages: live ? cardMessages(live.value.binding, live.value.pkg.manifest.messages) : null
    }
  }
  // v1.3 (Agentes): declared, listening now (the router's connection; one it no longer holds is not listening).
  const cardMessages = (binding: ComponentBinding, declared: ComponentMessages | undefined): ComponentMessagesStatus => {
    try { return host.router.messages.status(binding, 'card') } catch {
      return { accepted: !!declared, listening: false, ...(declared?.description ? { description: declared.description } : {}) }
    }
  }
  const cardWatch = new ExposedCardWatch({ view: target => cardExposed(target.workspaceId, target.nodeId), send: view => send('component:exposed-changed', view) })
  const previewPush = throttled(() => {
    const value = bridge.previewOf(window.webContents.id), snapshot = value ? host.router.exposed.snapshot(value.binding.instance) : undefined
    if (!value || snapshot?.kind !== 'preview' || snapshot.binding.generation !== value.binding.generation) return
    const view: StudioPreviewExposed = { instance: value.binding.instance, revision: snapshot.revision, keys: exposedKeys(value.pkg.manifest.exposes ?? [], snapshot) }
    send('studio:preview-exposed', view)
  })
  // A1 (acabamentos, decision 1): the canvas card indicator. The renderer names its active workspace
  // (components:card-summary-watch, answered with the full snapshot); main then sends that workspace's whole summary
  // (components:card-summary) at most twice a second, its own payload: counts and a boolean, never names or values.
  const summaries = new ComponentCardSummaries({
    summary: workspaceId => {
      const saved = store.workspace(workspaceId)
      if (saved.closed) throw new Error('component_not_found')
      return cardSummary(workspaceId, saved.layout, nodeId => {
        const instance = cards.get(key(workspaceId, nodeId))?.instance
        const value = instance ? bridge.card(instance) : undefined
        const count = value ? host.router.exposed.count(value.binding.instance) : undefined
        if (!value || count?.kind !== 'card' || count.binding.generation !== value.binding.generation) return undefined
        return { keyCount: count.keys, listening: cardMessages(value.binding, value.pkg.manifest.messages).listening }
      })
    },
    send: summary => send('components:card-summary', summary)
  })
  handle('components:card-summary-watch', input => summaries.activate(ComponentCardSummaryTarget.parse(input).workspaceId))
  const stopExposed = host.onExposedChanged((binding, kind) => {
    if (kind === 'preview') previewPush.trigger()
    else cardWatch.exposedChanged(binding, kind)
    summaries.instanceChanged(binding, kind)
  })
  // v1.3 (Agentes): the card's on('message') started or stopped: the watched dialog's view says it (no polling).
  const stopListening = host.onListeningChanged((binding, kind) => { cardWatch.exposedChanged(binding, kind); summaries.instanceChanged(binding, kind) })
  const stopLayout = store.onLayoutSaved(workspaceId => { cardWatch.layoutSaved(workspaceId); summaries.changed(workspaceId); host.router.readersChanged(workspaceId); host.actions.recheck(workspaceId) })
  handle('component:exposed-get', input => cardWatch.get(ComponentExposedTarget.parse(input)))
  handle('component:exposed-unwatch', () => { cardWatch.unwatch() })
  // v1.3 (plan decision 7): the open card dialog's Mensagens recebidas (messageFeed above), for its node only.
  handle('component:messages-watch', input => { const target = ComponentExposedTarget.parse(input); messageFeed.watch(node(target.workspaceId, target.nodeId)) })
  handle('component:messages-unwatch', input => { messageFeed.unwatch(ComponentExposedTarget.parse(input)) })
  // The studio (§6.4 §11): files of the user's packages only (factory ones are read only and duplicated to edit),
  // the template, export and import. Before an import swaps a package or a delete removes it, every card of that
  // component loses its instance and its watcher (the folder moves) and is told the manifest changed, so it reserves
  // again. Reservations of that component are held by the gate for the whole transaction: one already reading the
  // package (with or without a card yet) is refused after its read, and none starts until the release.
  function invalidate(componentId: string) {
    for (const [at, card] of cards) {
      if (card.componentId !== componentId) continue
      cards.delete(at); epoch(at); card.stop(); end(card.instance)
      send('component:changed', { node: { workspaceId: card.workspaceId, nodeId: card.nodeId }, reason: 'manifest' })
    }
    previews.componentInvalidated(componentId)
  }
  // C1 (acabamentos, decision 4): a card to the factory component or the user copy it relates to (switch.ts). Before
  // the layout changes, the card ends like a studio swap ends it (epoch, instance with its ports, expose/listening and
  // calls in flight, watcher); the card reserves the new package once the renderer has the new componentId.
  const switchNode = (workspace: string, nodeId: string) => {
    const saved = store.workspace(workspace), card = saved.layout.nodes.find(each => each.id === nodeId && each.type === 'component')
    if (saved.closed || !card) throw new Error('component_not_found')
    const componentId = ComponentId.parse(card.data.componentId), origin = ComponentId.safeParse(card.data.componentOrigin)
    return { workspaceId: workspace, nodeId, componentId, ...(origin.success ? { componentOrigin: origin.data } : {}) }
  }
  handle('component:switch', input => switchComponent({
    node: switchNode,
    load: async componentId => {
      const pkg = await loadInstalledPackage(directory, componentId, factory)
      return { manifest: pkg.manifest, factory: dirname(pkg.root) === resolve(factory) }
    },
    ticket: componentId => gate.ticket(componentId),
    valid: (componentId, ticket) => gate.valid(componentId, ticket),
    end: (workspaceId, nodeId) => {
      const at = key(workspaceId, nodeId), card = cards.get(at)
      epoch(at)
      if (card) { cards.delete(at); card.stop(); end(card.instance) }
    },
    save: (target, result) => {
      try {
        const layout = store.workspace(target.workspaceId).layout
        store.saveLayout(target.workspaceId, { ...layout, nodes: layout.nodes.map(each => each.id === target.nodeId ? { ...each, data: componentSwitchedData(each.data, result) } : each) })
      } catch (error) {
        // Nothing switched, but the instance already ended: the card reserves its component again.
        send('component:changed', { node: { workspaceId: target.workspaceId, nodeId: target.nodeId }, reason: 'files' })
        throw error
      }
      core.links.componentCards(target.workspaceId)
    },
    closed: () => closed
  }, input).catch(error => {
    throw new Error(error instanceof Error && /^component_[a-z_]+$/.test(error.message) ? error.message : 'component_switch_failed')
  }))
  const studio = new ComponentStudio({ directory, factory, hold: componentId => gate.hold(componentId), forget: componentId => forgetComponentGrants(store.db, componentId) })
  for (const [name, handler] of Object.entries(studioHandlers(studio, () => closed))) handle(name, handler)
  // Exportar and Importar (T7): the native dialogs, over the main window; the file is written and read here.
  const filters = [{ name: 'Componente do staticCore', extensions: ['json'] }]
  const dialogs = studioDialogHandlers(studio, {
    save: async name => { const result = await dialog.showSaveDialog(window, { title: 'Exportar componente', defaultPath: join(app.getPath('downloads'), name), filters }); return result.canceled || !result.filePath ? null : result.filePath },
    open: async () => { const result = await dialog.showOpenDialog(window, { title: 'Importar componente', properties: ['openFile'], filters }); return result.canceled ? null : result.filePaths[0] ?? null },
    size: async filename => (await stat(filename)).size,
    read: filename => readFile(filename, 'utf8'),
    write: (filename, text) => writeFile(filename, text, 'utf8')
  }, () => closed)
  for (const [name, handler] of Object.entries(dialogs)) handle(name, handler)
  // The studio's preview (§6.4 §12): one instance per window for a valid user or factory package in an open project,
  // the same host, CSP, token, frame binding and handshake as a card; grants and storage of its session in memory only.
  // It ends with studio:preview-destroy, the project closing, the window closing, or the component replaced or deleted
  // (invalidate above); the studio ends it itself when it switches project. Its files' watcher ends the instance and
  // tells studio:preview-changed (the studio reserves again; the session stays).
  const previews = new ComponentPreviews({
    bridge,
    embedder: () => window.webContents.id,
    workspace: workspaceId => { const saved = store.workspace(id.parse(workspaceId)); if (!saved || saved.closed) throw new Error('component_not_found') },
    load: componentId => loadInstalledPackage(directory, componentId, factory),
    // B1: the disk side of the draft's effective quotas.
    files: packageFiles,
    gate,
    watch: watchComponent,
    send,
    router: host.router,
    messages: host.router.messages,
    http: host.http,
    closed: () => closed
  })
  window.webContents.once('destroyed', () => previews.close())
  for (const [name, handler] of Object.entries(previewHandlers(previews))) handle(name, handler)
  return {
    close() {
      closed = true
      for (const card of cards.values()) { card.stop(); expected.add(card.instance) }
      previews.close()
      stopExposed(); stopListening(); stopLayout(); cardWatch.unwatch(); summaries.close(); messageFeed.unwatch(); previewPush.cancel()
      stopTheme(); cards.clear(); host.close(); bridge.close()
    }
  }
}
