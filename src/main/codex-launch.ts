import { codexHookArgs } from '../hooks/settings'
import { codexBootstrap } from './codex-delivery'
// Preparation only. It never executes Codex or accepts hook trust.
export function prepareCodexLaunch(input: { roleText?: string; dispatcherCommand?: string|null; bootstrap?: boolean }) {
  if(input.roleText!==undefined && (!input.roleText.trim() || Buffer.byteLength(input.roleText)>65536)) throw new Error('Invalid role')
  const args: string[]=[]
  if(input.roleText) args.push('-c','developer_instructions='+JSON.stringify(input.roleText))
  if(input.dispatcherCommand) args.push(...codexHookArgs(input.dispatcherCommand))
  const bootstrap=input.bootstrap && input.dispatcherCommand ? codexBootstrap() : null
  if(bootstrap) args.push(bootstrap.prompt)
  return {args,bootstrapPrompt:bootstrap?.prompt??null}
}
