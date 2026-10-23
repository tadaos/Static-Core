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
    const launch=prepareCodexLaunch({primerText:'Ambiente staticCore',roleText:'Revisor',resume,dispatcherCommand:'node cli hook',hooks:true})
    expect(launch.args).toContain('developer_instructions='+JSON.stringify('Ambiente staticCore\n\nRevisor'))
    expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
    expect(prepareCodexLaunch({primerText:'Ambiente staticCore'}).args).toContain('developer_instructions="Ambiente staticCore"')
  }
  expect(()=>prepareCodexLaunch({primerText:'x'.repeat(65536),roleText:'r'})).toThrow('Combined')
  expect(()=>prepareCodexLaunch({primerText:' '})).toThrow('primer')
})
it('resumes the exact thread with role and hooks, without a bootstrap turn',()=>{
  const id=randomUUID(), launch=prepareCodexLaunch({resume:id,roleText:'review',dispatcherCommand:'node cli hook',hooks:true})
  expect(launch.args.slice(-2)).toEqual(['resume',id])
  expect(launch.args).toContain('developer_instructions="review"')
  expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
  expect(Object.keys(launch)).toEqual(['args'])
  expect(()=>prepareCodexLaunch({resume:'--last'})).toThrow()
})
it('produces deterministic hook configuration without a positional first prompt',()=>{
  const first=prepareCodexLaunch({dispatcherCommand:'node cli hook',hooks:true})
  const second=prepareCodexLaunch({dispatcherCommand:'node cli hook',hooks:true})
  expect(Object.keys(first)).toEqual(['args'])
  expect(first.args.length % 2).toBe(0)
  for (let i=0;i<first.args.length;i+=2) expect(first.args[i]).toBe('-c')
  expect(second.args).toEqual(first.args)
  expect(prepareCodexLaunch({}).args).toEqual([])
})
it('injects no hooks by argv unless the preset asks (5.10)',()=>{
  const launch=prepareCodexLaunch({roleText:'review',dispatcherCommand:'node cli hook'})
  expect(launch.args.join(' ')).not.toContain('hooks.')
  expect(launch.args).toEqual(['-c','developer_instructions="review"'])
})
it('configures hooks only per invocation without bypass or automatic paid bootstrap',()=>{
  const launch=prepareCodexLaunch({roleText:'review & preserve AGENTS.md',dispatcherCommand:'"C:\\node.exe" "C:\\stcore\\index.cjs" hook',hooks:true})
  expect(launch.args).toContain('developer_instructions="review & preserve AGENTS.md"')
  expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
  expect(launch.args.join(' ')).not.toMatch(/bypass|dangerously/)
  expect(Object.keys(launch)).toEqual(['args'])
})
