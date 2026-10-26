import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { NoteChanged } from '../../../packages/protocol'
import { Store } from '../store'
import { Requests } from '../requests'
import { SessionRegistry } from '../session-registry'
import { sessionServices } from '../session-services'
import { forwardNoteChanges } from './note-events'

it('forwards committed CLI and desktop CAS writes; conflicts/closed windows never publish',()=>{
  const store=new Store(':memory:'), requests=new Requests(store.db), registry=new SessionRegistry('pipe')
  const workspace=store.create('P',process.cwd()), nodeId=randomUUID(), session=registry.create(workspace.id,'claude')
  store.saveLayout(workspace.id,{nodes:[{id:nodeId,type:'note',schemaVersion:1,position:{x:0,y:0},data:{title:'Note'}}],edges:[]})
  requests.grant(session.id,nodeId,'edit-note')
  let closed=false,closeListener=()=>{}
  const send=vi.fn()
  forwardNoteChanges(store,{isDestroyed:()=>closed,webContents:{send},once:(_event,cb)=>{closeListener=cb}})
  const services=sessionServices(store,requests,()=>[])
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
