// The workspace's folder and its modal (A4: name, folder, Fechar). Cards are created from the canvas's component menu
// (A1a) and act through the active card's menu (A2b).
export function Toolbar({ cwd, onOptions }: { cwd?: string; onOptions?(): void }) {
  return <div className="toolbar"><span title={cwd}>{cwd ?? 'Abra uma pasta para começar'}</span>{onOptions && <button onClick={onOptions}>Projeto…</button>}</div>
}
