import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { sessionServices, preferredRole } from './session-services'
it('note services enforce capability, workspace and CAS; role set applies only to next launch',()=>{
  const store=new Store(':memory:'), requests=new Requests(store.db),registry=new SessionRegistry('pipe'),ws=store.create('project','C:\\project'),noteId=randomUUID(),foreign=randomUUID()
  store.saveLayout(ws.id,{nodes:[{id:noteId,type:'note',schemaVersion:1,position:{x:0,y:0},data:{title:'Note'}}],edges:[]})
  const s=registry.create(ws.id,'claude');s.role={name:'old',hash:'oldhash',source:'project',path:'old.md'}
  const services=sessionServices(store,requests,()=>[{name:'reviewer',hash:'newhash',source:'project',path:'reviewer.md',instructions:'Review'}])
  try {
    expect(()=>services(s,'note.read',{noteId})).toThrow('capability')
    requests.grant(s.id,noteId,'read-note');expect(services(s,'note.read',{noteId})).toEqual({content:'',revision:0})
    requests.grant(s.id,noteId,'edit-note');services(s,'note.write',{noteId,content:'ação',revision:0})
    expect(services(s,'note.read',{noteId})).toEqual({content:'ação',revision:1})
    expect(store.workspace(ws.id).layout.nodes.find(node=>node.id===noteId)?.data).toMatchObject({content:'ação',revision:1})
    expect(()=>services(s,'note.write',{noteId,content:'lost',revision:0})).toThrow('Conflito')
    requests.grant(s.id,foreign,'read-note');expect(()=>services(s,'note.read',{noteId:foreign})).toThrow('workspace')
    services(s,'role.set',{name:'reviewer'});expect(preferredRole(store,ws.id,'claude')).toBe('reviewer');expect(s.role.name).toBe('old')
  } finally {store.close()}
})
it('check exposes only bounded viewport text, without scrollback or escape serialization',async()=>{
  const store=new Store(':memory:'),requests=new Requests(store.db),registry=new SessionRegistry('pipe'),s=registry.create(store.create('P','C:\\project').id,'codex')
  const services=sessionServices(store,requests,()=>[],async()=>({lines:['visible'],cols:90,rows:24,exited:false,scrollback:'secret',data:'escape serialization'}))
  try {expect(await services(s,'check',{target:s.id})).toEqual({lines:['visible'],cols:90,rows:24,exited:false,diagnostic:true})}finally{store.close()}
})
