import { beforeAll, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COMPONENT_DISPATCH_BYTES, ComponentManifest } from '../../../packages/protocol/components'

// The Receitas factory component: its built-in recipes and pure rules (components/prompts/recipes.js and model.js,
// classic scripts setting globalThis.PromptRecipes and globalThis.PromptsModel).
type Field = { key: string, label: string, hint: string, multiline: boolean, optional: boolean }
type Recipe = { id: string, title: string, when: string, body: string, category: string, tip?: string, fields: Field[], by?: string, mine?: boolean }
type Mine = Omit<Recipe, 'category'>
type Library = { v: 1, recipes: Mine[], favorites: string[] }
type Change = { library: Library, code?: undefined, id?: string, unchanged?: boolean } | { library?: undefined, code: string }
type Model = {
  TITLE: number, BODY: number, FIELDS: number, MAX_MINE: number, MAX_SUGGESTED: number, LIBRARY_BYTES: number, BUDGET: Record<string, number>
  bytes(value: unknown): number
  placeholders(body: string): string[]
  fieldsOf(recipe: { body: string, fields?: Field[] }): Field[]
  fill(recipe: { body: string, fields?: Field[] }, values: Map<string, string>): string
  missing(recipe: { body: string, fields?: Field[] }, values: Map<string, string>): Field[]
  search(recipes: Recipe[], query: string): Recipe[]
  groups(recipes: Recipe[], favorites: string[]): { name: string, items: Recipe[] }[]
  draftRecipe(raw: object): { recipe?: Mine, error?: string }
  emptyLibrary(): Library
  parseLibrary(raw: unknown): Library | null
  shown(recipe: Mine): Recipe
  put(library: Library, recipe: Mine): Change
  drop(library: Library, id: string): Change
  favorite(library: Library, id: string, on: boolean): Change
  suggest(library: Library, request: object, by: string, id: string): Change
  parseMessage(payload: unknown): { request?: { title: string, when: string, body: string }, code?: string }
  indexValue(recipes: Recipe[]): { total: number, truncated: boolean, recipes: Record<string, unknown>[] }
  requestsValue(items: object[]): { requests: object[] }
  deliveryValue(recipe: Recipe, text: string, at: string): { text: string } | null
  deliveryText(recipe: { title: string }, key: string): string
  outcome(receipt: object, label: string): { waiting: boolean, delivered?: boolean, text: string }
}
let M: Model, recipes: Recipe[]
const root = join(process.cwd(), 'components', 'prompts')
const file = (name: string) => readFileSync(join(root, name), 'utf8')
beforeAll(() => {
  for (const name of ['recipes.js', 'model.js']) new Function(file(name))()
  const scope = globalThis as unknown as { PromptsModel: Model, PromptRecipes: Recipe[] }
  M = scope.PromptsModel; recipes = scope.PromptRecipes
})
const id = (n: number) => 'mine-' + n.toString(16).padStart(12, '0')
const field = (key: string, extra: Partial<Field> = {}): Field => ({ key, label: key, hint: '', multiline: false, optional: false, ...extra })
const mine = (n: number, extra: Partial<Mine> = {}): Mine => ({ id: id(n), title: 'Receita ' + n, when: '', body: 'Faça {{isto}}', fields: [field('isto')], ...extra })
const values = (entries: Record<string, string>) => new Map(Object.entries(entries))

describe('Receitas: package', () => {
  it('has a valid manifest and uses only theme tokens', () => {
    const manifest = ComponentManifest.parse(JSON.parse(file('component.json')))
    expect(manifest).toMatchObject({ id: 'prompts', name: 'Receitas', requests: { dispatch: true, storage: true } })
    expect(file('style.css')).not.toMatch(/#[0-9a-f]{3,8}\b(?=[^{]*[;}])|var\([^)]*,/i)
    expect(file('prompts.js')).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
  })
})

describe('Receitas: built-in recipes', () => {
  it('are complete, unique and describe exactly the fields their bodies use', () => {
    expect(recipes).toHaveLength(22) // README.md and contract 6.4 state this count
    expect(new Set(recipes.map(each => each.id)).size).toBe(recipes.length)
    for (const each of recipes) {
      expect(each.id).toMatch(/^[a-z-]+$/)
      for (const text of [each.title, each.when, each.category]) expect(text, each.id).toBeTruthy()
      expect(M.placeholders(each.body).sort(), each.id).toEqual(each.fields.map(one => one.key).sort())
      for (const one of each.fields) expect(one.label && one.hint, each.id + ' ' + one.key).toBeTruthy()
      // Fits the person's own limits, so that duplicating one always works.
      expect(M.draftRecipe(each).recipe, each.id).toMatchObject({ title: each.title, when: each.when, body: each.body })
    }
  })
  it('read well with only the required fields: no brackets, braces, dangling labels or double blank lines', () => {
    for (const each of recipes) {
      const filled = M.fill(each, new Map(each.fields.filter(one => !one.optional).map(one => [one.key, 'VALOR'])))
      const known = each.id === 'write-email' ? filled.replace('[entre colchetes]', '') : filled
      expect(known, each.id).not.toMatch(/\{\{|\}\}|\[(?! \])|\n\n\n|:[ \t]*\n\n|: *$/)
    }
  })
  it('for learning leave the files alone, and none speaks of the machinery', () => {
    for (const name of ['bug-hints', 'explain-changes', 'learn-concept', 'guide-me', 'learning-log']) {
      const found = recipes.find(each => each.id === name)
      expect(found?.category, name).toBe('Código')
      expect(found?.body, name).toMatch(/não altere arquivos/i)
    }
    for (const each of recipes) expect([each.title, each.when, each.tip, each.body].join('\n'), each.id).not.toMatch(/\bMCP\b|\btokens?\b|\bferramentas? (?:note|file|show|component)_/i)
  })
  it('fix-error fixes by default and passes on how the person wants the help', () => {
    const recipe = recipes.find(each => each.id === 'fix-error')!
    const required = { erro: 'E', passos: 'P' }
    expect(M.missing(recipe, values(required))).toEqual([])
    expect(M.fill(recipe, values(required))).not.toContain('Como quero a ajuda')
    expect(M.fill(recipe, values({ ...required, ajuda: 'explicar a causa e me deixar corrigir' }))).toContain('Como quero a ajuda: explicar a causa e me deixar corrigir\n')
  })
})

describe('Receitas: placeholders', () => {
  it('finds each field once, with spaces and accents, and ignores empty or broken ones', () => {
    expect(M.placeholders('{{a}} {{ nome do cliente }} {{a}} {{ }} {{}} {{x\ny}} {{ação}} {b}')).toEqual(['a', 'nome do cliente', 'ação'])
    expect(M.fieldsOf({ body: '{{__proto__}} {{b}}', fields: [field('b', { label: 'B' }), field('sobra')] })).toEqual([field('__proto__'), field('b', { label: 'B' })])
  })
  it('fills in one pass: braces and $ typed in a value stay as typed', () => {
    expect(M.fill({ body: '{{a}} e {{ b }}' }, values({ a: '{{b}} $& $1', b: 'x\r\ny\n' }))).toBe('{{b}} $& $1 e x\ny')
  })
  it('shows what is missing by its label and lists it', () => {
    const recipe = { body: 'Leia {{arquivo}}{{extra}}', fields: [field('arquivo', { label: 'Arquivo' }), field('extra', { optional: true })] }
    expect(M.fill(recipe, values({ arquivo: '  ' }))).toBe('Leia [Arquivo]')
    expect(M.missing(recipe, new Map()).map(each => each.key)).toEqual(['arquivo'])
    expect(M.missing(recipe, values({ arquivo: 'a.ts' }))).toEqual([])
  })
  it('drops a line whose fields are all optional and blank, with its label and the spare empty line', () => {
    const recipe = { body: 'Faça.\n\nTom: {{tom}}\n\nCasos:\n{{casos}}\n\nFim.', fields: [field('tom', { optional: true }), field('casos', { optional: true })] }
    expect(M.fill(recipe, new Map())).toBe('Faça.\n\nFim.')
    expect(M.fill(recipe, values({ casos: 'um\n\n\ndois' }))).toBe('Faça.\n\nCasos:\num\n\n\ndois\n\nFim.')
  })
})

describe('Receitas: search and groups', () => {
  it('matches every word without accents or case', () => {
    expect(M.search(recipes, 'REUNIAO tarefas').map(each => each.id)).toContain('meeting-actions')
    expect(M.search(recipes, 'reuniao xyzzy')).toEqual([])
    expect(M.search(recipes, '  ')).toHaveLength(recipes.length)
  })
  it('puts favorites first, then Minhas, then the categories, each recipe once', () => {
    const all = [M.shown(mine(1)), ...recipes]
    const found = M.groups(all, ['learn-topic', 'gone'])
    expect(found.map(each => each.name)).toEqual(['Favoritas', 'Minhas', 'Código', 'Textos e reuniões', 'Decidir, pesquisar e aprender'])
    expect(found[0].items.map(each => each.id)).toEqual(['learn-topic'])
    expect(found.flatMap(each => each.items)).toHaveLength(all.length)
  })
})

describe('Receitas: the library', () => {
  it('starts empty, leaves an unknown format alone and drops what is not a recipe', () => {
    expect(M.parseLibrary(null)).toEqual(M.emptyLibrary())
    for (const raw of ['x', [], { v: 2, recipes: [], favorites: [] }, { v: 1, recipes: {}, favorites: [] }]) expect(M.parseLibrary(raw)).toBeNull()
    const parsed = M.parseLibrary({ v: 1, favorites: ['a', 'a', 3], recipes: [mine(1, { by: 'Ana\n' }), mine(1), null, { ...mine(2), id: 'fix-error' }, { ...mine(3), title: '' }] })
    expect(parsed).toEqual({ v: 1, favorites: ['a'], recipes: [mine(1, { by: 'Ana' })] })
  })
  it('cleans what the person wrote and says which part to fix', () => {
    expect(M.draftRecipe({ title: ' A\n\u202eB ', when: '', body: 'Oi\r\n{{x}}\u200b', fields: [{ key: 'x', label: ' X ', multiline: 1, optional: true }, { key: 'y' }] }).recipe)
      .toEqual({ title: 'A B', when: '', body: 'Oi\n{{x}}', fields: [field('x', { label: 'X', optional: true })] })
    expect(M.draftRecipe({ title: ' ', body: 'x' })).toEqual({ error: 'title' })
    expect(M.draftRecipe({ title: 'x', body: 'a'.repeat(M.BODY + 1) })).toEqual({ error: 'body' })
    expect(M.draftRecipe({ title: 'x', body: Array.from({ length: M.FIELDS + 1 }, (_, n) => `{{f${n}}}`).join('') })).toEqual({ error: 'fields' })
  })
  it('adds, replaces, removes and pins without touching the library it was given', () => {
    const empty = M.emptyLibrary()
    const one = M.put(empty, mine(1)).library!
    expect(empty.recipes).toEqual([])
    expect(M.put(one, mine(1, { title: 'Outra' })).library!.recipes).toEqual([mine(1, { title: 'Outra' })])
    const pinned = M.favorite(M.favorite(one, id(1), true).library!, id(1), true).library!
    expect(pinned.favorites).toEqual([id(1)])
    expect(M.favorite(pinned, id(1), false).library!.favorites).toEqual([])
    expect(M.drop(pinned, id(1)).library).toEqual(M.emptyLibrary())
  })
  it('caps the count and the size, and still lets a full library be edited', () => {
    let library = M.emptyLibrary()
    for (let n = 0; n < M.MAX_MINE; n++) library = M.put(library, mine(n)).library!
    expect(M.put(library, mine(99)).code).toBe('recipes_full')
    expect(M.put(library, mine(0, { title: 'Nova' })).code).toBeUndefined()
    let big = M.emptyLibrary(), last: Change = { library: big }
    for (let n = 0; n < M.MAX_MINE && !last.code; n++) { last = M.put(big, mine(n, { body: 'é'.repeat(M.BODY), fields: [] })); big = last.library ?? big }
    expect(last.code).toBe('recipes_full')
    expect(M.bytes(big)).toBeLessThanOrEqual(M.LIBRARY_BYTES)
  })
})

describe('Receitas: messages from agents', () => {
  const save = { op: 'save', title: 'Changelog', body: 'Escreva o changelog de {{versao}}' }
  it('accepts exactly the save shape', () => {
    expect(M.parseMessage({ ...save, when: 'Antes de publicar' })).toEqual({ request: { title: save.title, body: save.body, when: 'Antes de publicar' } })
    expect(M.parseMessage({ ...save, body: 'a\r\n\tb' }).request!.body).toBe('a\n\tb')
    for (const bad of [null, 'texto', [], {}, { ...save, op: 'delete' }, { ...save, id: 'x' }, { ...save, title: 3 }, { ...save, body: ' ' }, { ...save, when: null }]) expect(M.parseMessage(bad)).toEqual({ code: 'recipes_invalid_request' })
  })
  it('refuses hidden characters and what is over the limits', () => {
    for (const bad of [{ title: 'a\u202eb' }, { title: 'a\nb' }, { body: 'a\u200bb' }, { body: 'a\u{e0041}b' }, { when: 'a\u001bb' }]) expect(M.parseMessage({ ...save, ...bad })).toEqual({ code: 'recipes_invalid_text' })
    for (const bad of [{ title: 'a'.repeat(81) }, { body: 'a'.repeat(4001) }, { when: 'a'.repeat(201) }, { body: Array.from({ length: 13 }, (_, n) => `{{f${n}}}`).join('') }]) expect(M.parseMessage({ ...save, ...bad })).toEqual({ code: 'recipes_too_large' })
  })
  it('marks who suggested it, answers a repeat with the same recipe and leaves room for the person', () => {
    const first = M.suggest(M.emptyLibrary(), save, 'Claude\n', id(1))
    expect(first.library!.recipes).toEqual([{ id: id(1), title: 'Changelog', when: '', body: save.body, fields: [field('versao')], by: 'Claude' }])
    expect(M.suggest(first.library!, save, 'Codex', id(2))).toMatchObject({ id: id(1), unchanged: true })
    let library = M.emptyLibrary()
    for (let n = 0; n < M.MAX_SUGGESTED; n++) library = M.suggest(library, { ...save, title: 'T' + n }, 'Claude', id(n)).library!
    expect(M.suggest(library, { ...save, title: 'mais uma' }, 'Claude', id(99)).code).toBe('recipes_full')
    expect(M.put(library, mine(100)).code).toBeUndefined()
  })
  it('publishes the index without bodies and within the budget', () => {
    const value = M.indexValue([M.shown(mine(1, { by: 'Claude' })), ...recipes])
    expect(value).toMatchObject({ total: recipes.length + 1, truncated: false })
    expect(value.recipes[0]).toEqual({ id: id(1), title: 'Receita 1', when: '', category: 'Minhas', mine: true, suggestedBy: 'Claude' })
    const full = Array.from({ length: 60 }, (_, n) => M.shown(mine(n, { title: '漢'.repeat(80), when: '漢'.repeat(200) })))
    expect(M.indexValue(full).truncated).toBe(true)
    expect(M.bytes(M.indexValue(full))).toBeLessThanOrEqual(M.BUDGET.recipes)
    expect(M.bytes(M.requestsValue(Array.from({ length: 24 }, () => ({ agent: '漢'.repeat(300) }))))).toBeLessThanOrEqual(M.BUDGET.requests)
  })
})

describe('Receitas: delivery', () => {
  it('points at the exposed text in one line the host accepts', () => {
    for (const title of [...recipes.map(each => each.title), '漢'.repeat(80), 'a\nb\u202e']) {
      const text = M.deliveryText({ title }, 'delivery.0123456789ab')
      expect(text).toContain('delivery.0123456789ab')
      expect(text).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(COMPONENT_DISPATCH_BYTES)
    }
  })
  it('refuses a text that does not fit instead of cutting it', () => {
    expect(M.deliveryValue(recipes[0], 'linha 1\nlinha 2', 'agora')).toMatchObject({ text: 'linha 1\nlinha 2' })
    expect(M.deliveryValue(recipes[0], 'é'.repeat(30000), 'agora')).toBeNull()
  })
  it('says what each receipt means', () => {
    expect(M.outcome({ state: 'pending' }, 'Claude')).toMatchObject({ waiting: true })
    expect(M.outcome({ state: 'sending' }, 'Claude')).toMatchObject({ waiting: true })
    expect(M.outcome({ state: 'confirmed' }, 'Claude')).toMatchObject({ waiting: false, delivered: true })
    expect(M.outcome({ state: 'uncertain' }, 'Claude')).toMatchObject({ waiting: false, delivered: true })
    expect(M.outcome({ state: 'denied', code: 'component_action_denied' }, 'Claude')).toEqual({ waiting: false, text: 'Não entregue a Claude: você negou o envio.' })
    expect(M.outcome({ state: 'denied', code: 'component_action_stale' }, 'Claude').text).toContain('mudaram')
    expect(M.outcome({ state: 'expired' }, 'Claude').text).toContain('expirou')
  })
})
