import { it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Dispatcher, type WorkspaceName } from './dispatcher'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
it('resolves unique names and ids within the caller workspace without granting capabilities',async()=>{
  const db=new DatabaseSync(':memory:'),requests=new Requests(db),registry=new SessionRegistry('pipe')
  const a=registry.create('w','pwsh'),b=registry.create('w','codex'),foreign=registry.create('other','codex'),note=randomUUID(),hidden=randomUUID()
  const nodes:WorkspaceName[]=[{nodeId:randomUUID(),title:'Revisor',type:'terminal',sessionId:b.id},{nodeId:note,title:'Plano diário',type:'note'},{nodeId:hidden,title:'Privada',type:'note'}]
  const calls:unknown[]=[]
  const dispatcher=new Dispatcher(registry,requests,{},(_s,m,p)=>{calls.push({m,p});return p},()=>nodes)
  try {
    const deniedId=randomUUID()
    await expect(dispatcher.rpc(a,'send',{target:'Revisor',body:'oi',requestId:deniedId})).rejects.toThrow('Peça ao usuário para ligar os dois cards no canvas e marcar Enviar pedidos (ask)')
    expect(()=>requests.get(deniedId)).toThrow('Pedido inexistente')
    await expect(dispatcher.rpc(a,'check',{target:'Revisor'})).rejects.toThrow('Sem permissão ask')
    requests.grant(a.id,b.id,'ask');requests.grant(a.id,note,'read-note')
    const list=await dispatcher.rpc(a,'list',{}) as {id:string;title:string;state:string;capabilities:string[]}[]
    expect(list.find(n=>n.id===b.id)?.title).toBe('Revisor')
    expect(list.find(n=>n.id===b.id)?.state).toBe('awaiting_human_turn')
    expect(list.find(n=>n.id===note)?.capabilities).toEqual(['read-note'])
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
