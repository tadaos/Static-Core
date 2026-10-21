import { expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { roles } from './roles'
it('project roles override global roles without changing project files', () => {
  const root = mkdtempSync(join(tmpdir(), 'stcore-role-'))
  try {
    const global = join(root, 'global'), project = join(root, 'project'), local = join(project, '.stcore', 'roles')
    mkdirSync(global, { recursive: true }); mkdirSync(local, { recursive: true })
    writeFileSync(join(global, 'reviewer.md'), 'global instructions')
    writeFileSync(join(local, 'reviewer.md'), 'project instructions')
    writeFileSync(join(global, 'implementer.md'), 'implement')
    const result = roles(project, global)
    expect(result).toHaveLength(2)
    expect(result.find(role => role.name === 'reviewer')).toMatchObject({ source: 'project', instructions: 'project instructions' })
    expect(result[0].hash).toMatch(/^[a-f0-9]{64}$/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
