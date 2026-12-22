import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { Store } from './store'
import { Requests } from './requests'
import { SessionRegistry } from './session-registry'
import { sessionServices, preferredRole } from './session-services'
it('checks the composed note.edit size and preserves oversized legacy notes until explicitly shortened', () => {
  const store = new Store(':memory:'), registry = new SessionRegistry('pipe')
  try {
    const ws = store.create('project', 'C:/project'), noteId = randomUUID()
    store.saveLayout(ws.id, { nodes: [{ id: noteId, type: 'note', schemaVersion: 1, position: { x: 0, y: 0 }, data: { title: 'Note' } }], edges: [] })
    const requests = new Requests(store.db)
    requests.connections = () => true
    const services = sessionServices(store, requests, () => []), agent = registry.create(ws.id, 'codex')
    const full = 'x' + 'a'.repeat(65_535)
    services(agent, 'note.write', { noteId, content: full })
    const grow = () => services(agent, 'note.edit', { noteId, old: 'x', new: '🙂' })
    expect(grow).toThrow('65.536 unidades UTF-16')
    expect(services(agent, 'note.read', { noteId })).toEqual({ content: full, revision: 1 })

    const legacy = full + 'z'
    store.db.prepare('UPDATE notes SET content=? WHERE workspace_id=? AND id=?').run(legacy, ws.id, noteId)
    expect(grow).toThrow('65.536 unidades UTF-16')
    expect(store.list()[0].layout.nodes[0].data.content).toBe(legacy)
    expect(services(agent, 'note.read', { noteId })).toEqual({ content: legacy, revision: 1 })
    expect(services(agent, 'note.edit', { noteId, old: 'z', new: '' })).toEqual({ revision: 2 })
    expect(services(agent, 'note.read', { noteId })).toEqual({ content: full, revision: 2 })
  } finally { registry.close(); store.close() }
})
it('note services enforce the connection, workspace and CAS; role set applies only to next launch',()=>{
  const store=new Store(':memory:'), requests=new Requests(store.db),registry=new SessionRegistry('pipe'),ws=store.create('project','C:\\project'),noteId=randomUUID(),foreign=randomUUID()
  store.saveLayout(ws.id,{nodes:[{id:noteId,type:'note',schemaVersion:1,position:{x:0,y:0},data:{title:'Note'}}],edges:[]})
  const s=registry.create(ws.id,'claude');s.role={name:'old',hash:'oldhash',source:'project',path:'old.md'}
  const services=sessionServices(store,requests,()=>[{name:'reviewer',hash:'newhash',source:'project',path:'reviewer.md',instructions:'Review'}])
  try {
    requests.connections=()=>false
    expect(()=>services(s,'note.read',{noteId})).toThrow('No connection to note "Note"')
    requests.connections=()=>true
    expect(services(s,'note.read',{noteId})).toEqual({content:'',revision:0})
    services(s,'note.write',{noteId,content:'ação',revision:0})
    expect(services(s,'note.read',{noteId})).toEqual({content:'ação',revision:1})
    expect(store.workspace(ws.id).layout.nodes.find(node=>node.id===noteId)?.data).toMatchObject({content:'ação',revision:1})
    expect(()=>services(s,'note.write',{noteId,content:'lost',revision:0})).toThrow('Conflito')
    expect(()=>services(s,'note.read',{noteId:foreign})).toThrow('not found')
    services(s,'role.set',{name:'reviewer'});expect(preferredRole(store,ws.id,'claude')).toBe('reviewer');expect(s.role.name).toBe('old')
  } finally {store.close()}
})
it('5.62: create beside the caller and linked, write without revision, edit the first occurrence, delete, notify',()=>{
  const store=new Store(':memory:'), requests=new Requests(store.db), registry=new SessionRegistry('pipe'), ws=store.create('project','C:\\project')
  const shell=registry.create(ws.id,'pwsh'), agent=registry.create(ws.id,'claude'), other=registry.create(ws.id,'codex'); agent.shellId=shell.id
  const card=randomUUID(), loose=randomUUID()
  store.saveLayout(ws.id,{nodes:[{id:card,type:'terminal',schemaVersion:1,position:{x:500,y:100},data:{title:'Claude 1',sessionId:shell.id}},{id:loose,type:'note',schemaVersion:1,position:{x:0,y:0},data:{title:'Plano'}}],edges:[]})
  const told:unknown[]=[]
  const services=sessionServices(store,requests,()=>[],undefined,(notice,title)=>{told.push([notice,title]);return false})
  requests.connections=(origin,target)=>store.workspace(ws.id).layout.edges.some(edge=>edge.target===card && edge.source===target) && origin!==other.id
  try {
    // The name another card has gets a suffix; the note sits left of the caller's card, linked to it.
    const created=services(agent,'note.create',{content:'# Plano\nlinha'}) as {name:string;noteId:string}
    expect(created.name).toBe('Plano #2')
    const node=store.workspace(ws.id).layout.nodes.find(n=>n.id===created.noteId)!
    expect(node).toMatchObject({type:'note',position:{x:500-320-40,y:100},data:{title:'Plano #2',content:'# Plano\nlinha',revision:0}})
    expect(store.workspace(ws.id).layout.edges).toEqual([{id:expect.any(String),source:created.noteId,target:card}])
    expect((services(agent,'note.create',{name:'Ideias'}) as {name:string}).name).toBe('Ideias')
    expect((services(agent,'note.create',{}) as {name:string}).name).toBe('Nota')
    const noteId=created.noteId
    expect(services(agent,'note.write',{noteId,content:'a b a'})).toEqual({revision:1})
    services(agent,'note.edit',{noteId,old:'a',new:'c'})
    expect(services(agent,'note.read',{noteId})).toEqual({content:'c b a',revision:2})
    expect(()=>services(agent,'note.edit',{noteId,old:'zzz',new:'y'})).toThrow('old text not found in note')
    expect(()=>services(other,'note.edit',{noteId,old:'c',new:'y'})).toThrow('No connection to note "Plano #2"')
    expect(()=>services(other,'note.delete',{noteId})).toThrow('No connection')
    expect(services(agent,'note.delete',{noteId})).toEqual({deleted:'Plano #2'})
    expect(store.workspace(ws.id).layout.nodes.some(n=>n.id===noteId)).toBe(false)
    expect(store.workspace(ws.id).layout.edges.some(e=>e.source===noteId)).toBe(false)
    expect(store.db.prepare('SELECT 1 FROM notes WHERE id=?').get(noteId)).toBeUndefined()
    expect(()=>services(agent,'note.read',{noteId})).toThrow('not found')
    expect(services(agent,'notify',{message:'pronto'})).toEqual({ok:true,pushed:false})
    expect(told).toEqual([[{workspace:ws.id,node:card,text:'pronto',at:expect.any(Number)},'Claude 1']])
    expect(()=>services(agent,'notify',{message:'x'.repeat(501)})).toThrow()
    for(let n=0;n<4;n++) services(agent,'notify',{message:'pronto'})
    expect(()=>services(agent,'notify',{message:'pronto'})).toThrow('Notification limit reached')
    expect(told).toHaveLength(5)
    // Another card has its own limit.
    expect(services(other,'notify',{message:'oi'})).toEqual({ok:true,pushed:false})
    // A session with no card on the canvas cannot place a note.
    expect(()=>services(other,'note.create',{})).toThrow('not on the canvas')
  } finally {registry.close();store.close()}
})
it('check exposes only bounded viewport text, without scrollback or escape serialization',async()=>{
  const store=new Store(':memory:'),requests=new Requests(store.db),registry=new SessionRegistry('pipe'),s=registry.create(store.create('P','C:\\project').id,'codex')
  const services=sessionServices(store,requests,()=>[],async()=>({lines:['visible'],cols:90,rows:24,exited:false,scrollback:'secret',data:'escape serialization'}))
  try {expect(await services(s,'check',{target:s.id})).toEqual({lines:['visible'],cols:90,rows:24,exited:false,diagnostic:true})}finally{store.close()}
})
