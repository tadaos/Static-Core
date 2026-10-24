import { useState } from 'react'
import { applyTheme, contrast, loadTheme, type Theme } from '../theme'
import { Modal } from './Modal'

// The theme editor (spec §2): the three colors, the radius and the scanlines, shown live; Cancelar puts back the
// theme it opened with, Concluir keeps the custom one.
export function ThemeEditor({ onClose }: { onClose(): void }) {
  const [opened] = useState(loadTheme)
  const [theme, setTheme] = useState<Theme>(opened)
  const set = (change: Partial<Theme>) => { const next = { ...theme, ...change, name: 'Personalizado' }; setTheme(next); applyTheme(next, false) }
  const ratios = contrast(theme)
  const cancel = () => { applyTheme(opened); onClose() }
  return <Modal label="Editor de tema" onClose={cancel} onSubmit={() => { applyTheme(theme); onClose() }}>
    <label>Cor principal<input type="color" value={theme.accent} onChange={event => set({ accent: event.target.value })}/></label>
    <label>Cor de apoio<input type="color" value={theme.accent2} onChange={event => set({ accent2: event.target.value })}/></label>
    <label>Fundo<input type="color" value={theme.bg} onChange={event => set({ bg: event.target.value })}/></label>
    <label>Raio dos cantos ({theme.r}px)<input type="range" min={0} max={12} step={1} value={theme.r} onChange={event => set({ r: Number(event.target.value) })}/></label>
    <label>Scanlines ({theme.scan.toFixed(2)})<input type="range" min={0} max={0.4} step={0.02} value={theme.scan} onChange={event => set({ scan: Number(event.target.value) })}/></label>
    {(ratios.text < 4.5 || ratios.accent < 3) && <p className="modal-warning" role="status">Contraste baixo{ratios.text < 4.5 ? ` · texto ${ratios.text.toFixed(1)}:1 (mínimo 4.5)` : ''}{ratios.accent < 3 ? ` · cor principal ${ratios.accent.toFixed(1)}:1 (mínimo 3)` : ''}. Você ainda pode salvar.</p>}
    <div className="modal-actions"><button type="button" onClick={cancel}>Cancelar</button><button type="submit">Concluir</button></div>
  </Modal>
}
