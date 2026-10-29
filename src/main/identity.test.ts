import { expect, it } from 'vitest'
import { agentIdentity, rememberIdentity, sessionIdentity } from './identity'
import { DEFAULT_PRESETS, presetFor } from './presets'

it.each([
  ['claude --model opus','claude','claude','Claude'],
  ['CODEX.CMD -m x','codex','codex','Codex'],
  ['opencode.exe','opencode','opencode','OpenCode'],
  ['agy --continue','agy','antigravity','Antigravity'],
  ['"C:\\Program Files\\Claude\\claude.EXE" --model opus','claude','claude','Claude'],
  ["'/usr/local/bin/codex' resume x",'codex','codex','Codex'],
  ['C:\\tools\\agy.cmd','agy','antigravity','Antigravity'],
] as const)('identifies the actual first command token: %s',(command,binary,preset,kindLabel)=>{
  expect(agentIdentity(command)).toEqual({binary,isAgent:true,preset,kindLabel})
})
it.each(['pwsh -NoLogo','node codex.js','npx claude','echo codex','antigravity-ide','claude.ps1'])('does not infer an agent from arguments or wrappers: %s',command=>{
  expect(agentIdentity(command)).toMatchObject({isAgent:false,preset:null,kindLabel:'Shell'})
})
it('handles an empty or unclosed command and keeps explicit identity above the UI preset',()=>{
  for(const command of ['','  ','"C:\\unclosed'])expect(agentIdentity(command)).toEqual({binary:null,isAgent:false,preset:null,kindLabel:'Shell'})
  const session={provider:'claude'}
  rememberIdentity(session,'pwsh')
  expect(sessionIdentity(session).isAgent).toBe(false)
  expect(presetFor(DEFAULT_PRESETS,'claude','codex --model x')).toMatchObject({id:'codex',detector:'codex',delivery:'tui'})
  expect(presetFor(DEFAULT_PRESETS,'gone','opencode')).toMatchObject({id:'opencode',detector:'opencode',delivery:'tui'})
  expect(presetFor(DEFAULT_PRESETS,'codex','pwsh')).toMatchObject({id:'shell',detector:null,delivery:'none'})
})
