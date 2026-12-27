// Regenerates src/file-viewer/preset-shapes.json from the vendored preset shape definitions (LibreOffice, MPL-2.0; see
// src/file-viewer/vendor/NOTICE.txt): `node scripts/preset-shapes.mjs`. Only what the preview draws is kept (adjust
// values, guides, text rectangle, paths), in the compact form that decode() of src/file-viewer/geometry.ts reads:
// {a: "name formula;…", g: "name formula;…", r: "l t r b", p: [{d: "M x y L x y …", f?: fill, s?: 0, w?, h?}]}.
import { readFileSync, writeFileSync } from 'node:fs'
import { DOMParser } from '@xmldom/xmldom'

const folder = new URL('../src/file-viewer/', import.meta.url)
const root = new DOMParser().parseFromString(readFileSync(new URL('vendor/presetShapeDefinitions.xml', folder), 'utf8'), 'application/xml').documentElement
const elements = node => Array.from(node?.childNodes ?? []).filter(item => item.nodeType === 1)
const child = (node, name) => elements(node).find(item => item.localName === name)
const token = (el, name) => { const value = el.getAttribute(name)?.trim(); if (!value || /[\s;]/.test(value)) throw new Error(`Valor inesperado em ${el.localName}/${name}`); return value }
const guides = list => elements(list).map(gd => `${token(gd, 'name')} ${gd.getAttribute('fmla').trim().split(/\s+/).join(' ')}`).join(';')
const LETTERS = { moveTo: 'M', lnTo: 'L', quadBezTo: 'Q', cubicBezTo: 'C', arcTo: 'A', close: 'Z' }
const step = el => {
  const letter = LETTERS[el.localName]
  if (!letter) throw new Error(`Passo desconhecido: ${el.localName}`)
  return [letter, ...(letter === 'A' ? ['wR', 'hR', 'stAng', 'swAng'].map(name => token(el, name)) : elements(el).flatMap(pt => [token(pt, 'x'), token(pt, 'y')]))].join(' ')
}
const shapes = elements(root).map(shape => {
  const rect = child(shape, 'rect')
  return [shape.localName, {
    a: guides(child(shape, 'avLst')), g: guides(child(shape, 'gdLst')), r: rect ? ['l', 't', 'r', 'b'].map(name => token(rect, name)).join(' ') : '',
    p: elements(child(shape, 'pathLst')).map(path => ({
      d: elements(path).map(step).join(' '),
      ...(path.getAttribute('fill') ? { f: path.getAttribute('fill') } : {}), ...(['false', '0'].includes(path.getAttribute('stroke')) ? { s: 0 } : {}),
      ...(path.getAttribute('w') ? { w: Number(path.getAttribute('w')) } : {}), ...(path.getAttribute('h') ? { h: Number(path.getAttribute('h')) } : {})
    }))
  }]
})
const text = `{\n${shapes.map(([name, shape]) => `${JSON.stringify(name)}:${JSON.stringify(shape)}`).join(',\n')}\n}\n`
writeFileSync(new URL('preset-shapes.json', folder), text)
console.log(`${shapes.length} formas, ${Math.round(text.length / 1024)} KB`)
