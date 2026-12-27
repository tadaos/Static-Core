import { useEffect, useRef, useState } from 'react'
import type { ComponentListing } from '../../../packages/protocol'
import { api } from '../api'
import type { ToolKind } from '../canvas/DrawLayer'
import { engine } from '../engine/client'
import { conversations } from '../engine/conversations'
import { lineage, lineageCount } from '../engine/model'
import { rank, type Command } from '../palette-search'
import { openImport, openStudio } from '../studio/StudioHost'
import { PRESETS, applyTheme } from '../theme'

// The command palette (prototype §9, ctrl/cmd+K): only actions the app already has. The visible workspace's canvas
// registers what it can do (Flow), the app adds the workspaces.
export type CanvasCommands = { cards(): { id: string; title: string }[]; focus(nodeId: string): void; fit(): void; grid: boolean; toggleView(): void; add(tool: ToolKind): void
  maximizable(): { id: string; title: string; maximized: boolean } | null; toggleMaximize(nodeId: string): void
  gridCommands(): { id: string; label: string; run(): void }[]
  // Arrumar, the selection's and the groups' (contrato 6.9); empty in the grid.
  tidyCommands(): { id: string; label: string; run(): void }[] }
export const canvasCommands: { current: CanvasCommands | null } = { current: null }

export function CommandPalette({ workspaces, onSelect, onCreate, onThemeEditor, onSettings, onConversations, onWorktrees }: { workspaces: { id: string; name: string }[]; onSelect(id: string): void; onCreate(): void; onThemeEditor(): void; onSettings(): void; onConversations?(): void; onWorktrees?(): void }) {
  const [open, setOpen] = useState(false)
  const [commands, setCommands] = useState<Command[]>([])
  const [query, setQuery] = useState(''), [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  // Rebuilt on each opening (§9): the canvas and the custom components as they are now.
  const build = (custom: ComponentListing[]) => {
    const canvas = canvasCommands.current, list: Command[] = []
    if (canvas) {
      const add = (tool: ToolKind, label: string) => list.push({ id: `add:${tool}`, group: 'Componentes', label: `Adicionar ${label}`, run: () => canvas.add(tool) })
      add('terminal', 'Terminal'); add('note', 'Nota'); add('portal', 'Portal'); add('file', 'Arquivo'); add('agent', 'Agente')
      for (const item of custom) if (!item.error) add(`component:${item.id}`, item.name)
      for (const command of canvas.gridCommands()) list.push({ ...command, group: 'Grade' })
      for (const command of canvas.tidyCommands()) list.push({ ...command, group: 'No canvas' })
      if (!canvas.grid) for (const card of canvas.cards()) list.push({ id: `focus:${card.id}`, group: 'No canvas', label: `Ir para card: ${card.title}`, run: () => canvas.focus(card.id) })
    }
    for (const workspace of workspaces) list.push({ id: `ws:${workspace.id}`, group: 'Projetos', label: `Ir para ${workspace.name}`, run: () => onSelect(workspace.id) })
    // The topbar's inbox answers these two (Inbox).
    list.push({ id: 'inbox', group: 'Ações', label: 'Abrir a Caixa de entrada', run: () => window.dispatchEvent(new Event('stcore:inbox')) })
    list.push({ id: 'inbox:next', group: 'Ações', label: 'Ir para o próximo pedido de aprovação', run: () => window.dispatchEvent(new Event('stcore:next-request')) })
    if (onWorktrees) list.push({ id: 'worktrees', group: 'Ações', label: 'Worktrees…', run: onWorktrees })
    if (onConversations) list.push({ id: 'conversations', group: 'Ações', label: 'Histórico de conversas…', run: onConversations })
    list.push({ id: 'ws:new', group: 'Ações', label: 'Abrir outro projeto…', run: onCreate })
    if (canvas) {
      // Maximizar (plano-maximizar-card): the active card, or the maximized one, toggles.
      const target = canvas.maximizable()
      if (target) list.push({ id: 'maximize', group: 'Ações', label: `${target.maximized ? 'Restaurar' : 'Maximizar'} ${target.title}`, run: () => canvas.toggleMaximize(target.id) })
      // Only an agent card has a conversation; without anything invoked there is no lineage to open, as on the card itself.
      const conversation = target && conversations.current(target.id)
      if (target && conversation && lineageCount(lineage(engine.view().state, conversation.engineAgent))) list.push({ id: 'lineage', group: 'Ações', label: 'Linhagem do agente ativo', run: () => window.dispatchEvent(new CustomEvent('stcore:lineage', { detail: target.id })) })
      if (!canvas.grid) list.push({ id: 'fit', group: 'Ações', label: 'Enquadrar tudo', run: canvas.fit })
      list.push({ id: 'view', group: 'Ações', label: canvas.grid ? 'Alternar para canvas' : 'Alternar para grade', run: canvas.toggleView })
    }
    list.push({ id: 'studio:new', group: 'Componentes', label: 'Novo componente…', run: () => openStudio({ kind: 'new' }) })
    list.push({ id: 'studio:edit', group: 'Componentes', label: 'Editar componente…', run: () => openStudio({ kind: 'pick' }) })
    list.push({ id: 'studio:import', group: 'Componentes', label: 'Importar componente…', run: () => openImport() })
    list.push({ id: 'settings', group: 'Configurações', label: 'Configurações…', run: onSettings })
    for (const theme of PRESETS) list.push({ id: `theme:${theme.name}`, group: 'Temas', label: `Tema ${theme.name}`, run: () => applyTheme(theme) })
    list.push({ id: 'theme:editor', group: 'Temas', label: 'Editor de tema…', run: onThemeEditor })
    return list
  }
  const show = () => { setQuery(''); setIndex(0); setCommands(build([])); setOpen(true); void api.componentsList().then(custom => setCommands(build(custom)), () => {}) }
  useEffect(() => {
    // Ctrl/Cmd+K, except in a terminal or a text field (the shell's kill-line, the note's own keys); Ctrl/Cmd+Shift+P
    // anywhere, the terminal included.
    const key = (event: KeyboardEvent) => {
      // The studio (T5) keeps its keys: no palette over it.
      if (!(event.ctrlKey || event.metaKey) || event.altKey || document.querySelector('.studio')) return
      const letter = event.key.toLowerCase(), focused = document.activeElement
      const typing = focused instanceof Element && !focused.closest('.palette') && Boolean(focused.closest('.xterm, textarea, input'))
      if (!(letter === 'p' && event.shiftKey) && !(letter === 'k' && !event.shiftKey && !typing)) return
      event.preventDefault(); event.stopPropagation(); if (open) setOpen(false); else show()
    }
    // The topbar's Buscar opens it too.
    const search = () => { if (!open) show() }
    window.addEventListener('keydown', key, true); window.addEventListener('stcore:palette', search)
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('stcore:palette', search) }
  })
  useEffect(() => { if (open) input.current?.focus() }, [open])
  if (!open) return null
  const shown = rank(commands, query), current = Math.min(index, shown.length - 1)
  const run = (command: Command | undefined) => { if (!command) return; setOpen(false); command.run() }
  return <div className="modal-backdrop palette-backdrop nodrag nowheel" onMouseDown={event => { if (event.target === event.currentTarget) setOpen(false) }}>
    <div className="palette" role="dialog" aria-modal="true" aria-label="Paleta de comandos">
      <input ref={input} role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={shown[current] ? `palette-${current}` : undefined} aria-label="Buscar comando"
        placeholder="Buscar comando…  (Ctrl/Cmd+K fora do terminal · Ctrl/Cmd+Shift+P em qualquer lugar)" value={query} onBlur={() => input.current?.focus()} onChange={event => { setQuery(event.target.value); setIndex(0) }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (shown.length) setIndex((current + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length) }
          else if (event.key === 'Enter') { event.preventDefault(); run(shown[current]) }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false) }
          else if (event.key === 'Tab') event.preventDefault()
        }}/>
      <ul id="palette-list" role="listbox" aria-label="Comandos">
        {shown.map((command, at) => <li key={command.id} id={`palette-${at}`} role="option" aria-selected={at === current} onMouseDown={event => event.preventDefault()} onMouseMove={() => setIndex(at)} onClick={() => run(command)}>
          <span>{command.label}</span><small>{command.group}</small></li>)}
        {!shown.length && <li className="palette-empty" aria-disabled="true">Nenhum comando</li>}
      </ul>
      <p className="palette-keys" aria-hidden="true"><span>↑↓ navegar</span><span>enter executar</span><span>esc fechar</span></p>
    </div>
  </div>
}
