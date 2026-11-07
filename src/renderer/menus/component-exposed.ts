// Exposto (v1.2 §13, plan decision 8): the labels of the table the card's dialog and the studio's panel share.
export const NOT_LIVE = 'Instância não está ativa; nada exposto'
// "atualizado há": seconds, then minutes, then hours.
export function ago(at: number | null, now: number) {
  if (at === null) return '—'
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  if (seconds < 5) return 'agora'
  if (seconds < 60) return `há ${seconds} s`
  if (seconds < 3600) return `há ${Math.floor(seconds / 60)} min`
  return `há ${Math.floor(seconds / 3600)} h`
}
export function bytesLabel(bytes: number | null) {
  if (bytes === null) return '—'
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KiB`
}
