import { it, expect } from 'vitest'
import { prepareCodexLaunch } from './codex-launch'
import { randomUUID } from 'node:crypto'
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
