import { createContext } from 'react'

/**
 * Where a page's own bar is drawn: across the screen under the top bar. The page frame provides it on a computer's
 * screen; on a phone, and wherever a screen is drawn without the frame (the tests), there is none.
 */
export const BarSlot = createContext<HTMLElement | null>(null)
