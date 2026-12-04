import { createContext } from 'react'

/**
 * Where a page's own bar is drawn: across the screen under the top bar. The page frame provides it on a computer's
 * screen; on a phone, and wherever a screen is drawn without the frame (the tests), there is none.
 */
export const BarSlot = createContext<HTMLElement | null>(null)

/**
 * True for what is drawn inside the page's own bar on a computer. There a tool is a small sign with its name in the
 * hint, so the bar stays one short row (the owner, 2026-12-03, of the lab's bar: "convert it with a small action
 * button … so that it becomes little bit tightened and shorter"); anywhere else the same tool keeps its words.
 */
export const InBar = createContext(false)
