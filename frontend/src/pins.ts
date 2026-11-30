import { useCallback, useState } from 'react'

/** The most modules a person keeps beside the module button. */
export const MOST_PINS = 3

const key = (userId: number) => `hms_pins_${userId}`

const read = (userId: number | undefined): string[] => {
  if (!userId) return []
  try {
    const kept = JSON.parse(localStorage.getItem(key(userId)) ?? '[]')
    return Array.isArray(kept) ? kept.filter((k) => typeof k === 'string').slice(0, MOST_PINS) : []
  } catch {
    return []
  }
}

/**
 * The modules a person pinned beside the module button, for one press instead of two: theirs alone, remembered on
 * this computer. Someone who works in many modules (a doctor, an admin) pins the two or three they move between.
 */
export function usePins(userId: number | undefined): [string[], (next: string[]) => void] {
  const [pins, setPins] = useState(() => read(userId))
  const keep = useCallback(
    (next: string[]) => {
      const most = next.slice(-MOST_PINS)
      setPins(most)
      try {
        if (userId) localStorage.setItem(key(userId), JSON.stringify(most))
      } catch {
        // Without storage the pins last until the page is loaded again.
      }
    },
    [userId],
  )
  return [pins, keep]
}
