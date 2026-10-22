import { z } from 'zod'
import { execFile } from 'node:child_process'
import { basename, extname } from 'node:path'
import { agentEnvironment, resolveCommand } from './terminals'
import type { CodexVersionInfo } from '../../packages/protocol'
import { codexHookArgs } from '../hooks/settings'
import { codexBootstrap } from './codex-delivery'
export const CODEX_VERSIONS: readonly string[] = ['0.163.0']
export function codexVersionInfo(version: string | null): CodexVersionInfo {
  return { version, state: version === null ? 'unavailable' : CODEX_VERSIONS.includes(version) ? 'known' : 'untested' }
}
// Version inspection only: no session, shell, hook trust or paid turn.
export async function detectCodexVersion(command?: { file: string; args: string[] }, options: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<string | null> {
  try {
    command ??= resolveCommand('codex')
    if (['.cmd', '.bat'].includes(extname(command.file).toLowerCase()) || /^(pwsh|powershell|cmd)(\.exe)?$/i.test(basename(command.file))) return null
    const resolved = command
    return await new Promise<string | null>(done => {
      execFile(resolved.file, [...resolved.args, '--version'], { timeout: options.timeoutMs ?? 5000, maxBuffer: 4096, windowsHide: true, shell: false, env: options.env ?? agentEnvironment(process.env) }, (error, stdout) => {
        done(error ? null : /^codex-cli (\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)\s*$/.exec(String(stdout))?.[1] ?? null)
      })
    })
  } catch { return null }
}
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
