import { expect, it, vi } from 'vitest'
import * as pty from 'node-pty'
import { delimiter } from 'node:path'
import { transportEnvironment } from './transport'
import { agentEnvironment, Terminals } from './terminals'
import { SessionRegistry } from './session-registry'
vi.mock('node-pty',()=>({spawn:vi.fn(()=>{throw new Error('spawn probe')})}))

it('uses the one transport for credentials and CLI PATH in both launch environments',()=>{
  const transport={pipe:'\\\\.\\pipe\\stcore-dev',cliDirectory:'C:\\stcore\\cli'}
  const registry=new SessionRegistry(transport.pipe),session=registry.create('w','pwsh'),credentials=registry.credentials(session.id)
  const injected=transportEnvironment(transport,credentials)
  expect(registry.environment(session.id)).toEqual(injected)
  const env=agentEnvironment({PATH:'system',STCORE_PIPE:'stale',STCORE_TOKEN:'parent',MAESTRI_TOKEN:'parent'},transport,credentials)
  expect(env).toEqual({...injected,PATH:transport.cliDirectory+delimiter+'system'})
  expect(env).not.toHaveProperty('MAESTRI_TOKEN')
  registry.close()
})
it('injects the core transport at PTY spawn and warns when no transport was supplied',()=>{
  const transport={pipe:'\\\\.\\pipe\\stcore-test',cliDirectory:'C:\\stcore\\cli'}
  const registry=new SessionRegistry(transport.pipe),session=registry.create('w','pwsh')
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  try {
    const terminals=new Terminals(()=>{},undefined,undefined,transport)
    expect(()=>terminals.launch('w','pwsh',process.cwd(),{id:session.id,env:registry.environment(session.id)})).toThrow('spawn probe')
    const spawnEnv=vi.mocked(pty.spawn).mock.calls.at(-1)![2]!.env!
    expect(spawnEnv.STCORE_PIPE).toBe(transport.pipe)
    expect(spawnEnv.STCORE_SESSION).toBe(session.id)
    expect(spawnEnv.STCORE_GENERATION).toBe('1')
    expect(spawnEnv.STCORE_TOKEN).toBe(session.token)
    const pathKey=Object.keys(spawnEnv).find(key=>key.toUpperCase()==='PATH')!
    expect(spawnEnv[pathKey]).toMatch(/^C:\\stcore\\cli;/)
    // 5.65: the PTY presents itself as a modern Unicode terminal, as the Maestri does.
    expect(spawnEnv).toMatchObject({TERM:'xterm-256color',COLORTERM:'truecolor'})
    expect(spawnEnv.LANG).toBeTruthy()
    if (process.platform==='win32') { expect(spawnEnv.WT_SESSION).toMatch(/^[0-9a-f-]{36}$/); expect(spawnEnv).not.toHaveProperty('TERM_PROGRAM') }
    else expect(spawnEnv.TERM_PROGRAM).toBe('staticCore')
    expect(warn).not.toHaveBeenCalled()
    expect(()=>new Terminals(()=>{}).launch('w','pwsh',process.cwd(),{id:session.id})).toThrow('spawn probe')
    expect(warn).toHaveBeenCalledWith(`[pty] spawning ${session.id} without inter-agent transport; STCORE_PIPE unset`)
  } finally {warn.mockRestore();registry.close()}
})
