// One <webview> attaches at a time in the window (§6.3, F0 S1): main pairs each attach with the single reservation it
// is waiting for, whatever its kind (Portal or Arquivo), so the next card mounts its element only once the previous
// one's attach finished (attached, destroyed or given up).
let attaching: Promise<unknown> = Promise.resolve()
export function attachInTurn(task: () => Promise<void>): Promise<void> {
  const run = attaching.then(task, task)
  attaching = run.catch(() => {})
  return run
}
