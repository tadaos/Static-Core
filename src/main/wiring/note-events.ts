import type { NoteChanged } from '../../../packages/protocol'
import type { Store } from '../store'

export function forwardNoteChanges(store: Pick<Store, 'onNoteChanged'>, window: {
  isDestroyed(): boolean
  webContents: { send(channel: string, change: NoteChanged): void }
  once(event: 'closed', listener: () => void): unknown
}) {
  const stop = store.onNoteChanged(change => {
    if (!window.isDestroyed()) window.webContents.send('note:changed', change)
  })
  window.once('closed', stop)
  return stop
}
