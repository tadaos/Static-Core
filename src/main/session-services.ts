import { z } from 'zod'
import type { Store } from './store'
import type { Requests } from './requests'
import type { ManagedSession } from './session-registry'
import type { Role } from './roles'
export function sessionServices(store: Store, requests: Requests, roleList: (workspace:string)=>Role[], inspect?: (id:string)=>Promise<{lines:string[];cols:number;rows:number;exited:boolean}>) {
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
      if(!requests.permits(session.id,p.noteId,method==='note.read'?'read-note':'edit-note')) throw new Error('Note capability required')
      const workspace=store.workspace(session.workspaceId)
      if(!workspace.layout.nodes.some(n=>n.id===p.noteId && n.type==='note')) throw new Error('Note not in workspace')
      if(method==='note.read') return store.db.prepare('SELECT content,revision FROM notes WHERE workspace_id=? AND id=?').get(session.workspaceId,p.noteId) ?? {content:'',revision:0}
      if(p.content===undefined || p.revision===undefined) throw new Error('Content and revision required')
      return store.saveNote(session.workspaceId,p.noteId,p.content,p.revision)
    }
    throw new Error('Unknown session service')
  }
}
export function preferredRole(store: Store, workspace: string, provider: string): string|null {return (store.db.prepare('SELECT name FROM role_preferences WHERE workspace_id=? AND provider=?').get(workspace,provider) as {name:string}|undefined)?.name??null}
