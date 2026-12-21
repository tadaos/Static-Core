import { app, net, safeStorage, session, shell } from 'electron'
import { appendFileSync } from 'node:fs'
import { FakeUsage } from '../usage/fake'
import { Readable } from 'node:stream'
import { componentSecretHeaderValue, type ComponentBinding, type ComponentManifest, type ComponentPresetResult } from '../../../packages/protocol/components'
import { ComponentAgents } from '../components/agents'
import { ComponentReadApi } from '../components/api'
import type { ComponentInstance, ComponentInstanceKind } from '../components/bridge'
import { ComponentExposed } from '../components/exposed'
import { ComponentActions } from '../components/actions'
import { dispatchTargets as dispatchTargetsOf, exposedReaders, gitTerminals, linkedNotes } from '../components/exposed-view'
import { effectiveCwd } from '../presets'
import { engineDispatchTargets } from '../engine-access'
import { ComponentCredentials, componentCredentialHandlers } from '../components/credentials'
import { ComponentDecisions } from '../components/decisions'
import { ComponentHttp, type ComponentFetch } from '../components/http'
import { ComponentRouter } from '../components/router'
import { ComponentStorage } from '../components/storage'
import { ComponentSettings } from '../components/settings'
import { ComponentSecrets, cancelOnSecretChange, executorSecret } from '../components/secrets'
import { UsagePreferences } from '../usage/preferences'
import { USAGE_PROVIDERS } from '../usage/registry'
import { runCli } from '../usage/run'
import { UsageService } from '../usage/service'
import { SharedUsage, sharedUsageDir } from '../usage/shared'
import { watchAgents } from './component-events'
import { asked, decisionKey, sameInstance } from './component-grants'
import type { Core } from './core'

// The network a component's http.request goes out by (§6.4 §7): main's network stack in its own in-memory session (no
// Portal login, no cookies kept), never the renderer's. net.request and not session.fetch: with redirect 'manual'
// session.fetch fails the request ("Redirect was cancelled") instead of returning the 3xx, and ComponentHttp authorizes
// every hop itself. The system proxy applies, as for the rest of the app.
export function componentFetch(partition = 'stcore-components'): ComponentFetch {
  const ses = session.fromPartition(partition)
  return (url, options) => new Promise<Response>((resolve, reject) => {
    const signal = options.signal ?? undefined
    if (signal?.aborted) { reject(new Error('component_timeout')); return }
    const request = net.request({ url, method: options.method ?? 'GET', session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false, cache: 'no-store', referrerPolicy: 'no-referrer' })
    // Bound to the whole exchange, the body included: an abort while it is read ends the request.
    const abort = () => { request.abort(); reject(new Error('component_timeout')) }
    const done = () => signal?.removeEventListener('abort', abort)
    signal?.addEventListener('abort', abort, { once: true })
    new Headers(options.headers).forEach((value, key) => request.setHeader(key, value))
    request.on('redirect', (status, _method, location) => { done(); request.abort(); resolve(new Response(null, { status, headers: { location } })) })
    request.on('response', response => {
      const headers = new Headers()
      for (const [key, value] of Object.entries(response.headers)) for (const each of [value].flat()) headers.append(key, each)
      // Electron's IncomingMessage is a Node Readable (its typings say less).
      const stream = response as unknown as Readable
      stream.on('end', done); stream.on('error', done)
      const empty = [101, 204, 205, 304].includes(response.statusCode) || options.method === 'HEAD'
      if (empty) stream.resume()
      const body = empty ? null : Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>
      resolve(new Response(body, { status: response.statusCode, headers }))
    })
    request.on('error', error => { done(); reject(error) })
    if (typeof options.body === 'string') request.write(options.body)
    request.end()
  })
}
export type ComponentHost = ReturnType<typeof createComponentHost>
// The services behind a component's port (B2 part 2), on the store's database: the persisted decisions (each change cuts
// the tuple's operations in flight), its storage, the credentials (safeStorage), http through the network above and
// the router that answers the port. The http origins and every decision are read from the live instance with its whole
// identity (lookup: the bridge), never from what the iframe says. Credentials are managed only by the window's main
// frame (core.handle).
// preview (§6.4 §12): the studio preview's sessions. A preview binding is judged by its session (grants, storage), never
// by the persisted decisions, credential selection or namespace; the card path is unchanged.
export type ComponentPreviewScope = NonNullable<ConstructorParameters<typeof ComponentReadApi>[0]['preview']>
export function createComponentHost(core: Core, lookup: (instance: string) => ComponentInstance | undefined, theme: () => Record<string, string>, preview: ComponentPreviewScope) {
  const { store, registry, handle } = core
  const decisions = new ComponentDecisions(store.db)
  const credentials = new ComponentCredentials(store.db, safeStorage)
  const secrets = new ComponentSecrets(store.db, safeStorage)
  const live = (binding: ComponentBinding) => { const value = lookup(binding.instance); return value && sameInstance(value.binding, binding) ? value : undefined }
  const permits = (binding: ComponentBinding, capability: string) => preview.is(binding) ? preview.permits(binding, capability) : decisions.permits(decisionKey(binding, capability))
  const http = new ComponentHttp({
    fetch: componentFetch(),
    origins: binding => live(binding)?.pkg.manifest.requests.http ?? [],
    permits,
    // The preview has no credential profile: jira answers component_credential_unavailable there.
    credentials: { selected: binding => preview.is(binding) ? undefined : credentials.selected(binding), authorization: (origin, ref) => credentials.authorization(origin, ref) },
    secrets: {
      declared: binding => live(binding)?.pkg.manifest.secrets ?? [],
      value: (binding, key) => secrets.value(binding.componentId, binding.workspaceId, key)
    }
  })
  const agents = new ComponentAgents({
    registry,
    cards: workspaceId => store.workspace(workspaceId).layout.nodes.filter(node => node.type === 'terminal' && typeof node.data.sessionId === 'string')
      .map(node => ({ sessionId: node.data.sessionId!, name: String(node.data.title), preset: typeof node.data.preset === 'string' ? node.data.preset : undefined }))
  })
  const storage = new ComponentStorage(store.db)
  const settings = new ComponentSettings(store.db)
  // v2 V3 (§6.4 §22): what a pending proposal was made against, per (component, workspace): one counter bumped by any
  // secret saved or removed, settings saved, or storage written (Trello keeps its board there). Memory only: nothing
  // executable survives a restart. Never derived from a value.
  const versions = new Map<string, number>()
  const bump = (componentId: string, workspaceId: string) => { versions.set(`${componentId}|${workspaceId}`, (versions.get(`${componentId}|${workspaceId}`) ?? 0) + 1); actions.recheck(workspaceId) }
  // The key that serves the executor: a write key (use 'actions') or, W3, a key that declares its http methods (one key).
  const writeSecret = (binding: ComponentBinding, origin: string) => executorSecret(live(binding)?.pkg.manifest.secrets, origin)
  const actions = new ComponentActions({
    db: store.db,
    storageValue: (binding, key) => storage.get(binding, key),
    fetch: componentFetch(),
    // The same destination policy as http.request (origin granted, DNS: every address public, no .local).
    destination: (binding, url, signal) => http.destination(binding, url, signal),
    context: binding => String(versions.get(`${binding.componentId}|${binding.workspaceId}`) ?? 0),
    // The write token only (use 'actions'), with its own decision secret:<key>; never the read token.
    secret: (binding, action) => {
      const secret = writeSecret(binding, action.origin)
      if (!secret || !permits(binding, `secret:${secret.key}`)) return undefined
      const value = secrets.value(binding.componentId, binding.workspaceId, secret.key)
      return value === undefined ? undefined : { header: secret.inject.header, value: componentSecretHeaderValue(secret, value) }
    }
  })
  const stopSecretVersions = secrets.onChange(change => {
    store.db.prepare('DELETE FROM component_action_grants WHERE component_id=? AND workspace_id=?').run(change.componentId, change.workspaceId)
    bump(change.componentId, change.workspaceId)
  })
  // v2 V5 (§6.4 §23): the dispatch targets of a card instance: the terminal cards linked to its node by an edge with a
  // live agent now, each with an opaque id (per instance, never a session id), its label and idle/busy when known.
  // v2 V6 (§6.4 §24): the notes linked to the instance's node (opaque ids, labels), nothing else of the workspace.
  const noteTargets = (binding: ComponentBinding) => linkedNotes(store.workspace(binding.workspaceId).layout, binding)
  // Contrato 6.7: the linked agent cards too (Dispatcher.componentDispatch hands their dispatch to the engine).
  const dispatchTargets = (binding: ComponentBinding) => { const layout = store.workspace(binding.workspaceId).layout
    return [...dispatchTargetsOf(layout, binding, sessionId => agents.status(binding.workspaceId, sessionId)), ...engineDispatchTargets(layout, binding, node => registry.engineSession(binding.workspaceId, node))] }
  // Uso das IAs (U3): one service per app, its cache, locks and preferences shared by every instance on this account.
  // It reads only while a visible, granted card holds a retain (router.cardVisible); the preview never does.
  const usageDir = sharedUsageDir()
  const usageShared = new SharedUsage(usageDir)
  const usagePreferences = new UsagePreferences(usageDir, name => usageShared.lock(name))
  // The smoke's fake source (STCORE_USAGE_FAKE, never in a packaged app): no CLI and no shared folder are touched.
  const fakeUsage = !app.isPackaged && process.env.STCORE_USAGE_FAKE ? new FakeUsage(process.env.STCORE_USAGE_FAKE) : null
  const usage: Pick<UsageService, 'snapshot' | 'refresh' | 'retain' | 'rescan' | 'onChange'> = fakeUsage
    ?? new UsageService({ providers: USAGE_PROVIDERS, runner: runCli, shared: usageShared, isEnabled: id => usagePreferences.enabled(USAGE_PROVIDERS.find(def => def.id === id)!) })
  const api = new ComponentReadApi({
    workspace: workspaceId => { const saved = store.workspace(workspaceId); return { id: saved.id, name: saved.name, cwd: saved.cwd, closed: saved.closed } },
    decision: key => decisions.permits(key),
    agents, theme, http, settings, secrets, preview,
    storage,
    actions,
    dispatch: {
      targets: binding => dispatchTargets(binding).map(each => ({ id: each.id, label: each.label, state: each.state })),
      propose: (binding, target, requestId, text) => {
        const recipient = dispatchTargets(binding).find(each => each.id === target)
        if (!recipient) throw new Error('component_not_connected')
        return actions.proposeDispatch(binding, { nodeId: recipient.nodeId, label: recipient.label }, requestId, text)
      }
    },
    notes: {
      targets: binding => noteTargets(binding).map(each => ({ id: each.id, label: each.label })),
      propose: (binding, target, requestId, text) => {
        const recipient = noteTargets(binding).find(each => each.id === target)
        if (!recipient) throw new Error('component_not_connected')
        return actions.proposeNote(binding, { nodeId: recipient.nodeId, label: recipient.label }, requestId, text)
      }
    },
    // W3: a card's board stored (its scope ready) turns the factory preset's intent into the permanent grants, once.
    storageChanged: binding => {
      bump(binding.componentId, binding.workspaceId)
      try { if (actions.grants.settle(binding, live(binding)?.pkg.manifest.actions ?? []).granted) actions.recheck(binding.workspaceId) } catch { /* the grants stay as they were */ }
    },
    // GT2 (§25.12): the terminal cards linked by an edge and the cwd each shell starts in, from the saved layout.
    gitTerminals: binding => { const saved = store.workspace(binding.workspaceId); return gitTerminals(saved.layout, binding.nodeId, saved.cwd, (cwd, workspaceCwd) => effectiveCwd(cwd, workspaceCwd)) },
    // v2 V1 (§20): only the count of terminal cards linked by an edge, from the saved layout.
    readers: (workspaceId, nodeId) => exposedReaders(store.workspace(workspaceId).layout, nodeId).length,
    // snapshot: without a retain it is detection and the shared cache only (no CLI run); refresh is the button.
    usage: { get: () => usage.snapshot(), refresh: () => usage.refresh() },
    // v1.6: the url is already https on a declared and granted origin (ComponentReadApi). The smoke's fake opener
    // (STCORE_OPEN_FAKE, unpackaged only) appends the url to a file instead of starting a browser.
    openExternal: !app.isPackaged && process.env.STCORE_OPEN_FAKE
      ? async url => { appendFileSync(process.env.STCORE_OPEN_FAKE!, url + '\n') }
      : url => shell.openExternal(url)
  })
  // W3 (decision 7): the factory preset, only called for a factory package of a live card (the wiring checks). Grants the
  // network, key, storage and open-link capabilities the manifest asks for, and registers the intent for every scoped
  // non destructive action for the component and the agents; what is ready is granted now, the rest when its scope is
  // ready for the first time. Dispatch, notes, agents, context, git, usage and destructive actions stay out.
  const applyPreset = (binding: ComponentBinding, manifest: ComponentManifest): ComponentPresetResult => {
    const granted = asked(manifest).filter(capability => capability === 'storage' || /^(http|open|secret):/.test(capability))
    for (const capability of granted) decisions.decide(decisionKey(binding, capability), true)
    const declarations = manifest.actions ?? []
    const result = actions.grants.intend(binding, declarations)
    actions.recheck(binding.workspaceId)
    return { decisions: granted, intended: result.intended, granted: result.granted, grants: actions.grants.list(binding, declarations) }
  }
  // v1.2 §13: who watches what an instance exposes (the open dialog, the studio); told without values.
  const exposedListeners = new Set<(binding: ComponentBinding, kind: ComponentInstanceKind) => void>()
  // v1.3: who watches whether an instance listens to messages (the open dialog's Agentes); told on each transition.
  const listeningListeners = new Set<(binding: ComponentBinding, kind: ComponentInstanceKind) => void>()
  const router = new ComponentRouter(api, Date.now, new ComponentExposed({ changed: (binding, kind) => { for (const listener of exposedListeners) listener(binding, kind) } }),
    (binding, kind) => { for (const listener of listeningListeners) listener(binding, kind) })
  router.useUsage(usage)
  const unsubscribe = [
    stopSecretVersions,
    usage.onChange(() => router.usageChanged()),
    decisions.onChange(key => router.decisionChanged(key)),
    // v2 V3: any decision change re-checks that workspace's pending proposals (the same check runs before a send).
    decisions.onChange(key => {
      if (!decisions.permits(key)) actions.grants.revokeCapability(key)
      actions.recheck(key.workspaceId)
    }),
    // §6.4 §10: revoking secret:<key>, or changing/removing the key, ends the calls in flight carrying it.
    ...cancelOnSecretChange(decisions, secrets, http),
    // An agent or a shell revoked (it ended, the shell may stay open) or a card's association changed (§6.4 §8).
    watchAgents(registry, agents, workspaceId => router.notify(workspaceId, 'agents'))
  ]
  for (const [name, handler] of Object.entries(componentCredentialHandlers(credentials))) handle(name, handler)
  // An agent's activity (§6.4 §8) comes only from a hook the dispatcher accepted (never delivery readiness); a new
  // conversation forgets it, and so does a revocation (watchAgents). The other sources are in components.ts
  // (links.componentEvent, links.componentCards) and the pipe (the invocation lifecycle).
  core.links.componentHook = (session, event, payload) => {
    if (event === 'SessionStart') agents.forget(session.id)
    else if (!agents.hook(session, event, payload)) return
    router.notify(session.workspaceId, 'agents')
  }
  const onExposedChanged = (listener: (binding: ComponentBinding, kind: ComponentInstanceKind) => void) => { exposedListeners.add(listener); return () => { exposedListeners.delete(listener) } }
  const onListeningChanged = (listener: (binding: ComponentBinding, kind: ComponentInstanceKind) => void) => { listeningListeners.add(listener); return () => { listeningListeners.delete(listener) } }
  return { api, actions, applyPreset, bump, live, permits, dispatchTargets, noteTargets, decisions, credentials, settings, secrets, router, http, usage, usagePreferences, onExposedChanged, onListeningChanged, close() { for (const each of unsubscribe) each(); router.close(); fakeUsage?.close() } }
}
