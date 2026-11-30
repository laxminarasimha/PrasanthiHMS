import { bedName, rupees } from '../../format'
import type { Question } from '../../questions'
import type { Bed } from '../../types'

/**
 * Changing beds on the bed board. A patient picked up from their bed (or from "No bed assigned") and let go over a
 * free bed moves there; let go over another patient's bed, the two swap beds. Either way the app asks first.
 */

/** The patient being carried, as the board showed them when they were picked up. */
export type Carried = {
  caseId: number
  ipdNo: string
  name: string
  /** The bed the board showed them in; none for a patient waiting for a bed. */
  bed: Bed | null
  /** A day-care stay is charged a bed's day-care rate, where the bed has one. */
  dayCare: boolean
}

export type DropKind = 'move' | 'swap'

/**
 * What letting go over this bed would do: move the patient into a free bed, or swap them with the patient in it.
 * Nothing over the bed they are already in, over a bed switched off in Setup (no one may be put in it), or over a
 * patient's bed when the one carried has no bed to give them in return.
 */
export function dropKind(carried: Carried, bed: Bed): DropKind | null {
  if (carried.bed?.id === bed.id || !bed.is_active) return null
  const there = bed.current_admission
  if (!there) return 'move'
  // The lists were read a moment apart: the board may already show the carried patient in this bed.
  if (there.id === carried.caseId) return null
  return carried.bed ? 'swap' : null
}

/** What a bed is charged a day for a stay: a day-care stay pays the bed's day-care rate, where it has one (Bed::rateFor). */
const rateFor = (bed: Bed, dayCare: boolean) => (dayCare && bed.day_care_charge != null ? bed.day_care_charge : bed.daily_charge)

/**
 * "The new bed is ₹3,000 a day instead of ₹800." — for one patient, at their own rate (day care where it applies). Said
 * only when their rate changes, or for a first bed.
 */
function rateLine(who: string | null, to: Bed, from: Bed | null, dayCare: boolean): string | null {
  const now = rateFor(to, dayCare)
  const whose = who ? `${who}’s new bed` : 'The new bed'
  const kind = dayCare && to.day_care_charge != null ? ' (day care)' : ''
  if (!from) return now > 0 ? `${whose} is ${rupees(now)} a day${kind}.` : null
  const was = rateFor(from, dayCare)
  return now !== was ? `${whose} is ${rupees(now)} a day${kind} instead of ${rupees(was)}.` : null
}

const lines = (...parts: (string | null)[]) => parts.filter((p): p is string => Boolean(p)).join('\n')

/** The question asked before a patient is moved into a free bed. */
export function moveQuestion(carried: Carried, to: Bed): Question {
  return {
    title: `Move ${carried.name} to ${bedName(to)}?`,
    sub: `${carried.ipdNo} · ${carried.bed ? `now in ${bedName(carried.bed)}` : 'no bed assigned yet'}`,
    body: lines(carried.bed ? `${bedName(carried.bed)} becomes free.` : null, rateLine(null, to, carried.bed, carried.dayCare)),
    yes: `Move to ${bedName(to, false)}`,
    no: 'Cancel',
  }
}

/**
 * The question asked before two patients swap beds, each patient's new rate at their own rate (one may be day care).
 * The carried patient's own bed is always known here.
 */
export function swapQuestion(carried: Carried & { bed: Bed }, to: Bed, otherDayCare = false): Question {
  const other = to.current_admission?.patient.name ?? 'the patient there'
  return {
    title: `Swap the beds of ${carried.name} and ${other}?`,
    sub: `${carried.ipdNo} · ${to.current_admission?.ipd_no ?? ''}`,
    body: lines(
      `${carried.name} moves to ${bedName(to)}.`,
      `${other} moves to ${bedName(carried.bed)}.`,
      rateLine(carried.name, to, carried.bed, carried.dayCare),
      rateLine(other, carried.bed, to, otherDayCare),
    ),
    yes: 'Swap beds',
    no: 'Cancel',
  }
}

/** What the board says once the change is saved. */
export function movedWords(kind: DropKind, carried: Carried, to: Bed): string {
  return kind === 'move' ? `${carried.name} is now in ${bedName(to)}.` : `${carried.name} and ${to.current_admission?.patient.name ?? 'the other patient'} have swapped beds.`
}

/**
 * What the floating label under the finger or pointer says about the bed below it. A patient with no bed has none to
 * give in a swap, so is only ever shown the free beds.
 */
export function overWords(kind: DropKind | null, to: Bed | null, hasBed = true): string {
  if (!kind || !to) return hasBed ? 'Drop on a free bed, or on a patient to swap' : 'Drop on a free bed'
  return kind === 'move' ? `Move to ${bedName(to)}` : `Swap with ${to.current_admission?.patient.name ?? 'this patient'}`
}
