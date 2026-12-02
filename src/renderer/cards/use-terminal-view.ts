import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { ProgramStatus, Snapshot, TerminalEvent } from '../../../packages/protocol'
import { api } from '../api'
import { forwardHumanInput } from '../human-input'

// The card's xterm, attached to its session: the snapshot first, then the live events in order (a gap re-attaches).
// Exited in this run or from an earlier run sets ended; the card then offers Reabrir / Continuar conversa / Remover.
// onEnter runs when the human types an Enter (the card reads its agent soon after). active (A2a): only the active
// card's keys reach its PTY, and it takes the focus when activated (unless the click went to a control of the card,
// such as its name field); focus reports still pass (the TUI learns it lost the focus).
export function useTerminalView(sessionId: string, onError: (message: string) => void, active = true) {
  const container = useRef<HTMLDivElement>(null)
  const xterm = useRef<Terminal | null>(null)
  const onEnter = useRef(() => {})
  // The card's right-click menu, with the selection the right press found; and the clipboard actions its entries run.
  const onMenu = useRef<(event: MouseEvent, selection: string | null) => void>(() => {})
  const clipboard = useRef<{ paste(): void; copy(text: string): void } | null>(null)
  const activeRef = useRef(active); activeRef.current = active
  useEffect(() => {
    if (!active) xterm.current?.blur()
    else if (!container.current?.closest('.card')?.contains(document.activeElement)) xterm.current?.focus()
  }, [active])
  const [state, setState] = useState('Conectando…')
  const [ended, setEnded] = useState(false)
  // D73: what the card's program declares by OSC 7501 (main keeps it; snapshot and events carry it).
  const [reported, setReported] = useState<ProgramStatus | null>(null)
  useEffect(() => {
    setState('Conectando…'); setEnded(false); setReported(null)
    // ConPTY repaints the screen itself after a resize; xterm must not reflow it again (duplicated, broken lines).
    const terminal = new Terminal({ fontSize: 13, scrollback: 2000, windowsPty: { backend: 'conpty' }, theme: { background: '#06080b', foreground: '#e6f9f7', cursor: '#e6d94c', selectionBackground: '#4fd1c555' } }) // xterm takes resolved colors: --sc-sunken, --sc-text, --sc-accent, --sc-accent2
    xterm.current = terminal
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(container.current!)
    // Ctrl+C copies the selection (none: it goes to the PTY as ^C); Ctrl+V pastes the clipboard as the human's input (D20).
    terminal.attachCustomKeyEventHandler(event => {
      if (event.type !== 'keydown' || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return true
      const key = event.key.toLowerCase()
      if (key === 'c' && terminal.hasSelection()) { event.preventDefault(); copy(); return false }
      if (key === 'v') { event.preventDefault(); paste(); return false }
      return true
    })
    // D34: a TUI that reports the mouse (Codex, Claude) took the drag, so nothing got selected and Ctrl+C reached it as
    // ^C. A left press then selects as with Shift (the wheel still goes to the TUI); the right button opens the card's
    // menu (Copiar, Colar, Selecionar tudo, as in the Maestri) with the selection the press had.
    const element = container.current!
    const copy = () => { void navigator.clipboard.writeText(terminal.getSelection()).catch(() => {}); terminal.clearSelection() }
    const paste = () => void navigator.clipboard.readText().then(text => { if (text && !disposed) terminal.paste(text) }, () => {})
    clipboard.current = { paste, copy: text => { void navigator.clipboard.writeText(text).catch(() => {}); terminal.clearSelection() } }
    // The right press clears xterm's selection before the menu event: what it had is kept here.
    let held: string | null = null
    const press = (event: MouseEvent) => {
      if (event.button === 2) { held = terminal.hasSelection() ? terminal.getSelection() : null; event.stopImmediatePropagation(); event.preventDefault(); return }
      if (event.button !== 0 || event.shiftKey || terminal.modes.mouseTrackingMode === 'none' || !(event.target instanceof Element)) return
      event.stopImmediatePropagation(); event.preventDefault()
      event.target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window, detail: event.detail, screenX: event.screenX, screenY: event.screenY, clientX: event.clientX, clientY: event.clientY, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey, shiftKey: true, button: 0, buttons: event.buttons }))
    }
    const menu = (event: MouseEvent) => {
      event.preventDefault(); event.stopImmediatePropagation()
      const selection = held ?? (terminal.hasSelection() ? terminal.getSelection() : null); held = null
      onMenu.current(event, selection)
    }
    // A TUI that asks for every move (Codex: any-event tracking) gets a report per move, and xterm clears the selection
    // on each one: while there is a selection, a move with no button pressed is not reported.
    const hover = (event: MouseEvent) => { if (!event.buttons && terminal.hasSelection() && terminal.modes.mouseTrackingMode !== 'none') event.stopImmediatePropagation() }
    element.addEventListener('mousemove', hover, true)
    element.addEventListener('mousedown', press, true)
    element.addEventListener('contextmenu', menu, true)
    let disposed = false, attached = false, seq = 0, syncing = false
    let buffer: TerminalEvent[] = []
    let work = Promise.resolve()
    const write = (text: string) => new Promise<void>(resolve => terminal.write(text, resolve))
    const consume = (event: TerminalEvent) => {
      if ('reported' in event) { setReported(event.reported); return }
      if ('exited' in event) { setState(`Encerrado (${event.exitCode})`); setEnded(true); setReported(null); return }
      if (event.seq <= seq) return
      if (event.seq !== seq + 1) { buffer.push(event); void attach(); return }
      seq = event.seq; work = work.then(() => { if (!disposed) return write(event.data) })
    }
    const attach = async () => {
      if (syncing || disposed) return
      syncing = true; attached = false
      try {
        const snapshot: Snapshot = await api.snapshot(sessionId)
        if (disposed) return
        await work
        if (disposed) return
        terminal.reset(); terminal.resize(snapshot.cols, snapshot.rows); await write(snapshot.data)
        if (disposed) return
        seq = snapshot.seq
        attached = true; setState(snapshot.exited ? 'Encerrado' : 'Ativo'); setEnded(snapshot.exited); setReported(snapshot.exited ? null : snapshot.reported ?? null)
        const pending = buffer; buffer = []; syncing = false
        for (const event of pending) consume(event)
        resize()
      } catch {
        // The boot can replace a saved session while its snapshot request is still in flight.
        if (!disposed) { setState('Sessão de uma execução anterior'); setEnded(true) }
      } finally { syncing = false }
    }
    const unsubscribe = api.onTerminal(event => { if (event.sessionId === sessionId) { if (!attached) buffer.push(event); else consume(event) } })
    let resizeTimer: ReturnType<typeof setTimeout>
    // A hidden workspace's canvas (display:none, A4) has no size: its PTY keeps its own until the card is seen again.
    // While a card is being resized (D9) the PTY keeps its size: each resize makes ConPTY repaint, so it gets one, on
    // release. A terminal at its bottom stays there after the fit.
    const resize = () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => {
      if (disposed || !attached || !container.current?.offsetWidth || !container.current.offsetHeight) return
      if (document.body.classList.contains('card-resizing')) return resize()
      const buffer = terminal.buffer.active, bottom = buffer.viewportY >= buffer.baseY
      fit.fit(); if (bottom) terminal.scrollToBottom()
      void api.resize(sessionId, terminal.cols, terminal.rows).catch(error => onError(String(error)))
    }, 100) }
    const observer = new ResizeObserver(resize); observer.observe(container.current!)
    let input = { dispose() {} }
    try {
      input = forwardHumanInput(terminal, text => {
        if (!activeRef.current && text !== '\x1b[I' && text !== '\x1b[O') return
        // A focus report that fails (the terminal gone while the card closes) is nothing to tell the user (D66).
        const report = text === '\x1b[I' || text === '\x1b[O'
        void api.input(sessionId, text).catch(error => { if (!report) onError(String(error)) }); if (text.includes('\r')) onEnter.current()
      })
    }
    catch (error) { onError(String(error)) }
    void attach()
    return () => { disposed = true; xterm.current = null; clearTimeout(resizeTimer); observer.disconnect(); input.dispose(); unsubscribe(); element.removeEventListener('mousemove', hover, true); element.removeEventListener('mousedown', press, true); element.removeEventListener('contextmenu', menu, true); terminal.dispose() }
  }, [sessionId])
  return { container, xterm, state, ended, reported, onEnter, onMenu, clipboard }
}
