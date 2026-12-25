import { expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { installMainLog } from './main-log'
import { removeTemp } from './test-temp'

it('tees all main console levels with timestamps and rotates main.log at the size limit',()=>{
  const directory=mkdtempSync(join(tmpdir(),'stcore-log-'))
  const spies=[vi.spyOn(console,'log').mockImplementation(()=>{}),vi.spyOn(console,'warn').mockImplementation(()=>{}),vi.spyOn(console,'error').mockImplementation(()=>{})]
  const restore=installMainLog(directory,200)
  try {
    console.log('hello %s','world'); console.warn('careful'); console.error('problem')
    const file=join(directory,'logs','main.log')
    const content=readFileSync(file,'utf8')
    expect(content).toMatch(/\d{4}-\d\d-\d\dT.* LOG hello world/)
    expect(content).toContain(' WARN careful');expect(content).toContain(' ERROR problem')
    console.log('x'.repeat(180))
    expect(readFileSync(file+'.1','utf8')).toBe(content)
    expect(readFileSync(file,'utf8')).toContain('x'.repeat(180))
    expect(spies.map(spy=>spy.mock.calls.length)).toEqual([2,1,1])
  } finally {restore();spies.forEach(spy=>spy.mockRestore());removeTemp(directory)}
})
