import { it, expect } from 'vitest'
import { prepareCodexLaunch } from './codex-launch'
it('configures hooks only per invocation without bypass or automatic paid bootstrap',()=>{
  const launch=prepareCodexLaunch({roleText:'review & preserve AGENTS.md',dispatcherCommand:'"C:\\node.exe" "C:\\stcore\\index.cjs" hook'})
  expect(launch.args).toContain('developer_instructions="review & preserve AGENTS.md"')
  expect(launch.args.join(' ')).toContain('hooks.SessionStart=')
  expect(launch.args.join(' ')).not.toMatch(/bypass|dangerously/)
  expect(launch.bootstrapPrompt).toBeNull()
  expect(prepareCodexLaunch({dispatcherCommand:'node cli hook',bootstrap:true}).bootstrapPrompt).toContain('bootstrap')
})
