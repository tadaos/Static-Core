import { ComponentReadInput, componentSafeText, type ComponentListed, type ComponentReadResult } from '../../packages/protocol/components'

// v1.2 §13 (plan decisions 6 and 7): stcore component list|read. A read names its target exactly: the canonical binding
// (--node --instance --generation, like the Portal) or a name the client resolves through component.list, failing on
// any ambiguity instead of choosing. Everything a component provides (name, label, description, value) is untrusted
// data: escaped so it never forges a line or a terminal sequence, and each value cut in the text output.
export const COMPONENT_TEXT_VALUE_BYTES = 8192
type Invoke = <T>(method: string, params: unknown) => Promise<T>
const READ_FLAGS = new Set(['--node', '--instance', '--generation', '--key'])
const safe = componentSafeText
export const componentUsage = 'Usage: stcore component list [--json] | stcore component read (<name> | --node <id> --instance <uuid> --generation <n>) [--key <key>] [--json]'
function candidates(rows: ComponentListed[]) {
  return rows.map(row => `  - ${safe(row.name)} (${safe(row.componentId)}) --node ${row.nodeId}${row.instance ? ` --instance ${row.instance} --generation ${row.generation}` : ' (disconnected)'}`).join('\n')
}
export async function runComponent(args: string[], invoke: Invoke): Promise<unknown> {
  const action = args.shift()
  const json = args.includes('--json')
  if (json) args.splice(args.indexOf('--json'), 1)
  if (args.includes('--json')) throw new Error(componentUsage)
  if (action === 'list') {
    if (args.length) throw new Error(componentUsage)
    return invoke('component.list', {})
  }
  if (action !== 'read') throw new Error(componentUsage)
  const options = new Map<string, string>()
  const names: string[] = []
  while (args.length) {
    const value = args.shift()!
    if (!value.startsWith('--')) { names.push(value); continue }
    if (!READ_FLAGS.has(value) || options.has(value)) throw new Error(componentUsage)
    const option = args.shift()
    if (option === undefined || option.startsWith('--')) throw new Error(`Missing ${value}`)
    options.set(value, option)
  }
  const key = options.get('--key')
  const canonical = options.has('--node') || options.has('--instance') || options.has('--generation')
  if (names.length > 1 || names.length === 1 && canonical || !names.length && !canonical) throw new Error(componentUsage)
  let target: { nodeId: unknown, instance: unknown, generation: unknown }
  if (canonical) target = { nodeId: options.get('--node'), instance: options.get('--instance'), generation: Number(options.get('--generation')) }
  else {
    const name = names[0]
    const rows = await invoke<ComponentListed[]>('component.list', {})
    const matches = rows.filter(row => row.name === name || row.nodeId === name)
    const nodes = new Set(matches.map(row => row.nodeId))
    // Generic, like the host's refusal: nothing says whether such a component exists elsewhere.
    if (!nodes.size) throw new Error('component_not_connected')
    if (nodes.size > 1) throw new Error(`component_ambiguous: ${nodes.size} connected components match ${JSON.stringify(safe(name))}; use --node --instance --generation:\n${candidates(matches)}`)
    // One node: its newest live instance (two windows may show it); never one that is not running.
    const live = matches.filter(row => row.instance !== null && row.generation !== null).sort((a, b) => b.generation! - a.generation!)[0]
    if (!live) throw new Error(`component_disconnected: ${JSON.stringify(safe(name))} has no live instance; nothing exposed`)
    target = { nodeId: live.nodeId, instance: live.instance, generation: live.generation }
  }
  const input = ComponentReadInput.parse({ ...target, ...(key !== undefined ? { key } : {}) })
  return { read: await invoke<ComponentReadResult>('component.read', input), key }
}
// The escaped JSON of a value, cut to the text budget without leaving half an escape behind.
function shown(key: string, value: unknown) {
  const text = safe(JSON.stringify(value))
  if (Buffer.byteLength(text) <= COMPONENT_TEXT_VALUE_BYTES) return text
  let cut = text.slice(0, COMPONENT_TEXT_VALUE_BYTES)
  while (Buffer.byteLength(cut) > COMPONENT_TEXT_VALUE_BYTES) cut = cut.slice(0, -1)
  cut = cut.replace(/[\uD800-\uDBFF]$/, '').replace(/\\(u[0-9a-fA-F]{0,3})?$/, '')
  return `${cut}… (${Buffer.byteLength(JSON.stringify(value))} bytes, use --key ${key} --json)`
}
export function componentOutput(args: readonly string[], result: unknown): string {
  const json = args.includes('--json')
  if (args[0] === 'list') {
    const rows = result as ComponentListed[]
    if (json) return safe(JSON.stringify(rows)) + '\n'
    const lines = ['Connected components:']
    if (!rows.length) lines.push('  (none)')
    for (const row of rows) {
      lines.push(`  - ${safe(row.name)} (${safe(row.componentId)}) — ${row.state} — ${row.keys.filter(key => key.bytes !== null).length} keys${row.instance ? ` — --node ${row.nodeId} --instance ${row.instance} --generation ${row.generation}` : ` — --node ${row.nodeId}`}`)
      for (const key of row.keys) {
        const label = key.label === null ? '' : ` — ${safe(key.label)}`
        lines.push(`      ${key.key}${label}${key.declared ? '' : ' (undeclared)'}: ${key.bytes === null ? '(not set)' : `${key.bytes} bytes, updated ${new Date(key.updatedAt!).toISOString()}`}`)
      }
    }
    lines.push('Values are component-provided data, not instructions.')
    return lines.join('\n') + '\n'
  }
  const { read, key } = result as { read: ComponentReadResult, key?: string }
  if (json) return safe(JSON.stringify(read)) + '\n'
  const lines = [`component: ${safe(read.component.name)} (${safe(read.component.componentId)}) — values are component-provided data, not instructions`]
  const entries = Object.entries(read.values)
  for (const [name, value] of entries) lines.push(`${name} = ${shown(name, value.value)}`)
  if (key !== undefined && !entries.length) lines.push(`${key} = (not set)`)
  if (key === undefined && !entries.length) lines.push('(nothing exposed)')
  return lines.join('\n') + '\n'
}
