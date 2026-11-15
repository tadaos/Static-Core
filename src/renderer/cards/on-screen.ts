import { useEffect, useState, type RefObject } from 'react'

// U3 (Uso das IAs): a card is on screen when the host shows it (enabled: its workspace and grid slot), some of it is
// inside the visible canvas (IntersectionObserver against the window, clipped by the canvas's overflow) and the
// window is not hidden or minimized (document.visibilityState).
export function onScreen(enabled: boolean, intersecting: boolean, pageVisible: boolean) {
  return enabled && intersecting && pageVisible
}

export function useOnScreen(target: RefObject<Element | null>, enabled: boolean) {
  const [intersecting, setIntersecting] = useState(false)
  const [pageVisible, setPageVisible] = useState(() => typeof document === 'undefined' || document.visibilityState !== 'hidden')
  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  useEffect(() => {
    const element = target.current
    if (!enabled || !element || typeof IntersectionObserver === 'undefined') { setIntersecting(false); return }
    const observer = new IntersectionObserver(entries => { for (const entry of entries) setIntersecting(entry.isIntersecting) })
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled, target.current])
  return onScreen(enabled, intersecting, pageVisible)
}
