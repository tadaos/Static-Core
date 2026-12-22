import { it, expect } from 'vitest'
import { runCommand, commandExitCode, commandFailureMessage, commandOutput } from './commands'
import type { RpcCall } from '../hooks/dispatch'
import { RpcApplicationError, RpcTransportError } from './errors'
import { commandHelp } from './help'
const credentials={pipe:'pipe',sessionId:'session',generation:1,token:'secret'}
it('prints live list state and preserves the queued deferral in send and status',async()=>{
  const row={id:'r',outcome:'pending',delivery_state:'queued',state:'working',deliveryReason:'human_control',deferred:'adiado: human_control'}
  let clock=0
  const call:RpcCall=async<T>()=>row as T
  const sent=await runCommand(['send','Peer','task'],credentials,call,{readStdin:async()=>'',now:()=>clock,sleep:async ms=>{clock+=ms}})
  expect(sent).toMatchObject({...row,note:expect.stringContaining('adiado: human_control')})
  expect(await runCommand(['status','r'],credentials,call,{readStdin:async()=>''})).toEqual(row)
  expect(commandOutput('list',[{type:'terminal',title:'Peer',...row}])).toContain('state: "working"; adiado: human_control')
})
it.each(['user_permission','user_choice'])('ask announces %s once and keeps waiting for the answer',async waiting=>{
  let clock=0
  const notices:string[]=[],methods:string[]=[]
  const call:RpcCall=async<T>(_c:unknown,method:string)=>{methods.push(method);return {id:'r',outcome:clock>=1000?'replied':'pending',result:clock>=1000?'done':null,waiting} as T}
  const result=await runCommand(['ask','Peer','task'],credentials,call,{readStdin:async()=>'',now:()=>clock,sleep:async ms=>{clock+=ms},notice:text=>notices.push(text)})
  expect(result).toMatchObject({outcome:'replied',result:'done'})
  expect(notices).toEqual([`stcore ask: o alvo espera a decisão do usuário (${waiting}); não reenvie\n`])
  expect(methods.filter(method=>method==='send')).toHaveLength(1)
})
it('ask returns an uncertain paste at once, without waiting or resending (5.60)',async()=>{
  for(const reason of ['paste_not_shown','enter_not_confirmed','human_input']) {
    let clock=0
    const methods:string[]=[]
    const call:RpcCall=async<T>(_c:unknown,method:string)=>{methods.push(method);return {id:'r',outcome:'unknown',reason,result:null} as T}
    const result=await runCommand(['ask','Peer','task','--timeout-ms','1000'],credentials,call,{readStdin:async()=>'',now:()=>clock,sleep:async ms=>{clock+=ms}})
    expect(result).toMatchObject({outcome:'unknown',reason})
    expect(clock).toBe(0)
    expect(methods.filter(method=>method==='send')).toHaveLength(1)
    expect(methods).not.toContain('expire')
  }
})
it.each(['send','ask'])('%s rejects oversized UTF-8 bodies before RPC, including stdin',async command=>{
  let calls=0
  const call:RpcCall=async<T>()=>{calls++;return {outcome:'replied'} as T}
  for(const body of ['é'.repeat(16385),'-']) {
    await expect(runCommand([command,'Peer',body],credentials,call,{readStdin:async()=>'é'.repeat(16385)})).rejects.toThrow('32 KB')
  }
  expect(calls).toBe(0)
  await runCommand([command,'Peer','-'],credentials,call,{readStdin:async()=>'é'.repeat(16384)})
  expect(calls).toBe(1)
})
it('returns immediately after resolving a reverse ask, leaving the report queued as a new prompt',async()=>{
  const methods:string[]=[]
  const call:RpcCall=async<T>(_c:unknown,method:string)=>{methods.push(method);return {id:'report-id',outcome:'pending',delivery_state:'queued',result:null,askBack:'original-id'} as T}
  const result=await runCommand(['ask','Leader','done'],credentials,call,{readStdin:async()=>'',sleep:async()=>{throw new Error('must not wait')}})
  expect(methods).toEqual(['send'])
  expect(result).toMatchObject({outcome:'pending',askBack:'original-id'})
  expect(commandExitCode('ask',result)).toBe(0)
  expect(commandOutput('ask',result)).toBe('OK: Leader had an ask waiting for you; your message resolved it and also arrives there as a new prompt\n')
})
it('ask waits 600000 ms by default and returns exit 2 with check/status guidance, without resending', async () => {
  let clock = 0
  const methods: string[] = []
  const call: RpcCall = async <T>(_c: unknown, method: string) => {
    methods.push(method)
    return {id:'request-timeout',outcome:method==='expire'?'unknown':'pending',result:null} as T
  }
  const result = await runCommand(['ask','Peer','hello'], credentials, call, {readStdin:async()=>'',now:()=>clock,sleep:async ms=>{clock+=ms}})
  expect(clock).toBe(600000)
  expect(methods.filter(m=>m==='send')).toHaveLength(1)
  expect(methods.at(-1)).toBe('expire')
  expect(commandExitCode('ask',result)).toBe(2)
  expect(commandFailureMessage('ask',result)).toContain('stcore check <alvo> e stcore status request-timeout')
})
it('treats help flags after the first positional argument as body text and performs the RPC',async()=>{
  const cases=[
    {argv:['ask','Revisor','explique','a','flag','-h'],method:'send',body:'explique a flag -h'},
    {argv:['send','Revisor','use','--help'],method:'send',body:'use --help'},
    {argv:['reply','request-id','use','--help'],method:'reply',result:'use --help'},
    {argv:['note','write','N','3','rode','com','-h'],method:'note.write',content:'rode com -h'},
  ]
  for(const item of cases) {
    expect(commandHelp(item.argv)).toBeNull()
    const calls:{method:string;params:unknown}[]=[]
    const call:RpcCall=async<T>(_c:unknown,method:string,params:unknown)=>{calls.push({method,params});return {outcome:'replied'} as T}
    await runCommand(item.argv,credentials,call,{readStdin:async()=>''})
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe(item.method)
    expect(calls[0].params).toMatchObject(item.body?{body:item.body}:item.result?{result:item.result}:{content:item.content})
  }
})
it('turns text piped from PowerShell (CRLF, tabs) into plain text the host can paste (D38)',async()=>{
  for(const argv of [['send','Sonnet','-'],['note','write','Plano','1','-']]) {
    const calls:{params:unknown}[]=[]
    const call:RpcCall=async<T>(_c:unknown,_m:string,params:unknown)=>{calls.push({params});return {outcome:'replied'} as T}
    await runCommand(argv,credentials,call,{readStdin:async()=>'# Tarefa 1\r\n\tfaça X\r\nfim\r\n'})
    expect(Object.values(calls[0].params as object)).toContain('# Tarefa 1\n  faça X\nfim\n')
  }
})
it('send waits for the first delivery attempt and says how it went; a failed send exits 3',async()=>{
  for(const [states,note,code] of [
    [['queued','queued','submitted'],'delivered',0],
    [['queued','injected_unconfirmed'],'uncertain',0],
    [['queued'],'queued',0],
  ] as const) {
    let clock=0,polls=0
    const call:RpcCall=async<T>(_c:unknown,method:string)=>{const state=method==='send'?states[0]:states[Math.min(++polls,states.length-1)];return {id:'r',outcome:'pending',delivery_state:state,result:null} as T}
    const result=await runCommand(['send','GPT-Sol','oi'],credentials,call,{readStdin:async()=>'',now:()=>clock,sleep:async ms=>{clock+=ms}})
    expect((result as {note:string}).note).toMatch(new RegExp('^'+note))
    expect(commandExitCode('send',result)).toBe(code)
    if(note==='queued') expect(clock).toBe(8000)
  }
  const failed=await runCommand(['send','GPT-Sol','oi'],credentials,async<T>()=>({id:'r',outcome:'failed',delivery_state:'queued',result:null}) as T,{readStdin:async()=>''})
  expect(commandExitCode('send',failed)).toBe(3)
})
it('send, status and ask say when the target waits for the user\'s choice in its terminal, without resending (D52)',async()=>{
  let clock=0,polls=0
  const sent:string[]=[]
  // The first status still queued; the next ones see the menu (waiting), then the reply after the user answered it.
  const call:RpcCall=async<T>(_c:unknown,method:string)=>{
    sent.push(method)
    if(method==='status'&&++polls>3)return {id:'r',outcome:'replied',delivery_state:'submitted',result:'ok'} as T
    return {id:'r',outcome:'pending',delivery_state:'queued',result:null,...(method==='status'&&polls>1?{waiting:'user_choice'}:{})} as T
  }
  const io={readStdin:async()=>'',now:()=>clock,sleep:async(ms:number)=>{clock+=ms}}
  const send=await runCommand(['send','GPT-Sol','oi'],credentials,call,io)
  expect((send as {note:string}).note).toMatch(/^waiting for the user: .*menu.*tell the user.*Do not resend/)
  expect(clock).toBeLessThan(8000)
  expect(await runCommand(['status','r'],credentials,call,io)).toMatchObject({waiting:'user_choice',note:expect.stringMatching(/^waiting for the user/)})
  polls=1;sent.length=0
  const notices:string[]=[]
  expect(await runCommand(['ask','GPT-Sol','oi'],credentials,call,{...io,notice:text=>notices.push(text)})).toMatchObject({outcome:'replied'})
  expect(notices).toEqual(['stcore ask: o alvo espera a decisão do usuário (user_choice); não reenvie\n'])
  expect(sent.filter(method=>method==='send')).toHaveLength(1)
  expect(commandFailureMessage('ask',{id:'r',waiting:'user_choice'})).toContain('waiting for the user')
})
it.each(['status','expire'])('retains the accepted request id if %s transport fails without resending',async failing=>{
  let clock=0;const methods:string[]=[]
  const call:RpcCall=async<T>(_c:unknown,method:string)=>{methods.push(method);if(method===failing)throw new RpcTransportError('Pipe unavailable',false);return {outcome:'pending'} as T}
  await expect(runCommand(['ask','B','oi','--request-id','known-id','--timeout-ms','1'],credentials,call,{readStdin:async()=>'',now:()=>clock,sleep:async ms=>{clock+=ms}})).rejects.toThrow('requestId=known-id; pedido aceito; falha ao consultar resposta, consulte status')
  expect(methods.filter(m=>m==='send')).toHaveLength(1)
})
it('does not disguise a rejected send or an impossible pre-write send as unconfirmed',async()=>{
  for(const error of [new RpcApplicationError('Sem permissão ask de A para B.'),new RpcTransportError('Pipe inexistente',false)]) {
    const call:RpcCall=async()=>{throw error}
    await expect(runCommand(['ask','B','oi'],credentials,call,{readStdin:async()=>''})).rejects.toBe(error)
  }
  const call:RpcCall=async()=>{throw new RpcTransportError('Connection lost',true)}
  await expect(runCommand(['send','B','oi','--request-id','known-id'],credentials,call,{readStdin:async()=>''})).rejects.toThrow('send unconfirmed; requestId=known-id')
})
it('offers syntax help for every command without requiring an RPC',()=>{
  expect(commandHelp(['help'])).toContain('stcore note edit <nota> <texto antigo> <texto novo>')
  expect(commandHelp(['help'])).toContain('stcore notify "mensagem"')
  for(const command of ['list','send','ask','reply','status','check','cancel','pause','resume','note','role','hook']) {
    expect(commandHelp([command,'--help'])).toContain(`stcore ${command}`)
    expect(commandHelp(['help',command])).toBe(commandHelp([command,'--help']))
  }
  expect(commandHelp(['--help'])).toBe(commandHelp(['help']))
  expect(commandHelp(['ask','peer','oi'])).toBeNull()
})
it('passes names with spaces intact to server-side resolution, including ask',async()=>{
  const calls:{m:string;p:unknown}[]=[]
  const call:RpcCall=async<T>(_c:unknown,m:string,p:unknown)=>{calls.push({m,p});return {outcome:'replied'} as T}
  const io={readStdin:async()=>''}
  await runCommand(['ask','Revisor diário','oi'],credentials,call,io)
  await runCommand(['check','Revisor diário'],credentials,call,io)
  await runCommand(['note','read','Plano diário'],credentials,call,io)
  expect(calls[0].p).toMatchObject({target:'Revisor diário',body:'oi'})
  expect(calls[1]).toEqual({m:'check',p:{target:'Revisor diário'}})
  expect(calls[2]).toEqual({m:'note.read',p:{noteId:'Plano diário'}})
})
it('ask --raw passes the escapes literally (decoded in the main), reads - from stdin, and prints the screen',async()=>{
  const calls:{m:string;p:unknown}[]=[]
  const call:RpcCall=async<T>(_c:unknown,m:string,p:unknown)=>{calls.push({m,p});return {written:6,screen:{lines:['> /clear','','']}} as T}
  const result=await runCommand(['ask','Codex #2','--raw','/clear\\n'],credentials,call,{readStdin:async()=>'\\x03'})
  await runCommand(['ask','Codex #2','--raw','-'],credentials,call,{readStdin:async()=>'\\x03'})
  expect(calls).toEqual([{m:'raw',p:{target:'Codex #2',keys:'/clear\\n'}},{m:'raw',p:{target:'Codex #2',keys:'\\x03'}}])
  expect(commandOutput('ask',result)).toBe('OK: 6 bytes written. Target screen 500 ms later:\n> /clear\n')
  expect(commandExitCode('ask',result)).toBe(0)
  await expect(runCommand(['ask','Codex','--raw'],credentials,call,{readStdin:async()=>''})).rejects.toThrow('Usage')
})
it('terminal create passes only --preset and --name, and prints the assigned name and the startup',async()=>{
  const calls:{m:string;p:unknown}[]=[]
  let startup:unknown={prefilled:true,submitted:true,seq:1}
  const call:RpcCall=async<T>(_c:unknown,m:string,p:unknown)=>{calls.push({m,p});return {name:'Codex #2',nodeId:'n',sessionId:'s',startup} as T}
  const result=await runCommand(['terminal','create','--preset','codex','--name','Codex'],credentials,call,{readStdin:async()=>''})
  expect(calls).toEqual([{m:'terminal.create',p:{preset:'codex',name:'Codex'}}])
  expect(commandOutput('terminal',result)).toBe('Created terminal "Codex #2", linked to your card; startup ran. Use this exact name in later commands.\n')
  startup={prefilled:false,submitted:false,reason:'rejected'}
  expect(commandOutput('terminal',await runCommand(['terminal','create','--preset','shell'],credentials,call,{readStdin:async()=>''}))).toContain('startup not run (rejected)')
  for(const argv of [['terminal'],['terminal','create'],['terminal','create','--preset'],['terminal','create','--preset','a','--cwd','C:/'],['terminal','create','--preset','a','--preset','b'],['terminal','delete','--preset','a']])
    await expect(runCommand(argv,credentials,call,{readStdin:async()=>''})).rejects.toThrow(/Usage: stcore terminal create|Missing --preset/)
  expect(calls).toHaveLength(2)
  expect(commandHelp(['help','terminal'])).toContain('stcore terminal create --preset <preset>')
})
it('ask succeeds with a replied outcome from screen, ask back or compatibility reply',()=>{
  for(const outcome of ['pending','unknown','failed','cancelled'])expect(commandExitCode('ask',{outcome})).toBe(2)
  expect(commandExitCode('ask',{outcome:'replied'})).toBe(0)
  for(const reason of ['screen_reply','ask_back',null]) expect(commandOutput('ask',{outcome:'replied',reason,result:'result'})).toBe('result\n')
  expect(commandExitCode('send',{outcome:'pending'})).toBe(0)
})
it('ask expires without reexecuting send; preserves explicit request id and stdin newline', async () => {
  let clock=0; const calls:{method:string;params:any}[]=[]
  const call:RpcCall = async <T>(_c:unknown,method:string,params:unknown) => { calls.push({method,params}); return {id:'request-test',outcome:method==='expire'?'unknown':'pending',result:null} as T }
  const result=await runCommand(['ask','target','--timeout-ms','10','--request-id','request-test','-'],credentials,call,{readStdin:async()=>'ação\r\n',now:()=>clock,sleep:async ms=>{clock+=ms}})
  expect(result).toMatchObject({outcome:'unknown'}); expect(calls.filter(c=>c.method==='send')).toHaveLength(1)
  expect(calls[0].params).toEqual({target:'target',requestId:'request-test',body:'ação\n',askBack:true})
  expect(calls.at(-1)?.method).toBe('expire')
})
it('prints a readable list with own title first, separate sections and one line per connected card',()=>{
  const rows=[{title:'Other',type:'terminal',state:'ready'},{title:'Codex #2',type:'terminal',self:true},
    {title:'Plan',type:'note',state:'available'},{title:'Browser',type:'portal',state:'available'}]
  expect(commandOutput('list',rows)).toBe('You: "Codex #2"\n\nConnected agents:\n  - name: "Other"; state: "ready"\n\nConnected notes:\n  - name: "Plan"; state: "available"\n\nConnected portals:\n  - name: "Browser"; state: "available"\n\nConnected components:\n  (none)\n')
  expect(JSON.parse(commandOutput('list',rows,['--json']))).toEqual(rows)
  expect(commandOutput('list',rows,['--json'])).toBe(JSON.stringify(rows)+'\n')
  // D73: the state the program declares by OSC 7501, when it declares one (--json carries the whole object).
  const declaring=[{title:'Claude',type:'terminal',state:'idle',reported:{state:'blocked',kind:'permission',at:1}},{title:'Codex',type:'terminal',state:'working',reported:{state:'working',at:2},deferred:'adiado: busy'}]
  expect(commandOutput('list',declaring)).toContain('  - name: "Claude"; state: "idle"; reports: "blocked:permission"\n  - name: "Codex"; state: "working"; reports: "working"; adiado: busy\n')
  expect(JSON.parse(commandOutput('list',declaring,['--json']))[0].reported).toEqual({state:'blocked',kind:'permission',at:1})
  expect(commandOutput('ask',{outcome:'replied',result:'first\nsecond'})).toBe('first\nsecond\n')
  expect(commandOutput('send',{id:'request'})).toBe('{"id":"request"}\n')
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
  expect(commandOutput('list',[])).toBe('You: ""\n\nConnected agents:\n  (none)\n\nConnected notes:\n  (none)\n\nConnected portals:\n  (none)\n\nConnected components:\n  (none)\n')
})
it('note verbs as the Maestri\'s (5.62): create, read with line numbers and range, write, edit, delete, notify', async () => {
  const calls:{m:string;p:unknown}[]=[]
  const answers:Record<string,unknown>={'note.create':{name:'Plano 2',noteId:'n'},'note.read':{content:'one\ntwo\nthree',revision:4},'note.delete':{deleted:'Plano'}}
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
  expect(await run('note','edit','Plano','old text','new text')).toBe('OK')
  await expect(run('note','edit','Plano','3','text','more')).rejects.toThrow('note edit <note> <old text> <new text>')
  expect(await run('note','delete','Plano')).toBe('Deleted note "Plano"')
  await expect(run('note','delete','Plano','now')).rejects.toThrow('Usage')
  expect(await run('notify','build','done')).toBe('OK: notification sent.')
  answers.notify={ok:true,pushed:false}
  expect(await run('notify','build','done')).toContain("added to the user's inbox")
  await expect(run('notify','x'.repeat(501))).rejects.toThrow('500')
  await expect(run('notify')).rejects.toThrow('Usage')
  expect(calls).toEqual([{m:'note.edit',p:{noteId:'Plano',old:'old text',new:'new text'}},{m:'note.delete',p:{noteId:'Plano'}},{m:'notify',p:{message:'build done'}},{m:'notify',p:{message:'build done'}}])
  expect(commandOutput('notify','OK: notification sent.')).toBe('OK: notification sent.\n')
  expect(commandHelp(['help','note'])).toContain('delete')
})
