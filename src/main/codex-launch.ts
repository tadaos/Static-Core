import { z } from 'zod'
import { codexHookArgs } from '../hooks/settings'
import { codexBootstrap } from './codex-delivery'
// Preparation only. It never executes Codex or accepts hook trust.
export function prepareCodexLaunch(input: { primerText?: string; roleText?: string; dispatcherCommand?: string|null; bootstrap?: boolean; resume?: string }) {
  if(input.roleText!==undefined && (!input.roleText.trim() || Buffer.byteLength(input.roleText)>65536)) throw new Error('Invalid role')
  if(input.resume!==undefined) z.string().uuid().parse(input.resume)
  if(input.primerText!==undefined && !input.primerText.trim())throw new Error('Invalid primer')
  const instructions=[input.primerText,input.roleText].filter(Boolean).join('\n\n')
  if(Buffer.byteLength(instructions)>65536)throw new Error('Combined instructions too large')
  const args: string[]=[]
  if(instructions) args.push('-c','developer_instructions='+JSON.stringify(instructions))
  if(input.dispatcherCommand) args.push(...codexHookArgs(input.dispatcherCommand))
  if(input.resume) args.push('resume',input.resume)
  const bootstrap=!input.resume && input.bootstrap && input.dispatcherCommand ? codexBootstrap() : null
  if(bootstrap) args.push(bootstrap.prompt)
  return {args,bootstrapPrompt:bootstrap?.prompt??null}
}
