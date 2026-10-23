// Ends an observer/turn step even when the dependency ignores cancellation. The dependency must
// still receive this signal and check it before every mutation: racing a promise cannot undo writes.
// Lazy invocation prevents starting a new operation after cancellation; late rejection is consumed.
export function abortableResumeStep<T>(signal: AbortSignal, step: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (complete: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      complete()
    }
    const abort = () => finish(() => reject(signal.reason))
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    try {
      step().then(value => finish(() => resolve(value)), error => finish(() => reject(error)))
    } catch (error) { finish(() => reject(error)) }
  })
}
