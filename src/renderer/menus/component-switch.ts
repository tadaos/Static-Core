import type { ComponentListing, Layout } from '../../../packages/protocol'

// C1 (acabamentos, decisions 3 and 5): what a component card may switch to, from the installed list (components:list).
// A factory card: the user copies whose origin is its id (Usar cópia…). A copy: its factory original (Voltar ao
// original); a copy gone or refused: the origin saved in the card when it switched (recorded). Main checks it again.
export function switchOptions(listing: ComponentListing[], componentId: string, recorded?: string) {
  const current = listing.find(item => item.id === componentId)
  const factoryOf = (id: string | undefined) => id ? listing.find(item => item.id === id && item.factory && !item.error) ?? null : null
  if (current?.factory && !current.error) return { copies: listing.filter(item => !item.factory && !item.error && item.origin === componentId), original: null }
  return { copies: [], original: current && !current.error ? factoryOf(current.origin) : factoryOf(recorded) }
}
// The cards of a layout showing a component (the studio's Trocar N cards neste workspace).
export const cardsUsing = (layout: Layout | undefined, componentId: string) =>
  (layout?.nodes ?? []).filter(node => node.type === 'component' && node.data.componentId === componentId).map(node => node.id)
// The confirmation's text (decision 5).
export const SWITCH_WARNING = 'Permissões, configurações e segredos não são copiados; valores expostos e mensagens recomeçam.'
