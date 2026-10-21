import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename, extname } from 'node:path'
import { resolveCommand, agentEnvironment } from './terminals'
import type { SessionRegistry } from './session-registry'
import type { Deliver } from './dispatcher'
export function codexBootstrap() {
  const nonce = randomBytes(16).toString('hex')
  return { nonce, prompt: `staticCore session bootstrap ${nonce}. Reply only OK. Do not call tools.` }
}
export function executeQueue(command: {file:string;args:string[]}, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<void> {
  return new Promise((resolve,reject) => {
    try {execFile(command.file,[...command.args,...args],{env,signal,windowsHide:true,shell:false,timeout:5000,maxBuffer:16384},error=>error?reject(queueError(error)):resolve())}
    catch{reject(new QueueNotStarted('queue process could not start'))}
  })
}
export class QueueNotStarted extends Error {}
function queueError(error:unknown):Error {
  return ['ENOENT','ENAMETOOLONG','EACCES','EPERM','EINVAL'].includes(String((error as NodeJS.ErrnoException)?.code)) ? new QueueNotStarted('queue process could not start') : new Error('codex queue failed; delivery uncertain')
}
// Upper bound for CRT quoting on Windows, in UTF-16 units, including quotes, spaces and terminating NUL.
export function commandLineUnits(file:string,args:string[]) {
  const quoted=(arg:string)=>{let units=2,slashes=0;for(let i=0;i<arg.length;i++){const c=arg[i];if(c==='\\'){slashes++;continue}units+=c==='"'?slashes*2+2:slashes+1;slashes=0}return units+slashes*2}
  return [file,...args].reduce((sum,arg)=>sum+quoted(arg)+1,0)
}
export function createCodexDelivery(options: { registry: SessionRegistry; execute?: typeof executeQueue; command?: () => {file:string;args:string[]}; humanQuietMs?: number; inspect: (id:string) => Promise<{generation:number;exited:boolean;lastHumanInputAt:number|null}>; now?: () => number }): Deliver {
  return async input => {
    const session = options.registry.get(input.sessionId)
    if (!session.active || session.generation!==input.generation || !session.providerId || !session.bootstrapped || session.provider!=='codex') return {state:'not_ready',reason:'bootstrap_required'}
    if(input.signal.aborted) return {state:'not_ready',reason:'cancelled'}
    let screen: Awaited<ReturnType<typeof options.inspect>>
    let command: {file:string;args:string[]}
    try { screen=await options.inspect(session.id); command=(options.command??(()=>resolveCommand('codex')))() } catch {return {state:'not_ready',reason:'target_unavailable'}}
    // resolveCommand's no-argument .cmd fallback is suitable for an interactive shell only.
    // Appending queue's envelope to that shell command would bypass its extra-argument rejection.
    if(['.cmd','.bat'].includes(extname(command.file).toLowerCase()) || /^(pwsh|powershell|cmd)(\.exe)?$/i.test(basename(command.file))) return {state:'not_ready',reason:'unsafe_command_wrapper'}
    if(screen.exited || screen.generation!==input.generation || !session.active || input.signal.aborted) return {state:'not_ready',reason:'target_unavailable'}
    if(screen.lastHumanInputAt!==null && (options.now??(()=>performance.now()))()-screen.lastHumanInputAt<(options.humanQuietMs??15000)) return {state:'not_ready',reason:'human_control'}
    const queueArgs=['queue','--thread',session.providerId,'--message',input.envelope]
    if(commandLineUnits(command.file,[...command.args,...queueArgs])>32767) return {state:'failed',reason:'too_large_for_target'}
    try { input.onAttempt() } catch {return {state:'not_ready',reason:'attempt_not_recorded'}}
    try {
      await (options.execute??executeQueue)(command,queueArgs,{...agentEnvironment(process.env),...options.registry.environment(session.id)},input.signal)
      return {state:'attempted'}
    } catch(error) { return error instanceof QueueNotStarted ? {state:'failed',reason:'target_spawn_failed'} : {state:'unknown',reason:'queue_unconfirmed'} }
  }
}
