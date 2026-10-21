import { it, expect } from 'vitest'
import { prepareCodexLaunch } from './codex-launch'
import { randomUUID } from 'node:crypto'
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
it('configures hooks only per invocation without bypass or automatic paid bootstrap',()=>{
  const launch=prepareCodexLaunch({roleText:'review & preserve AGENTS.md',dispatcherCommand:'"C:\\node.exe" "C:\\stcore\\index.cjs" hook'})
  expect(launch.args).toContain('developer_instructions="review & preserve AGENTS.md"')
  expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
  expect(launch.args.join(' ')).not.toMatch(/bypass|dangerously/)
  expect(launch.bootstrapPrompt).toBeNull()
  expect(prepareCodexLaunch({dispatcherCommand:'node cli hook',bootstrap:true}).bootstrapPrompt).toContain('bootstrap')
})
