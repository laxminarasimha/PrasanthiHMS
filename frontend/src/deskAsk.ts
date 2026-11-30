import type { Patient } from './types'

/**
 * What the top bar asks the front desk to open, sent along as the address's state: its New button (a new patient's
 * details), a patient found in its search (an appointment or a bill for them), or "add as a new patient" under the
 * search's results (the details, started with what was typed). `fresh` tells one asking from the next.
 */
export type DeskAsk = { fresh: number; found?: Patient; typed?: string }

let asked = 0

/** The state to navigate to the front desk with, for one asking. A counter, not the clock, tells them apart. */
export const deskAsk = (what: { found?: Patient; typed?: string } = {}): { state: DeskAsk } => ({ state: { fresh: ++asked, ...what } })
