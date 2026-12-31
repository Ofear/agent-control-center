import { useEffect, useRef } from 'react'

const depthNow = () => (history.state as { depth?: number } | null)?.depth ?? 0

/** The Back button of the phone closes the top layer first. Without this it would close the whole app. */
export function useBackButton(depth: number, closeTop: () => void) {
  const latest = useRef({ depth, closeTop })
  latest.current = { depth, closeTop }
  /** The browser goes back a moment later. Until then nothing else may change the history. */
  const isGoingBack = useRef(false)

  const align = useRef(() => {
    if (isGoingBack.current) return
    const wanted = latest.current.depth
    for (let next = depthNow() + 1; next <= wanted; next += 1) history.pushState({ depth: next }, '')
    if (depthNow() > wanted) { isGoingBack.current = true; history.go(wanted - depthNow()) }
  }).current

  useEffect(() => {
    const onMove = () => {
      if (isGoingBack.current) { isGoingBack.current = false; align() }
      else if (depthNow() < latest.current.depth) latest.current.closeTop()
    }
    window.addEventListener('popstate', onMove)
    return () => window.removeEventListener('popstate', onMove)
  }, [align])
  useEffect(align, [depth, align])
}
