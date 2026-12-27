import { describe, expect, it, vi } from 'vitest'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { marked } from 'marked'
import { decodeEntities, MAX_DEPTH, MAX_NODES, MAX_NOTE_CHARS, renderNoteMarkdown, tableBound, taskMarkers, toggleTask, imageDataUrl, type NoteImages, type NoteImageState } from './note-markdown'

const html = (text: string) => renderToStaticMarkup(createElement(Fragment, null, renderNoteMarkdown(text)))
const ALLOWED = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'input', 'blockquote', 'pre', 'code', 'em', 'strong', 'del', 'hr', 'br', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'span', 'small'])
const tags = (markup: string) => [...markup.matchAll(/<([a-zA-Z][\w-]*)/g)].map(match => match[1].toLowerCase())

describe('renderNoteMarkdown', () => {
  it('renders GFM: headings, emphasis, lists, tables, strike, code', () => {
    const out = html('# T\n\n**b** _i_ ~~s~~ `c`\n\n- a\n- b\n\n1. x\n\n|a|b|\n|:-|-:|\n|1|2|\n\n```js\nlet x = 1\n```\n\n> q\n\n---')
    expect(out).toContain('<h1>T</h1>')
    expect(out).toContain('<strong>b</strong>')
    expect(out).toContain('<em>i</em>')
    expect(out).toContain('<del>s</del>')
    expect(out).toContain('<code>c</code>')
    expect(out).toContain('<ul><li>a</li><li>b</li></ul>')
    expect(out).toContain('<ol><li>x</li></ol>')
    expect(out).toContain('<th style="text-align:left">a</th>')
    expect(out).toContain('<pre><code>let x = 1</code></pre>')
    expect(out).toContain('<blockquote>')
    expect(out).toContain('<hr/>')
  })
  it('hands a code block, as written, to who draws it, and only the blocks', () => {
    const seen: string[] = []
    const out = renderToStaticMarkup(createElement(Fragment, null, renderNoteMarkdown('`a`\n\n```js\nx &amp; "y"\n```\n\n- i\n\n      z', undefined, undefined, undefined, text => { seen.push(text); return createElement('div', null, text) })))
    expect(seen[0]).toBe('x &amp; "y"')
    expect(out).toContain('<code>a</code>')
    expect(out).not.toContain('<pre>')
  })
  it('shows raw HTML, event attributes, SVG, iframe and webview as text', () => {
    const out = html('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)> <svg onload=alert(1)></svg>\n\n<iframe src="https://x"></iframe><webview src="https://x"></webview>\n\nok <b onclick="x">b</b>')
    for (const tag of tags(out)) expect(ALLOWED.has(tag)).toBe(true)
    expect(out).toContain('&lt;script&gt;')
    expect(out).not.toMatch(/<(script|img|svg|iframe|webview)\b/i)
    expect(out).not.toMatch(/<[^>]*\son\w+=/i)
  })
  it('turns a link into its text and visible destination, without href', () => {
    const out = html('[site](https://example.com) [x](javascript:alert(1)) <https://auto.example>')
    expect(out).not.toMatch(/<a\b|href=/)
    expect(out).toContain('site <small>(https://example.com)</small>')
    expect(out).toContain('(javascript:alert(1))')
  })
  it('K4: only https links are actionable, with the exact destination, and nothing has an href', () => {
    const element = (text: string) => renderNoteMarkdown(text, undefined, () => {})
    const out = renderToStaticMarkup(createElement(Fragment, null, element('[a](http://x.example) [b](javascript:alert(1)) [c](data:text/html,x) [d](./rel) [e](//host/x) [f](HTTPS://up.example) [g](https://ok.example/p?q=1#h) <https://auto.example/z> www.gfm.example')))
    expect(out).not.toMatch(/href=|<a\b/)
    expect(out.match(/role="link"/g)?.length).toBe(2)
    expect(out).toContain('aria-description="https://ok.example/p?q=1#h"')
    expect(out).toContain('aria-description="https://auto.example/z"')
    expect(out).toContain('title="Ctrl+clique para abrir"')
    expect(html('[g](https://ok.example)')).not.toContain('role="link"') // without the callback: text only
    // The handler gets the token's destination exactly, on Ctrl+click or Ctrl+Enter only.
    const opened: string[] = []
    const find = (node: unknown): { props: Record<string, (event: unknown) => void> } | undefined => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) { for (const child of node) { const hit = find(child); if (hit) return hit } return }
      const props = (node as { props?: Record<string, unknown> }).props
      if (props?.role === 'link') return node as never
      return find(props?.children)
    }
    const link = find(renderNoteMarkdown('[g](https://ok.example/a%20b)', undefined, href => opened.push(href)))!
    const event = (extra: object) => ({ preventDefault() {}, stopPropagation() {}, ctrlKey: false, metaKey: false, key: '', ...extra })
    link.props.onClick(event({}))
    link.props.onKeyDown(event({ key: 'Enter' }))
    expect(opened).toEqual([])
    link.props.onClick(event({ ctrlKey: true }))
    link.props.onKeyDown(event({ ctrlKey: true, key: 'Enter' }))
    expect(opened).toEqual(['https://ok.example/a%20b', 'https://ok.example/a%20b'])
  })
  it('K5: Exibir only for https images with the callback; src is only an allowed data URL, never the note URL', () => {
    const states = new Map<string, NoteImageState>()
    const shown: string[] = []
    const images: NoteImages = { state: url => states.get(url), show: url => shown.push(url), hide: url => states.delete(url) }
    const markup = (text: string, withImages = true) => renderToStaticMarkup(createElement(Fragment, null, renderNoteMarkdown(text, undefined, undefined, withImages ? images : undefined)))
    const many = '![a](http://x.example/a.png) ![b](data:image/png;base64,AAAA) ![c](./rel.png) ![d](//host/d.png) ![e](https://ok.example/e.png)'
    expect(markup(many, false)).not.toContain('Exibir')
    expect(markup(many).match(/>Exibir</g)?.length).toBe(1)
    expect(markup(many)).not.toMatch(/<img|src=/)
    const png = 'data:image/png;base64,iVBORw0KGgo='
    states.set('https://ok.example/e.png', { dataUrl: png })
    const out = markup('![gato](https://ok.example/e.png)')
    expect(out).toContain(`<img class="note-md-img" src="${png}" alt="gato"/>`)
    expect(out).toContain('>Ocultar<')
    expect([...out.matchAll(/src="([^"]*)"/g)].map(match => match[1])).toEqual([png])
    for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', 'data:text/html;base64,PGI+', 'https://ok.example/e.png', 'data:image/png,raw', 'data:image/png;base64,AA"onerror=x']) {
      expect(imageDataUrl(bad)).toBe(false)
      states.set('https://ok.example/e.png', { dataUrl: bad })
      expect(markup('![gato](https://ok.example/e.png)')).not.toMatch(/<img|src=/)
    }
    states.set('https://ok.example/e.png', { error: 'Não exibida: tempo esgotado (15 s).' })
    expect(markup('![gato](https://ok.example/e.png)')).toContain('tempo esgotado')
  })
  it('turns an image into text, with no element that loads it', () => {
    const out = html('![gato](https://example.com/g.png)')
    expect(out).toContain('imagem: gato (https://example.com/g.png)')
    expect(out).not.toMatch(/<img|src=/)
  })
  it('shows task boxes disabled', () => {
    const out = html('- [ ] a\n- [x] b')
    expect(out.match(/<input type="checkbox" disabled=""/g)?.length).toBe(2)
    expect(out).toContain('checked=""')
  })
  it('K3: locates each marker in the original text (repeated items, nesting, CRLF, quote)', () => {
    const at = (text: string) => { const offsets: number[] = []; renderToStaticMarkup(createElement(Fragment, null, renderNoteMarkdown(text, offset => offsets.push(offset)))); return offsets }
    const clickable = (text: string) => renderToStaticMarkup(createElement(Fragment, null, renderNoteMarkdown(text, () => {}))).match(/aria-label="Marcar item da lista"/g)?.length ?? 0
    const cases = ['- [ ] a\n- [ ] a\n- [x] a', '- [ ] pai\n  - [x] filho\n    - [ ] neto\n- [ ] pai', '- [ ] a\r\n- [x] b\r\n\r\n- [ ] c', '> - [ ] citado\n> - [x] citado\n\n- [ ] fora', '1. [ ] um\r2) [X] dois']
    for (const text of cases) {
      const markers = taskMarkers(text)
      expect(clickable(text)).toBe(markers.length)
      for (const marker of markers) expect(text.slice(marker.offset, marker.offset + 3)).toMatch(/^\[[ xX]\]$/)
      expect(at(text)).toEqual([])
    }
    // Repeated identical items: flipping the second touches only the second.
    const same = '- [ ] a\n- [ ] a\n- [ ] a', second = taskMarkers(same)[1].offset
    expect(toggleTask(same, second)).toBe('- [ ] a\n- [x] a\n- [ ] a')
    const crlf = '- [x] a\r\n- [ ] b', [, b] = taskMarkers(crlf)
    expect(toggleTask(crlf, b.offset)).toBe('- [x] a\r\n- [x] b')
    expect(toggleTask(crlf, taskMarkers(crlf)[0].offset)).toBe('- [ ] a\r\n- [ ] b')
    const quoted = '> - [ ] q', [q] = taskMarkers(quoted)
    expect(toggleTask(quoted, q.offset)).toBe('> - [x] q')
  })
  it('K3: a task line inside a fence or a mismatch makes the boxes read-only; a stale offset is refused', () => {
    const clickable = (text: string) => renderToStaticMarkup(createElement(Fragment, null, renderNoteMarkdown(text, () => {}))).match(/aria-label="Marcar item da lista"/g)?.length ?? 0
    expect(clickable('```\n- [ ] no código\n```\n- [ ] real')).toBe(1)
    expect(clickable('    - [ ] código indentado\n\n- [ ] real')).toBe(0) // counts disagree: read-only, no guess
    expect(html('    - [ ] código indentado\n\n- [ ] real')).toContain('disabled=""')
    const text = '- [ ] a\n- [ ] b', offset = taskMarkers(text)[1].offset
    expect(toggleTask('x' + text, offset)).toBeNull() // the text changed since the render: that position is not a marker
    expect(toggleTask(text, offset + 1)).toBeNull()
    expect(toggleTask('- [ ]a', 2)).toBeNull()
  })
  it('counts every row and cell of a table: a wide table over the budget falls back to plain text', () => {
    const columns = 200, rows = 40 // 41 rows × 201 elements ≈ 8.2k > MAX_NODES, from only ~40 row tokens
    const line = (cell: string) => `|${Array(columns).fill(cell).join('|')}|`
    const wide = [line('h'), line('-'), ...Array(rows).fill(line('c'))].join('\n')
    expect(html(wide)).toContain('note-md-plain')
    const small = [line('h'), line('-'), line('c')].join('\n')
    expect(html(small)).toContain('<table>')
  })
  it('does not tokenize a wide header over many short rows (the lexer would pad every row)', () => {
    const lexer = vi.spyOn(marked, 'lexer')
    try {
      const header = `|${'h|'.repeat(10_000)}`, rule = `|${'-|'.repeat(10_000)}`
      const hostile = [header, rule, ...Array(8_000).fill('|')].join('\n')
      expect(hostile.length).toBeLessThanOrEqual(MAX_NOTE_CHARS)
      expect(tableBound(hostile)).toBeGreaterThan(MAX_NODES)
      const started = performance.now()
      expect(html(hostile)).toContain('note-md-plain')
      expect(performance.now() - started).toBeLessThan(3000)
      expect(lexer).not.toHaveBeenCalled()
      expect(html('|a|b|\n|-|-|\n|1|2|')).toContain('<td>2</td>')
      expect(lexer).toHaveBeenCalledTimes(1)
    } finally { lexer.mockRestore() }
  })
  it('bounds rows without any bar after a wide header, also with CRLF and inside a quote', () => {
    const lexer = vi.spyOn(marked, 'lexer')
    try {
      for (const [eol, prefix] of [['\n', ''], ['\r\n', ''], ['\n', '> ']]) {
        const header = `${prefix}|${'h|'.repeat(5_000)}`, rule = `${prefix}|${'-|'.repeat(5_000)}`
        const hostile = [header, rule, ...Array(3_000).fill(`${prefix}x`)].join(eol)
        expect(hostile.length).toBeLessThanOrEqual(MAX_NOTE_CHARS)
        expect(html(hostile)).toContain('note-md-plain')
      }
      expect(lexer).not.toHaveBeenCalled()
    } finally { lexer.mockRestore() }
  })
  it('renders a long ordinary note with a small table, and bars outside any table', () => {
    const long = [...Array(2_000).fill('linha comum de texto'), '', '|a|b|', '|-|-|', '|1|2|', '', 'fim'].join('\n')
    expect(html(long)).toContain('<td>2</td>')
    const bars = Array(100).fill(`x${'|'.repeat(80)}`).join('\n')
    expect(tableBound(bars)).toBe(0)
    expect(html(bars)).not.toContain('note-md-plain')
  })
  it('counts past a line of no-break space, which the lexer keeps as a row', () => {
    const table = '|a|b|\n|-|-|\n \nx\ny\nz'
    expect(tableBound(table)).toBeGreaterThanOrEqual(14)
    expect(tableBound('|a|b|\n|-|-|\n' + ' \n'.repeat(4000))).toBeGreaterThan(MAX_NODES)
  })
  it('never takes an inherited property for a named reference', () => {
    expect(decodeEntities('&constructor; &toString; &__proto__; &hasOwnProperty;')).toBe('&constructor; &toString; &__proto__; &hasOwnProperty;')
    expect(decodeEntities('&amp;')).toBe('&')
  })
  it('decodes character references in text, not in code or raw HTML', () => {
    const out = html('a &amp; b &lt;x&gt; &#233; &#x1F642; &bogus; `&amp;`\n\n|t&amp;|\n|-|\n|1|')
    expect(out).toContain('a &amp; b &lt;x&gt; é 🙂 &amp;bogus;') // React escapes on output: one & in the DOM
    expect(out).toContain('<code>&amp;amp;</code>')
    expect(out).toContain('<th>t&amp;</th>')
    expect(out).not.toContain('&amp;amp; b')
  })
  it('falls back to plain text above the size limit or the depth budget', () => {
    const big = 'a'.repeat(MAX_NOTE_CHARS + 1)
    expect(html(big)).toBe(`<pre class="note-md-plain">${big}</pre>`)
    const deep = '>'.repeat(MAX_DEPTH + 10) + ' fundo'
    expect(html(deep)).toContain('note-md-plain')
    expect(html('a'.repeat(MAX_NOTE_CHARS))).toContain('<p>')
  })
})
