import { app, ipcMain } from 'electron'
import { join } from 'node:path'
import type { AutoResume } from '../auto-resume'
import { holdLocator } from '../restart-hold'
import type { Core } from './core'
import type { Launches } from './launches'
import type { Services } from './dispatcher'
import type { PipeState } from './pipe-server'

// The window's guards, the ordered shutdown and the renderer's load.
export function wireShutdown(core: Core, launches: Launches, { dispatcher }: Services, autoResume: AutoResume, pipe: PipeState, components: { close(): void }) {
  const { store, window, state, registry, terminals, requests } = core
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  app.on('before-quit', event => {
    if (state.closed) return
    event.preventDefault()
    if (state.shuttingDown) return
    state.shuttingDown = true
    // D47: from here an agent's exit no longer fails what is queued for it; it is held below for the next boot.
    requests.shuttingDown = true
    // Layout saves the renderer already sent land first. Pending deliveries may still record an uncertain outcome: wait
    // for them before closing the pipe and the db. Terminals end with their whole process tree before the db closes.
    // Launches in flight either spawn before terminals.close (and are ended with the rest) or are refused by it.
    // The boot's queue and its observers stop first (§6.5 §3); an item in a launch ends with it, bounded.
    const resumed = Promise.race([autoResume.close(), new Promise(resolve => setTimeout(resolve, 5000))])
    const launched = resumed.then(() => Promise.race([Promise.allSettled([...launches.launching.keys()]), new Promise(resolve => setTimeout(resolve, 10000))]))
    void flushLayout().then(() => launched).then(() => quitCodex()).then(() => dispatcher.close()).catch(() => {}).then(() => launches.invocations.close()).catch(() => {}).then(() => pipe.server?.close()).catch(() => {})
      .then(() => {
        // After every agent ended (the Codex resume ids harvested), while the registry still knows them.
        try {
          requests.holdForRestart(holdLocator({
            registry, nodeOf: (workspaceId, cardId) => requests.delivery.cardNode(workspaceId, cardId),
            fileOrigin: (workspaceId, nodeId) => store.workspace(workspaceId).layout.nodes.some(node => node.id === nodeId && node.type === 'file')
          }))
        } catch { /* Held nothing: they fail at boot. */ }
        registry.close(); return terminals.close()
      }).catch(() => {}).finally(() => {
        // Component ports, package watchers, the decisions' observer and the router (its operations in flight end)
        // go before the db, like every other part.
        try { components.close() } catch { /* Closing anyway. */ }
        store.close()
        state.closed = true; app.quit()
      })
  })
  // D32: a typed Codex asked to exit as a user would (Ctrl+C clears a draft or stops a turn, then quits) prints its
  // resume id, harvested when its end reaches the pipe (card-sync.ts). Bounded: the terminals are ended after it anyway.
  const quitCodex = async () => {
    const agents = registry.runningAgents('codex')
    for (let press = 0; press < 3 && agents.some(agent => agent.active); press++) {
      for (const agent of agents) if (agent.active) try { terminals.write(agent.shellId!, '\x03') } catch { /* Exited meanwhile. */ }
      await new Promise(resolve => setTimeout(resolve, 600))
    }
    for (const until = Date.now() + 2500; agents.some(agent => agent.active) && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 100))
  }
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
