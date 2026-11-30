import { rupees } from '../../format'
import type { Admission } from '../../types'

/** Days the bed has been used so far, counting part of a day as a full day. */
export const stayDays = (from: string, to?: string | null) =>
  Math.max(1, Math.ceil(((to ? new Date(to.replace(' ', 'T')) : new Date()).getTime() - new Date(from.replace(' ', 'T')).getTime()) / 86400000))

/** What is owed, or what is held in advance, in a few words. */
export const dueWords = (due: number) => (due > 0 ? `${rupees(due)} due` : due < 0 ? `${rupees(-due)} advance` : 'Nothing due')

/** The High fall-risk pill: while the patient is admitted and the stay's latest Morse score is High; never for no score. */
export const highFall = (c: Admission | undefined) => Boolean(c && c.status === 'admitted' && c.fall_risk?.band === 'high')
