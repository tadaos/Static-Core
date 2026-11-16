import type { ComponentMissing } from '../../../packages/protocol/components'

// T1 (Trello plan): the component cards this window has just created (Adicionar), not ones loaded with the layout or
// duplicated. The card takes its mark once, when it first reads what is missing: a fresh card with a required setting or
// secret without a value opens its dialog by itself, once (like the shell's modal); a loaded card only says it.
const fresh = new Set<string>()
export const markFreshComponent = (nodeId: string) => { fresh.add(nodeId) }
export const takeFreshComponent = (nodeId: string) => fresh.delete(nodeId)

// What the card says while something required has no value, and which tab Configurar opens (settings first).
export function missingSummary(missing: ComponentMissing | null): { text: string; tab: 'settings' | 'secrets' } | null {
  if (!missing || !missing.settings.length && !missing.secrets.length) return null
  const labels = [...missing.settings, ...missing.secrets].map(item => item.label)
  return { text: `Falta configurar: ${labels.join(', ')}.`, tab: missing.settings.length ? 'settings' : 'secrets' }
}
