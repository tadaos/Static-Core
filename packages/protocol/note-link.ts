export const NOTE_OPEN_LINK = 'note:open-link'
export type NoteLinkResult = { ok: true } | { ok: false; reason: 'sender' | 'url' | 'open-failed' }
