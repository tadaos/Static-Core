import { useState } from 'react'

export type Notice = { key: string; text: string; tone: 'warn' | 'info'; action?: { label: string; run(): void } }
// D33: the card's notices (an auto-resume that ended without a conversation, unconfirmed requests) behind one button in
// its header instead of strips over the terminal. Dispensar hides the ones listed now; a new or changed notice shows
// again.
export function Notices({ notices }: { notices: Notice[] }) {
  const [open, setOpen] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const shown = notices.filter(notice => !dismissed.has(notice.key + notice.text))
  if (!shown.length) return null
  const warn = shown.some(notice => notice.tone === 'warn')
  return <span className="card-notices nodrag">
    <button className={`notices-button${warn ? ' tone-warn' : ''}`} aria-expanded={open} aria-label={`Avisos (${shown.length})`} title="Avisos deste terminal" onClick={() => setOpen(value => !value)}>avisos {shown.length}</button>
    {open && <div className="notices-list" role="status" aria-label="Avisos">
      {shown.map(notice => <p key={notice.key} className={`tone-${notice.tone}`}>{notice.text}{notice.action && <button onClick={() => { notice.action!.run(); setOpen(false) }}>{notice.action.label}</button>}</p>)}
      <button className="notices-dismiss" onClick={() => { setDismissed(new Set([...dismissed, ...shown.map(notice => notice.key + notice.text)])); setOpen(false) }}>Dispensar</button>
    </div>}
  </span>
}
