import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'

it.skipIf(process.platform !== 'win32')('classifies a nonexistent pipe through the real .NET helper as pre-write',async()=>{
  // Bundle exactly as production does so __dirname finds the sibling PowerShell helper.
  const directory=mkdtempSync(join(tmpdir(),'stcore-dotnet-'))
  try {
    await build({configFile:false,logLevel:'silent',build:{target:'node24',outDir:directory,lib:{entry:resolve('src/cli/windows-client.ts'),formats:['cjs'],fileName:()=> 'client.cjs'},rollupOptions:{external:['node:child_process','node:path']}}})
    copyFileSync('src/cli/pipe-client.ps1',join(directory,'pipe-client.ps1'))
    const {windowsExchange}=createRequire(import.meta.url)(join(directory,'client.cjs'))
    const credentials={pipe:'\\\\.\\pipe\\stcore-missing-'+randomUUID(),sessionId:randomUUID(),generation:1,token:'test-secret'}
    // Inspect the actual bundled transport error directly; the bundle owns its Error subclass.
    {
      const error=await windowsExchange(credentials.pipe,'{}\n',10000).catch((error:unknown)=>error)
      expect(error).toMatchObject({name:'RpcTransportError',mayHaveBeenSent:false})
      if(!(error instanceof Error))throw new Error('Expected transport error')
      expect(error.name).not.toBe('TimeoutError') // Proves helper exit 2, rather than the parent's deadline.
      expect(error.message).toContain('aplicativo fechado, acesso negado ao pipe ou helper lento; nada foi enviado')
      expect(error.message).not.toMatch(/unconfirmed|requestId|test-secret/)
    }
    await expect(windowsExchange(credentials.pipe,'{}\n',1)).rejects.toMatchObject({name:'TimeoutError',mayHaveBeenSent:false})
    const pipe='\\\\.\\pipe\\stcore-live-'+randomUUID()
    let received='',answer='{"ok":true}\n'
    // The helper leaves in the middle of an answer over its limit.
    const server=createServer(socket=>{socket.setEncoding('utf8');socket.on('error',()=>{});socket.on('data',data=>{received+=data;if(received.includes('\n'))socket.end(answer)})})
    await new Promise<void>(resolve=>server.listen(pipe,resolve))
    try {
      expect(await windowsExchange(pipe,'{"request":"hello"}\n',10000)).toBe('{"ok":true}\n')
      expect(received).toBe('{"request":"hello"}\n')
      // An answer over the default limit passes only where the caller's own limit allows it (a screenshot, component.read).
      answer=JSON.stringify('x'.repeat(4_000_000))+'\n'
      expect(await windowsExchange(pipe,'{}\n',20000,undefined,answer.length)===answer).toBe(true)
      await expect(windowsExchange(pipe,'{}\n',20000)).rejects.toMatchObject({name:'RpcTransportError',mayHaveBeenSent:true})
    } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
  } finally {rmSync(directory,{ recursive: true, force: true, maxRetries: 5, retryDelay: 100 })}
},60000)
