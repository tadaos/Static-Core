import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopApi, TerminalEvent } from '../../packages/protocol'
const api: DesktopApi = {
  workspaces: () => ipcRenderer.invoke('workspace:list'),
  createWorkspace: () => ipcRenderer.invoke('workspace:create'),
  saveLayout: (id, layout) => ipcRenderer.invoke('layout:save', id, layout),
  saveNote: (workspace, id, content, revision) => ipcRenderer.invoke('note:save', workspace, id, content, revision),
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
  queue: card => ipcRenderer.invoke('queue:state', card),
  pauseQueue: (card, expectedAgentId, paused) => ipcRenderer.invoke('queue:pause', card, expectedAgentId, paused),
  cancelRequest: (card, expectedAgentId, requestId) => ipcRenderer.invoke('queue:cancel', card, expectedAgentId, requestId),
  resolveRequest: (card, expectedAgentId, requestId) => ipcRenderer.invoke('queue:resolve', card, expectedAgentId, requestId),
  trustClaude: (card, expectedAgentId, trusted) => ipcRenderer.invoke('claude:trust', card, expectedAgentId, trusted),
  edgeStatus: workspace => ipcRenderer.invoke('edge:status', workspace),
  authorizeEdge: (workspace, edgeId, capabilities) => ipcRenderer.invoke('edge:authorize', workspace, edgeId, capabilities),
  revokeEdge: (workspace, edgeId) => ipcRenderer.invoke('edge:revoke', workspace, edgeId),
  onFlush: callback => { const listener = () => { void Promise.resolve().then(callback).catch(() => {}).finally(() => ipcRenderer.send('app:flushed')) }; ipcRenderer.on('app:flush', listener); return () => ipcRenderer.removeListener('app:flush', listener) },
  onTerminal: callback => { const listener = (_event: unknown, event: TerminalEvent) => callback(event); ipcRenderer.on('terminal:event', listener); return () => ipcRenderer.removeListener('terminal:event', listener) }
}
contextBridge.exposeInMainWorld('stcore', api)
