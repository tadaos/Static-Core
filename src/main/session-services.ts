import { z } from 'zod'
import type { Store } from './store'
import type { Requests } from './requests'
import type { ManagedSession } from './session-registry'
import type { Role } from './roles'
import type { InboxNotice } from '../../packages/protocol'
// How many notices a card may send the user per minute: an agent in a loop must not flood them.
const NOTICES_PER_MINUTE = 5
// notify: a notice of the caller's card to the user; whether a system notification was given (else the inbox only).
export function sessionServices(store: Store, requests: Requests, roleList: (workspace:string)=>Role[], inspect?: (id:string)=>Promise<{lines:string[];cols:number;rows:number;exited:boolean}>, notify?: (notice:InboxNotice, title:string)=>boolean) {
  // The caller's card: an invocation typed in a Terminal is that Terminal; a conversation of the engine is the agent card it is on (none: undefined).
  const callerCard = (session: ManagedSession) => store.workspace(session.workspaceId).layout.nodes.find(n=>session.engineConversation ? n.type==='agent' && n.id===session.engineNode : n.type==='terminal' && n.data.sessionId===(session.shellId??session.id))
  // 5.62 (the Maestri's answers): an unknown note is 404, a note not linked to the caller's card 403.
  const connectedNote = (session: ManagedSession, noteId: string) => {
    const node=store.workspace(session.workspaceId).layout.nodes.find(n=>n.id===noteId && n.type==='note')
    if(!node) throw new Error(`Note "${noteId}" not found`)
    if(!requests.connected(session.id,noteId)) throw new Error(`No connection to note "${node.data.title}". Connect to it first in the canvas.`)
    const saved=store.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(session.workspaceId,noteId) as {content:string;revision:number}|undefined
    return {title:node.data.title,...saved ?? {content:'',revision:0}}
  }
  const noticed = new Map<string, number[]>()
  return (session: ManagedSession, method: string, input: unknown): unknown => {
    if(method==='check') {
      const {target}=z.object({target:z.string().uuid()}).parse(input)
      if(!inspect)throw new Error('Terminal diagnostics unavailable')
      return inspect(target).then(screen=>({lines:screen.lines.slice(-200).map(line=>line.slice(0,400)),cols:screen.cols,rows:screen.rows,exited:screen.exited,diagnostic:true}))
    }
    if(method==='role.show') return { frozen: session.role ?? null, next: preferredRole(store,session.workspaceId,session.provider), available: roleList(session.workspaceId).map(({instructions:_,...role})=>role) }
    if(method==='role.set') {
      const {name}=z.object({name:z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)}).parse(input)
      if(session.provider==='pwsh' || !roleList(session.workspaceId).some(r=>r.name===name)) throw new Error('Role unavailable')
      store.db.prepare('INSERT INTO role_preferences VALUES(?,?,?) ON CONFLICT(workspace_id,provider) DO UPDATE SET name=excluded.name').run(session.workspaceId,session.provider,name)
      return {name,appliesTo:'next_session',currentUnchanged:true}
    }
    if(method==='note.read' || method==='note.write') {
      const p=z.object({noteId:z.string().uuid(),content:z.string().max(65536).optional(),revision:z.number().int().nonnegative().optional()}).parse(input)
      const note=connectedNote(session,p.noteId)
      if(method==='note.read') return {content:note.content,revision:note.revision}
      if(p.content===undefined) throw new Error('Content required')
      // The revision stays internal (CAS against the user's editor); one sent by an older script still guards it.
      return store.saveNote(session.workspaceId,p.noteId,p.content,p.revision ?? note.revision)
    }
    if(method==='note.edit') {
      const p=z.object({noteId:z.string().uuid(),old:z.string().min(1).max(65536),new:z.string().max(65536)}).parse(input)
      const note=connectedNote(session,p.noteId), at=note.content.indexOf(p.old)
      if(at<0) throw new Error('old text not found in note')
      // The first occurrence, as the Maestri's edit (indexOf).
      return store.saveNote(session.workspaceId,p.noteId,note.content.slice(0,at)+p.new+note.content.slice(at+p.old.length),note.revision)
    }
    if(method==='note.delete') {
      const p=z.object({noteId:z.string().uuid()}).parse(input)
      const note=connectedNote(session,p.noteId)
      store.deleteNote(session.workspaceId,p.noteId)
      return {deleted:note.title}
    }
    if(method==='note.create') {
      const p=z.object({content:z.string().max(65536).optional(),name:z.string().min(1).max(200).optional()}).parse(input)
      const card=callerCard(session)
      if(!card) throw new Error('Your card is not on the canvas yet')
      const {node}=store.createNote(session.workspaceId,card.id,p.content ?? '',p.name)
      return {name:node.data.title,noteId:node.id}
    }
    if(method==='notify') {
      const {message}=z.object({message:z.string().min(1).max(500)}).parse(input)
      if(!notify) throw new Error('Notifications unavailable')
      const card=callerCard(session), key=card?.id ?? session.id, now=Date.now()
      const recent=(noticed.get(key) ?? []).filter(at=>at>now-60_000)
      if(recent.length>=NOTICES_PER_MINUTE) throw new Error(`Notification limit reached (${NOTICES_PER_MINUTE} per minute per card): this one was not delivered. Do not retry in a loop.`)
      noticed.set(key,[...recent,now])
      return {ok:true,pushed:notify({workspace:session.workspaceId,node:card?.id ?? null,...(session.engineConversation ? {conversation:session.engineConversation} : {}),text:message,at:now},card?.data.title ?? 'staticCore')}
    }
    throw new Error('Unknown session service')
  }
}
export function preferredRole(store: Store, workspace: string, provider: string): string|null {return (store.db.prepare('SELECT name FROM role_preferences WHERE workspace_id=? AND provider=?').get(workspace,provider) as {name:string}|undefined)?.name??null}
