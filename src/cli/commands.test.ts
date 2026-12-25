import { it, expect } from 'vitest'
import { runCommand, commandOutput } from './commands'
import type { RpcCall } from './client'
import { RpcApplicationError, RpcTransportError } from './errors'
import { commandHelp } from './help'
const credentials={pipe:'pipe',sessionId:'session',generation:1,token:'secret'}
it('sends a text to a terminal as plain text, with no line break at its end, and says what it went to',async()=>{
  const calls:unknown[]=[]
  let atPrompt=true
  const call:RpcCall=async<T>(_c:unknown,m:string,p:unknown)=>{calls.push([m,p]);return {atPrompt,promptRevision:1} as T}
  const io={readStdin:async()=>'npm test\r\n'}
  expect(await runCommand(['send','Servidor web','-'],credentials,call,io)).toContain('the command is running')
  atPrompt=false
  expect(await runCommand(['send','Servidor web','a','--help'],credentials,call,io)).toContain('the program running there')
  // Text piped from PowerShell (CRLF, tabs).
  await runCommand(['send','Servidor web','-'],credentials,call,{readStdin:async()=>'um\r\n\tdois\r\n'})
  expect(calls).toEqual([['send',{target:'Servidor web',text:'npm test'}],['send',{target:'Servidor web',text:'a --help'}],['send',{target:'Servidor web',text:'um\n  dois'}]])
  await expect(runCommand(['send','Servidor web'],credentials,call,io)).rejects.toThrow('Usage')
})
it('never repeats a send whose answer was lost, and passes a refusal on as it is',async()=>{
  const lost:RpcCall=async()=>{throw new RpcTransportError('Connection lost',true)}
  await expect(runCommand(['send','B','oi'],credentials,lost,{readStdin:async()=>''})).rejects.toThrow('send unconfirmed (Connection lost): read the screen with check before any retry')
  for(const error of [new RpcApplicationError('human_control: x'),new RpcTransportError('Pipe inexistente',false)]) {
    const call:RpcCall=async()=>{throw error}
    await expect(runCommand(['send','B','oi'],credentials,call,{readStdin:async()=>''})).rejects.toBe(error)
  }
})
it('prints the screen check read, without the empty rows below it',async()=>{
  const call:RpcCall=async<T>()=>({lines:['PS C:\\> dir   ','','fim','',''],exited:true}) as T
  const screen=await runCommand(['check','Servidor'],credentials,call,{readStdin:async()=>''})
  expect(commandOutput('check',screen)).toBe('(the terminal has exited)\nPS C:\\> dir\n\nfim\n')
})
it('has no command of a terminal agent any more',async()=>{
  const call:RpcCall=async()=>{throw new Error('must not call')}
  for(const command of ['ask','reply','status','cancel','pause','resume','queue','delivery','role','terminal','hook','agent']) {
    await expect(runCommand([command,'x','y'],credentials,call,{readStdin:async()=>''})).rejects.toThrow('Usage: stcore')
    expect(()=>commandHelp(['help',command])).toThrow('Comando desconhecido')
  }
  await expect(runCommand(['note','delete','N'],credentials,call,{readStdin:async()=>''})).rejects.toThrow('Usage')
})
it('offers syntax help for every command without requiring an RPC',()=>{
  expect(commandHelp(['help'])).toContain('stcore note edit <nota> <texto antigo> <texto novo>')
  for(const command of ['list','send','check','note','notify','portal','component','file','mcp','debug']) {
    expect(commandHelp([command,'--help'])).toContain(`stcore ${command}`)
    expect(commandHelp(['help',command])).toBe(commandHelp([command,'--help']))
  }
  expect(commandHelp(['--help'])).toBe(commandHelp(['help']))
  expect(commandHelp(['send','peer','oi','-h'])).toBeNull()
})
it('prints a readable list with own title first, separate sections and one line per connected card',()=>{
  const rows=[{title:'Other',type:'terminal',state:'idle'},{title:'Codex #2',type:'agent',self:true},
    {title:'Plan',type:'note',state:'available'},{title:'Browser',type:'portal',state:'available'}]
  expect(commandOutput('list',rows)).toBe('You: "Codex #2"\n\nConnected terminals:\n  - name: "Other"; state: "idle"\n\nConnected notes:\n  - name: "Plan"; state: "available"\n\nConnected portals:\n  - name: "Browser"; state: "available"\n\nConnected components:\n  (none)\n')
  expect(JSON.parse(commandOutput('list',rows,['--json']))).toEqual(rows)
  expect(commandOutput('list',rows,['--json'])).toBe(JSON.stringify(rows)+'\n')
})
it('validates list flags locally and leaves the list RPC unchanged for scripts',async()=>{
  const calls:unknown[]=[],rows=[{title:'Self',self:true}]
  const call:RpcCall=async<T>(_c:unknown,method:string,params:unknown)=>{calls.push({method,params});return rows as T}
  const io={readStdin:async()=>''}
  expect(await runCommand(['list','--json'],credentials,call,io)).toBe(rows)
  expect(calls).toEqual([{method:'list',params:{}}])
  for(const args of [['--invalid'],['--json','--json'],['extra'],['--json','extra']]) await expect(runCommand(['list',...args],credentials,call,io)).rejects.toThrow('stcore list [--json]')
  expect(calls).toHaveLength(1)
  expect(commandHelp(['help','list'])).toContain('--json')
  expect(commandOutput('list',[])).toBe('You: ""\n\nConnected terminals:\n  (none)\n\nConnected notes:\n  (none)\n\nConnected portals:\n  (none)\n\nConnected components:\n  (none)\n')
})
it('show takes paths, or the whole request as JSON on stdin', async () => {
  const calls:unknown[]=[]
  const call:RpcCall=async<T>(_c:unknown,m:string,p:unknown)=>{calls.push([m,p]);return {name:'V',created:false,total:2,items:[]} as T}
  const run=(...argv:string[])=>runCommand(argv,credentials,call,{readStdin:async()=>'{"items":[{"path":"c"}]}'})
  expect(commandOutput('show',await run('show','--name','V','a.html','b c.png','--append'))).toBe('Updated showcase "V", now with 2 items. Use this exact name to update it.\n')
  await run('show','-')
  expect(calls).toEqual([['showcase.show',{name:'V',items:[{path:'a.html'},{path:'b c.png'}],mode:'append'}],['showcase.show',{items:[{path:'c'}]}]])
  for (const args of [[],['--name'],['--x','a'],['--append','-']]) await expect(run('show',...args)).rejects.toThrow()
  expect(calls).toHaveLength(2)
})
it('note verbs as the Maestri\'s (5.62): create, read with line numbers and range, write, edit, notify', async () => {
  const calls:{m:string;p:unknown}[]=[]
  const answers:Record<string,unknown>={'note.create':{name:'Plano 2',noteId:'n'},'note.read':{content:'one\ntwo\nthree',revision:4}}
  const call:RpcCall=async<T>(_c:unknown,m:string,p:unknown)=>{calls.push({m,p});return (answers[m] ?? {revision:5}) as T}
  const run=(...argv:string[])=>runCommand(argv,credentials,call,{readStdin:async()=>'from\r\nstdin'})
  expect(commandOutput('note',await run('note','create','# Plano','de','hoje'))).toBe('Created note "Plano 2". Use this exact name in later note commands.\n')
  await run('note','create','--name','Plano','texto')
  await run('note','create')
  expect(calls.slice(0,3).map(c=>c.p)).toEqual([{content:'# Plano de hoje'},{content:'texto',name:'Plano'},{}])
  expect(await run('note','read','Plano')).toBe('[3 lines total]\n1\tone\n2\ttwo\n3\tthree')
  expect(await run('note','read','Plano','2','1')).toBe('[lines 2-2 of 3]\n2\ttwo')
  expect(await run('note','read','Plano','2')).toBe('[lines 2-3 of 3]\n2\ttwo\n3\tthree')
  await expect(run('note','read','Plano','4')).rejects.toThrow('Offset 4 exceeds total lines (3)')
  await expect(run('note','read','Plano','x')).rejects.toThrow('Usage')
  calls.length=0
  expect(await run('note','write','Plano','novo','texto')).toBe('OK')
  // A script from before 5.62: write <note> <revision> <text>; a lone number is the text.
  await run('note','write','Plano','3','texto')
  await run('note','write','Plano','42')
  await run('note','write','Plano','-')
  expect(calls.map(c=>c.p)).toEqual([{noteId:'Plano',content:'novo texto'},{noteId:'Plano',content:'texto',revision:3},{noteId:'Plano',content:'42'},{noteId:'Plano',content:'from\nstdin'}])
  calls.length=0
  // Tabs are the note's content.
  for (const argv of [['note','write','Plano','-'],['note','create','-']]) await runCommand(argv,credentials,call,{readStdin:async()=>'a:\r\n\tb'})
  expect(calls.map(c=>c.p)).toEqual([{noteId:'Plano',content:'a:\n\tb'},{content:'a:\n\tb'}])
  calls.length=0
  expect(await run('note','edit','Plano','old text','new text')).toBe('OK')
  await expect(run('note','edit','Plano','3','text','more')).rejects.toThrow('note edit <note> <old text> <new text>')
  expect(await run('notify','build','done')).toBe('OK: notification sent.')
  answers.notify={ok:true,pushed:false}
  expect(await run('notify','build','done')).toContain("added to the user's inbox")
  await expect(run('notify','x'.repeat(501))).rejects.toThrow('500')
  await expect(run('notify')).rejects.toThrow('Usage')
  expect(calls).toEqual([{m:'note.edit',p:{noteId:'Plano',old:'old text',new:'new text'}},{m:'notify',p:{message:'build done'}},{m:'notify',p:{message:'build done'}}])
  expect(commandOutput('notify','OK: notification sent.')).toBe('OK: notification sent.\n')
})
