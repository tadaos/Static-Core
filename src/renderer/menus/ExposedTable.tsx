import { useEffect, useState } from 'react'
import type { ComponentExposedKey } from '../../../packages/protocol/components'
import { ago, bytesLabel } from './component-exposed'

// What an instance exposes (plan decision 8): key | label | declarada | bytes | atualizado há; a row opens to its value,
// the host's JSON text cut at 4 KiB, always rendered as text in a <pre> (never as HTML). "há" ticks every second.
export function ExposedTable({ keys, label }: { keys: readonly ComponentExposedKey[]; label: string }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const toggle = (key: string) => setOpen(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  return <table className="component-exposed" aria-label={label}>
    <thead><tr><th scope="col">Chave</th><th scope="col">Rótulo</th><th scope="col">Declarada</th><th scope="col">Bytes</th><th scope="col">Atualizado</th></tr></thead>
    <tbody>{keys.map(item => {
      const expanded = open.has(item.key)
      return [
        <tr key={item.key} data-set={item.value !== null || undefined}>
          <td><button type="button" className="component-exposed-key" aria-expanded={expanded} onClick={() => toggle(item.key)}><code>{item.key}</code></button></td>
          <td title={item.description ?? undefined}>{item.label ?? '—'}</td>
          <td>{item.declared ? 'sim' : 'não'}</td>
          <td>{bytesLabel(item.bytes)}</td>
          <td>{item.value === null ? '(não definida)' : ago(item.updatedAt, now)}</td>
        </tr>,
        expanded && <tr key={`${item.key}:value`} className="component-exposed-value"><td colSpan={5}>
          {item.description && <small>{item.description}</small>}
          {item.value === null ? <small>(não definida)</small> : <pre>{item.value}</pre>}
          {item.truncated && <small>… cortado em 4 KiB ({bytesLabel(item.bytes)} no total)</small>}
        </td></tr>
      ]
    })}</tbody>
  </table>
}
