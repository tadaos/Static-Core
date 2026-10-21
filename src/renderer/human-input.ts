// The supervisor's headless terminal is the only responder to terminal queries (DSR, DA, XTVERSION...).
// The renderer forwards only data xterm flags as genuine user input, plus focus reports, which come from
// a human focusing the card. Relies on xterm's internal coreService.onUserInput (pinned @xterm/xterm 6.0.0),
// fired synchronously right before onData for user input.
type Disposable = { dispose(): void }
type Source = { onData(listener: (data: string) => void): Disposable }
const FOCUS_REPORTS = new Set(['\x1b[I', '\x1b[O'])
export function forwardHumanInput(terminal: Source, send: (data: string) => void): Disposable {
  const core = (terminal as { _core?: { coreService?: { onUserInput?: (listener: () => void) => Disposable } } })._core?.coreService
  if (typeof core?.onUserInput !== 'function') throw new Error('Versão do xterm sem onUserInput: input do terminal desativado')
  let human = false
  const user = core.onUserInput(() => { human = true })
  const data = terminal.onData(text => {
    const genuine = human; human = false
    if (genuine || FOCUS_REPORTS.has(text)) send(text)
  })
  return { dispose() { user.dispose(); data.dispose() } }
}
