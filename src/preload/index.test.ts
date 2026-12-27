import { expect, it, vi } from 'vitest'
import type { DesktopApi, NoteChanged } from '../../packages/protocol'
const electron=vi.hoisted(()=>({contextBridge:{exposeInMainWorld:vi.fn()},ipcRenderer:{on:vi.fn(),removeListener:vi.fn(),invoke:vi.fn()},webUtils:{getPathForFile:vi.fn()}}))
vi.mock('electron',()=>electron)
import './index'

it('forwards File commands and subscribes to the two typed event channels', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const ref = { workspaceId: 'workspace', nodeId: 'file' }
  const binding = { ...ref, viewId: 'view', generation: 1, revision: 'hash' }
  await api.fileReserveView({ ...ref, revision: binding.revision })
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:reserve-view', { ...ref, revision: binding.revision })
  const input = { binding, command: { type: 'goTo' as const, page: 3 } }
  await api.fileViewCommand(input)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:view-command', input)
  const proposal = { ...ref, proposalId: 'proposal' }
  await api.fileReserveView({ ...proposal, revision: binding.revision })
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:reserve-view', { ...proposal, revision: binding.revision })
  const savedCopy = { ...ref, receipt: 'saved' }
  for (const [channel, run, argument] of [
    ['file:proposals', () => api.fileProposals(ref), ref],
    ['file:proposal-save', () => api.fileProposalSave(proposal), proposal],
    ['file:proposal-open', () => api.fileProposalOpen(proposal), proposal],
    ['file:proposal-discard', () => api.fileProposalDiscard(proposal), proposal],
    ['file:proposal-follow-copy', () => api.fileProposalFollowCopy(savedCopy), savedCopy]
  ] as const) {
    await run()
    expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith(channel, argument)
  }
  for (const [channel, subscribe, value] of [
    ['file:changed', api.onFileChanged, { ...ref, status: 'changed' }],
    ['file:view-event', api.onFileViewEvent, { binding, event: { type: 'ready' } }]
  ] as const) {
    const callback = vi.fn(), stop = subscribe(callback)
    const listener = electron.ipcRenderer.on.mock.calls.at(-1)![1]
    expect(electron.ipcRenderer.on).toHaveBeenLastCalledWith(channel, listener)
    listener({}, value)
    expect(callback).toHaveBeenCalledWith(value)
    stop()
    expect(electron.ipcRenderer.removeListener).toHaveBeenLastCalledWith(channel, listener)
  }
})

it('forwards the Vitrine calls and its three events', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const ref = { workspaceId: 'workspace', nodeId: 'showcase' }, item = { ...ref, itemId: 'item' }, binding = { ...item, viewId: 'view', generation: 1 }, answer = { ...item, choose: true }
  for (const [channel, run, argument] of [
    ['showcase:state', () => api.showcaseState(ref), ref], ['showcase:shown', () => api.showcaseShown(item), item],
    ['showcase:reserve-view', () => api.showcaseReserveView(item), item], ['showcase:reload-view', () => api.showcaseReloadView(binding), binding],
    ['showcase:release-view', () => api.showcaseReleaseView(binding), binding], ['showcase:read-text', () => api.showcaseReadText(item), item],
    ['showcase:targets', () => api.showcaseTargets(ref), ref], ['showcase:feedback', () => api.showcaseFeedback(answer), answer],
    ['showcase:show-in-folder', () => api.showcaseShowInFolder(item), item], ['showcase:remove', () => api.showcaseRemove(ref), ref]
  ] as const) {
    await run()
    expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith(channel, argument)
  }
  for (const [channel, subscribe] of [['showcase:changed', api.onShowcaseChanged], ['showcase:item-changed', api.onShowcaseItemChanged], ['showcase:view-event', api.onShowcaseViewEvent]] as const) {
    const callback = vi.fn(), stop = subscribe(callback), listener = electron.ipcRenderer.on.mock.calls.at(-1)![1]
    expect(electron.ipcRenderer.on).toHaveBeenLastCalledWith(channel, listener)
    listener({}, ref)
    expect(callback).toHaveBeenCalledWith(ref)
    stop()
    expect(electron.ipcRenderer.removeListener).toHaveBeenLastCalledWith(channel, listener)
  }
})

it('uses webUtils for a native drop and sends only the resolved path with card geometry', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const file = new File([], 'apresentação.pptx')
  const path = 'C:/Teste/apresentação.pptx'
  electron.webUtils.getPathForFile.mockReturnValueOnce(path).mockReturnValueOnce('')
  expect(api.filePathForDrop(file)).toBe(path)
  expect(electron.webUtils.getPathForFile).toHaveBeenCalledWith(file)
  expect(api.filePathForDrop(file)).toBeNull()
  const input = { workspaceId: 'workspace', position: { x: 8, y: 16 }, path }
  await api.fileOpenDropped(input)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:open-dropped', input)
})

it('forwards the File observations and agent request IPC', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const ref = { workspaceId: 'workspace', nodeId: 'file' }
  const add = { ...ref, id: 'comment', revision: 'hash', anchor: { unit: 'line' as const, number: 1, quote: '' }, text: 'Observação' }
  const ask = { ...ref, requestId: 'request', target: { nodeId: 'terminal', agentId: 'agent', generation: 1 }, text: 'Revise', previewHash: 'a'.repeat(64) }
  await api.fileCommentCreate(add)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:comment-create', add)
  await api.fileAskAgent(ask)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:ask-agent', ask)
  const notify = vi.fn()
  const stop = api.onFileCommentsChanged(notify)
  const listener = electron.ipcRenderer.on.mock.calls.at(-1)![1]
  expect(electron.ipcRenderer.on).toHaveBeenLastCalledWith('file:comments-changed', listener)
  listener({}, { ...ref, seq: 4 })
  expect(notify).toHaveBeenCalledWith({ ...ref, seq: 4 })
  stop()
  expect(electron.ipcRenderer.removeListener).toHaveBeenLastCalledWith('file:comments-changed', listener)
  await api.fileAgentRequests(ref)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('file:agent-requests', ref)
  const changed = vi.fn()
  const unsubscribe = api.onFileAgentRequestChanged(changed)
  const requestListener = electron.ipcRenderer.on.mock.calls.at(-1)![1]
  expect(electron.ipcRenderer.on).toHaveBeenLastCalledWith('file:agent-request-changed', requestListener)
  requestListener({}, ref)
  expect(changed).toHaveBeenCalledWith(ref)
  unsubscribe()
  expect(electron.ipcRenderer.removeListener).toHaveBeenLastCalledWith('file:agent-request-changed', requestListener)
})

it('forwards the live permission proof and revision for action grants', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const proof = { componentId: 'demo', manifestHash: 'a'.repeat(64), instance: 'instance', generation: 1 }
  await api.componentActionGrants('workspace', 'node', proof)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('component:action-grants', 'workspace', 'node', proof)
  const edit = { revision: 'b'.repeat(64), actor: 'component' as const, allowed: false, change: { kind: 'actions' as const, keys: ['move'] } }
  await api.componentActionGrantsEdit('workspace', 'node', proof, edit)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('component:action-grants-edit', 'workspace', 'node', proof, edit)
})

it('forwards the factory preset and the secret adoption', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const proof = { componentId: 'demo', manifestHash: 'a'.repeat(64), instance: 'instance', generation: 1 }
  await api.componentPresetApply('workspace', 'node', proof)
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('component:preset-apply', 'workspace', 'node', proof)
  await api.componentSecretAdopt('workspace', 'demo', 'trello', 'trelloWrite')
  expect(electron.ipcRenderer.invoke).toHaveBeenLastCalledWith('component:secret-adopt', { workspaceId: 'workspace', componentId: 'demo', key: 'trello', from: 'trelloWrite' })
})

it('requests a note image on demand and returns the main process result', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const result = { ok: true, dataUrl: 'data:image/gif;base64,R0lGODlh' }
  electron.ipcRenderer.invoke.mockResolvedValueOnce(result)
  expect(await api.loadNoteImage('https://example.org/image')).toEqual(result)
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith('note:load-image', 'https://example.org/image')
})

it('forwards the original note link and returns the main process decision', async () => {
  const api = electron.contextBridge.exposeInMainWorld.mock.calls.find(call => call[0] === 'stcore')![1] as DesktopApi
  const result = { ok: false, reason: 'url' }
  electron.ipcRenderer.invoke.mockResolvedValueOnce(result)
  expect(await api.openNoteLink('//host')).toEqual(result)
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith('note:open-link', '//host')
})

it('repeats a chord taken from an embedded page as a key on the window', () => {
  const target = { dispatchEvent: vi.fn() }
  vi.stubGlobal('window', target)
  vi.stubGlobal('KeyboardEvent', class { constructor(public type: string, public init: object) {} })
  try {
    const listener = electron.ipcRenderer.on.mock.calls.find(call => call[0] === 'app:shortcut')![1]
    listener({}, { key: 'p', shiftKey: true })
    expect(target.dispatchEvent).toHaveBeenCalledExactlyOnceWith({ type: 'keydown', init: { key: 'p', shiftKey: true, ctrlKey: true, cancelable: true } })
  } finally { vi.unstubAllGlobals() }
})

it('exposes onNoteChanged with the exact payload and a removable listener',()=>{
  const api=electron.contextBridge.exposeInMainWorld.mock.calls.find(call=>call[0]==='stcore')![1] as DesktopApi
  const callback=vi.fn(),stop=api.onNoteChanged(callback)
  const listener=electron.ipcRenderer.on.mock.calls.find(call=>call[0]==='note:changed')![1]
  const change:NoteChanged={workspaceId:'workspace',nodeId:'node',content:'agent text',revision:2}
  listener({},change)
  expect(callback).toHaveBeenCalledWith(change)
  stop()
  expect(electron.ipcRenderer.removeListener).toHaveBeenCalledWith('note:changed',listener)
})
