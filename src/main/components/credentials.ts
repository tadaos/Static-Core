import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ComponentCredentialCreate, ComponentCredentialRef, ComponentCredentialDelete, ComponentCredentialList, type ComponentCredentialMetadata } from '../../../packages/protocol/components'
import { z } from 'zod'
import { ComponentBinding } from '../../../packages/protocol/components'

export type ComponentSafeStorage = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
  getSelectedStorageBackend?(): string
}
// Register only through the main-window/main-frame IPC guard, never on a component's port.
export function componentCredentialHandlers(credentials: ComponentCredentials) {
  return {
    'credentials:create': (input: unknown) => credentials.create(input),
    'credentials:list': () => credentials.list(),
    'credentials:delete': (input: unknown) => credentials.delete(ComponentCredentialDelete.parse(input).ref)
  }
}
export type CredentialMetadata = z.infer<typeof ComponentCredentialMetadata>
export class ComponentCredentials {
  constructor(private db: DatabaseSync, private safeStorage: ComponentSafeStorage) {}
  private available() {
    if (!this.safeStorage.isEncryptionAvailable() || this.safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('component_credential_unavailable')
  }
  create(input: unknown): CredentialMetadata {
    const value = ComponentCredentialCreate.parse(input)
    try {
      this.available()
      const ref = randomUUID()
      const secret = this.safeStorage.encryptString(JSON.stringify({ email: value.email, token: value.token }))
      this.db.prepare('INSERT INTO component_credentials VALUES(?,?,?,?,?)').run(ref, value.label, value.origin, value.kind, secret)
      return { ref, label: value.label, origin: value.origin, kind: value.kind }
    } catch {
      throw new Error('component_credential_unavailable')
    }
  }
  list(): CredentialMetadata[] {
    return ComponentCredentialList.parse(this.db.prepare('SELECT ref,label,origin,kind FROM component_credentials ORDER BY label,ref').all())
  }
  delete(ref: string) {
    this.db.prepare('DELETE FROM component_credentials WHERE ref=?').run(ComponentCredentialRef.parse(ref))
  }
  // Main-owned choice, after validating the live instance/hash frozen by the permissions dialog.
  select(input: ComponentBinding, ref: string) {
    const binding = ComponentBinding.parse(input)
    ComponentCredentialRef.parse(ref)
    this.db.prepare('INSERT INTO component_credential_profiles VALUES(?,?,?,?) ON CONFLICT(component_id,manifest_hash,workspace_id) DO UPDATE SET ref=excluded.ref').run(binding.componentId, binding.manifestHash, binding.workspaceId, ref)
  }
  selected(input: ComponentBinding): CredentialMetadata | undefined {
    const binding = ComponentBinding.parse(input)
    const row = this.db.prepare('SELECT c.ref,c.label,c.origin,c.kind FROM component_credentials c JOIN component_credential_profiles p ON c.ref=p.ref WHERE p.component_id=? AND p.manifest_hash=? AND p.workspace_id=?').get(binding.componentId, binding.manifestHash, binding.workspaceId)
    return row ? ComponentCredentialList.parse([row])[0] : undefined
  }
  unselect(input: ComponentBinding): void {
    const binding = ComponentBinding.parse(input)
    this.db.prepare('DELETE FROM component_credential_profiles WHERE component_id=? AND manifest_hash=? AND workspace_id=?').run(binding.componentId, binding.manifestHash, binding.workspaceId)
  }
  // Host only: no bridge method accepts a ref or returns this authorization value.
  authorization(origin: string, ref?: string): string {
    try {
      this.available()
      const rows = this.db.prepare('SELECT kind,secret FROM component_credentials WHERE origin=? AND (? IS NULL OR ref=?) LIMIT 2').all(origin, ref ?? null, ref ?? null) as { kind: string, secret: Uint8Array }[]
      if (rows.length !== 1) throw new Error()
      const value = JSON.parse(this.safeStorage.decryptString(Buffer.from(rows[0].secret)))
      if (typeof value.token !== 'string' || /[\x00-\x1f\x7f]/.test(value.token)) throw new Error()
      if (rows[0].kind === 'jira-dc') return `Bearer ${value.token}`
      if (typeof value.email !== 'string') throw new Error()
      return `Basic ${Buffer.from(`${value.email}:${value.token}`).toString('base64')}`
    } catch {
      throw new Error('component_credential_unavailable')
    }
  }
}
