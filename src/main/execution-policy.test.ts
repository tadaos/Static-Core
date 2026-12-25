import { it, expect } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { applySandboxAcl, instancePipe, startPipe } from './pipe'
import { windowsExchange } from '../cli/windows-client'
import { SessionRegistry } from './session-registry'
import { testAgent } from './test-agent'
import { removeTemp } from './test-temp'
it('runs both helpers under inherited Restricted without changing parent policy or stored policy',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'stcore-policy-')),fixture=join(directory,'probe.ps1')
  const previous=process.env.PSExecutionPolicyPreference
  const run=(args:string[])=>new Promise<string>((resolve,reject)=>execFile('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive',...args],{windowsHide:true,timeout:5000},(error,stdout)=>error?reject(error):resolve(stdout.trim())))
  // Under Restricted even the Security module's script autoload can be denied; read policy storage with .NET only.
  const storedPolicy="[Console]::Write([string][Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell','ExecutionPolicy','<unset>')+'|'+[string][Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\PowerShell\\1\\ShellIds\\Microsoft.PowerShell','ExecutionPolicy','<unset>'))"
  const pipe=instancePipe(`policy-${randomUUID().slice(0,8)}`),registry=new SessionRegistry(pipe),session=testAgent(registry)
  const server=await startPipe({pipe,registry,applyAcl:async()=>{},handler:()=>({ok:true})})
  try {
    process.env.PSExecutionPolicyPreference='Restricted'
    const stored=await run(['-Command',storedPolicy])
    writeFileSync(fixture,'param([string]$PipePath)\n[Console]::Out.Write($env:PSExecutionPolicyPreference)\n')
    await expect(run(['-File',fixture])).rejects.toThrow()
    expect(await applySandboxAcl(pipe,fixture)).toBe('Bypass')
    const raw=await windowsExchange(pipe,JSON.stringify({jsonrpc:'2.0',v:1,id:'policy',auth:registry.credentials(session.id),method:'list',params:{}})+'\n',5000)
    expect(JSON.parse(raw).result).toEqual({ok:true})
    expect(process.env.PSExecutionPolicyPreference).toBe('Restricted')
    expect(await run(['-Command',storedPolicy])).toBe(stored)
  }finally{
    if(previous===undefined)delete process.env.PSExecutionPolicyPreference;else process.env.PSExecutionPolicyPreference=previous
    await server.close();removeTemp(directory)
  }
},15000)
