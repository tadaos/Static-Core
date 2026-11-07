// The studio's open files (plan decision 10): each tab keeps the text last read from or written to disk (base) and the
// buffer (text); dirty is text !== base. A change on disk reloads a clean tab in silence and turns a dirty one into a
// conflict (Manter o meu / Recarregar). version goes up whenever the buffer is replaced from outside the editor, so the
// editor knows to take the new text (and drop the undo history) only then.
export type Conflict = { kind: 'changed'; disk: string } | { kind: 'deleted' }
export type Tab = { name: string; base: string; text: string; version: number; conflict: Conflict | null }
export type Tabs = { tabs: Tab[]; active: string | null }
export type TabAction =
  | { type: 'open'; name: string; content: string }
  | { type: 'activate'; name: string }
  | { type: 'edit'; name: string; text: string }
  | { type: 'saved'; name: string; text: string }
  | { type: 'disk'; name: string; content: string }
  | { type: 'deleted'; name: string }
  | { type: 'keep'; name: string }
  | { type: 'reload'; name: string }
  | { type: 'close'; name: string }
  | { type: 'renamed'; from: string; to: string }

export const NO_TABS: Tabs = { tabs: [], active: null }
export const dirty = (tab: Tab) => tab.text !== tab.base
export const dirtyTabs = (state: Tabs) => state.tabs.filter(dirty)

const patch = (state: Tabs, name: string, change: (tab: Tab) => Tab): Tabs => {
  const at = state.tabs.findIndex(tab => tab.name === name)
  if (at < 0) return state
  const next = change(state.tabs[at])
  return next === state.tabs[at] ? state : { ...state, tabs: state.tabs.map((tab, index) => index === at ? next : tab) }
}
const close = (state: Tabs, name: string): Tabs => {
  const at = state.tabs.findIndex(tab => tab.name === name)
  if (at < 0) return state
  const tabs = state.tabs.filter(tab => tab.name !== name)
  // The neighbour on the right takes the place of a closed active tab, else the one on its left.
  const active = state.active !== name ? state.active : (tabs[at] ?? tabs[at - 1])?.name ?? null
  return { tabs, active }
}

export function tabsReducer(state: Tabs, action: TabAction): Tabs {
  switch (action.type) {
    case 'open':
      if (state.tabs.some(tab => tab.name === action.name)) return state.active === action.name ? state : { ...state, active: action.name }
      return { tabs: [...state.tabs, { name: action.name, base: action.content, text: action.content, version: 1, conflict: null }], active: action.name }
    case 'activate':
      return state.active === action.name || !state.tabs.some(tab => tab.name === action.name) ? state : { ...state, active: action.name }
    case 'edit':
      return patch(state, action.name, tab => tab.text === action.text ? tab : { ...tab, text: action.text })
    // What was written is the disk's now; the buffer may have moved on meanwhile (still dirty then). Saving over a
    // conflict is the user's choice to keep theirs.
    case 'saved':
      return patch(state, action.name, tab => ({ ...tab, base: action.text, conflict: null }))
    case 'disk':
      return patch(state, action.name, tab => {
        if (!dirty(tab)) return action.content === tab.base && !tab.conflict ? tab : { ...tab, base: action.content, text: action.content, version: tab.version + 1, conflict: null }
        // Dirty: the disk caught up with the buffer (clean again), went back to what the buffer started from (no
        // conflict), or changed to something else (conflict).
        if (action.content === tab.text) return { ...tab, base: action.content, conflict: null }
        if (action.content === tab.base) return tab.conflict ? { ...tab, conflict: null } : tab
        return tab.conflict?.kind === 'changed' && tab.conflict.disk === action.content ? tab : { ...tab, conflict: { kind: 'changed', disk: action.content } }
      })
    // Gone from disk: a clean tab closes; a dirty one keeps the buffer and asks.
    case 'deleted': {
      const tab = state.tabs.find(each => each.name === action.name)
      if (!tab) return state
      if (!dirty(tab)) return close(state, action.name)
      return tab.conflict?.kind === 'deleted' ? state : patch(state, action.name, each => ({ ...each, conflict: { kind: 'deleted' } }))
    }
    // Manter o meu: the disk's version becomes the base (the same change does not ask again); the buffer stays dirty.
    case 'keep':
      return patch(state, action.name, tab => !tab.conflict ? tab : { ...tab, base: tab.conflict.kind === 'changed' ? tab.conflict.disk : tab.base, conflict: null })
    // Recarregar: the disk's version replaces the buffer; a deleted file's tab closes.
    case 'reload': {
      const tab = state.tabs.find(each => each.name === action.name)
      if (!tab?.conflict) return state
      if (tab.conflict.kind === 'deleted') return close(state, action.name)
      const disk = tab.conflict.disk
      return patch(state, action.name, each => ({ ...each, base: disk, text: disk, version: each.version + 1, conflict: null }))
    }
    case 'close':
      return close(state, action.name)
    case 'renamed':
      if (action.from === action.to) return state
      return { tabs: state.tabs.map(tab => tab.name === action.from ? { ...tab, name: action.to } : tab), active: state.active === action.from ? action.to : state.active }
  }
}
