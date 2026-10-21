import { rpcCall } from './client'
import { hookCredentials } from '../hooks/dispatch'
import { runHook } from '../hooks/run'
import { runCommand } from './commands'
async function main() {
  const argv = process.argv.slice(2)
  if (argv[0] === 'hook') { await runHook(argv[1] ?? '',rpcCall); process.stdout.write('', () => process.exit(0)); return }
  const credentials = hookCredentials(process.env)
  if (!credentials) throw new Error('No valid staticCore session credentials in environment')
  const readStdin = async () => {
    const chunks: Buffer[] = []; let size=0
    for await (const chunk of process.stdin) { const value=Buffer.from(chunk); size+=value.length; if(size>196608) throw new Error('Input too large'); chunks.push(value) }
    return Buffer.concat(chunks).toString('utf8')
  }
  const result = await runCommand(argv,credentials,rpcCall,{readStdin})
  process.stdout.write(JSON.stringify(result)+'\n')
}
void main().catch(error => { process.stderr.write(`stcore: ${error instanceof Error ? error.message : 'failed'}\n`); process.exitCode=1 })
