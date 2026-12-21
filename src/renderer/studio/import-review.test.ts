import { describe, expect, it } from 'vitest'
import type { StudioImportPreview } from '../../../packages/protocol/components'
import { byteSize, importReview } from './import-review'

const preview = (over: Partial<StudioImportPreview['manifest']> = {}, replaces = false): StudioImportPreview => ({
  manifest: { schemaVersion: 1, id: 'demo', name: 'Demo', icon: 'jira', defaultSize: { width: 480, height: 320 }, requests: {}, ...over },
  files: [{ name: 'index.html', bytes: 2048 }, { name: 'app.js', bytes: 100 }],
  replaces
})

describe('import review', () => {
  it('formats sizes', () => {
    expect(byteSize(100)).toBe('100 B')
    expect(byteSize(2048)).toBe('2.0 KiB')
    expect(byteSize(3 * 1024 * 1024)).toBe('3.0 MiB')
  })
  it('lists the identity, files sorted with their bytes, and the total', () => {
    const review = importReview(preview())
    expect(review).toMatchObject({ name: 'Demo', id: 'demo', icon: 'Jira', size: '480 × 320', requests: [], secrets: [], settings: [], replaces: false, total: '2.1 KiB' })
    expect(review.files).toEqual([{ name: 'app.js', size: '100 B' }, { name: 'index.html', size: '2.0 KiB' }])
  })
  it('lists every request, http one per origin, and the secrets with their header and origins', () => {
    const review = importReview(preview({
      requests: { agents: true, context: true, git: true, storage: true, http: ['https://a.example', 'https://b.example'] },
      secrets: [{ key: 'token', label: 'Token da API', origins: ['https://a.example'], inject: { header: 'Authorization', format: 'Bearer {value}' } }]
    }))
    // agents and context were removed in 2026-12-21: accepted in a manifest, ignored, not listed.
    expect(review.requests).toEqual(['Git: pasta do projeto e histórico', 'Armazenamento (até 1 MiB por projeto)', 'Rede: https://a.example', 'Rede: https://b.example'])
    expect(review.secrets).toEqual([{ label: 'Token da API', key: 'token', header: 'Authorization', format: 'Bearer {value}', origins: ['https://a.example'] }])
  })
  it('describes the settings by type with options and default', () => {
    const review = importReview(preview({ settings: [
      { key: 'mode', label: 'Modo', type: 'select', options: ['a', 'b'], default: 'b' },
      { key: 'limit', label: 'Limite', type: 'number' },
      { key: 'on', label: 'Ligado', type: 'boolean', default: false }
    ] }))
    expect(review.settings).toEqual([
      { label: 'Modo', key: 'mode', type: 'lista', detail: 'opções: a, b · padrão: b' },
      { label: 'Limite', key: 'limit', type: 'número', detail: '' },
      { label: 'Ligado', key: 'on', type: 'sim/não', detail: 'padrão: desligado' }
    ])
  })
  it('carries replaces for the warning', () => {
    expect(importReview(preview({}, true)).replaces).toBe(true)
  })
  it('notes an origin the import dropped, and nothing without one', () => {
    expect(importReview(preview()).origin).toBeNull()
    expect(importReview({ ...preview(), droppedOrigin: 'hello' }).origin).toContain('cópia de hello')
  })
})
