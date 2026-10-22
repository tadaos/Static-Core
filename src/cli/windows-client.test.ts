import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { createRequire } from 'node:module'
import { runCommand } from './commands'
import { errorExitCode } from './errors'
import type { RpcCall } from '../hooks/dispatch'

it.skipIf(process.platform !== 'win32')('classifies a nonexistent pipe through the real .NET helper as pre-write, including send/ask',async()=>{
  // Bundle exactly as production does so __dirname finds the sibling PowerShell helper.
  const directory=mkdtempSync(join(tmpdir(),'stcore-dotnet-'))
  try {
    await build({configFile:false,logLevel:'silent',build:{target:'node24',outDir:directory,lib:{entry:resolve('src/cli/windows-client.ts'),formats:['cjs'],fileName:()=> 'client.cjs'},rollupOptions:{external:['node:child_process','node:path']}}})
    copyFileSync('src/cli/pipe-client.ps1',join(directory,'pipe-client.ps1'))
    const {windowsExchange}=createRequire(import.meta.url)(join(directory,'client.cjs'))
    const credentials={pipe:'\\\\.\\pipe\\stcore-missing-'+randomUUID(),sessionId:randomUUID(),generation:1,token:'test-secret'}
    const call:RpcCall=async()=>windowsExchange(credentials.pipe,'{}\n',5000)
    for(const command of ['send','ask']) {
      const error=await runCommand([command,'peer','hello'],credentials,call,{readStdin:async()=>''}).catch(error=>error)
      expect(error).toMatchObject({name:'RpcTransportError',mayHaveBeenSent:false})
      if(!(error instanceof Error))throw new Error('Expected transport error')
      expect(error.message).toContain('verifique se o aplicativo está aberto')
      expect(error.message).not.toMatch(/unconfirmed|requestId|test-secret/)
      expect(errorExitCode(error)).toBe(1)
    }
  } finally {rmSync(directory,{recursive:true,force:true})}
},20000)
