// The Recursos panel. cpu: % of the whole machine since the previous sample (null on the first one); bytes: private memory.
export type ResourceUsage = { cpu: number | null; bytes: number }
// pids and usage are empty/null for a card with no process now (an unloaded card, an agent card with no open session).
// shared: another card runs in one of the same processes, so its usage is not this card's alone.
// conversations (contrato 6.10): of an agent card, each one with an open session: its agents' processes (each the root of
// a tree) and what those trees use, part of the card's own pids and usage. type 'conversation': one with an open session and no card, by its own id.
export type ResourceCard = { id: string; title: string; type: string; conversations?: { id: string; pids: number[]; usage: ResourceUsage }[]; pids: number[]; usage: ResourceUsage | null; shared: boolean }
export type ResourceSample = {
  total: ResourceUsage; main: ResourceUsage; renderer: ResourceUsage; other: ResourceUsage
  workspaces: { id: string; name: string; usage: ResourceUsage; cards: ResourceCard[] }[]
}
