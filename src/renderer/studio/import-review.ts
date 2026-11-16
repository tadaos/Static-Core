import type { StudioImportPreview } from '../../../packages/protocol/components'

// The import review (plan T7, decision 8): what a shared component file will install, from studio:import-inspect, as
// the screen lists it before Instalar. Nothing here is trusted beyond display: main validated the manifest.
export type ImportReview = {
  name: string; id: string; icon: string; size: string
  requests: string[]
  secrets: { label: string; key: string; header: string; format: string; origins: string[] }[]
  settings: { label: string; key: string; type: string; detail: string }[]
  files: { name: string; size: string }[]
  total: string
  replaces: boolean
  // C1: the note when the package declared an origin, which the import drops.
  origin: string | null
}
export const originNote = (origin: string) => `O pacote se declara cópia de ${origin}. Essa origem não é importada: só uma cópia feita pelo Editar do app pode trocar de lugar com o original nos cards.`
const ICONS: Record<string, string> = { agents: 'Agentes', context: 'Contexto', git: 'Git', storage: 'Armazenamento', globe: 'Globo', jira: 'Jira', component: 'Componente' }
const TYPES: Record<string, string> = { text: 'texto', number: 'número', boolean: 'sim/não', select: 'lista' }
export const REPLACE_WARNING = 'Substitui o componente instalado; as permissões e credenciais dele serão esquecidas; configurações e chaves ficam.'

export function byteSize(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

export function importReview(preview: StudioImportPreview): ImportReview {
  const { manifest } = preview, asks = manifest.requests
  const requests = [
    ...(asks.agents ? ['Agentes: ver os terminais deste projeto'] : []),
    ...(asks.context ? ['Contexto dos agentes'] : []),
    ...(asks.git ? ['Git: pasta do projeto e histórico'] : []),
    ...(asks.storage ? ['Armazenamento (até 1 MiB por projeto)'] : []),
    ...(asks.usage ? ['Uso das IAs: ver plano e uso das suas CLIs de IA'] : []),
    ...(asks.http ?? []).map(origin => `Rede: ${origin}`),
    ...(asks.open ?? []).map(origin => `Abrir links: ${origin}`)
  ]
  return {
    name: manifest.name, id: manifest.id, icon: ICONS[manifest.icon] ?? manifest.icon,
    size: `${manifest.defaultSize.width} × ${manifest.defaultSize.height}`,
    requests,
    secrets: (manifest.secrets ?? []).map(secret => ({ label: secret.label, key: secret.key, header: secret.inject.header, format: secret.inject.format, origins: secret.origins })),
    settings: (manifest.settings ?? []).map(setting => ({
      label: setting.label, key: setting.key, type: TYPES[setting.type] ?? setting.type,
      detail: [setting.type === 'select' ? `opções: ${setting.options.join(', ')}` : '', setting.default === undefined ? '' : `padrão: ${typeof setting.default === 'boolean' ? setting.default ? 'ligado' : 'desligado' : String(setting.default)}`].filter(Boolean).join(' · ')
    })),
    files: [...preview.files].sort((a, b) => a.name.localeCompare(b.name)).map(file => ({ name: file.name, size: byteSize(file.bytes) })),
    total: byteSize(preview.files.reduce((sum, file) => sum + file.bytes, 0)),
    replaces: preview.replaces,
    origin: preview.droppedOrigin ? originNote(preview.droppedOrigin) : null
  }
}
