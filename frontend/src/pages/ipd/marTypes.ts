/**
 * The medicine chart (medication administration record) as the server sends it: the contract between the backend's
 * DoseSlots and every screen and print that shows it. Times are the server's local time as "YYYY-MM-DD HH:mm", dates
 * "YYYY-MM-DD", chart columns "HH:mm". Nothing here works out what is due: the server does, and screens only move a
 * cell forward by the clock (upcoming → due → overdue → missed) at the times the server gave.
 *
 * The nursing chart's fields (a bottle's rate, end and volume, an order given as an infusion or marked insulin, a
 * running bottle on a cell or a Ward bed, a bed's nursing lines) are optional: a server one release behind sends none.
 */

import type { InfusionSide, RateEntry, StoppedBottle, WardNursing } from './nursingTypes'

export type MarWho = { id: number; name: string } | null

export type MarDose = {
  id: number
  given_at: string
  status: 'given' | 'held' | 'refused'
  remarks: string | null
  dose_given: string | null
  slot: string | null
  slot_on: string | null
  /** Written without a slot (before the medicine chart, or by a page not refreshed); filed in this cell on reading. Never stored. */
  placed: boolean
  giver: MarWho
  given_by: number | null
  /** Local "YYYY-MM-DD HH:mm", formatted by the server. */
  created_at: string
  /** This login may remove it now: its own entry, made today; never while an intake entry links it. */
  removable: boolean
  /** A bottle (a dose of an order given as an infusion): the rate it was started at, its later changes, its end and volume. */
  rate?: string | null
  rates?: RateEntry[]
  ended_at?: string | null
  ender?: MarWho
  volume_ml?: number | null
  /** The intake entry it was added to. */
  intake_id?: number | null
  /** The sugar reading an insulin dose was decided on. */
  vital_id?: number | null
  /** By the ender, on the day the end was entered, with no intake row, or one the ender made that day (end_takes_intake). */
  end_removable?: boolean
  /** Taking the end back takes its intake entry too (DELETE …/end with with_intake): asked first. */
  end_takes_intake?: boolean
  /** Ended, not linked, the case open or the bottle ended by the discharge. */
  intake_addable?: boolean
}

/**
 * What a cell says. `stopped`: a time of a stopped order, at or after the stop, kept on the chart only because its due
 * hour began before the stop, and holding nothing. No dose was owed at it: never asked, never missed, and printed "–"
 * as a time with no dose. A dose given before the stop can still be written up in it (up to window_to, the stop), and
 * the cell then reads done or not given like any other. Final: chase_until is null.
 */
export type MarState = 'upcoming' | 'due' | 'overdue' | 'missed' | 'done' | 'not_given' | 'covered' | 'stopped'

export type MarCell = {
  /** "HH:mm", or "STAT". */
  slot: string
  at: string
  due_from: string
  late_from: string
  /** The earliest given_at this cell takes; a tap is offered from then. */
  reach_from: string
  /** The latest given_at this cell takes. */
  window_to: string
  /** When an unrecorded cell stops being asked and reads missed; null = final, never moved by the clock. */
  chase_until: string | null
  state: MarState
  /** This cell's own entries only; a covering dose is never copied in. */
  doses: MarDose[]
  covered_by: { dose_id: number; at: string; slot: string | null; slot_on: string | null } | null
  /** The same medicine given under another order near this time. */
  other_order_dose: { at: string; order_id: number; title: string } | null
  /** A time held off (covered) while a bottle of this order runs: "Running since 9:00 AM". */
  running?: boolean
  /** An earlier bottle of this order still recorded as running when this time is asked: "check it". */
  open_bottle?: { dose_id: number; at: string } | null
}

export type MarRow = { order_id: number; cells: Record<string, MarCell>; stat: MarCell | null; prn: MarDose[]; other: MarDose[] }

export type MarDay = { date: string; rows: MarRow[] }

export type MarLastGiven = { dose_id: number; at: string; by: string | null; slot: string | null; slot_on: string | null; order_id: number; other_title: string | null }

export type MarOrder = {
  id: number
  title: string
  dose: string | null
  route: string | null
  frequency: string | null
  instructions: string | null
  started_at: string
  stopped_at: string | null
  timing: 'times' | 'prn' | 'stat' | 'unset'
  ticks: string[]
  ticks_from: 'order' | 'word' | null
  /** A given dose needs "why": as-needed orders only. */
  reason_needed: boolean
  /** The order's first cell, for the form's "First dose 10 PM today". */
  first_at: string | null
  /** Over the whole stay: the latest given dose of this medicine (this order, or another with the same name: other_title set). */
  last_given: MarLastGiven | null
  /** Given doses of this order in the 24 hours before Mar.now. */
  given_24h: number
  /** Display only, for an order with no set times written as N hourly. Never due. */
  about_next: string | null
  /** planned_stop_on, when it is before today and the order still runs. */
  course_ended_on: string | null
  planned_stop_on: string | null
  dose_each_time: boolean
  /** Given as an infusion, as the doctor marked it; null on an order that is not, or one written before. */
  infusion?: InfusionSide | null
  /** Marked insulin by the doctor; null when not said (an older order). */
  insulin?: boolean | null
  orderer: MarWho
  stopper: MarWho
  telephone: { doctor: MarWho; confirmed_at: string | null; confirmer: MarWho } | null
}

export type MarWord = { key: string; label: string; frequency: string; ticks: string[]; prn?: boolean; stat?: boolean }

export type Mar = {
  now: string
  from: string
  to: string
  /** Admission date .. discharge date, or today. */
  stay: { from: string; to: string }
  /** The case is admitted. */
  open: boolean
  columns: string[]
  orders: MarOrder[]
  /** Oldest first. */
  days: MarDay[]
  words: MarWord[]
  /** Who may be named on a telephone order. */
  doctors: { id: number; name: string }[]
}

export type WardItem = {
  order_id: number
  title: string
  /** Null for a dose decided at each time. */
  dose: string | null
  route: string | null
  slot: string
  day: string
  at: string
  due_from: string
  late_from: string
  chase_until: string
  /** not_given: a STAT held, still listed. */
  state: 'due' | 'overdue' | 'not_given'
  dose_each_time: boolean
  /** The held STAT's reason. */
  remarks: string | null
  last_given_at: string | null
  other_order_dose: { at: string; order_id: number; title: string } | null
  course_ended_on: string | null
  /** The orderer, or the doctor a telephone order came from. */
  ordered_by: string | null
  /** An earlier bottle of this order still recorded as running: "(the 9:00 AM bottle is still recorded as running: check it)". */
  open_bottle?: { dose_id: number; at: string } | null
}

export type WardUntimed = {
  order_id: number
  title: string
  frequency: string | null
  last_given_at: string | null
  about_next: string | null
  /** An infusion order with no set times whose bottle runs: since when. Present only while it runs. */
  running_since?: string | null
  /**
   * running_since + AdmissionDose::UNENDED_CHECK_HOURS: from then the line reads "No end recorded since 28 Nov 10:30 AM
   * (26 h): check it", pressing, on the Ward card and in To do alike (moved by the clock at this time, as itemAt moves
   * a medicine's). Present only while the bottle runs.
   */
  check_from?: string | null
}

export type WardBed = {
  admission_id: number
  ipd_no: string
  admitted_at: string
  bed: { ward: string; room: string | null; bed_no: string } | null
  patient: { id: number; title: string | null; name: string; age_label: string | null; gender: string | null; allergies: string | null }
  doctor: { id: number; name: string } | null
  stat: WardItem[]
  overdue: WardItem[]
  due: WardItem[]
  untimed: WardUntimed[]
  /** "YYYY-MM-DD HH:mm" */
  next: string | null
  to_confirm: number
  /** This bed's medicines could not be worked out; its lists are empty. */
  failed: boolean
  /** The bottles of stopped orders still running: "take it down, then record Finished". Present only when there is one. */
  bottles_stopped?: StoppedBottle[]
  /** Vitals, fall risk and handover. */
  nursing?: WardNursing
}

/** Beds come sorted by the server and are shown in that order. */
export type Ward = { now: string; columns: string[]; beds: WardBed[] }

export type MedicineTimesSave = { od: string[]; bd: string[]; tds: string[]; qid: string[]; morning: string; afternoon: string; night: string }

export type MedicineTimes = MedicineTimesSave & {
  columns: string[]
  due_before_minutes: number
  late_after_minutes: number
  stat_late_after_minutes: number
  /** The words that follow each row, from the server's word table. */
  follows: Record<keyof MedicineTimesSave, string[]>
  /** The day the saved ticks start for older orders; null when already in force. */
  from: string | null
  /** The ticks in force until then. */
  before: MedicineTimesSave | null
  /** Running medicine orders whose times come from a word. */
  older_running: number
}

export type OrderBody = {
  kind: 'medicine' | 'instruction'
  title: string
  dose?: string | null
  route?: string | null
  frequency?: string | null
  instructions?: string | null
  slots?: string[]
  prn?: boolean
  stat?: boolean
  planned_stop_on?: string
  dose_each_time?: boolean
  telephone_doctor_id?: number
  /** Given as an infusion: fluid (a bottle of IV fluid) or drug (a medicine run in). */
  infusion?: InfusionSide | null
  /** Shows on the diabetic chart. Set by the doctor, or on a telephone order; never guessed from the name. */
  insulin?: boolean | null
}

export type DoseBody = {
  status: 'given' | 'held' | 'refused'
  remarks?: string | null
  slot?: string
  slot_on?: string
  given_at?: string
  dose_given?: string
  confirm_repeat?: boolean
  /** A bottle started: its rate as set ("100 ml/hr"), never filled in for the nurse. */
  rate?: string | null
  /** A medicine run in, given and finished in one entry. */
  ended_at?: string | null
}

export const ORDER_ERROR_KEYS = ['title', 'kind', 'dose', 'frequency', 'slots', 'prn', 'stat', 'planned_stop_on', 'dose_each_time', 'telephone_doctor_id', 'infusion', 'insulin', 'admission'] as const
export const DOSE_ERROR_KEYS = ['slot', 'given_at', 'status', 'remarks', 'dose_given', 'confirm_repeat', 'rate', 'ended_at', 'order', 'admission'] as const
// Confirm answers errors on 'order'; removing a dose on 'entry'; PUT medicine-times on 'od', 'bd', 'tds', 'qid', 'morning', 'afternoon', 'night' (never 'bd.1').

export type MarAction = 'give_now' | 'give_at' | 'give_early' | 'not_given' | 'record_another' | 'record_anyway' | 'remove'
export type ActionsFor = (cell: MarCell, order: MarOrder, nowMs: number) => { prompt: string | null; actions: MarAction[]; enter: MarAction | null }

const TITLES = ['dr', 'mr', 'mrs', 'ms', 'miss', 'sr', 'sister', 'prof']

/**
 * The initials a recorder is known by on the chart and its key: the first letters of the first and last words of the
 * name, a title such as Dr or Sr left out ("Dr. Sample Doctor" → "SD", "Lakshmi" → "L"). Clashes are told apart by the
 * key, not here.
 */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '')
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z.]/g, ''))
    .filter((w) => w !== '' && TITLES.indexOf(w.replace(/\./g, '').toLowerCase()) === -1)
  const letter = (w: string) => (w.match(/[A-Za-z]/) ?? [''])[0].toUpperCase()
  if (words.length === 0) return '?'
  if (words.length === 1) return letter(words[0]) || '?'
  return letter(words[0]) + letter(words[words.length - 1])
}
