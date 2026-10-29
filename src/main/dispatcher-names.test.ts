import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
it('resolves unique names and ids within the caller workspace; only connected cards are listed and reachable',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const a=registry.create('w','pwsh'),b=registry.create('w','codex'),foreign=registry.create('other','codex'),note=randomUUID(),hidden=randomUUID()
  const nodes:WorkspaceName[]=[{nodeId:randomUUID(),title:'Revisor',type:'terminal',sessionId:b.id},{nodeId:note,title:'Plano diário',type:'note'},{nodeId:hidden,title:'Privada',type:'note'}]
  const calls:unknown[]=[]
  const dispatcher=new Dispatcher(registry,requests,{},(_s,m,p)=>{calls.push({m,p});return p},()=>nodes)
  // The connection is the whole permission (5.34): a's card is linked to b's and to the note, not to the hidden one.
  const linked=new Set([b.id,note])
  requests.connections=(origin,target)=>origin===a.id&&linked.has(target)
  try {
    const deniedId=randomUUID()
    linked.clear()
    await expect(dispatcher.rpc(a,'send',{target:'Revisor',body:'oi',requestId:deniedId})).rejects.toThrow('Peça ao usuário para ligar os dois cards no canvas')
    expect(()=>requests.get(deniedId)).toThrow('Pedido inexistente')
    await expect(dispatcher.rpc(a,'check',{target:'Revisor'})).rejects.toThrow('não está conectado')
    expect((await dispatcher.rpc(a,'list',{}) as {id:string}[]).map(n=>n.id)).toEqual([a.id])
    linked.add(b.id);linked.add(note)
    const list=await dispatcher.rpc(a,'list',{}) as {id:string;title:string;state:string}[]
    expect(list.find(n=>n.id===b.id)?.title).toBe('Revisor')
    expect(list.find(n=>n.id===b.id)?.state).toBe('ready')
    expect(list.find(n=>n.id===note)).toMatchObject({title:'Plano diário',type:'note',state:'available'})
    expect(list.some(n=>n.id===hidden || n.id===foreign.id)).toBe(false)
    for(const target of ['Revisor',b.id,nodes[0].nodeId]) {
      const row=await dispatcher.rpc(a,'send',{target,body:'oi',requestId:randomUUID()}) as {target:string}
      expect(row.target).toBe(b.id)
      await dispatcher.rpc(a,'check',{target})
    }
    await dispatcher.rpc(a,'note.read',{noteId:'Plano diário'})
    expect(calls).toContainEqual({m:'note.read',p:{noteId:note}})
    await expect(dispatcher.rpc(a,'check',{target:foreign.id})).rejects.toThrow('workspace')
    await expect(dispatcher.rpc(a,'send',{target:'Não existe',body:'x',requestId:randomUUID()})).rejects.toThrow('workspace')
    nodes.push({nodeId:randomUUID(),title:'Revisor',type:'note'})
    await expect(dispatcher.rpc(a,'check',{target:'Revisor'})).rejects.toThrow('Ambiguous')
    await expect(dispatcher.rpc(a,'note.read',{noteId:'Revisor'})).rejects.toThrow('Ambiguous')
    await expect(dispatcher.rpc(a,'check',{target:note})).rejects.toThrow('type')
  }finally{await dispatcher.close();db.close()}
})
it('5.62: note verbs resolve the name; an unknown note is not found by that name, an unlinked one has no connection',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const a=registry.create('w','pwsh'),note=randomUUID(),hidden=randomUUID()
  const nodes:WorkspaceName[]=[{nodeId:note,title:'Plano',type:'note'},{nodeId:hidden,title:'Privada',type:'note'}]
  const calls:{m:string;p:unknown}[]=[]
  const dispatcher=new Dispatcher(registry,requests,{},(_s,m,p)=>{calls.push({m,p});return {}},()=>nodes)
  requests.connections=(_origin,target)=>target===note
  try {
    for(const method of ['note.read','note.write','note.edit','note.delete']) {
      await dispatcher.rpc(a,method,{noteId:'Plano',old:'x',new:'y',content:'c'})
      expect(calls.at(-1)).toMatchObject({m:method,p:{noteId:note}})
      await expect(dispatcher.rpc(a,method,{noteId:'Sumida'})).rejects.toThrow('Note "Sumida" not found')
      await expect(dispatcher.rpc(a,method,{noteId:'Privada'})).rejects.toThrow('No connection to note "Privada"')
    }
    // create and notify name no note: the caller's card is the anchor.
    await dispatcher.rpc(a,'note.create',{name:'Nova'})
    await dispatcher.rpc(a,'notify',{message:'pronto'})
    expect(calls.slice(-2)).toEqual([{m:'note.create',p:{name:'Nova'}},{m:'notify',p:{message:'pronto'}}])
    expect(calls.filter(c=>(c.p as {noteId?:string}).noteId===hidden)).toEqual([])
  }finally{await dispatcher.close();db.close()}
})
