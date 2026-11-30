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
 *
 * A long list worked through like a sheet (the pharmacy's inventory) uses useGridPane instead.
 */
export function useListCards(below = CARDS_BELOW) {
  const [box, setBox] = useState<HTMLElement | null>(null)
  const cards = useCards(box, below, true)
  return [setBox, cards] as const
}

/** Cards below `below`; with `spill`, also whenever the table would not fit its room. */
function useCards(box: HTMLElement | null, below: number, spill: boolean) {
  const [cards, setCards] = useState(false)
  const shownAsCards = useRef(false)
  const needed = useRef(0)
  useLayoutEffect(() => {
    if (!box) return
    const measure = () => {
      const room = box.getBoundingClientRect().width
      const table = box.querySelector('table')
      // Drawn as a table and wider than its room: that is the least room it needs.
      const wide = spill && table && !shownAsCards.current ? table.getBoundingClientRect().width : 0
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
  }, [box, below, spill])
  return cards
}

/**
 * A long list worked through like a sheet: its tools (search, filters, buttons) and its column headings stay in sight
 * under the top bar however far down it is read, and a table wider than its room scrolls sideways with the headings
 * moving along over their columns and the first column (the name) staying put (live test 2026-11-30: the inventory's
 * filters and headings went out of sight while scrolling).
 *
 * The tools stick under the top bar as the page scrolls. The table sits in a pane as tall as the screen below them,
 * which scrolls its own rows, and its headings stick to the pane's top. Until the page has brought the pane up to the
 * tools, the pane does not scroll its rows, so the wheel or a finger moves the page first and the list never scrolls
 * half out of sight; once there, the rows scroll in the pane, its sideways scroll bar in sight at the foot of the screen.
 * Below CARDS_BELOW the list is cards, as other lists are, and the page scrolls. The tools still stick under the top
 * bar ("list-tools narrow"); the screen puts only what must stay in sight in them, since a phone has little height.
 *
 *   const { tools, pane, cards, live } = useGridPane()
 *   <div ref={tools} className={cards ? 'list-tools narrow' : 'list-tools'}>…</div>
 *   <div ref={pane} className={`table-wrap ${cards ? 'as-cards' : `grid-pane${live ? ' live' : ''}`}`}>
 */
export function useGridPane(below = CARDS_BELOW) {
  const [pane, setPane] = useState<HTMLElement | null>(null)
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const cards = useCards(pane, below, false)
  const [live, setLive] = useState(false)
  // As cards the tools still stick under the top bar (in less height: the screen decides what they hold). The pane is
  // told their height, so a card brought into view by the keyboard stops below them, not under them.
  useLayoutEffect(() => {
    if (!pane || !tools || !cards) return
    const measure = () => pane.style.setProperty('--tools-h', `${Math.round(tools.getBoundingClientRect().height)}px`)
    measure()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(tools)
    return () => watch?.disconnect()
  }, [pane, tools, cards])
  useLayoutEffect(() => {
    if (!pane || !tools || cards) return
    const check = () => {
      // Where the top bar ends (one row or two, the phone's notch): the tools stick just under it.
      const bar = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0
      const high = tools.getBoundingClientRect().height
      const top = pane.getBoundingClientRect().top
      pane.style.setProperty('--tools-h', `${Math.round(high)}px`)
      // A turn of the wheel can carry the page past the point where the pane meets the tools, so its top slips under
      // them: its headings then stick that much lower, just under the tools, never hidden behind them.
      pane.style.setProperty('--head-at', `${Math.max(0, Math.round(bar + high - top))}px`)
      setLive(top <= bar + high + 2)
    }
    check()
    window.addEventListener('scroll', check, { passive: true })
    window.addEventListener('resize', check)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(check)
    watch?.observe(tools)
    return () => {
      window.removeEventListener('scroll', check)
      window.removeEventListener('resize', check)
      watch?.disconnect()
    }
  }, [pane, tools, cards])
  return { pane: setPane, tools: setTools, cards, live: live && !cards }
}
