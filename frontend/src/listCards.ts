import { useLayoutEffect, useRef, useState } from 'react'

/**
 * Below this width a list's columns crowd together: names and test names break one word to a line and the buttons on
 * the right are cut off. The list is then shown as cards, one to a row of the table (see .as-cards in index.css).
 */
export const CARDS_BELOW = 760

/**
 * Whether a list is narrow enough to be shown as cards. It goes by the room the list itself has, not the screen's:
 * a list beside an open panel on a laptop is as narrow as one on a tablet. Measured before the page is drawn, so the
 * table does not flash up first, and again whenever the room changes (a panel opening, a phone turned on its side) or
 * the table grows (its rows arriving).
 *
 * As a table the list never scrolls sideways, so that its column headings can stay in sight under the top bar while
 * the page scrolls (.sticky-head). A table that would not fit its room, even above CARDS_BELOW, is shown as cards
 * too, and the width it needed is remembered: it comes back as a table once there is that much room.
 *
 *   const [listBox, cards] = useListCards()
 *   <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
 */
export function useListCards(below = CARDS_BELOW) {
  const [box, setBox] = useState<HTMLElement | null>(null)
  const [cards, setCards] = useState(false)
  const shownAsCards = useRef(false)
  const needed = useRef(0)
  useLayoutEffect(() => {
    if (!box) return
    const measure = () => {
      const room = box.getBoundingClientRect().width
      const table = box.querySelector('table')
      // Drawn as a table and wider than its room: that is the least room it needs.
      const wide = table && !shownAsCards.current ? table.getBoundingClientRect().width : 0
      if (wide > room + 1) needed.current = wide
      const next = room > 0 && room < Math.max(below, needed.current)
      shownAsCards.current = next
      setCards(next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const watch = new ResizeObserver(measure)
    watch.observe(box)
    const table = box.querySelector('table')
    if (table) watch.observe(table)
    return () => watch.disconnect()
  }, [box, below])
  return [setBox, cards] as const
}
