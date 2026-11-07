import { describe, expect, it } from 'vitest'
import { types } from '../../main/components/packages'
import { studioFileName } from '../../main/components/studio'
import { STUDIO_EXTENSIONS, componentIdError, extension, fileNameError, imageType, isBinary, languageOf, studioErrorCode, studioErrorMessage, suggestId, toBase64 } from './files'

describe('studio file rules (renderer)', () => {
  it('lists exactly the extensions the host serves', () => {
    expect([...STUDIO_EXTENSIONS].sort()).toEqual(Object.keys(types).sort())
  })
  it('agrees with the host on new names', () => {
    const names = ['app.js', 'style.css', 'logo.png', 'font.woff2', 'a-b_c.v2.html', 'icon.svg', 'x.ts', 'App.JS', 'dir/a.js', '..js', 'a..js', '.hidden.js', 'con.js', 'NUL.css', '__sdk.js', '__SDK_x.js',
      'Component.json', 'a b.js', 'a.', 'noext', 'é.js', `${'a'.repeat(126)}.js`]
    for (const name of names) {
      let host = true
      try { studioFileName(name) } catch { host = false }
      expect(fileNameError(name, []) === null, name).toBe(host)
    }
  })
  it('refuses component.json, collisions by case and a full package', () => {
    expect(fileNameError('component.json', [])).toMatch(/manifesto/)
    expect(fileNameError('App.js', ['app.js'])).toMatch(/Já existe/)
    // A change of case of the file being renamed is the same file.
    expect(fileNameError('App.js', ['app.js'], 'app.js')).toBeNull()
    expect(fileNameError('b.js', ['app.js', 'B.JS'], 'app.js')).toMatch(/Já existe/)
    const full = Array.from({ length: 64 }, (_, at) => `f${at}.js`)
    expect(fileNameError('new.js', full)).toMatch(/64/)
    expect(fileNameError('f0-renamed.js', full, 'f0.js')).toBeNull()
    expect(fileNameError('', [])).toMatch(/nome/)
  })
  it('kinds, thumbnails and languages', () => {
    expect(extension('a.b.css')).toBe('.css'); expect(extension('noext')).toBe('')
    expect(['logo.png', 'a.jpg', 'a.webp', 'f.woff2'].every(isBinary)).toBe(true)
    expect(isBinary('icon.svg')).toBe(false)
    expect(imageType('icon.svg')).toBe('image/svg+xml'); expect(imageType('a.jpg')).toBe('image/jpeg'); expect(imageType('f.woff2')).toBeUndefined()
    expect(languageOf('component.json')).toBe('json'); expect(languageOf('app.js')).toBe('javascript'); expect(languageOf('icon.svg')).toBeUndefined()
  })
  it('component ids', () => {
    expect(componentIdError('meu-card')).toBeNull()
    expect(componentIdError('Meu')).not.toBeNull(); expect(componentIdError('1a')).not.toBeNull(); expect(componentIdError('')).not.toBeNull()
    expect(suggestId('Meu Painel de Ações!')).toBe('meu-painel-de-acoes')
    expect(suggestId('2024 relatório')).toBe('relatorio')
    expect(componentIdError(suggestId('x'.repeat(100)))).toBeNull()
  })
  it('error codes from IPC messages', () => {
    const error = new Error("Error invoking remote method 'studio:file-write': Error: component_limit_exceeded")
    expect(studioErrorCode(error)).toBe('component_limit_exceeded')
    expect(studioErrorMessage(error)).toMatch(/limite/)
    expect(studioErrorMessage(new Error('other'))).toBe('other')
  })
  it('base64 of bytes, also past one chunk', () => {
    const bytes = new Uint8Array(0x8000 * 2 + 3).map((_, at) => at % 251)
    expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
    expect(toBase64(new Uint8Array())).toBe('')
  })
})
