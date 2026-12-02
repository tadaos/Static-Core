// A PPTX in the File card's viewer (F3): the text and notes of each slide (pptx.ts), one article per slide, read from
// the package by the extractor's ZIP reader with its limits. No slide is drawn: the card says so and offers Abrir no
// PowerPoint. Units are slides (slide:N of `stcore file read`); a hit in the notes is labeled as such.
import { guard } from './docx-view'
import { FlowView, type SearchUnit, type Unit } from './flow-view'
import { readSlides, type Slide } from './pptx'
import type { DocumentView, ViewError, ViewReport } from './view'

export async function openPptx(data: ArrayBuffer, root: HTMLElement, report: ViewReport): Promise<DocumentView> {
  const zip = guard(new Uint8Array(data))
  const parser = new DOMParser()
  let slides: Slide[]
  try {
    slides = await readSlides({ has: name => zip.has(name), text: async name => new TextDecoder().decode(await zip.xml(name)) }, text => parser.parseFromString(text, 'application/xml'))
  } catch (error) {
    if (error instanceof Error && error.message === 'file_limit_exceeded') throw 'limit_exceeded' as ViewError
    if (error instanceof Error && error.message === 'file_password_required') throw 'password_required' as ViewError
    throw 'invalid_document' as ViewError
  }
  return new PptxView(root, report, slides)
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) => {
  const element = document.createElement(tag); element.className = className
  if (text !== undefined) element.textContent = text
  return element
}
// What the text view leaves out of a slide, said under it.
export function leftOut(slide: Pick<Slide, 'pictures' | 'charts' | 'diagrams'>): string {
  const parts = [[slide.pictures, 'imagem', 'imagens'], [slide.charts, 'gráfico', 'gráficos'], [slide.diagrams, 'diagrama', 'diagramas']] as const
  const said = parts.filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`)
  return said.length ? `Fora desta visualização: ${said.join(', ')}.` : ''
}

class PptxView extends FlowView {
  constructor(root: HTMLElement, report: ViewReport, slides: Slide[]) {
    super(root, 'pptx-sheet', report)
    const units: Unit[] = [], search: SearchUnit[] = []
    if (!slides.length) this.sheet.append(make('p', 'slide-empty', 'A apresentação não tem slides.'))
    for (const slide of slides) {
      const article = make('article', `slide${slide.hidden ? ' hidden-slide' : ''}`)
      article.dataset.unit = String(slide.number)
      const head = make('header', 'slide-head')
      head.append(make('span', 'slide-no', `Slide ${slide.number}`))
      if (slide.hidden) head.append(make('span', 'slide-flag', 'oculto'))
      const body = make('div', 'slide-body')
      body.append(make('h2', slide.title ? 'slide-title' : 'slide-title untitled', slide.title ?? 'Sem título'))
      for (const block of slide.blocks) {
        const line = make('p', 'slide-text', block.text)
        if (block.level) line.style.marginLeft = `${Math.min(8, block.level) * 1.25}em`
        body.append(line)
      }
      if (!slide.blocks.length && !slide.title) body.append(make('p', 'slide-none', 'Sem texto neste slide.'))
      const missing = leftOut(slide)
      if (missing) body.append(make('p', 'slide-missing', missing))
      article.append(head, body)
      const elements: HTMLElement[] = [body]
      if (slide.notes.length) {
        const notes = make('section', 'slide-notes')
        notes.append(make('h3', 'notes-title', 'Notas'))
        for (const text of slide.notes) notes.append(make('p', 'notes-text', text))
        article.append(notes)
        elements.push(notes)
      }
      this.sheet.append(article)
      units.push({ number: slide.number, elements: [article] })
      search.push({ page: slide.number, elements, label: at => at?.parentElement?.closest('.slide-notes') ? `Slide ${slide.number} · notas` : undefined })
    }
    this.units = units
    this.searchUnits = search
    this.started()
  }
  // Text reflows: fitted is 100%.
  protected fitScale() { return 1 }
}
