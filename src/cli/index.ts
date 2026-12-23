import { envCredentials, rpcCall } from './client'
import { runCommand, commandExitCode, commandFailureMessage, commandOutput } from './commands'
import { errorExitCode } from './errors'
import { commandHelp } from './help'
import { debugTransport } from './debug'
import { runFileCli } from './file'
import { serveMcp } from './mcp'
// The agent cards' MCP server (`stcore mcp`), and its commands one by one for whoever holds that credential (scripts,
// diagnosis). A terminal has none.
async function main() {
  const argv = process.argv.slice(2)
  const help=commandHelp(argv)
  if(help!==null){process.stdout.write(help);return}
  if (argv[0] === 'debug') {
    const result = await debugTransport(process.env)
    process.stdout.write(result.output); process.exitCode = result.exitCode; return
  }
  const credentials = envCredentials(process.env)
  if (argv[0] === 'file') {
    const result = await runFileCli(argv.slice(1), credentials, rpcCall)
    process.stdout.write(result.output)
    process.exitCode = result.exitCode
    return
  }
  if (!credentials) throw new Error('No staticCore credential in this environment: only an agent card has one, through its stcore MCP server. A terminal does not speak for its card')
  // Contrato 6.7, Servidor MCP stcore: the tools of an agent card of the engine, on stdio, until stdin closes.
  if (argv[0] === 'mcp') { await serveMcp({ input: process.stdin, output: process.stdout, credentials, call: rpcCall }); return }
  const readStdin = async () => {
    const chunks: Buffer[] = []; let size=0
    for await (const chunk of process.stdin) { const value=Buffer.from(chunk); size+=value.length; if(size>196608) throw new Error('Input too large'); chunks.push(value) }
    return Buffer.concat(chunks).toString('utf8')
  }
  const result = await runCommand(argv,credentials,rpcCall,{readStdin})
  process.stdout.write(commandOutput(argv[0],result,argv.slice(1)))
  process.exitCode=commandExitCode(argv[0],result)
  if(process.exitCode!==0)process.stderr.write(commandFailureMessage(argv[0], result))
}
void main().catch(error => { process.stderr.write(`stcore: ${error instanceof Error ? error.message : 'failed'}\n`); process.exitCode=errorExitCode(error) })
