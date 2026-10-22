import { it, expect } from 'vitest'
import { prepareCodexLaunch, detectCodexVersion, codexVersionInfo, CODEX_VERSIONS } from './codex-launch'
import { randomUUID } from 'node:crypto'
const fake = (script: string) => ({file:process.execPath,args:['-e',script,'--']})
it('detects Codex versions with bounded direct execution and fails safely',async()=>{
  expect(await detectCodexVersion(fake('console.log("codex-cli 0.163.0")'))).toBe('0.163.0')
  expect(await detectCodexVersion(fake('console.log("codex-cli 9.0.0")'))).toBe('9.0.0')
  const prerelease=await detectCodexVersion(fake('console.log("codex-cli 0.164.0-alpha.1")'))
  expect(prerelease).toBe('0.164.0-alpha.1')
  expect(codexVersionInfo(prerelease)).toEqual({version:'0.164.0-alpha.1',state:'untested'})
  for(const script of ['console.log("unexpected")','process.exit(1)','console.log("x".repeat(8192))'])
    expect(await detectCodexVersion(fake(script))).toBeNull()
  expect(await detectCodexVersion(fake('setTimeout(()=>{},10000)'),{timeoutMs:50})).toBeNull()
  expect(await detectCodexVersion({file:'stcore-missing-'+randomUUID()+'.exe',args:[]})).toBeNull()
  for(const file of ['codex.cmd','codex.bat','pwsh.exe','powershell.exe','cmd.exe'])
    expect(await detectCodexVersion({file,args:['-Command','throw "must not run"']})).toBeNull()
},20000)
it('classifies the tested version separately from unavailable and untested versions',()=>{
  expect(CODEX_VERSIONS).toEqual(['0.163.0'])
  expect(codexVersionInfo('0.163.0')).toEqual({version:'0.163.0',state:'known'})
  expect(codexVersionInfo('9.0.0')).toEqual({version:'9.0.0',state:'untested'})
  expect(codexVersionInfo(null)).toEqual({version:null,state:'unavailable'})
})
it('places the environment primer before the optional role, including resume',()=>{
  const id=randomUUID()
  for(const resume of [undefined,id]) {
    const launch=prepareCodexLaunch({primerText:'Ambiente staticCore',roleText:'Revisor',resume,dispatcherCommand:'node cli hook'})
    expect(launch.args).toContain('developer_instructions='+JSON.stringify('Ambiente staticCore\n\nRevisor'))
    expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
    expect(prepareCodexLaunch({primerText:'Ambiente staticCore'}).args).toContain('developer_instructions="Ambiente staticCore"')
  }
  expect(()=>prepareCodexLaunch({primerText:'x'.repeat(65536),roleText:'r'})).toThrow('Combined')
  expect(()=>prepareCodexLaunch({primerText:' '})).toThrow('primer')
})
it('resumes the exact thread with role and hooks, without a bootstrap turn',()=>{
  const id=randomUUID(), launch=prepareCodexLaunch({resume:id,roleText:'review',dispatcherCommand:'node cli hook',bootstrap:true})
  expect(launch.args.slice(-2)).toEqual(['resume',id])
  expect(launch.args).toContain('developer_instructions="review"')
  expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
  expect(launch.bootstrapPrompt).toBeNull()
  expect(()=>prepareCodexLaunch({resume:'--last'})).toThrow()
})
it('adds a fresh nonce bootstrap as a single argv prompt only for new hooked sessions',()=>{
  const first=prepareCodexLaunch({dispatcherCommand:'node cli hook',bootstrap:true})
  const second=prepareCodexLaunch({dispatcherCommand:'node cli hook',bootstrap:true})
  expect(first.bootstrapPrompt).toMatch(/^staticCore session bootstrap [0-9a-f]{32}\. Reply only OK\. Do not call tools\.$/)
  expect(first.args.at(-1)).toBe(first.bootstrapPrompt)
  expect(second.bootstrapPrompt).not.toBe(first.bootstrapPrompt)
  expect(prepareCodexLaunch({bootstrap:true}).bootstrapPrompt).toBeNull()
})
it('configures hooks only per invocation without bypass or automatic paid bootstrap',()=>{
  const launch=prepareCodexLaunch({roleText:'review & preserve AGENTS.md',dispatcherCommand:'"C:\\node.exe" "C:\\stcore\\index.cjs" hook'})
  expect(launch.args).toContain('developer_instructions="review & preserve AGENTS.md"')
  expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
  expect(launch.args.join(' ')).not.toMatch(/bypass|dangerously/)
  expect(launch.bootstrapPrompt).toBeNull()
  expect(prepareCodexLaunch({dispatcherCommand:'node cli hook',bootstrap:true}).bootstrapPrompt).toContain('bootstrap')
})
