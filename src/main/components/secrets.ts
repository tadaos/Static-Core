import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  ComponentId, ComponentSecretRemove, ComponentSecretSet, ComponentSecretValue, ComponentSettingKey, componentSecretJoin,
  type ComponentManifest, type ComponentSecretsState
} from '../../../packages/protocol/components'
import type { ComponentSafeStorage } from './credentials'
import type { ComponentDecisions } from './decisions'
import type { ComponentHttp } from './http'
import { componentTarget, type ComponentTargetDeps } from './settings'

export type ComponentSecretChange = { componentId: string, workspaceId: string, key: string }
// §6.4 §10: a secret:<key> decision no longer allowed (that hash), or the key's value changed or removed (every hash),
// ends the calls in flight that carry it. Returns the unsubscribers.
export function cancelOnSecretChange(decisions: Pick<ComponentDecisions, 'onChange' | 'permits'>, secrets: Pick<ComponentSecrets, 'onChange'>, http: Pick<ComponentHttp, 'cancelSecret'>) {
  return [
    decisions.onChange(key => {
      if (key.capability.startsWith('secret:') && !decisions.permits(key)) http.cancelSecret(key, key.capability.slice(7), 'component_permission_denied')
    }),
    secrets.onChange(change => http.cancelSecret(change, change.key, 'component_cancelled'))
  ]
}
// The host's secrets IPC (§6.4 §10), no proof, the same target rule as settings. Every error is a closed code: a
// malformed input answers component_secret_invalid, never a validation error that could quote the value.
export function componentSecretsHandlers(deps: ComponentTargetDeps & { secrets: ComponentSecrets }) {
  const target = componentTarget(deps, 'component_secret_invalid')
  const state = async (input: unknown) => {
    const { workspaceId, manifest } = await target(input)
    return deps.secrets.state(manifest, workspaceId)
  }
  return {
    state,
    set: async (input: unknown) => {
      const parsed = ComponentSecretSet.safeParse(input)
      if (!parsed.success) throw new Error('component_secret_invalid')
      const { workspaceId, manifest } = await target({ workspaceId: parsed.data.workspaceId, componentId: parsed.data.componentId })
      if ('parts' in parsed.data) deps.secrets.setParts(manifest, workspaceId, parsed.data.key, parsed.data.parts)
      else deps.secrets.set(manifest, workspaceId, parsed.data.key, parsed.data.value)
      return deps.secrets.state(manifest, workspaceId)
    },
    remove: async (input: unknown) => {
      const parsed = ComponentSecretRemove.safeParse(input)
      if (!parsed.success) throw new Error('component_secret_invalid')
      const { workspaceId, manifest } = await target({ workspaceId: parsed.data.workspaceId, componentId: parsed.data.componentId })
      deps.secrets.remove(manifest.id, workspaceId, parsed.data.key)
      return deps.secrets.state(manifest, workspaceId)
    }
  }
}

// A component's secrets (§6.4 §10): values the user fills in the host for one (component, workspace, key), encrypted
// with safeStorage and failing closed like ComponentCredentials (no encryption, or the basic_text backend, saves and
// reads nothing). Only the host's http injection reads a value (value()); no bridge method returns one. A write or a
// removal tells the listeners, which cancel the calls in flight that carry that key.
export class ComponentSecrets {
  private listeners = new Set<(change: ComponentSecretChange) => void>()
  constructor(private db: DatabaseSync, private safeStorage: ComponentSafeStorage) {}
  private available() {
    if (!this.safeStorage.isEncryptionAvailable() || this.safeStorage.getSelectedStorageBackend?.() === 'basic_text') throw new Error('component_credential_unavailable')
  }
  private scope(componentId: string, workspaceId: string, key?: string) {
    ComponentId.parse(componentId)
    z.string().uuid().parse(workspaceId)
    if (key !== undefined) ComponentSettingKey.parse(key)
  }
  private changed(change: ComponentSecretChange) {
    for (const listener of this.listeners) {
      try { listener(change) } catch { /* An observer cannot undo a saved secret. */ }
    }
  }
  isSet(componentId: string, workspaceId: string, key: string) {
    this.scope(componentId, workspaceId, key)
    return Boolean(this.db.prepare('SELECT 1 FROM component_secrets WHERE component_id=? AND workspace_id=? AND key=?').get(componentId, workspaceId, key))
  }
  // The declared keys of this manifest and whether each is filled; never a value.
  state(manifest: ComponentManifest, workspaceId: string): ComponentSecretsState {
    this.scope(manifest.id, workspaceId)
    return {
      componentId: manifest.id,
      secrets: (manifest.secrets ?? []).map(secret => ({
        key: secret.key, label: secret.label, set: this.isSet(manifest.id, workspaceId, secret.key), required: secret.required === true,
        ...(secret.fields ? { fields: secret.fields.map(field => ({ key: field.key, label: field.label, required: field.required !== false })) } : {})
      }))
    }
  }
  // T1: the required secrets of this manifest still without a value.
  missing(manifest: ComponentManifest, workspaceId: string) {
    this.scope(manifest.id, workspaceId)
    return (manifest.secrets ?? []).filter(secret => secret.required && !this.isSet(manifest.id, workspaceId, secret.key))
  }
  // T1: a secret in parts. The host joins the parts by the manifest's format (componentSecretJoin checks each) and stores
  // the joined text as one value; a simple secret refuses parts and a secret in parts refuses a raw value.
  setParts(manifest: ComponentManifest, workspaceId: string, key: string, parts: unknown) {
    this.scope(manifest.id, workspaceId, key)
    const secret = (manifest.secrets ?? []).find(each => each.key === key)
    if (!secret?.fields) throw new Error('component_secret_invalid')
    this.store(manifest.id, workspaceId, key, componentSecretJoin(secret, parts))
  }
  // Only a key the installed manifest declares, and only a simple one.
  set(manifest: ComponentManifest, workspaceId: string, key: string, value: unknown) {
    this.scope(manifest.id, workspaceId, key)
    const secret = (manifest.secrets ?? []).find(each => each.key === key)
    if (!secret || secret.fields) throw new Error('component_secret_invalid')
    this.store(manifest.id, workspaceId, key, value)
  }
  private store(componentId: string, workspaceId: string, key: string, value: unknown) {
    const parsed = ComponentSecretValue.safeParse(value)
    if (!parsed.success) throw new Error('component_secret_invalid')
    let secret: Buffer
    try {
      this.available()
      secret = this.safeStorage.encryptString(parsed.data)
    } catch { throw new Error('component_credential_unavailable') }
    this.db.prepare('INSERT INTO component_secrets VALUES(?,?,?,?) ON CONFLICT(component_id,workspace_id,key) DO UPDATE SET secret=excluded.secret').run(componentId, workspaceId, key, secret)
    this.changed({ componentId, workspaceId, key })
  }
  // Also a key the manifest no longer declares (the user cleans up what was left); idempotent.
  remove(componentId: string, workspaceId: string, key: string) {
    this.scope(componentId, workspaceId, key)
    this.db.prepare('DELETE FROM component_secrets WHERE component_id=? AND workspace_id=? AND key=?').run(componentId, workspaceId, key)
    this.changed({ componentId, workspaceId, key })
  }
  // Host only (the http injection): undefined when not filled; component_credential_unavailable when it cannot be read.
  value(componentId: string, workspaceId: string, key: string): string | undefined {
    this.scope(componentId, workspaceId, key)
    const row = this.db.prepare('SELECT secret FROM component_secrets WHERE component_id=? AND workspace_id=? AND key=?').get(componentId, workspaceId, key) as { secret: Uint8Array } | undefined
    if (!row) return undefined
    try {
      this.available()
      return ComponentSecretValue.parse(this.safeStorage.decryptString(Buffer.from(row.secret)))
    } catch { throw new Error('component_credential_unavailable') }
  }
  onChange(listener: (change: ComponentSecretChange) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}
