import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search'
import { EditorState, type Extension } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { languageOf } from './files'

// The studio's editor (plan decision 6): CodeMirror 6, loaded by import() from Studio.tsx so it is its own chunk and
// the app's start does not pay for it. One view; each open file keeps its own state (text, selection, undo), dropped
// when its tab closes or its buffer is replaced from disk (a new version).

// The theme follows the app's (tokens.css): plain var(--sc-*) values, so a theme change applies with no rebuild.
const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--sc-text)', backgroundColor: 'var(--sc-sunken)', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'var(--sc-mono)', lineHeight: '1.5' },
  '.cm-content': { caretColor: 'var(--sc-accent)' },
  '&.cm-focused': { outline: 'none' },
  '&.cm-focused .cm-cursor, .cm-cursor': { borderLeftColor: 'var(--sc-accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'color-mix(in srgb, var(--sc-accent) 28%, transparent)' },
  '.cm-gutters': { backgroundColor: 'var(--sc-bg)', color: 'var(--sc-muted)', borderRight: '1px solid var(--sc-line)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--sc-accent) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--sc-raised)', color: 'var(--sc-text)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--sc-accent2-soft)', outline: '1px solid var(--sc-accent2)' },
  '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'var(--sc-hot-soft)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--sc-accent2) 25%, transparent)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--sc-accent) 40%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--sc-accent2) 14%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--sc-raised)', color: 'var(--sc-text)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--sc-line)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--sc-line)' },
  '.cm-textfield': { backgroundColor: 'var(--sc-bg)', color: 'var(--sc-text)', border: '1px solid var(--sc-line)', borderRadius: 'var(--sc-r)', fontFamily: 'var(--sc-mono)' },
  '.cm-textfield:focus': { borderColor: 'var(--sc-accent)', outline: 'none' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--sc-surface)', color: 'var(--sc-text)', border: '1px solid var(--sc-line)', borderRadius: 'var(--sc-r)' },
  '.cm-panel.cm-search label': { color: 'var(--sc-muted)' },
  '.cm-tooltip': { backgroundColor: 'var(--sc-raised)', color: 'var(--sc-text)', border: '1px solid var(--sc-line)' }
}, { dark: true })
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.modifier, t.definitionKeyword, t.moduleKeyword], color: 'var(--sc-accent)' },
  { tag: [t.tagName, t.typeName, t.className, t.namespace], color: 'var(--sc-accent)' },
  { tag: [t.string, t.special(t.string), t.regexp, t.attributeValue], color: 'var(--sc-accent2)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit, t.color], color: 'color-mix(in srgb, var(--sc-accent) 55%, var(--sc-hot))' },
  { tag: [t.attributeName, t.propertyName, t.function(t.variableName), t.function(t.propertyName), t.labelName], color: 'var(--sc-busy)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--sc-muted)', fontStyle: 'italic' },
  { tag: [t.operator, t.punctuation, t.bracket, t.angleBracket, t.separator], color: 'color-mix(in srgb, var(--sc-text) 75%, var(--sc-bg))' },
  { tag: [t.meta, t.processingInstruction, t.documentMeta], color: 'var(--sc-muted)' },
  { tag: t.invalid, color: 'var(--sc-hot)' },
  { tag: t.strong, fontWeight: 'bold' }, { tag: t.emphasis, fontStyle: 'italic' }, { tag: t.link, textDecoration: 'underline' }
])
function language(name: string): Extension {
  switch (languageOf(name)) {
    case 'html': return html()
    case 'css': return css()
    case 'javascript': return javascript()
    case 'json': return json()
    default: return []
  }
}

export type StudioEditor = {
  // Shows a file: its kept state while version is the same, else a fresh state with text.
  show(name: string, text: string, version: number): void
  // A closed tab or a deleted file; a renamed one keeps its state.
  forget(name: string): void
  rename(from: string, to: string): void
  focus(): void
  search(): void
  destroy(): void
}
export function createEditor(parent: HTMLElement, onChange: (name: string, text: string) => void): StudioEditor {
  // Each state's name is a box: a rename changes it without rebuilding the state's listener.
  type Kept = { state: EditorState; version: number; box: { name: string } }
  const kept = new Map<string, Kept>()
  let current: Kept | null = null
  const view = new EditorView({ parent })
  const fresh = (name: string, text: string, version: number): Kept => {
    const box = { name }
    const state = EditorState.create({ doc: text, extensions: [
      lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), indentOnInput(), bracketMatching(), highlightActiveLine(), highlightSelectionMatches(),
      EditorState.tabSize.of(2), keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      language(name), theme, syntaxHighlighting(highlight),
      EditorView.updateListener.of(update => { if (update.docChanged) onChange(box.name, update.state.doc.toString()) })
    ] })
    return { state, version, box }
  }
  const stash = () => { if (current) current.state = view.state }
  // Set on the view, not in the state, so a rename relabels it; data-studio-file is the smoke's hook (T8).
  const label = (name: string) => { view.contentDOM.setAttribute('aria-label', `Editor de ${name}`); view.contentDOM.dataset.studioFile = name }
  return {
    show(name, text, version) {
      stash()
      let next = kept.get(name)
      if (!next || next.version !== version) { next = fresh(name, text, version); kept.set(name, next) }
      current = next
      view.setState(next.state)
      label(name)
    },
    forget(name) {
      const value = kept.get(name)
      kept.delete(name)
      if (value && value === current) current = null
    },
    rename(from, to) {
      const value = kept.get(from)
      if (!value || from === to) return
      kept.delete(from); value.box.name = to; kept.set(to, value)
      if (value === current) label(to)
    },
    focus: () => view.focus(),
    search: () => { view.focus(); openSearchPanel(view) },
    destroy: () => { kept.clear(); current = null; view.destroy() }
  }
}
