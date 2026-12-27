import type { EngineState } from './model'

// What passes between an agent card and a terminal in words: a terminal's screen asked about in the agent's message
// field, and the command an interruption leaves going. Without React.

const MAX_LINES = 60, MAX_CHARS = 6000
type Buffer = { viewportY: number; getLine(index: number): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined }
// The rows on screen, a line the terminal wrapped in one piece again.
export function visibleText(buffer: Buffer, rows: number): string {
  const lines: string[] = []
  for (let index = buffer.viewportY; index < buffer.viewportY + rows; index++) {
    const line = buffer.getLine(index)
    if (!line) continue
    const wraps = !!buffer.getLine(index + 1)?.isWrapped, text = line.translateToString(!wraps)
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text; else lines.push(text)
  }
  return lines.join('\n').trim()
}
// The draft that asks about it: the end of the output, where the error usually is, in a fence nothing in it can close.
export function outputQuestion(terminal: string, output: string): string {
  const lines = output.replace(/\r\n?/g, '\n').trim().split('\n'), whole = lines.join('\n')
  const kept = lines.slice(-MAX_LINES).join('\n').slice(-MAX_CHARS)
  const fence = '`'.repeat(Math.max(3, ...[...kept.matchAll(/`+/g)].map(([run]) => run.length + 1)))
  return `Explique esta saída do terminal ${terminal} e me diga o próximo passo:\n${fence}\n${kept.length < whole.length ? '[só o final da saída]\n' : ''}${kept}\n${fence}`
}

// The terminals where a running turn of the agent waits for a command (the stcore server's `ask`, src/cli/mcp.ts):
// interrupting the turn ends the wait, not the command. A call the person has not approved yet (Codex) typed nothing.
export function terminalsInUse(state: EngineState, name: string): string[] {
  if ([...state.requests.values()].some(request => request.agent === name && request.status === 'pending' && request.kind === 'approval' && request.tool.startsWith('mcp__stcore'))) return []
  const open = new Map<string, string>()
  for (const { agent, turn, event } of state.items.values()) {
    if (agent !== name || state.turns.get(turn)?.status !== 'running') continue
    if (event.type === 'tool_result') open.delete(event.id)
    else if (event.type === 'tool_use' && (event.name === 'mcp__stcore__ask' || event.detail?.kind === 'mcp' && event.detail.server === 'stcore' && event.detail.tool === 'ask')) {
      const target = (event.input as { target?: unknown } | null)?.target
      open.set(event.id, typeof target === 'string' ? target : '')
    }
  }
  return [...new Set(open.values())]
}
const ID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i
// Said once the turn was interrupted; undefined when no command was left going.
export function stillRunning(terminals: string[]): string | undefined {
  if (!terminals.length) return undefined
  // Named by its id or not at all: nothing the person would know it by.
  if (terminals.some(name => !name || ID.test(name))) return 'O comando continua no terminal ligado a este card. Para parar, clique nele e use Ctrl+C.'
  return terminals.length === 1 ? `O comando continua no terminal ${terminals[0]}. Para parar, clique nele e use Ctrl+C.`
    : `Os comandos continuam nos terminais ${terminals.slice(0, -1).join(', ')} e ${terminals.at(-1)}. Para parar, clique em cada um e use Ctrl+C.`
}
