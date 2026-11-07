import { contextBridge, ipcRenderer } from 'electron'
import type { AutoResumeProgress, DesktopApi, NoteCardChanged, NoteChanged, PortalNode, PortalProgress, TerminalEvent } from '../../packages/protocol'
const api: DesktopApi = {
  workspaces: () => ipcRenderer.invoke('workspace:list'),
  createWorkspace: () => ipcRenderer.invoke('workspace:create'),
  updateWorkspace: (workspace, input) => ipcRenderer.invoke('workspace:update', workspace, input),
  pickWorkspaceFolder: workspace => ipcRenderer.invoke('workspace:pick-folder', workspace),
  closeWorkspace: workspace => ipcRenderer.invoke('workspace:close', workspace),
  reopenWorkspace: workspace => ipcRenderer.invoke('workspace:reopen', workspace),
  removeWorkspace: (workspace, typedName) => ipcRenderer.invoke('workspace:remove', workspace, typedName),
  liveTerminals: () => ipcRenderer.invoke('workspace:live'),
  onLiveTerminals: callback => { const listener = (_event: unknown, live: Record<string, number>) => callback(live); ipcRenderer.on('workspace:live', listener); return () => ipcRenderer.removeListener('workspace:live', listener) },
  saveLayout: (id, layout) => ipcRenderer.invoke('layout:save', id, layout),
  saveNote: (workspace, id, content, revision) => ipcRenderer.invoke('note:save', workspace, id, content, revision),
  onNoteChanged: callback => { const listener = (_event: unknown, change: NoteChanged) => callback(change); ipcRenderer.on('note:changed', listener); return () => ipcRenderer.removeListener('note:changed', listener) },
  onNoteCard: callback => { const listener = (_event: unknown, change: NoteCardChanged) => callback(change); ipcRenderer.on('note:card', listener); return () => ipcRenderer.removeListener('note:card', listener) },
  launch: input => ipcRenderer.invoke('terminal:launch', input),
  roles: workspace => ipcRenderer.invoke('role:list', workspace),
  snapshot: id => ipcRenderer.invoke('terminal:snapshot', id),
  input: (id, data) => ipcRenderer.invoke('terminal:input', id, data),
  prefill: (id, text) => ipcRenderer.invoke('terminal:prefill', id, text),
  resize: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
  stop: id => ipcRenderer.invoke('terminal:stop', id),
  reopen: (workspace, node, resume) => ipcRenderer.invoke('terminal:reopen', workspace, node, resume),
  presets: () => ipcRenderer.invoke('presets:list'),
  checkStartup: startup => ipcRenderer.invoke('presets:check', startup),
  configureCard: (workspace, node, options) => ipcRenderer.invoke('card:configure', workspace, node, options),
  createTerminal: (workspace, options, area) => ipcRenderer.invoke('terminal:create', workspace, options, area),
  queue: (workspace, node) => ipcRenderer.invoke('queue:state', workspace, node),
  pauseQueue: (card, expectedAgentId, paused) => ipcRenderer.invoke('queue:pause', card, expectedAgentId, paused),
  cancelRequest: (card, expectedAgentId, requestId) => ipcRenderer.invoke('queue:cancel', card, expectedAgentId, requestId),
  resolveDelivery: input => ipcRenderer.invoke('delivery:resolve', input),
  onFlush: callback => { const listener = () => { void Promise.resolve().then(callback).catch(() => {}).finally(() => ipcRenderer.send('app:flushed')) }; ipcRenderer.on('app:flush', listener); return () => ipcRenderer.removeListener('app:flush', listener) },
  onTerminal: callback => { const listener = (_event: unknown, event: TerminalEvent) => callback(event); ipcRenderer.on('terminal:event', listener); return () => ipcRenderer.removeListener('terminal:event', listener) },
  portalCreate: (workspace, node) => ipcRenderer.invoke('portal:create', workspace, node),
  portalBounds: input => ipcRenderer.invoke('portal:bounds', input),
  portalNavigate: input => ipcRenderer.invoke('portal:navigate', input),
  portalHistory: input => ipcRenderer.invoke('portal:history', input),
  portalState: (workspace, node) => ipcRenderer.invoke('portal:state', workspace, node),
  portalDestroy: (workspace, node) => ipcRenderer.invoke('portal:destroy', workspace, node),
  portalInterrupt: node => ipcRenderer.invoke('portal:interrupt', node),
  portalRecover: node => ipcRenderer.invoke('portal:recover', node),
  componentsList: () => ipcRenderer.invoke('components:list'),
  componentReserve: (workspace, node) => ipcRenderer.invoke('component:reserve', workspace, node),
  componentThemeSet: theme => ipcRenderer.invoke('component:theme:set', theme),
  componentHello: (workspace, node, instance) => ipcRenderer.invoke('component:hello', workspace, node, instance),
  componentEcho: (workspace, node, message) => ipcRenderer.invoke('component:echo', workspace, node, message),
  componentDestroy: (workspace, node) => ipcRenderer.invoke('component:destroy', workspace, node),
  onComponentChanged: callback => { const listener = (_event: unknown, change: Parameters<typeof callback>[0]) => callback(change); ipcRenderer.on('component:changed', listener); return () => ipcRenderer.removeListener('component:changed', listener) },
  onComponentRevoked: callback => { const listener = (_event: unknown, revoked: Parameters<typeof callback>[0]) => callback(revoked); ipcRenderer.on('component:revoked', listener); return () => ipcRenderer.removeListener('component:revoked', listener) },
  componentStatus: (workspace, node, instance) => ipcRenderer.invoke('component:status', workspace, node, instance),
  componentAuthorize: (workspace, node, proof, capability, allowed) => ipcRenderer.invoke('component:authorize', workspace, node, proof, capability, allowed),
  componentRevoke: (workspace, node, proof, capability) => ipcRenderer.invoke('component:revoke', workspace, node, proof, capability),
  componentCredential: (workspace, node, proof, ref) => ipcRenderer.invoke('component:credential', workspace, node, proof, ref),
  componentCredentialUnselect: (workspaceId, nodeId, proof) => ipcRenderer.invoke('component:credential:unselect', { workspaceId, nodeId, proof }),
  componentSettingsGet: (workspaceId, componentId) => ipcRenderer.invoke('component:settings-get', { workspaceId, componentId }),
  componentSettingsSet: (workspaceId, componentId, values) => ipcRenderer.invoke('component:settings-set', { workspaceId, componentId, values }),
  componentSecretsState: (workspaceId, componentId) => ipcRenderer.invoke('component:secrets-state', { workspaceId, componentId }),
  componentSecretSet: (workspaceId, componentId, key, value) => ipcRenderer.invoke('component:secret-set', { workspaceId, componentId, key, value }),
  componentSecretRemove: (workspaceId, componentId, key) => ipcRenderer.invoke('component:secret-remove', { workspaceId, componentId, key }),
  credentialsList: () => ipcRenderer.invoke('credentials:list'),
  credentialsCreate: input => ipcRenderer.invoke('credentials:create', input),
  credentialsDelete: ref => ipcRenderer.invoke('credentials:delete', { ref }),
  onComponentEscape: callback => { const listener = (_event: unknown, node: Parameters<typeof callback>[0]) => callback(node); ipcRenderer.on('component:escape', listener); return () => ipcRenderer.removeListener('component:escape', listener) },
  onPortalProgress: callback => { const listener = (_event: unknown, progress: PortalProgress) => callback(progress); ipcRenderer.on('portal:progress', listener); return () => ipcRenderer.removeListener('portal:progress', listener) },
  onPortalDeactivate: callback => { const listener = (_event: unknown, node: PortalNode) => callback(node); ipcRenderer.on('portal:deactivate', listener); return () => ipcRenderer.removeListener('portal:deactivate', listener) },
  captureAvailable: () => ipcRenderer.invoke('delivery:capture:available'),
  captureDelivery: input => ipcRenderer.invoke('delivery:capture', input),
  saveDeliveryCapture: input => ipcRenderer.invoke('delivery:capture:save', input),
  autoResumeState: workspace => ipcRenderer.invoke('auto-resume:state', workspace),
  cancelAutoResume: (workspace, node) => ipcRenderer.invoke('auto-resume:cancel', workspace, node),
  onAutoResume: callback => { const listener = (_event: unknown, progress: AutoResumeProgress) => callback(progress); ipcRenderer.on('auto-resume:progress', listener); return () => ipcRenderer.removeListener('auto-resume:progress', listener) }
}
contextBridge.exposeInMainWorld('stcore', api)
// A component's port (§6.4): main sends it here after the handshake; it goes only to the iframe of that instance
// (marked by its card), never to the page, which only relays the handshake.
const INSTANCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
ipcRenderer.on('component:port', (event, message: { kind?: unknown; binding?: { instance?: unknown } } | undefined) => {
  const instance = message?.binding?.instance
  const target = message?.kind === 'component:port' && event.ports.length === 1 && typeof instance === 'string' && INSTANCE.test(instance)
    ? document.querySelector<HTMLIFrameElement>(`iframe[data-component-instance="${instance}"]`)?.contentWindow : null
  if (!target) { for (const port of event.ports) port.close(); return }
  target.postMessage({ version: 1, kind: 'component:port', instance }, '*', [event.ports[0]])
})
