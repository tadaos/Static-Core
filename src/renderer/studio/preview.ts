import { ComponentEventName, type ComponentLogLevel, type ComponentManifest, type StudioPreviewLogEvent } from '../../../packages/protocol/components'
import type { ComponentGrant } from '../../../packages/protocol'

// The studio's preview, part (b) (plan T6): what it shows that needs no DOM, kept here to be tested.

// Size presets: the manifest's defaultSize, two fixed ones and Livre (the handle's size, kept between switches).
export type SizePreset = 'default' | 'small' | 'large' | 'free'
export type Size = { width: number; height: number }
export const SIZE_PRESETS: { id: SizePreset; label: string }[] = [
  { id: 'default', label: 'Padrão' }, { id: 'small', label: 'Pequeno' }, { id: 'large', label: 'Grande' }, { id: 'free', label: 'Livre' }
]
// The manifest's bounds (defaultSize: 160..2048), also the handle's.
export const SIZE_MIN = 160, SIZE_MAX = 2048
// Before the manifest is read (or when it is invalid).
export const FALLBACK_SIZE: Size = { width: 320, height: 240 }
const SMALL: Size = { width: 240, height: 180 }, LARGE: Size = { width: 640, height: 480 }
const bound = (value: number) => Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number.isFinite(value) ? value : SIZE_MIN)))
export const clampSize = (size: Size): Size => ({ width: bound(size.width), height: bound(size.height) })
export function presetSize(preset: SizePreset, defaultSize: Size | undefined, free: Size): Size {
  if (preset === 'small') return SMALL
  if (preset === 'large') return LARGE
  if (preset === 'free') return clampSize(free)
  return defaultSize ? clampSize(defaultSize) : FALLBACK_SIZE
}
export const sizeLabel = (size: Size) => `${size.width} × ${size.height}`

// The console: the newest CONSOLE_LIMIT lines in memory, Limpar, a filter by level.
export const CONSOLE_LIMIT = 500
export const LEVELS: readonly ComponentLogLevel[] = ['log', 'info', 'warn', 'error']
export type ConsoleLine = { id: number; level: ComponentLogLevel; text: string; at: number }
export type ConsoleState = { lines: ConsoleLine[]; next: number }
export type ConsoleAction = { type: 'add'; line: Pick<StudioPreviewLogEvent, 'level' | 'text' | 'at'> } | { type: 'clear' }
export const NO_CONSOLE: ConsoleState = { lines: [], next: 1 }
export function consoleReducer(state: ConsoleState, action: ConsoleAction): ConsoleState {
  if (action.type === 'clear') return { lines: [], next: state.next }
  const line: ConsoleLine = { id: state.next, level: action.line.level, text: action.line.text, at: action.line.at }
  const lines = state.lines.length >= CONSOLE_LIMIT ? [...state.lines.slice(state.lines.length - CONSOLE_LIMIT + 1), line] : [...state.lines, line]
  return { lines, next: state.next + 1 }
}
export const filterLines = (lines: ConsoleLine[], shown: ReadonlySet<ComponentLogLevel>) => lines.filter(line => shown.has(line.level))
export const lineTime = (at: number) => { const d = new Date(at); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':') }

// The bar of the session's requests: "A prévia pede: agents, http: <origem>, secret:<chave>". Secrets are a checkbox,
// unchecked until the user checks it (undecided and denied both read as unchecked).
export type RequestItem = { capability: string; label: string; secret: boolean; decision: ComponentGrant['decision'] }
export function requestLabel(capability: string) {
  if (capability.startsWith('http:')) return `http: ${capability.slice(5)}`
  if (capability.startsWith('open:')) return `open: ${capability.slice(5)}`
  if (capability.startsWith('action:')) return `action: ${capability.slice(7)}`
  return capability
}
export function requestItems(grants: readonly ComponentGrant[]): RequestItem[] {
  return grants.map(grant => ({ capability: grant.capability, label: requestLabel(grant.capability), secret: grant.capability.startsWith('secret:'), decision: grant.decision }))
}
export const requestSummary = (items: readonly RequestItem[]) => items.length ? `A prévia pede: ${items.map(item => item.label).join(', ')}` : ''

// The Referência tab: the SDK v1 (window.staticcore), its events, and the manifest's settings and secrets (keys and types
// only: the panel never has a value).
export const SDK_METHODS: readonly [string, string][] = [
  ['workspace.info()', 'O projeto: id, nome e pasta (a pasta só com a concessão git).'],
  ['agents.list()', 'Os terminais do projeto: nome, preset e estado (concessão agents).'],
  ['agents.status(id)', 'O estado de um terminal (concessão agents).'],
  ['agents.context(id)', 'O estado de contexto de um agente (concessão context).'],
  ['git.log(opts)', 'Os commits recentes do projeto: {commits, next, head: {ref, detached, oid}} (concessão git).'],
  ['git.targets()', 'Os terminais ligados ao card por aresta ({id, label, bound}) e o vínculo atual (concessão git).'],
  ['git.bind(target)', 'Faz o card seguir um terminal ligado (id de git.targets) ou volta à raiz do projeto (null); ids, cursores e consultas antigas deixam de valer (concessão git).'],
  ['git.status()', 'Estado do repositório: branch, upstream, operação em andamento e arquivos por grupo, cada um com id opaco (concessão git).'],
  ['git.diff(opts)', 'Diff de um arquivo por id: {id, side: "worktree" | "index"} ou {commit, id}; {commit} sozinho lista os arquivos do commit (concessão git).'],
  ['storage.get(key)', 'Lê um valor guardado por este componente neste projeto (concessão storage).'],
  ['storage.set(key, value)', 'Guarda um valor (até 64 KiB; 1 MiB e 256 chaves no total).'],
  ['storage.remove(key)', 'Apaga um valor guardado.'],
  ['http.request(options)', 'Requisição a uma origem de requests.http concedida, sem cookies; injeta a chave só com secret:<chave>.'],
  ['jira.search(options)', 'Receita Jira com o perfil de credencial escolhido (na prévia: indisponível).'],
  ['settings.get()', 'Os valores das configurações do manifesto neste projeto.'],
  ['settings.status()', 'Cada configuração: se é obrigatória (required) e se tem valor; obrigatória sem valor é o que falta.'],
  ['theme.get()', 'Os tokens --stcore-* atuais.'],
  ['secrets.status()', 'Cada chave do manifesto: se está preenchida, se pode ser usada e se é obrigatória. Uma chave em partes (fields + format com {campo}) é montada pelo app; nenhuma parte chega ao componente.'],
  ['usage.get()', 'Plano e uso das CLIs de IA detectadas: janelas, percentual e reset (concessão usage).'],
  ['usage.refresh()', 'Pede uma leitura nova (mínimo de 60 s entre leituras); devolve o estado atual e o resultado chega pelo evento usage.'],
  ['agents.targets() / agents.dispatch(id, texto)', 'Os agentes ligados ao card ({id opaco, rótulo, estado}) e um texto curto (até 1 KiB) para um deles; a faixa do app aprova cada envio (concessão dispatch). Na prévia é recusado.'],
  ['notes.targets() / notes.append(id, texto)', 'As notas ligadas ao card ({id opaco, rótulo}) e um texto (até 8 KiB) anexado ao fim de uma; a faixa do app mostra a prévia e aprova cada anexo (concessão notes). Na prévia é recusado.'],
  ['actions.propose(key, params, requestId?)', 'Propõe uma ação declarada em actions a partir do card (o SDK pede um clique ou tecla, mas o app não tem como provar: a faixa diz que é o componente pedindo; concessão action:<key>). O app mostra a faixa sobre o card e só envia se você aprovar. Na prévia é recusado.'],
  ['actions.receipts()', 'Os recibos deste card: estado, status e código (sem parâmetros).'],
  ['readers.get()', 'Quantos terminais estão ligados ao card por aresta ({count}), sem concessão; nunca quem. Na prévia é 0.'],
  ['expose(key, value)', 'Publica um valor JSON (até 64 KiB) para os agentes ligados ao card; o último vence. Nada é persistido.'],
  ['unexpose(key)', 'Retira um valor exposto.'],
  ['expose.list()', 'As chaves expostas por esta instância: bytes, atualização e revisão (sem os valores).'],
  ['open(url)', 'Abre uma URL https de uma origem de requests.open no navegador, só num clique ou tecla do usuário (concessão open:<origem>; uma por segundo).'],
  ['escape()','Devolve o foco ao app (o mesmo que host.escape).'],
  ['on(event, listener)', 'Assina um evento; devolve a função que cancela.']
]
export const SDK_EVENTS: Record<(typeof ComponentEventName.options)[number], string> = {
  theme: 'O tema mudou (tokens novos).',
  agents: 'A lista ou o estado dos terminais mudou.',
  workspace: 'O projeto mudou (nome, pasta).',
  settings: 'Os valores das configurações mudaram.',
  usage: 'O plano ou o uso de alguma CLI de IA mudou (concessão usage).',
  readers: 'O número de terminais ligados ao card mudou ({count}; nunca quem).',
  actions: 'Um recibo de ação deste card mudou (estado, status http e código; nunca os parâmetros).',
  git: 'O repositório mudou ou o vínculo do card mudou ({revision, watching, target}); chame git.status. watching false: sem vigia, use o Atualizar manual (concessão git; na prévia nunca vigia).'
}
// v1.3: on('message') is only a subscription (no snapshot); it needs messages in the manifest.
export const SDK_MESSAGE_EVENT = 'Uma mensagem de um agente ligado ao card ({id, from, at, payload}); payload é dado não confiável. Exige messages no manifesto.'
export type ManifestReference = {
  // T1: required only when the manifest says so; fields (a secret in parts) are the part keys the host asks for.
  settings: { key: string; label: string; type: string; required?: true }[]
  secrets: { key: string; label: string; header: string; origins: string[]; required?: true; fields?: string[] }[]
  exposes: { key: string; label: string; description?: string }[]
  messages: { description: string } | null
}
// Lint (plan decision 7): the code listens with on('message') but the manifest does not declare messages, so no agent
// can ever deliver one. sources: the package's script and page texts (the editor's, unsaved edits included). Only for a
// valid manifest (an invalid one has its own errors).
export const MESSAGE_LINT = "O código usa staticcore.on('message'), mas o manifesto não declara messages: nenhuma mensagem chega. Declare \"messages\": { \"description\": \"…\" } no component.json."
const LISTENS_MESSAGE = /\bon\s*\(\s*(['"`])message\1/
export function messageLint(manifest: ComponentManifest | null, sources: readonly string[]) {
  return manifest && !manifest.messages && sources.some(source => LISTENS_MESSAGE.test(source)) ? MESSAGE_LINT : null
}
// The package files the lint reads: scripts and pages.
export const lintedFile = (name: string) => /\.(m?js|html?)$/i.test(name)
// Enviar mensagem de teste: what a refusal means in the studio.
const MESSAGE_ERRORS: Record<string, string> = {
  component_not_accepting: 'O manifesto salvo não declara messages; a prévia não aceita mensagens.',
  component_not_listening: "A prévia não está recebendo: o código ainda não chamou staticcore.on('message') (pode estar carregando).",
  component_limit_exceeded: 'Passou do limite: até 16 KiB de JSON por mensagem e 10 por segundo.',
  component_invalid_value: 'JSON inválido (no modo JSON o conteúdo precisa ser JSON; profundidade até 32).',
  component_document_changed: 'A prévia mudou (recarregou); envie de novo.',
  component_protocol_invalid: 'A prévia não está conectada.'
}
export const previewMessageError = (error: unknown) =>
  MESSAGE_ERRORS[String(error instanceof Error ? error.message : error).match(/\bcomponent_[a-z_]+/)?.[0] ?? ''] ?? 'A mensagem não pôde ser enviada.'
export function manifestReference(manifest: ComponentManifest | null): ManifestReference {
  return {
    messages: manifest?.messages ? { description: manifest.messages.description } : null,
    exposes: (manifest?.exposes ?? []).map(expose => ({ key: expose.key, label: expose.label, ...(expose.description ? { description: expose.description } : {}) })),
    settings: (manifest?.settings ?? []).map(setting => ({ key: setting.key, label: setting.label, type: setting.type === 'select' ? `select (${setting.options.join(', ')})` : setting.type, ...(setting.required ? { required: true } : {}) })),
    secrets: (manifest?.secrets ?? []).map(secret => ({
      key: secret.key, label: secret.label, header: secret.inject.header, origins: [...secret.origins], ...(secret.required ? { required: true } : {}),
      ...(secret.fields ? { fields: secret.fields.map(field => `${field.key}${field.required === false ? ' (opcional)' : ''}`) } : {})
    }))
  }
}
// What a token's sample is: a color swatch, a corner, a font, or only its value.
export function tokenSample(name: string, value: string): 'color' | 'radius' | 'font' | 'value' {
  if (/^#[0-9a-f]{6}$/i.test(value)) return 'color'
  if (name === '--stcore-radius') return 'radius'
  if (name === '--stcore-font' || name === '--stcore-mono') return 'font'
  return 'value'
}
