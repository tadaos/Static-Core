// What the header's flexible parts keep, by class, before Conectar and Grupo give up their place: the start of the title,
// the state's dot, part of the branch. The rest of the header does not shrink for them.
export const FLEXIBLE: Record<string, number> = { 'card-title': 96, 'card-state': 24, 'worktree-badge': 60, 'link-tags': 0 }

// Whether a card's header fits its parts and all of the active card's actions, one gap between each two.
export const hasRoom = (width: number, gap: number, parts: number[], actions: number) =>
  parts.reduce((sum, part) => sum + part + gap, actions) <= width
