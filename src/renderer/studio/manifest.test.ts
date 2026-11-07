import { describe, expect, it } from 'vitest'
import { manifestErrors, manifestPath } from './manifest'

const valid = { schemaVersion: 1, id: 'meu', name: 'Meu', icon: 'component', defaultSize: { width: 320, height: 240 }, requests: {} }

describe('studio manifest errors', () => {
  it('none for a valid manifest', () => {
    expect(manifestErrors(JSON.stringify(valid), 'meu')).toEqual([])
  })
  it('the JSON error first', () => {
    expect(manifestErrors('{ "id": ', 'meu')).toEqual([{ path: '(JSON)', message: expect.any(String) }])
  })
  it('schema errors with their path', () => {
    const errors = manifestErrors(JSON.stringify({ ...valid, defaultSize: { width: 10, height: 240 }, requests: { http: ['nope'] }, extra: 1 }), 'meu')
    const paths = errors.map(error => error.path)
    expect(paths).toContain('defaultSize.width')
    expect(paths).toContain('requests.http[0]')
    expect(paths).toContain('(raiz)')
  })
  it('the id must be the package\'s', () => {
    expect(manifestErrors(JSON.stringify({ ...valid, id: 'outro' }), 'meu')).toEqual([{ path: 'id', message: expect.stringContaining('meu') }])
  })
  it('paths', () => {
    expect(manifestPath([])).toBe('(raiz)')
    expect(manifestPath(['settings', 2, 'key'])).toBe('settings[2].key')
  })
})
