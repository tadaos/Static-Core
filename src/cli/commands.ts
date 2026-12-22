import { randomUUID } from 'node:crypto'
import type { Credentials } from './client'
import type { RpcCall } from '../hooks/dispatch'
import { RpcTransportError } from './errors'
import { QueueStateInput, ResolveDelivery } from '../../packages/protocol/delivery'
import { PortalCommandInput } from '../../packages/protocol/portal'
import { componentSafeText } from '../../packages/protocol/components'
import { componentOutput, runComponent } from './component'
type RequestStatus = { id: string; outcome: string; result: string|null; askBack?: string; note?: string }
export function commandOutput(command: string | undefined, result: unknown, args: readonly string[] = []): string {
  if (command === 'list' && Array.isArray(result)) {
    // Escaped like a component read: a component's title is component-provided text (still valid JSON).
    if (args.includes('--json')) return componentSafeText(JSON.stringify(result)) + '\n'
    const self = result.find(row => row.self === true)
    const lines = [`You: ${JSON.stringify(self?.title ?? '')}`]
    for (const [type, heading] of [['terminal','agents'],['note','notes'],['portal','portals']]) {
      lines.push('', `Connected ${heading}:`)
      const cards = result.filter(row => row.type === type && row.self !== true)
      if (!cards.length) lines.push('  (none)')
      for (const card of cards) lines.push(`  - name: ${JSON.stringify(card.title)}; state: ${JSON.stringify(card.state)}${card.reported ? `; reports: ${JSON.stringify(card.reported.state + (card.reported.kind ? ':' + card.reported.kind : ''))}` : ''}${card.deferred ? `; ${card.deferred}` : ''}`)
    }
    // Contrato 6.7: the linked agent cards (agents of the engine), only when there are any. relay: the caller is an
    // agent card too, and reaches the other by that name through its relay server.
    const agents = result.filter(row => row.type === 'agent' && row.self !== true)
    if (agents.length) {
      lines.push('', 'Connected agent cards:')
      for (const card of agents) lines.push(`  - name: ${JSON.stringify(card.title)}; state: ${JSON.stringify(card.state)}${card.engine ? `; cli: ${JSON.stringify(card.engine.adapter)}${card.engine.model ? `; model: ${JSON.stringify(card.engine.model)}` : ''}` : ''}${card.relay ? `; reach it with the relay server's ask, send or delegate, agent: ${JSON.stringify(card.relay)}` : ''}`)
    }
    // v1.2 §13: the component cards connected to yours; their name is component-provided text, escaped.
    lines.push('', 'Connected components:')
    const components = result.filter(row => row.type === 'component')
    if (!components.length) lines.push('  (none)')
    for (const row of components) lines.push(`  - ${componentSafeText(String(row.title))} (${componentSafeText(String(row.componentId))}) — ${row.state} — ${row.keys} keys${row.messages === true ? ' — aceita mensagens' : ''}`)
    return lines.join('\n') + '\n'
  }
  if (command === 'component') return componentOutput(args, result)
  // An agent card has no screen: check prints the main's summary of it as text.
  if (command === 'check' && (result as { agentCard?: unknown } | null)?.agentCard === true) return ((result as { lines?: string[] }).lines ?? []).join('\n') + '\n'
  if ((command === 'note' || command === 'notify' || command === 'terminal') && typeof result === 'string') return result + '\n'
  if (command === 'ask' && typeof (result as { written?: unknown } | null)?.written === 'number') {
    const raw = result as { written: number; requestId?: string; screen?: { lines?: string[] } | null }
    const lines = [...(raw.screen?.lines ?? [])]
    while (lines.length && !lines.at(-1)!.trim()) lines.pop()
    return `OK: ${raw.written} bytes written${raw.requestId ? ` (recorded on request ${raw.requestId})` : ''}. Target screen 500 ms later:\n` + lines.map(line => line.trimEnd()).join('\n') + '\n'
  }
  if (command === 'ask' && (result as RequestStatus | null)?.askBack) return ((result as RequestStatus).note ?? '') + '\n'
  if (command === 'ask' && (result as RequestStatus | null)?.outcome === 'replied') return ((result as RequestStatus).result ?? '') + '\n'
  return JSON.stringify(result) + '\n'
}
export function commandFailureMessage(command: string | undefined, result: unknown): string {
  if (command === 'ask') return `stcore ask: prazo sem resposta; use stcore check <alvo> e stcore status ${(result as { id?: string } | null)?.id ?? '<id>'}; não reenvie automaticamente${(result as SendRow | null)?.waiting === 'user_choice' ? `; ${USER_CHOICE_NOTE}` : ''}\n`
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
  if (command === 'ask' && (result as RequestStatus | null)?.askBack) return 0
  if (command === 'ask' && typeof (result as { written?: unknown } | null)?.written === 'number') return 0
  if (command === 'portal' && (result as { ok?: unknown } | null)?.ok === false) return 3
  if (command === 'send' && (result as { outcome?: unknown } | null)?.outcome === 'failed') return 3
  return command==='ask' && (result as {outcome?:unknown}|null)?.outcome!=='replied'?2:0
}
// A send waits a few seconds for the first delivery attempt and says how it went (2026-10-28): before, it returned the
// id at once and a refused or stalled delivery went unseen by its sender (D38: 10 minutes of a team waiting).
type SendRow = RequestStatus & { delivery_state?: string; reason?: string | null; waiting?: string; state?: 'idle'|'working'|'waiting'|'exited'; deliveryReason?:string|null; deferred?:string }
// D52 (live test 7): the target's terminal shows a menu only the user answers (an update prompt, a numbered choice).
const USER_CHOICE_NOTE = 'waiting for the user: the target\'s terminal shows a menu or choice only the user answers; tell the user to answer it in that terminal. Do not resend; the request stays queued and is delivered after it'
const SEND_WAIT_MS = 8000
const SEND_NOTES: Record<string, string> = {
  submitted: 'delivered: the target received the prompt',
  queued: 'queued: the target is busy or not ready; it will be delivered when the target is idle. Do not resend',
  injected_unconfirmed: 'uncertain: the text may be in the target\'s input box without Enter. Do not resend; check it with stcore check and tell the user if it is stuck',
  failed: 'failed: not delivered'
}
async function delivered(row: SendRow, status: () => Promise<SendRow>, now: () => number, sleep: (ms: number) => Promise<void>) {
  const deadline = now() + SEND_WAIT_MS
  let current = row
  while (current.delivery_state === 'queued' && current.outcome === 'pending' && current.waiting !== 'user_choice' && now() < deadline) {
    await sleep(250)
    try { current = await status() } catch { break }
  }
  const state = current.outcome === 'failed' ? 'failed' : current.delivery_state ?? 'queued'
  const note = state === 'queued' && current.waiting === 'user_choice' ? USER_CHOICE_NOTE : SEND_NOTES[state] ?? state
  return { ...current, note: note + (state === 'queued' && current.deferred ? `; ${current.deferred}` : '') }
}
// Text piped from PowerShell arrives with CRLF line ends (D38, live test 2026-10-28): a carriage return or a tab is a
// control character the delivery host never pastes, so it becomes a plain line break or spaces.
export const plainText = (value: string) => value.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
export async function runCommand(argv: string[], credentials: Credentials, call: RpcCall, io: { readStdin: () => Promise<string>; now?: () => number; sleep?: (ms: number) => Promise<void>; notice?: (text: string) => void }): Promise<unknown> {
  const [command, ...args] = argv
  const invoke = <T>(method: string, params: unknown) => call<T>(credentials, method, params)
  const required = (value: string|undefined, name: string) => { if (!value) throw new Error(`Missing ${name}`); return value }
  const text = async (values: string[]) => values.length === 1 && values[0] === '-' ? plainText(await io.readStdin()) : values.join(' ')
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
  if(command==='queue') {
    if(args.length!==2)throw new Error('Usage: stcore queue <workspaceId> <nodeId>')
    return invoke('queue:state',QueueStateInput.parse({workspaceId:args[0],nodeId:args[1]}))
  }
  if(command==='delivery') {
    if(args.shift()!=='resolve')throw new Error('Expected delivery resolve')
    const requestId=required(args.shift(),'request id'), values=new Map<string,string|boolean>()
    const flags=new Set(['--ack-duplicate','--ack-may-have-been-delivered'])
    const options=new Set(['--binding','--resolution-id','--action','--new-request-id','--expected-target'])
    while(args.length){
      const key=args.shift()!
      if(values.has(key))throw new Error(`Duplicate ${key}`)
      if(flags.has(key))values.set(key,true)
      else if(options.has(key)){const value=required(args.shift(),key);if(value.startsWith('--'))throw new Error(`Missing ${key}`);values.set(key,value)}
      else throw new Error(`Unexpected ${key}`)
    }
    const json=(key:string)=>JSON.parse(required(values.get(key) as string|undefined,key))
    const action=values.get('--action')
    const input:Record<string,unknown>={requestId,binding:json('--binding'),resolutionId:values.get('--resolution-id'),action:action==='mark-delivered'?'mark_delivered':action}
    if(values.has('--ack-duplicate'))input.acknowledgeDuplicateRisk=true
    if(values.has('--ack-may-have-been-delivered'))input.acknowledgeMayHaveBeenDelivered=true
    if(values.has('--new-request-id'))input.newRequestId=values.get('--new-request-id')
    if(values.has('--expected-target'))input.expectedTarget=json('--expected-target')
    return invoke('delivery.resolve',ResolveDelivery.parse(input))
  }
  // plano-migracao R: keys to the target's terminal, escapes passed literally (decoded in the main); no request.
  if (command === 'ask' && args.includes('--raw')) {
    const target = required(args.shift(),'target'), at = args.indexOf('--raw')
    args.splice(at,1)
    if (args.length !== 1) throw new Error("Usage: stcore ask <target> --raw '<keys with escapes \\n \\r \\t \\e \\xHH \\\\>' (or - for stdin)")
    const keys = args[0] === '-' ? await io.readStdin() : args[0]
    return invoke('raw',{target,keys})
  }
  if (command === 'send' || command === 'ask') {
    const target = required(args.shift(),'target')
    const timeoutIndex = args.indexOf('--timeout-ms'), timeout = timeoutIndex < 0 ? 600000 : Number(args[timeoutIndex+1])
    if (timeoutIndex >= 0) args.splice(timeoutIndex,2)
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600000) throw new Error('Invalid timeout')
    const idIndex = args.indexOf('--request-id'), requestId = idIndex < 0 ? randomUUID() : required(args[idIndex+1],'request id')
    if (idIndex >= 0) args.splice(idIndex,2)
    const body = await text(args)
    if (Buffer.byteLength(body) > 32768) throw new Error('Request body exceeds 32 KB; shorten it or split it into separate requests. Use stdin (-) for long text within this limit')
    let row: RequestStatus
    try { row=await invoke<RequestStatus>('send',{target,body,requestId,...(command==='ask'?{askBack:true}:{})}) } catch(error) {
      if(error instanceof RpcTransportError && error.mayHaveBeenSent) throw new RpcTransportError(`send unconfirmed; requestId=${requestId}; query status before any retry (${error.message})`,true)
      throw error
    }
    const now = io.now ?? Date.now, sleep = io.sleep ?? (ms => new Promise(resolve => setTimeout(resolve,ms)))
    if (command === 'send') return delivered(row, () => invoke<SendRow>('status',{requestId}), now, sleep)
    if (row.askBack) return { ...row, note: `OK: ${target} had an ask waiting for you; your message resolved it and also arrives there as a new prompt` }
    // 5.60: the host confirms the Enter itself (plan + textBeforeCursor loop); an uncertain paste (paste_not_shown,
    // enter_not_confirmed) is final for the CLI: the text may sit in the box, never resend.
    if (row.outcome !== 'pending') return row
    const deadline = now()+timeout
    const told = new Set<string>()
    try {
      while (now() < deadline) {
        const current = await invoke<SendRow>('status',{requestId})
        if (current.outcome !== 'pending') return current
        // D52: said once, while the ask keeps waiting for the reply the user's answer will let through.
        if (current.waiting && !told.has(current.waiting)) {
          told.add(current.waiting)
          io.notice?.(`stcore ask: o alvo espera a decisão do usuário (${current.waiting}); não reenvie\n`)
        }
        await sleep(Math.min(250,Math.max(0,deadline-now())))
      }
      return await invoke('expire',{requestId})
    } catch(error) {
      if(error instanceof RpcTransportError) throw new RpcTransportError(`requestId=${requestId}; pedido aceito; falha ao consultar resposta, consulte status antes de reenviar (${error.message})`,error.mayHaveBeenSent)
      throw error
    }
  }
  if (command === 'reply') return invoke('reply',{requestId:required(args.shift(),'request id'),result:await text(args)})
  const expectedAgent = () => {
    const index=args.indexOf('--expected-agent-id')
    if(index<0)return undefined
    const value=required(args[index+1],'expected agent id')
    if(value.startsWith('--'))throw new Error('Missing expected agent id')
    args.splice(index,2)
    if(args.includes('--expected-agent-id'))throw new Error('Duplicate expected agent id')
    return value
  }
  if (command === 'status') {
    const row = await invoke<SendRow>(command,{requestId:required(args[0],'request id')})
    return row?.waiting === 'user_choice' ? { ...row, note: USER_CHOICE_NOTE } : row
  }
  if (command === 'cancel') {
    const expectedAgentId=expectedAgent(), requestId=required(args[0],'request id')
    if(args.length!==1)throw new Error('Unexpected cancel arguments')
    return invoke(command,{requestId,expectedAgentId})
  }
  if (command === 'check') return invoke('check',{target:required(args[0],'target')})
  if (command === 'pause' || command === 'resume') {
    const expectedAgentId=expectedAgent()
    if(args.length)throw new Error('Unexpected pause/resume arguments')
    return invoke('pause',{paused:command==='pause',expectedAgentId})
  }
  // 5.62: the Maestri's note verbs and answers (its skill, Connected Notes). The edge to the note is the permission.
  if (command === 'note') {
    const action = args.shift()
    if (action === 'create') {
      const at = args.indexOf('--name'), name = at < 0 ? undefined : required(args[at+1],'--name')
      if (at >= 0) args.splice(at,2)
      const created = await invoke<{name:string}>('note.create',{...(args.length ? {content:await text(args)} : {}),...(name ? {name} : {})})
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
      await invoke('note.write',{noteId,content:await text(args),...(revision !== undefined ? {revision} : {})})
      return 'OK'
    }
    if (action === 'edit') {
      if (args.length !== 2) throw new Error('Usage: stcore note edit <note> <old text> <new text>')
      await invoke('note.edit',{noteId,old:args[0],new:args[1]})
      return 'OK'
    }
    if (action === 'delete') {
      if (args.length) throw new Error('Usage: stcore note delete <note>')
      const {deleted} = await invoke<{deleted:string}>('note.delete',{noteId})
      return `Deleted note ${JSON.stringify(deleted)}`
    }
    throw new Error('Usage: stcore note create|read|write|edit|delete')
  }
  if (command === 'notify') {
    const message = await text(args)
    if (!message.trim()) throw new Error('Usage: stcore notify "message"')
    if (message.length > 500) throw new Error('Notification messages are limited to 500 characters')
    const { pushed } = await invoke<{pushed?:boolean}>('notify',{message})
    return pushed === false ? "OK: added to the user's inbox in staticCore. No system notification was shown (they are turned off or unavailable)." : 'OK: notification sent.'
  }
  // plano-migracao T: a new Terminal card of a preset, linked to the caller's; nothing else comes from the caller.
  if (command === 'terminal') {
    const usage = 'Usage: stcore terminal create --preset <preset> [--name "Name"]'
    if (args.shift() !== 'create') throw new Error(usage)
    let preset: string | undefined, name: string | undefined
    while (args.length) {
      const flag = args.shift()
      if (flag === '--preset' && preset === undefined) preset = required(args.shift(),'--preset')
      else if (flag === '--name' && name === undefined) name = required(args.shift(),'--name')
      else throw new Error(usage)
    }
    if (!preset) throw new Error(usage)
    const created = await invoke<{name:string;startup?:{submitted?:boolean|'unknown';reason?:string}}>('terminal.create',{preset,...(name !== undefined ? {name} : {})})
    const reason = created.startup?.reason ? ` (${created.startup.reason})` : ''
    const startup = created.startup?.submitted === true ? 'startup ran' : created.startup?.submitted === 'unknown' ? `startup may not have run${reason}: check the card` : `startup not run${reason}`
    return `Created terminal ${JSON.stringify(created.name)}, linked to your card; ${startup}. Use this exact name in later commands.`
  }
  if (command === 'role' && args[0] === 'show') return invoke('role.show',{})
  if (command === 'role' && args[0] === 'set') return invoke('role.set',{name:required(args[1],'role name')})
  throw new Error('Usage: stcore list|send|ask|reply|status|check|cancel|pause|resume|note|notify|role|terminal|portal|component|hook; target/note: workspace id or unique exact name (quote names with spaces); use - for stdin body')
}
