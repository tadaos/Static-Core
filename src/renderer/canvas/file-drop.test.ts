import { describe, expect, it } from 'vitest'
import { MAX_DROPPED, cascade, dropError, opensAsFile, routeDrop } from './file-drop'

const files = (...names: string[]) => names.map(name => ({ name }))

describe('files dropped on the canvas (F3)', () => {
  it('keeps a single .json for the component import', () => {
    expect(routeDrop(files('Meu componente.JSON'))).toEqual({ kind: 'import' })
  })
  it('opens documents as File cards, before the component import, and says what it left out', () => {
    expect(routeDrop(files('a.pdf', 'b.DOCX', 'c.json', 'd.png'))).toEqual({ kind: 'files', open: files('a.pdf', 'b.DOCX'), refused: ['c.json', 'd.png'], extra: 0 })
    for (const name of ['x.txt', 'x.pptx', 'x.doc', 'x.ppt', 'x.docm', 'x.pptm', 'x.xlsx', 'x.xls', 'x.xlsm', 'x.xlsb']) expect(opensAsFile(name)).toBe(true)
    for (const name of ['x.json', 'pdf', 'x.pdf.lnk']) expect(opensAsFile(name)).toBe(false)
  })
  it('refuses unsupported drops and routes sheets to main', () => {
    expect(routeDrop(files('a.png'))).toMatchObject({ kind: 'refused', message: expect.stringContaining('.json de componente') })
    expect(routeDrop(files('Planilha.xlsx'))).toEqual({ kind: 'files', open: files('Planilha.xlsx'), refused: [], extra: 0 })
    expect(routeDrop([])).toMatchObject({ kind: 'refused' })
  })
  it('opens at most a few at once, in a cascade', () => {
    const route = routeDrop(files(...Array.from({ length: MAX_DROPPED + 3 }, (_, index) => `${index}.txt`)))
    expect(route).toMatchObject({ kind: 'files', extra: 3 })
    expect(route.kind === 'files' && route.open.length).toBe(MAX_DROPPED)
    expect(cascade({ x: 10.4, y: 20 }, 2)).toEqual({ x: 74, y: 84 })
  })
  it('words main refusals', () => {
    expect(dropError(new Error("Error invoking remote method 'file:open-dropped': Error: file_invalid_path"))).toContain('caminho recusado')
    expect(dropError(new Error('file_unsupported'))).toContain('não suportado')
  })
})
