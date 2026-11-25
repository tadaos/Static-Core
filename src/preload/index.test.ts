import { expect, it, vi } from 'vitest'
import type { DesktopApi, NoteChanged } from '../../packages/protocol'
const electron=vi.hoisted(()=>({contextBridge:{exposeInMainWorld:vi.fn()},ipcRenderer:{on:vi.fn(),removeListener:vi.fn(),invoke:vi.fn()}}))
vi.mock('electron',()=>electron)
import './index'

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
