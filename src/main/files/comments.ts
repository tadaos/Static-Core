import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { FILE_CLI_BYTES, FILE_COMMENT_AGENT_LIMIT, FILE_COMMENT_AUTHOR_LIMIT, FileExtractionError, fileCliError, fileCliJson,
  type FileCliCommentAdd, type FileCliResult, type FileComment, type FileCommentAuthor,
  type FileCommentsSnapshot, type FileProcessing, type FileRef, type FileSelectionInput, type FileState } from '../../../packages/protocol/file'
import type { FileAnchors } from './anchors'
import { fileKey } from './records'

type Row = {
  id: string; author: string; revision: string; anchor: string; text: string;
  created_at: number; request_id: string | null; input_hash: string
}
type Input = FileSelectionInput & { text: string; id?: string; requestId?: string }
type Dependencies = {
  db: DatabaseSync
  anchors: Pick<FileAnchors, 'check'>
  state(ref: FileRef): FileState | null
  changed(ref: FileRef & { seq: number }): void
  requestChanged?(ref: FileRef): void
  validateRequest(ref: FileRef, agentId: string, requestId: string): void
}

function present(row: Row, revision: string | undefined): FileComment {
  return {
    id: row.id, author: JSON.parse(row.author), revision: row.revision, anchor: JSON.parse(row.anchor),
    text: row.text, createdAt: row.created_at, stale: row.revision !== revision,
    ...(row.request_id ? { requestId: row.request_id } : {})
  }
}

export class FileComments {
  private sequence = 0

  constructor(private deps: Dependencies) {}

  revisionChanged(ref: FileRef): void {
    this.deps.changed({ workspaceId: ref.workspaceId, nodeId: ref.nodeId, seq: ++this.sequence })
  }

  list(ref: FileRef): FileCommentsSnapshot {
    const revision = this.requireState(ref).revision?.hash
    const rows = this.deps.db.prepare('SELECT * FROM file_comments WHERE workspace_id=? AND node_id=? ORDER BY created_at,id')
      .all(ref.workspaceId, ref.nodeId) as Row[]
    return { ...ref, seq: this.sequence, comments: rows.map(row => present(row, revision)) }
  }

  add(ref: FileRef, input: Input, author: FileCommentAuthor, authorized: () => boolean): FileComment | FileProcessing {
    const state = this.requireState(ref)
    if (!authorized()) throw new Error('file_not_connected')
    if (input.requestId && author.kind === 'agent') this.deps.validateRequest(ref, author.id, input.requestId)
    const { unit, number, quote, path, offset } = input.anchor
    const inputHash = createHash('sha256').update(JSON.stringify([
      author.kind === 'agent' ? author.id : author.kind, input.revision, unit, number, offset, quote, path, input.text, input.requestId
    ])).digest('hex')
    // Provide repeatable polling and retries even when the optional CLI id is omitted.
    const id = input.id ?? [inputHash.slice(0, 8), inputHash.slice(8, 12), '4' + inputHash.slice(13, 16),
      '8' + inputHash.slice(17, 20), inputHash.slice(20, 32)].join('-')
    const existing = this.deps.db.prepare('SELECT * FROM file_comments WHERE workspace_id=? AND node_id=? AND id=?')
      .get(ref.workspaceId, ref.nodeId, id) as Row | undefined
    if (existing) {
      if (existing.input_hash !== inputHash) throw new Error('file_comment_conflict')
      return present(existing, state.revision?.hash)
    }
    const anchor = this.deps.anchors.check(ref, input,
      author.kind === 'agent' ? author.id : 'person:' + fileKey(ref), authorized)
    if ('status' in anchor) return anchor
    if (!authorized()) throw new Error('file_not_connected')
    const { own, agents } = this.deps.db.prepare(`SELECT
      count(*) FILTER (WHERE json_extract(author,'$.kind')=? AND json_extract(author,'$.id') IS ?) AS own,
      count(*) FILTER (WHERE json_extract(author,'$.kind')='agent') AS agents
      FROM file_comments WHERE workspace_id=? AND node_id=?`)
      .get(author.kind, author.kind === 'agent' ? author.id : null, ref.workspaceId, ref.nodeId) as { own: number; agents: number }
    if (own >= FILE_COMMENT_AUTHOR_LIMIT || (author.kind === 'agent' && agents >= FILE_COMMENT_AGENT_LIMIT)) throw new Error('file_limit_exceeded')
    const row: Row = { id, author: JSON.stringify(author), revision: input.revision, anchor: JSON.stringify(anchor),
      text: input.text, request_id: input.requestId ?? null, created_at: Date.now(), input_hash: inputHash }
    this.deps.db.prepare('INSERT INTO file_comments(workspace_id,node_id,id,author,revision,anchor,text,created_at,request_id,input_hash) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(ref.workspaceId, ref.nodeId, id, row.author, row.revision, row.anchor, row.text, row.created_at, row.request_id, row.input_hash)
    this.revisionChanged(ref)
    if (row.request_id) this.deps.requestChanged?.(ref)
    return present(row, state.revision?.hash)
  }

  remove(ref: FileRef, id: string): void {
    this.requireState(ref)
    const removed = this.deps.db.prepare('DELETE FROM file_comments WHERE workspace_id=? AND node_id=? AND id=? RETURNING request_id')
      .get(ref.workspaceId, ref.nodeId, id)
    if (removed) this.revisionChanged(ref)
    if (removed?.request_id) this.deps.requestChanged?.(ref)
  }

  hasRequest(ref: FileRef, requestId: string): boolean {
    return !!this.deps.db.prepare('SELECT 1 FROM file_comments WHERE workspace_id=? AND node_id=? AND request_id=?')
      .get(ref.workspaceId, ref.nodeId, requestId)
  }

  cli(ref: FileRef, input: FileCliCommentAdd | { from?: number }, author: FileCommentAuthor, authorized: () => boolean): FileCliResult {
    try {
      if ('anchor' in input) {
        const result = this.add(ref, input, author, authorized)
        return 'status' in result ? { ok: true, untrusted: true, ...result } : { ok: true, untrusted: true, comment: result }
      }
      const { comments } = this.list(ref)
      const start = (input.from ?? 1) - 1
      const page: FileComment[] = []
      const result = (): FileCliResult => ({ ok: true, untrusted: true, comments: page,
        next: start + page.length < comments.length ? start + page.length + 1 : null })
      for (const comment of comments.slice(start, start + 20)) {
        page.push(comment)
        if (Buffer.byteLength(fileCliJson(result())) > FILE_CLI_BYTES) { page.pop(); break }
      }
      return result()
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      const extraction = FileExtractionError.safeParse(code)
      if (extraction.success) return fileCliError(extraction.data)
      const known = ['file_not_connected', 'file_invalid_anchor', 'file_stale_revision', 'file_queue_full',
        'file_comment_conflict', 'file_request_not_found'] as const
      return fileCliError(known.find(value => value === code) ?? 'file_failed')
    }
  }

  private requireState(ref: FileRef): FileState {
    const state = this.deps.state(ref)
    if (!state) throw new Error('file_not_found')
    return state
  }
}
