import { STUDIO_FILES } from '../../../packages/protocol/components'

// The studio's file rules on the renderer side (plan decision 7), checked before the IPC so the user sees why at once;
// the main checks every name and quota again (studio.ts studioFileName). The extensions are exactly the ones the host
// serves (main/components/packages.ts types): files.test.ts keeps the two lists equal.
export const MANIFEST = 'component.json'
export const STUDIO_EXTENSIONS = ['.html', '.js', '.css', '.png', '.jpg', '.webp', '.svg', '.woff2'] as const
const BINARY = new Set(['.png', '.jpg', '.webp', '.woff2'])
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml' }
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

// Like path.extname: from the last dot, none for a name without one.
export function extension(name: string) {
  const at = name.lastIndexOf('.')
  return at > 0 ? name.slice(at) : ''
}
// Binaries (as the host's studioFileKind) never open in the editor; svg is text but also has a thumbnail.
export const isBinary = (name: string) => BINARY.has(extension(name))
export const imageType = (name: string): string | undefined => IMAGES[extension(name)]
export type Language = 'html' | 'css' | 'javascript' | 'json'
export function languageOf(name: string): Language | undefined {
  switch (extension(name)) {
    case '.html': return 'html'
    case '.css': return 'css'
    case '.js': return 'javascript'
    case '.json': return 'json'
  }
}

// Why a new name (create, rename, add) is refused, or null. existing: the package's files now; renaming: the file
// being renamed (a change of case only is the same file, as on the host).
export function fileNameError(name: string, existing: readonly string[], renaming?: string): string | null {
  if (!name) return 'Dê um nome ao arquivo.'
  if (name.length > 128) return 'Nome longo demais (até 128 caracteres).'
  if (name === MANIFEST || name.toLowerCase() === MANIFEST) return 'component.json é o manifesto: não se cria nem se renomeia.'
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(name) || name.includes('..')) return 'Use só letras, números, _, - e . (sem pastas nem espaços).'
  if (name.toLowerCase().startsWith('__sdk')) return 'Nomes começados por __sdk são do SDK.'
  if (RESERVED.test(name.split('.')[0])) return 'Nome reservado do Windows.'
  if (!(STUDIO_EXTENSIONS as readonly string[]).includes(extension(name))) return `Extensão não servida. Use ${STUDIO_EXTENSIONS.join(', ')}.`
  if (existing.some(other => other !== renaming && other.toLowerCase() === name.toLowerCase())) return 'Já existe um arquivo com esse nome.'
  if (renaming === undefined && existing.length >= STUDIO_FILES) return `O pacote já tem ${STUDIO_FILES} arquivos, o limite.`
  return null
}

// A new component's id and name (the host's ComponentId and StudioCreate).
export function componentIdError(id: string): string | null {
  if (!id) return 'Dê um id ao componente.'
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) return 'O id começa com letra minúscula e tem só a-z, 0-9 e - (até 64).'
  return null
}
// A name to an id the host accepts (no accents, a-z0-9 and -, starting with a letter), for Novo componente.
export function suggestId(name: string) {
  const slug = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '')
  return slug.slice(0, 64).replace(/-+$/, '')
}
export function componentNameError(name: string): string | null {
  if (!name.trim()) return 'Dê um nome ao componente.'
  if (name.length > 80) return 'Nome longo demais (até 80 caracteres).'
  return null
}

// The host's error codes (DesktopApi studio*), in words; an IPC error carries the code inside its message.
const MESSAGES: Record<string, string> = {
  component_forbidden: 'Nome não permitido.',
  component_readonly: 'Componente de fábrica: só leitura. Use Editar para criar uma cópia.',
  component_exists: 'Já existe.',
  component_not_found: 'Não encontrado (foi removido?).',
  component_limit_exceeded: 'Passa do limite do pacote (64 arquivos, 2 MiB por arquivo, 16 MiB no total).',
  component_import_invalid: 'Conteúdo inválido.',
  component_protocol_invalid: 'Pedido inválido.',
  component_document_changed: 'O componente está sendo trocado agora; tente de novo.',
  component_manifest_invalid: 'Manifesto inválido.',
  component_file_failed: 'Não foi possível ler ou gravar o arquivo escolhido.',
  component_studio_failed: 'A operação falhou; nada mudou.'
}
export function studioErrorCode(error: unknown) {
  return /component_[a-z_]+/.exec(error instanceof Error ? error.message : String(error))?.[0]
}
export function studioErrorMessage(error: unknown) {
  const code = studioErrorCode(error)
  return code && MESSAGES[code] ? MESSAGES[code] : error instanceof Error ? error.message : String(error)
}

// Bytes to the IPC's base64 (Adicionar arquivo), in chunks so a 2 MiB file does not overflow the argument list.
export function toBase64(bytes: Uint8Array) {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}
