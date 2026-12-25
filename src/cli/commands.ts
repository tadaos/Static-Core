import type { Credentials, RpcCall } from './client'
import { RpcTransportError } from './errors'
import { PortalCommandInput } from '../../packages/protocol/portal'
import { componentSafeText } from '../../packages/protocol/components'
import type { ShowcaseShowResult } from '../../packages/protocol/showcase'
import { componentOutput, runComponent } from './component'
export function commandOutput(command: string | undefined, result: unknown, args: readonly string[] = []): string {
  if (command === 'list' && Array.isArray(result)) {
    // Escaped like a component read: a component's title is component-provided text (still valid JSON).
    if (args.includes('--json')) return componentSafeText(JSON.stringify(result)) + '\n'
    const self = result.find(row => row.self === true)
    const lines = [`You: ${JSON.stringify(self?.title ?? '')}`]
    for (const [type, heading] of [['terminal','terminals'],['note','notes'],['portal','portals']]) {
      lines.push('', `Connected ${heading}:`)
      const cards = result.filter(row => row.type === type && row.self !== true)
      if (!cards.length) lines.push('  (none)')
      for (const card of cards) lines.push(`  - name: ${JSON.stringify(card.title)}; state: ${JSON.stringify(card.state)}`)
    }
    // Contrato 6.7: the linked agent cards (agents of the engine), only when there are any. relay: the name the
    // caller reaches the other by through its relay server.
    const agents = result.filter(row => row.type === 'agent' && row.self !== true)
    if (agents.length) {
      lines.push('', 'Connected agent cards:')
      for (const card of agents) lines.push(`  - name: ${JSON.stringify(card.title)}; state: ${JSON.stringify(card.state)}${card.engine ? `; cli: ${JSON.stringify(card.engine.adapter)}${card.engine.model ? `; model: ${JSON.stringify(card.engine.model)}` : ''}` : ''}${card.relay ? `; reach it with the relay server's ask, send or delegate, agent: ${JSON.stringify(card.relay)}` : ''}`)
    }
    // Contrato 6.11: the showcases filled by show, only when there are any.
    const showcases = result.filter(row => row.type === 'showcase')
    if (showcases.length) {
      lines.push('', 'Connected showcases (show updates one by its name):')
      for (const row of showcases) lines.push(`  - name: ${JSON.stringify(row.title)}; items: ${row.items}; chosen by the user: ${row.chosen ? `${JSON.stringify(row.chosen.title)} (${row.chosen.path})` : 'none'}`)
    }
    // v1.2 §13: the component cards connected to yours; their name is component-provided text, escaped.
    lines.push('', 'Connected components:')
    const components = result.filter(row => row.type === 'component')
    if (!components.length) lines.push('  (none)')
    for (const row of components) lines.push(`  - ${componentSafeText(String(row.title))} (${componentSafeText(String(row.componentId))}) — ${row.state} — ${row.keys} keys${row.messages === true ? ' — aceita mensagens' : ''}`)
    return lines.join('\n') + '\n'
  }
  if (command === 'component') return componentOutput(args, result)
  if (command === 'check') return screenText(result as Screen) + '\n'
  if ((command === 'note' || command === 'notify' || command === 'send' || command === 'show') && typeof result === 'string') return result + '\n'
  return JSON.stringify(result) + '\n'
}
export function commandFailureMessage(command: string | undefined, result: unknown): string {
  if (command === 'portal') {
    const failure = result as { code?: string; mayHaveActed?: boolean; dialog?: { type: string; message: string } }
    const hint = failure.code === 'portal_value_invalid' ? '; the field takes its whole value in the HTML format (date 2026-11-30, time 09:30, datetime-local 2026-11-30T09:30, month 2026-11, week 2026-W48) within its min/max; dialog --text only answers a prompt'
      : failure.code === 'portal_dialog_open' ? `; the page has a ${failure.dialog?.type ?? ''} dialog open${failure.dialog?.message ? ` (${JSON.stringify(failure.dialog.message)})` : ''}: answer it with stcore portal dialog --accept or --dismiss`
        : failure.code === 'portal_no_dialog' ? '; the page has no dialog open' : ''
    return `stcore portal: ${failure.code ?? 'operation failed'}${failure.mayHaveActed ? '; may have acted; inspect the Portal before retrying' : '; no action confirmed'}${hint}\n`
  }
  return `stcore ${command ?? 'command'}: command failed\n`
}
export function commandExitCode(command: string|undefined, result: unknown): number {
  return command === 'portal' && (result as { ok?: unknown } | null)?.ok === false ? 3 : 0
}
// What `check` reads of a terminal, as text: its visible screen.
export type Screen = { lines?: string[]; exited?: boolean; atPrompt?: boolean; promptRevision?: number }
export function screenText(screen: Screen) {
  const lines = (screen.lines ?? []).map(line => line.trimEnd())
  while (lines.length && !lines.at(-1)) lines.pop()
  return `${screen.exited ? '(the terminal has exited)\n' : ''}${lines.join('\n')}`
}
export type Typed = { atPrompt: boolean; promptRevision: number }
// Types into a connected terminal, with an Enter (so a line break at the end says nothing more). An answer that
// did not come may have typed: never sent again by itself.
export async function sendText(call: RpcCall, credentials: Credentials, target: string, text: string): Promise<Typed> {
  try { return await call<Typed>(credentials, 'send', { target, text: plainText(text).replace(/\n+$/, '') }) }
  catch (error) {
    if (error instanceof RpcTransportError && error.mayHaveBeenSent) throw new RpcTransportError(`send unconfirmed (${error.message}): read the screen with check before any retry`, true)
    throw error
  }
}
// Text piped from PowerShell arrives with CRLF line ends (D38): a carriage return or a tab is a control character, which is
// never typed into a terminal, so it becomes a plain line break or spaces.
export const plainText = (value: string) => value.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
export async function runCommand(argv: string[], credentials: Credentials, call: RpcCall, io: { readStdin: () => Promise<string> }): Promise<unknown> {
  const [command, ...args] = argv
  const invoke = <T>(method: string, params: unknown) => call<T>(credentials, method, params)
  const required = (value: string|undefined, name: string) => { if (!value) throw new Error(`Missing ${name}`); return value }
  const text = async (values: string[], normalize = plainText) => values.length === 1 && values[0] === '-' ? normalize(await io.readStdin()) : values.join(' ')
  // A note is never typed anywhere: its tabs are content (as note edit takes them), only the line ends are normalized.
  const noteText = (values: string[]) => text(values, value => value.replace(/\r\n/g, '\n'))
  if (command === 'list') {
    if (args.length && (args.length !== 1 || args[0] !== '--json')) throw new Error('Usage: stcore list [--json]')
    return invoke('list',{})
  }
  if (command === 'portal') {
    const action = required(args.shift(), 'portal command')
    if (action === 'list') {
      if (args.length) throw new Error('Unexpected portal list arguments')
      return invoke('portal.list', {})
    }
    const options = new Map<string, string>()
    const allowed = new Set(['--portal', '--instance', '--generation', '--url', '--selector', '--x', '--y', '--text', '--max-chars', '--format', '--by', '--key'])
    // D51b: portal dialog --accept|--dismiss, flags without a value.
    const switches = new Set(['--accept', '--dismiss'])
    while (args.length) {
      const flag = args.shift()!
      if (!allowed.has(flag) && !switches.has(flag) || options.has(flag)) throw new Error('Invalid or duplicate portal option')
      if (switches.has(flag)) {
        options.set(flag, '')
        continue
      }
      const value = required(args.shift(), flag)
      if (value.startsWith('--') && flag !== '--text') throw new Error(`Missing ${flag}`)
      options.set(flag, value)
    }
    const operation: Record<string, unknown> = { command: action }
    const put = (flag: string, field: string, numeric = false) => {
      if (options.has(flag)) operation[field] = numeric ? Number(options.get(flag)) : options.get(flag)
    }
    put('--url', 'url')
    put('--selector', 'selector')
    put('--text', 'text')
    put('--max-chars', 'maxChars', true)
    put('--format', 'format')
    put('--by', 'by', true)
    put('--key', 'key')
    if (options.has('--accept') || options.has('--dismiss')) {
      if (options.has('--accept') === options.has('--dismiss')) throw new Error('Use --accept or --dismiss')
      operation.action = options.has('--accept') ? 'accept' : 'dismiss'
    }
    if (options.has('--x') || options.has('--y')) operation.point = { x: Number(required(options.get('--x'), '--x')), y: Number(required(options.get('--y'), '--y')) }
    const input = PortalCommandInput.parse({ portalId: options.get('--portal'), instance: options.get('--instance'), generation: Number(options.get('--generation')), operation })
    return call(credentials, 'portal.command', input, { timeoutMs: 18000 })
  }
  if (command === 'component') return runComponent(args, invoke, io.readStdin)
  if (command === 'send') {
    const target = required(args.shift(),'target')
    if (!args.length) throw new Error('Usage: stcore send <terminal> <text|->')
    const typed = await sendText(call, credentials, target, await text(args))
    return typed.atPrompt ? 'OK: the command is running; read the screen with check.' : 'OK: typed into the program running there; read the screen with check.'
  }
  if (command === 'check') return invoke('check',{target:required(args[0],'target')})
  // 5.62: the Maestri's note verbs and answers (its skill, Connected Notes). The edge to the note is the permission.
  if (command === 'note') {
    const action = args.shift()
    if (action === 'create') {
      const at = args.indexOf('--name'), name = at < 0 ? undefined : required(args[at+1],'--name')
      if (at >= 0) args.splice(at,2)
      const created = await invoke<{name:string}>('note.create',{...(args.length ? {content:await noteText(args)} : {}),...(name ? {name} : {})})
      return `Created note ${JSON.stringify(created.name)}. Use this exact name in later note commands.`
    }
    const noteId = required(args.shift(),'note name')
    if (action === 'read') {
      if (args.length > 2 || args.some(value => !/^[1-9]\d*$/.test(value))) throw new Error('Usage: stcore note read <note> [offset] [limit]')
      const {content=''} = await invoke<{content?:string}>('note.read',{noteId}), lines = content.split('\n'), total = lines.length
      if (!args.length) return `[${total} lines total]\n` + lines.map((line,index) => `${index+1}\t${line}`).join('\n')
      const from = Number(args[0])-1, to = Math.min(from+(args[1] ? Number(args[1]) : total),total)
      if (from >= total) throw new Error(`Offset ${from+1} exceeds total lines (${total})`)
      return `[lines ${from+1}-${to} of ${total}]\n` + lines.slice(from,to).map((line,index) => `${from+index+1}\t${line}`).join('\n')
    }
    if (action === 'write') {
      // Scripts from before 5.62 pass the revision first: write <note> <revision> <text>.
      const revision = args.length > 1 && /^\d+$/.test(args[0]) ? Number(args.shift()) : undefined
      if (!args.length) throw new Error('Usage: stcore note write <note> <text|->')
      await invoke('note.write',{noteId,content:await noteText(args),...(revision !== undefined ? {revision} : {})})
      return 'OK'
    }
    if (action === 'edit') {
      if (args.length !== 2) throw new Error('Usage: stcore note edit <note> <old text> <new text>')
      await invoke('note.edit',{noteId,old:args[0],new:args[1]})
      return 'OK'
    }
    throw new Error('Usage: stcore note create|read|write|edit')
  }
  // Contrato 6.11: show <path...>, or the whole request as JSON on stdin (titles and notes; what the MCP tool uses).
  if (command === 'show') {
    const at = args.indexOf('--name'), name = at < 0 ? undefined : required(args[at+1],'--name')
    if (at >= 0) args.splice(at,2)
    const append = args.indexOf('--append')
    if (append >= 0) args.splice(append,1)
    if (!args.length || args.some(arg => arg.startsWith('--'))) throw new Error('Usage: stcore show [--name <name>] [--append] <path...> | stcore show -')
    const json = args.length === 1 && args[0] === '-'
    if (json && (name || append >= 0)) throw new Error('With -, give name and mode in the JSON')
    const input = json ? JSON.parse(await io.readStdin()) : { ...(name ? {name} : {}), items: args.map(path => ({path})), ...(append >= 0 ? {mode:'append'} : {}) }
    const shown = await call<ShowcaseShowResult>(credentials,'showcase.show',input,{timeoutMs:18000})
    return [`${shown.created ? 'Created showcase' : 'Updated showcase'} ${JSON.stringify(shown.name)}, now with ${shown.total} ${shown.total === 1 ? 'item' : 'items'}. Use this exact name to update it.`,
      ...shown.items.map(item => 'error' in item ? `- NOT shown: ${JSON.stringify(item.path)}: ${item.error}` : `- ${JSON.stringify(item.title)} (${item.kind})`)].join('\n')
  }
  if (command === 'notify') {
    const message = await text(args)
    if (!message.trim()) throw new Error('Usage: stcore notify "message"')
    if (message.length > 500) throw new Error('Notification messages are limited to 500 characters')
    const { pushed } = await invoke<{pushed?:boolean}>('notify',{message})
    return pushed === false ? "OK: added to the user's inbox in staticCore. No system notification was shown (they are turned off or unavailable)." : 'OK: notification sent.'
  }
  throw new Error('Usage: stcore list|send|check|note|notify|show|portal|component|file|mcp|debug; target/note: id or unique exact name (quote names with spaces); use - for stdin body')
}
