import { createContext, useContext } from 'react'

/**
 * The place in the top bar where the open module shows its own pages (Day list, All bills… on the front desk). The
 * page frame provides it on a computer's screen; a module's row of tabs then draws itself there instead of in a second
 * bar under it (the owner, 2026-11-30: the modules themselves fold into one button, and the top bar is the module's).
 * On a phone, and wherever a screen is drawn without the frame (the tests), there is none and the tabs stay in place.
 */
export const TopSlot = createContext<HTMLElement | null>(null)

export const useTopSlot = () => useContext(TopSlot)
