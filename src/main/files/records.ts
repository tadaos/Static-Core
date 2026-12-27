import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { FileNodeSchema, uniqueName, type FileFormat, type FileNode, type FileOpenInput, type FileProposal, type FileRef, type Layout } from '../../../packages/protocol'
import type { Store } from '../store'

export type FileRecord = {
  source_path: string
  format: FileFormat
  revision: string | null
  fingerprint: string | null
  bytes: number | null
  verified: number | null
  proposals: string
}
export type SavedProposal = Omit<FileProposal, 'stale'> & { source: string; zone: string | null; workId: string; workFile?: string }
export const pendingProposals = (record: FileRecord): SavedProposal[] => JSON.parse(record.proposals)
export type SavedFile = Pick<FileRecord, 'source_path' | 'format'>
export type FileSnapshot = { hash: string; fingerprint: string; bytes: number; verified: boolean }
type FileRow = { workspace_id: string; node_id: string } & FileRecord
export const fileKey = (ref: FileRef) => `${ref.workspaceId}:${ref.nodeId}`

export class FileRecords {
  constructor(private store: Store) {}

  get(ref: FileRef): FileRecord | undefined {
    return this.store.db.prepare('SELECT source_path,format,revision,fingerprint,bytes,verified,proposals FROM file_cards WHERE workspace_id=? AND node_id=?')
      .get(ref.workspaceId, ref.nodeId) as FileRecord | undefined
  }

  list(workspaceId?: string): FileRow[] {
    return (workspaceId === undefined
      ? this.store.db.prepare('SELECT * FROM file_cards').all()
      : this.store.db.prepare('SELECT * FROM file_cards WHERE workspace_id=?').all(workspaceId)) as FileRow[]
  }

  // linkTo: the card of the agent that opened it, linked to it in the same transaction (file.open).
  create(input: FileOpenInput, source: SavedFile, linkTo?: string): FileNode {
    const { workspaceId, position, width, height } = input
    const { layout, closed } = this.store.workspace(workspaceId)
    if (closed) throw new Error('file_not_found')
    if (layout.nodes.length >= 100) throw new Error('file_limit_exceeded')
    const title = uniqueName(basename(source.source_path), layout.nodes.map(node => node.data.title))
    const node = FileNodeSchema.parse({ id: randomUUID(), type: 'file', schemaVersion: 1, position, width, height, data: { title, format: source.format } })
    if (linkTo !== undefined && !layout.nodes.some(each => each.id === linkTo)) throw new Error('file_not_found')
    const edges = linkTo === undefined ? [] : [{ id: randomUUID(), source: linkTo, target: node.id }]
    this.transaction(() => {
      this.store.db.prepare('INSERT INTO file_cards(workspace_id,node_id,source_path,format) VALUES(?,?,?,?)')
        .run(workspaceId, node.id, source.source_path, source.format)
      this.store.saveLayout(workspaceId, { ...layout, nodes: [...layout.nodes, node], edges: [...layout.edges, ...edges] }, false)
    })
    this.store.publishLayout(workspaceId)
    this.store.announceCard({ workspaceId, added: { node, edges } })
    return node
  }

  publish(ref: FileRef, source: SavedFile, snapshot: FileSnapshot | null, locate: boolean): void {
    const { workspaceId, nodeId } = ref
    this.transaction(() => {
      const update = this.store.db.prepare('UPDATE file_cards SET source_path=?,format=?,revision=?,fingerprint=?,bytes=?,verified=? WHERE workspace_id=? AND node_id=?')
      if (!update.run(source.source_path, source.format, snapshot?.hash ?? null, snapshot?.fingerprint ?? null,
        snapshot?.bytes ?? null, snapshot ? Number(snapshot.verified) : null, workspaceId, nodeId).changes)
        throw new Error('file_not_found')
      if (locate) {
        const { layout } = this.store.workspace(workspaceId)
        const node = layout.nodes.find(node => node.id === nodeId && node.type === 'file')
        if (!node) throw new Error('file_not_found')
        node.data.format = source.format
        this.store.saveLayout(workspaceId, layout, false)
      }
    })
    if (locate) this.store.publishLayout(workspaceId)
  }

  clearRevision(ref: FileRef): void {
    this.store.db.prepare('UPDATE file_cards SET revision=NULL,fingerprint=NULL,bytes=NULL,verified=NULL WHERE workspace_id=? AND node_id=?')
      .run(ref.workspaceId, ref.nodeId)
  }

  saveProposals(ref: FileRef, proposals: SavedProposal[]): string {
    const json = JSON.stringify(proposals)
    if (!this.store.db.prepare('UPDATE file_cards SET proposals=? WHERE workspace_id=? AND node_id=?')
      .run(json, ref.workspaceId, ref.nodeId).changes) throw new Error('file_not_found')
    return json
  }

  remove(ref: FileRef): void {
    const { workspaceId, nodeId } = ref
    const { layout } = this.store.workspace(workspaceId)
    this.transaction(() => {
      if (!this.store.db.prepare('DELETE FROM file_cards WHERE workspace_id=? AND node_id=?').run(workspaceId, nodeId).changes)
        throw new Error('file_not_found')
      this.store.saveLayout(workspaceId, {
        ...layout, nodes: layout.nodes.filter(node => node.id !== nodeId),
        edges: layout.edges.filter(edge => edge.source !== nodeId && edge.target !== nodeId)
      }, false)
    })
    this.store.publishLayout(workspaceId)
    this.store.announceCard({ workspaceId, removed: nodeId })
  }

  private transaction(operation: () => void): void {
    this.store.db.exec('BEGIN IMMEDIATE')
    try {
      operation()
      this.store.db.exec('COMMIT')
    } catch (error) {
      this.store.db.exec('ROLLBACK')
      throw error
    }
  }
}

export function reconcileFileCards(saved: Layout, incoming: Layout): Layout {
  const files = new Map(saved.nodes.filter(node => node.type === 'file').map(node => [node.id, node]))
  const present = new Set<string>()
  const nodes = incoming.nodes.flatMap(node => {
    const file = files.get(node.id)
    if (!file) return node.type === 'file' ? [] : [node]
    if (present.has(node.id)) return []
    present.add(node.id)
    return [{ ...file, position: node.position, width: node.width, height: node.height }]
  })
  for (const file of files.values()) if (!present.has(file.id)) nodes.push(file)
  if (nodes.length > 100) throw new Error('file_limit_exceeded')
  const kept = new Set(nodes.map(node => node.id))
  return { ...incoming, nodes, edges: incoming.edges.filter(edge => kept.has(edge.source) && kept.has(edge.target)) }
}
