// Card names (plano-nomes-unicos): a name is unique among ALL the cards of a workspace, compared by nameKey (NFC,
// spaces collapsed, trimmed, case-insensitive). Automatic names are numbered " #N" (N >= 2, the smallest free);
// a name the user typed that collides is refused. Shared by main (the authority) and the renderer.
export const MAX_NAME = 80
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SUFFIX = / #([2-9]|[1-9]\d+)$/
export const DEFAULT_NAMES: Record<string, string> = { terminal: 'Terminal', note: 'Nota', portal: 'Portal', component: 'Componente', agent: 'Agente', showcase: 'Vitrine' }

// One line, spaces collapsed, trimmed (no length check).
export function cleanName(input: string): string {
  return input.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}
export function nameKey(name: string): string {
  return cleanName(name.normalize('NFC')).toLowerCase()
}
// The error of a cleaned name, if any.
export function nameError(name: string): string | undefined {
  if (!name) return 'O nome não pode ficar vazio.'
  if ([...name].length > MAX_NAME) return `Use até ${MAX_NAME} caracteres no nome.`
  if (UUID.test(name)) return 'O nome não pode ter o formato de um id.'
  return undefined
}
export const duplicateNameError = (name: string) => `Já existe outro card chamado "${name}" neste projeto.`

// Cut to fit `max` code points, without splitting a surrogate pair; trailing spaces removed.
function fit(text: string, max: number): string {
  const points = [...text]
  return points.length <= max ? text : points.slice(0, max).join('').trimEnd()
}

// base itself when free; else base (without a final " #N") + " #N", the smallest free N >= 2, cut to fit 80.
export function uniqueName(base: string, taken: Iterable<string>): string {
  const keys = new Set<string>()
  for (const name of taken) keys.add(nameKey(name))
  const whole = fit(cleanName(base), MAX_NAME)
  if (!keys.has(nameKey(whole))) return whole
  const stripped = whole.replace(SUFFIX, '').trimEnd() || whole
  for (let n = 2; ; n++) {
    const suffix = ` #${n}`, name = `${fit(stripped, MAX_NAME - suffix.length)}${suffix}`
    if (!keys.has(nameKey(name))) return name
  }
}

// The boot migration: empty names get the type's default; for each repeated key, the first in order keeps its name
// and the others get a free " #N", every existing name reserved first ("A, A, A #2" → "A, A #3, A #2").
export function dedupeTitles(nodes: { type: string; title: unknown }[]): string[] {
  const titles = nodes.map(node => { const name = typeof node.title === 'string' ? fit(cleanName(node.title), MAX_NAME) : ''; return name && !UUID.test(name) ? name : DEFAULT_NAMES[node.type] ?? 'Card' })
  const taken = new Set(titles), seen = new Set<string>()
  return titles.map(title => {
    const key = nameKey(title)
    if (!seen.has(key)) { seen.add(key); return title }
    const name = uniqueName(title, taken)
    taken.add(name); seen.add(nameKey(name))
    return name
  })
}
