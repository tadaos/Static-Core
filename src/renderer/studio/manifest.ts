import { ComponentManifest } from '../../../packages/protocol/components'

// The manifest's errors while it is edited (plan decision 6): the JSON's own, else the schema's (zod) with their path;
// the line is left out (no jsonc-parser yet). id must be the package's: the host refuses any other.
export type ManifestError = { path: string; message: string }
export function manifestPath(path: readonly PropertyKey[]) {
  if (!path.length) return '(raiz)'
  return path.map((key, at) => typeof key === 'number' ? `[${key}]` : at ? `.${String(key)}` : String(key)).join('')
}
export function manifestErrors(text: string, componentId?: string): ManifestError[] {
  let value: unknown
  try { value = JSON.parse(text) } catch (error) { return [{ path: '(JSON)', message: error instanceof Error ? error.message : String(error) }] }
  const errors: ManifestError[] = []
  const result = ComponentManifest.safeParse(value)
  if (!result.success) for (const issue of result.error.issues) errors.push({ path: manifestPath(issue.path), message: issue.message })
  const id = value && typeof value === 'object' ? (value as { id?: unknown }).id : undefined
  if (componentId && typeof id === 'string' && id !== componentId) errors.push({ path: 'id', message: `deve ser o id do pacote (${componentId})` })
  return errors
}
