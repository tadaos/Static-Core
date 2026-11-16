import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  COMPONENT_SETTINGS_BYTES, ComponentId, ComponentSettingValues, ComponentSettingsTarget, componentSettingValid, componentSettingsMissing, componentSettingsResolved,
  type ComponentManifest, type ComponentSettingsState, type ComponentSettingValues as Values
} from '../../../packages/protocol/components'

// The host's settings IPC (§6.4 §9), no proof. The workspace must exist and be open both before and after the package
// is read (it can close during that await); only then are values read or written. Any malformed values (shape or
// type) answer component_settings_invalid, the contracted code, never a raw validation error.
export type ComponentTargetDeps = {
  // Throws (or returns closed) for a workspace that does not exist.
  workspace: (workspaceId: string) => { closed?: boolean }
  load: (componentId: string) => Promise<ComponentManifest>
  closed?: () => boolean
}
// The (workspace, installed manifest) a host IPC without proof acts on (settings §9, secrets §10): an open workspace,
// before and after the package is read, and an installed or factory package whose manifest is valid now.
export function componentTarget(deps: ComponentTargetDeps, invalid: string) {
  const open = (workspaceId: string) => {
    let value
    try { value = deps.workspace(workspaceId) } catch { throw new Error('component_not_found') }
    if (!value || value.closed) throw new Error('component_not_found')
  }
  return async (input: unknown) => {
    const parsed = ComponentSettingsTarget.safeParse(input)
    if (!parsed.success) throw new Error(invalid)
    open(parsed.data.workspaceId)
    const manifest = await deps.load(parsed.data.componentId).catch(() => { throw new Error('component_manifest_invalid') })
    if (manifest.id !== parsed.data.componentId) throw new Error('component_manifest_invalid')
    if (deps.closed?.()) throw new Error('component_shutdown')
    open(parsed.data.workspaceId)
    return { workspaceId: parsed.data.workspaceId, manifest }
  }
}
export function componentSettingsHandlers(deps: ComponentTargetDeps & {
  settings: ComponentSettings
  changed: (workspaceId: string, componentId: string) => void
}) {
  const target = componentTarget(deps, 'component_settings_invalid')
  const state = (manifest: ComponentManifest, workspaceId: string): ComponentSettingsState =>
    ({ componentId: manifest.id, settings: manifest.settings ?? [], values: deps.settings.values(manifest, workspaceId), missing: deps.settings.missing(manifest, workspaceId) })
  return {
    get: async (input: unknown) => {
      const { workspaceId, manifest } = await target(input)
      return state(manifest, workspaceId)
    },
    set: async (input: unknown) => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('component_settings_invalid')
      const { values, ...rest } = input as Record<string, unknown>
      const { workspaceId, manifest } = await target(rest)
      deps.settings.set(manifest, workspaceId, values)
      deps.changed(workspaceId, manifest.id)
      return state(manifest, workspaceId)
    }
  }
}

// A component's settings (§6.4 §9): what the user fills in the host for one (component, workspace), never written by the
// component. Saved only after validation against the installed manifest; read back filtered by the manifest of whoever
// reads (an older value of a key that changed type or was removed is not exposed and falls back to the default).
export class ComponentSettings {
  constructor(private db: DatabaseSync) {}
  private scope(componentId: string, workspaceId: string) {
    ComponentId.parse(componentId)
    z.string().uuid().parse(workspaceId)
  }
  private saved(componentId: string, workspaceId: string): Record<string, unknown> {
    const row = this.db.prepare('SELECT value FROM component_settings WHERE component_id=? AND workspace_id=?').get(componentId, workspaceId) as { value: string } | undefined
    if (!row) return {}
    try {
      const value = JSON.parse(row.value)
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch { return {} }
  }
  // The saved values still valid for this manifest (filled keys only), for the host's dialog.
  values(manifest: ComponentManifest, workspaceId: string): Values {
    this.scope(manifest.id, workspaceId)
    const saved = this.saved(manifest.id, workspaceId), result: Values = {}
    for (const setting of manifest.settings ?? []) {
      const value = Object.hasOwn(saved, setting.key) ? saved[setting.key] : undefined
      if (value !== undefined && componentSettingValid(setting, value)) result[setting.key] = value
    }
    return result
  }
  // What the component reads: every declared key, saved value or default or null.
  resolved(manifest: ComponentManifest, workspaceId: string) {
    this.scope(manifest.id, workspaceId)
    return componentSettingsResolved(manifest.settings, this.saved(manifest.id, workspaceId))
  }
  // T1: the required keys of this manifest without a value (saved or default).
  missing(manifest: ComponentManifest, workspaceId: string) {
    return componentSettingsMissing(manifest.settings, this.resolved(manifest, workspaceId))
  }
  // Replaces the whole set: a key left out goes back to its default. Every key must be declared and its value valid for
  // its type; the stored JSON is at most 4 KiB. An empty set deletes the row.
  set(manifest: ComponentManifest, workspaceId: string, input: unknown): Values {
    this.scope(manifest.id, workspaceId)
    const parsed = ComponentSettingValues.safeParse(input)
    if (!parsed.success) throw new Error('component_settings_invalid')
    const declared = new Map((manifest.settings ?? []).map(setting => [setting.key, setting]))
    const values: Values = {}
    for (const [key, value] of Object.entries(parsed.data)) {
      const setting = declared.get(key)
      if (!setting || !componentSettingValid(setting, value)) throw new Error('component_settings_invalid')
      values[key] = value
    }
    const text = JSON.stringify(values), bytes = Buffer.byteLength(text)
    if (bytes > COMPONENT_SETTINGS_BYTES) throw new Error('component_settings_quota')
    if (!Object.keys(values).length) this.db.prepare('DELETE FROM component_settings WHERE component_id=? AND workspace_id=?').run(manifest.id, workspaceId)
    else this.db.prepare('INSERT INTO component_settings VALUES(?,?,?,?) ON CONFLICT(component_id,workspace_id) DO UPDATE SET value=excluded.value,bytes=excluded.bytes').run(manifest.id, workspaceId, text, bytes)
    return values
  }
}
