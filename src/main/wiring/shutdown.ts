import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import type { BootTerminals } from '../boot-terminals'
import type { Core } from './core'
import type { Services } from './dispatcher'
import type { PipeState } from './pipe-server'

// The window's guards, the ordered shutdown and the renderer's load.
export function wireShutdown(core: Core, { dispatcher }: Services, boot: BootTerminals, pipe: PipeState, components: { close(): Promise<void> }) {
  const { store, window, state, registry, terminals } = core
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  app.on('before-quit', event => {
    if (state.closed) return
    event.preventDefault()
    if (state.shuttingDown) return
    state.shuttingDown = true
    // Layout saves the renderer already sent land first. Terminals end with their whole process tree before the db closes;
    // a launch from here on is refused. The boot's queue stops first; a card being opened ends with it, bounded.
    const booted = Promise.race([boot.close(), new Promise(resolve => setTimeout(resolve, 5000))])
    void flushLayout().then(() => booted).then(() => { dispatcher.close(); return pipe.server?.close() }).catch(() => {})
      .then(() => { registry.close(); return terminals.close() }).catch(() => {}).finally(() => {
      }).catch(() => {}).finally(async () => {
        // Component ports, package watchers, the decisions' observer and the router (its operations in flight end)
        // go before the db, like every other part. The agent engine's process is waited for, bounded there (engine.ts):
        // quitting before it ends would leave it, and the agents it runs, behind.
        try { await components.close() } catch { /* Closing anyway. */ }
        store.close()
        state.closed = true; app.quit()
      })
  })
  // The window's X goes through the same ordered shutdown, with the renderer still alive to flush its saves.
  window.on('close', event => { if (!state.closed) { event.preventDefault(); app.quit() } })
  // A renderer that does not answer (crashed, still loading) is not waited for.
  const flushLayout = () => window.isDestroyed() ? Promise.resolve() : new Promise<void>(resolve => {
    const done = (event?: Electron.IpcMainEvent) => {
      if (event && event.sender !== window.webContents) return
      ipcMain.removeListener('app:flushed', done); clearTimeout(timer); resolve()
    }
    const timer = setTimeout(done, 2000)
    ipcMain.on('app:flushed', done)
    window.webContents.send('app:flush')
  })
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void window.loadFile(join(__dirname, '../renderer/index.html'))
}
