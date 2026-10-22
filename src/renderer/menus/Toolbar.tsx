// The workspace's folder. Cards are created from the canvas's component menu (A1a) and act through the active card's
// menu (A2b): the bar has no buttons.
export function Toolbar({ cwd }: { cwd?: string }) {
  return <div className="toolbar"><span title={cwd}>{cwd ?? 'Abra uma pasta para começar'}</span></div>
}
