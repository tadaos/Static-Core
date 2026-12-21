import { rpcCall } from './client'
import { hookCredentials } from '../hooks/dispatch'
import type { Credentials } from './client'
import { runHook } from '../hooks/run'
import { runCommand, commandExitCode, commandFailureMessage, commandOutput } from './commands'
import { errorExitCode } from './errors'
import { commandHelp } from './help'
import { runAgent } from './agent'
import { debugTransport } from './debug'
import { runFileCli } from './file'
import { serveMcp } from './mcp'
async function main() {
  const argv = process.argv.slice(2)
  const help=commandHelp(argv)
  if(help!==null){process.stdout.write(help);return}
  if (argv[0] === 'debug') {
    const result = await debugTransport(process.env)
    process.stdout.write(result.output); process.exitCode = result.exitCode; return
  }
  if (argv[0] === 'hook') {
    // Native hooks run as the launcher user (pipe owner). Keep their 2s budget independent of PowerShell startup.
    const direct=<T>(c:Credentials,m:string,p:unknown,o?:{timeoutMs?:number;signal?:AbortSignal})=>rpcCall<T>(c,m,p,{...o,allowWindowsHelper:false})
    await runHook(argv[1] ?? '',direct); process.stdout.write('', () => process.exit(0)); return
  }
  const credentials = hookCredentials(process.env)
  if (argv[0] === 'file') {
    const result = await runFileCli(argv.slice(1), credentials, rpcCall)
    process.stdout.write(result.output)
    process.exitCode = result.exitCode
    return
  }
  if (!credentials) throw new Error('No valid staticCore session credentials in environment')
  // Contrato 6.7, Servidor MCP stcore: the tools of an agent card of the engine, on stdio, until stdin closes.
  if (argv[0] === 'mcp') { await serveMcp({ input: process.stdin, output: process.stdout, credentials, call: rpcCall }); return }
  if (argv[0] === 'agent') { process.exitCode = await runAgent(argv.slice(1), credentials); return }
  const readStdin = async () => {
    const chunks: Buffer[] = []; let size=0
    for await (const chunk of process.stdin) { const value=Buffer.from(chunk); size+=value.length; if(size>196608) throw new Error('Input too large'); chunks.push(value) }
    return Buffer.concat(chunks).toString('utf8')
  }
  const result = await runCommand(argv,credentials,rpcCall,{readStdin,notice:text=>process.stderr.write(text)})
  process.stdout.write(commandOutput(argv[0],result,argv.slice(1)))
  process.exitCode=commandExitCode(argv[0],result)
  if(process.exitCode!==0)process.stderr.write(commandFailureMessage(argv[0], result))
}
void main().catch(error => { process.stderr.write(`stcore: ${error instanceof Error ? error.message : 'failed'}\n`); process.exitCode=errorExitCode(error) })
