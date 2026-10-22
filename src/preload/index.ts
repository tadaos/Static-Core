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
  queue: session => ipcRenderer.invoke('queue:state', session),
  pauseQueue: (session, paused) => ipcRenderer.invoke('queue:pause', session, paused),
  cancelRequest: (session, requestId) => ipcRenderer.invoke('queue:cancel', session, requestId),
  resolveRequest: (session, requestId) => ipcRenderer.invoke('queue:resolve', session, requestId),
  trustClaude: (session, trusted) => ipcRenderer.invoke('claude:trust', session, trusted),
  edgeStatus: workspace => ipcRenderer.invoke('edge:status', workspace),
  authorizeEdge: (workspace, edgeId, capabilities) => ipcRenderer.invoke('edge:authorize', workspace, edgeId, capabilities),
  revokeEdge: (workspace, edgeId) => ipcRenderer.invoke('edge:revoke', workspace, edgeId),
  onFlush: callback => { const listener = () => { void Promise.resolve().then(callback).catch(() => {}).finally(() => ipcRenderer.send('app:flushed')) }; ipcRenderer.on('app:flush', listener); return () => ipcRenderer.removeListener('app:flush', listener) },
  onTerminal: callback => { const listener = (_event: unknown, event: TerminalEvent) => callback(event); ipcRenderer.on('terminal:event', listener); return () => ipcRenderer.removeListener('terminal:event', listener) }
}
contextBridge.exposeInMainWorld('stcore', api)
