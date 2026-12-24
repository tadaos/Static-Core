import { session, shell } from 'electron'
import { ShowcaseItemRef, ShowcaseRef, ShowcaseShownInput, ShowcaseViewBinding } from '../../../packages/protocol/showcase'
import type { Dispatcher } from '../dispatcher'
import { Showcases } from '../showcase/service'
import { ShowcaseViews } from '../showcase/views'
import { effectiveCwd } from '../terminal-options'
import type { WebviewAttach } from '../webview-attach'
import type { Core } from './core'

// The Vitrine cards (contrato 6.11): what an agent shows the person, and the person's answer to it.
export function wireShowcases(core: Core, attach: WebviewAttach, dispatcher: Dispatcher) {
  const { handle, store, window, registry, requests, conversations } = core
  const send = (channel: string, value: unknown) => { if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, value) }
  const showcases = new Showcases({
    store, registry, requests, dispatcher,
    folder: agent => effectiveCwd(conversations.get(agent.engineConversation!).cwd, store.workspace(agent.workspaceId).cwd),
    changed: state => send('showcase:changed', state),
    itemChanged: change => send('showcase:item-changed', change),
    prune: (ref, keep) => views.prune(ref, keep)
  })
  const views: ShowcaseViews = new ShowcaseViews({
    attach, session: partition => session.fromPartition(partition, { cache: false }),
    item: ref => showcases.item(ref),
    emit: message => send('showcase:view-event', message)
  })
  dispatcher.useShowcases(showcases)
  // A reloaded window shows nothing yet: each card says again what is on screen.
  window.webContents.on('did-navigate', () => showcases.unwatchAll())
  handle('showcase:state', raw => showcases.state(ShowcaseRef.parse(raw)))
  handle('showcase:shown', raw => showcases.shown(ShowcaseShownInput.parse(raw)))
  handle('showcase:reserve-view', raw => views.reserve(ShowcaseItemRef.parse(raw)))
  handle('showcase:reload-view', raw => views.reload(ShowcaseViewBinding.parse(raw)))
  handle('showcase:release-view', raw => views.release(ShowcaseViewBinding.parse(raw)))
  handle('showcase:read-text', raw => showcases.readText(ShowcaseItemRef.parse(raw)))
  handle('showcase:targets', raw => showcases.targets(ShowcaseRef.parse(raw)))
  handle('showcase:feedback', raw => showcases.feedback(raw))
  handle('showcase:show-in-folder', async raw => shell.showItemInFolder(await showcases.revealPath(ShowcaseItemRef.parse(raw))))
  handle('showcase:remove', raw => showcases.remove(ShowcaseRef.parse(raw)))
  return {
    guest: (ref: ShowcaseRef) => views.guest(ref),
    closeWorkspace: (workspaceId: string) => showcases.closeWorkspace(workspaceId),
    close() { showcases.close(); views.close() }
  }
}
export type ShowcaseWiring = ReturnType<typeof wireShowcases>
