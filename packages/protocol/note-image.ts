export const NOTE_LOAD_IMAGE = 'note:load-image'
export type NoteImageResult = { ok: true; dataUrl: string } | {
  ok: false
  reason: 'sender' | 'url' | 'busy' | 'destination' | 'redirect' | 'http' | 'type' | 'size' | 'timeout' | 'network'
}
