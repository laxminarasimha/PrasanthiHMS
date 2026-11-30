import { useEffect, useState } from 'react'

/** The width up to which the app is laid out as a phone app: a bar at the foot of the screen, a slim bar at the top. The stylesheet uses the same number. */
const PHONE = '(max-width: 768px)'

/** Whether the screen is as narrow as a phone or a small tablet right now. */
export function usePhone(): boolean {
  return useScreen(PHONE)
}

/** The browser's own check of a media query; none where there is no screen to measure (the tests' pretend browser). */
const watch = (media: string) => (typeof window.matchMedia === 'function' ? window.matchMedia(media) : null)

/** Whether the screen matches a media query right now, e.g. '(min-width: 1100px)'. */
export function useScreen(media: string): boolean {
  const [matches, setMatches] = useState(() => watch(media)?.matches ?? false)
  useEffect(() => {
    const query = watch(media)
    if (!query) return
    const changed = () => setMatches(query.matches)
    query.addEventListener('change', changed)
    return () => query.removeEventListener('change', changed)
  }, [media])
  return matches
}
