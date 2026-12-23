import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NoteChanged } from '../../../packages/protocol'
import { Store } from '../store'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { sessionServices } from '../session-services'
import { testAgent } from '../test-agent'
import { forwardNoteCards, forwardNoteChanges } from './note-events'

it('5.62: a card main created or removed reaches the renderer; a save sent before it learned keeps it, until one agrees',()=>{
  const store=new Store(':memory:'), workspace=store.create('P',process.cwd()), card=randomUUID()
  const base={nodes:[{id:card,type:'terminal',schemaVersion:1 as const,position:{x:0,y:0},data:{title:'Claude'}}],edges:[]}
  store.saveLayout(workspace.id,base)
  const send=vi.fn()
  const cards=forwardNoteCards(store,{isDestroyed:()=>false,webContents:{send},once:()=>{}})
  const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value))
  try {
    const added=store.createNote(workspace.id,card,'texto')
    expect(send).toHaveBeenLastCalledWith('canvas:card',{workspaceId:workspace.id,added})
    // A stale save (no note): the note and its edge stay.
    const kept=cards.reconcile(workspace.id,copy(base))
    expect(kept.nodes.map(n=>n.id)).toEqual([card,added.node.id])
    expect(kept.edges).toEqual(added.edges)
    // A save with the note acknowledges it: a later one without it is the user removing it.
    cards.reconcile(workspace.id,copy(kept))
    expect(cards.reconcile(workspace.id,copy(base)).nodes).toHaveLength(1)
    store.saveLayout(workspace.id,kept)
    store.announceCard({workspaceId:workspace.id,removed:added.node.id})
    expect(send).toHaveBeenLastCalledWith('canvas:card',{workspaceId:workspace.id,removed:added.node.id})
    // A stale save still holding the deleted note drops it and its edges.
    const dropped=cards.reconcile(workspace.id,copy(kept))
    expect(dropped.nodes.map(n=>n.id)).toEqual([card])
    expect(dropped.edges).toEqual([])
    expect(cards.reconcile(workspace.id,copy(base))).toEqual(base)
    expect(cards.reconcile(randomUUID(),copy(base))).toEqual(base)
  } finally {store.close()}
})

it('forwards committed agent and desktop CAS writes; conflicts/closed windows never publish',()=>{
  const store=new Store(':memory:'), requests=new Requests(store.db), registry=new SessionRegistry('pipe')
  const workspace=store.create('P',process.cwd()), nodeId=randomUUID(), session=testAgent(registry,workspace.id)
  store.saveLayout(workspace.id,{nodes:[{id:nodeId,type:'note',schemaVersion:1,position:{x:0,y:0},data:{title:'Note'}}],edges:[]})
  let closed=false,closeListener=()=>{}
  const send=vi.fn()
  forwardNoteChanges(store,{isDestroyed:()=>closed,webContents:{send},once:(_event,cb)=>{closeListener=cb}})
  const services=sessionServices(store,requests)
  try {
    expect(services(session,'note.write',{noteId:nodeId,revision:0,content:'from agent'})).toEqual({revision:1})
    const event={workspaceId:workspace.id,nodeId,content:'from agent',revision:1}
    expect(NoteChanged.parse(event)).toEqual(event)
    expect(send).toHaveBeenLastCalledWith('note:changed',event)
    expect(()=>services(session,'note.write',{noteId:nodeId,revision:0,content:'stale'})).toThrow('Conflito')
    expect(send).toHaveBeenCalledTimes(1)
    store.saveNote(workspace.id,nodeId,'from desktop',1)
    expect(send).toHaveBeenLastCalledWith('note:changed',{...event,content:'from desktop',revision:2})
    closed=true
    store.saveNote(workspace.id,nodeId,'closed',2)
    expect(send).toHaveBeenCalledTimes(2)
    closeListener();closed=false
    store.saveNote(workspace.id,nodeId,'unsubscribed',3)
    expect(send).toHaveBeenCalledTimes(2)
    store.onNoteChanged(()=>{throw new Error('view failed')})
    expect(store.saveNote(workspace.id,nodeId,'committed',4)).toEqual({revision:5})
  } finally {registry.close();store.close()}
})
