import { dayLabel } from './marPrint'
import { atWords, byDay, enteredWords, fullDay, hm, oldestFirst } from './nursingPrint'
import type { DmBlock, SugarInsulin, SugarRow } from './nursingTypes'

/*
 * The diabetic chart laid out for paper, as the booklet's page has it: "DM since" and the drugs the patient is on,
 * read live from the health summary and said to be from there, then the log of each sugar or urine reading with the
 * insulin given on it. A reading and a dose share a row only when the server linked them (the dose was recorded on
 * that reading): they are never paired by a nearby time. Only an order the doctor marked insulin is called insulin; an
 * older order whose dose is decided at each time prints under its own name, said to be not marked insulin, and so does
 * any other medicine recorded at a sugar round. No dose is ever worked out or suggested.
 */

/** The booklet's drug table has five lines to write on when the health summary lists no regular medicine. */
export const DRUG_LINES = 5

export type DmPrint = {
  /** The health summary could not be read by the login printing: the block is left for the pen, and says so. */
  hidden: boolean
  /** "Type 2 diabetes, since 2018", or null: a line to write on. */
  since: string | null
  /** Where it was read from: "From the health summary, last changed 12 Mar 2025 by Dr Sample". */
  sinceFrom: string | null
  /** Each regular medicine as written, its detail across Dose / Route / Frequency; none: the booklet's lines to write. */
  drugs: { key: string; name: string; since: string | null; detail: string; changed: string | null }[]
}

export type SugarPrintRow = {
  key: string
  /** The row's day, "YYYY-MM-DD", which its group is. */
  day: string
  /** "29 Nov". */
  date: string
  /** "06:00". */
  time: string
  /** "entered 10:40". */
  marks: string[]
  urineSugar: string
  urineKetones: string
  /** The meter's number, or its HI or LO as it showed it (bold). */
  grbs: string
  grbsMark: boolean
  insulin: string
  /** "dose decided at each time, not marked insulin" (an older order), or "not marked insulin" (another medicine). */
  insulinNote: string | null
  dose: string
  /** Not given or refused: ringed, with its reason under it. */
  omitted: boolean
  doseNote: string | null
  /** When the dose was given, "at 06:40", when that is not the row's own time (a dose recorded on a reading taken earlier). */
  doseAt: string | null
  /** "GRBS: Sample Nurse A · SC · Sample Nurse B", or the reading's recorder alone. */
  sign: string
  /** Under the row, small: an insulin infusion running at the reading, the reading's note. */
  lines: string[]
}

export type SugarPrint = { dm: DmPrint; days: { date: string; rows: SugarPrintRow[] }[] }

const changedWords = (item: { changed_at?: string | null; changed_by?: string | null }) =>
  item.changed_at ? `last changed ${fullDay(item.changed_at)}${item.changed_by ? ` by ${item.changed_by}` : ''}` : null

/** "DM since" and the drugs, as the health summary has them now. `dm` null: this login may not read it. */
export function dmPrint(dm: DmBlock | null): DmPrint {
  if (!dm) return { hidden: true, since: null, sinceFrom: null, drugs: [] }
  const since = dm.since
  const changed = since ? changedWords(since) : null
  return {
    hidden: false,
    since: since ? `${since.title}${since.since && since.since.trim() ? `, since ${since.since.trim()}` : ''}` : null,
    sinceFrom: since ? `From the health summary${changed ? `, ${changed}` : ''}` : null,
    drugs: dm.home.map((drug, i) => ({ key: `h${i}`, name: drug.title, since: drug.since && drug.since.trim() ? `since ${drug.since.trim()}` : null, detail: drug.detail ?? '', changed: changedWords(drug) })),
  }
}

function doseOf(dose: SugarInsulin): { dose: string; omitted: boolean; note: string | null } {
  const remarks = dose.remarks && dose.remarks.trim() ? dose.remarks.trim() : null
  if (dose.status === 'held') return { dose: 'Not given', omitted: true, note: remarks }
  if (dose.status === 'refused') return { dose: 'Refused', omitted: true, note: remarks }
  return { dose: (dose.dose_given && dose.dose_given.trim()) || dose.dose || '', omitted: false, note: remarks }
}

/** The log of the days to print, oldest first. `rows` are already kept to those days. */
export function sugarPrint(rows: SugarRow[]): SugarPrintRow[] {
  const out: SugarPrintRow[] = []
  oldestFirst(rows, (r) => r.at, (r) => r.vital_id ?? 0).forEach((row, index) => {
    const reading = row.vital_id !== null
    const lines: string[] = []
    for (const drip of row.drips ?? []) {
      const named = (row.drips ?? []).length > 1 ? ` (${drip.title})` : ''
      lines.push(`Insulin infusion running${named}${drip.rate ? ` · ${drip.rate}` : ''} since ${atWords(drip.since, row.at)}${drip.by ? `, ${drip.by.name}` : ''}`)
    }
    if (row.notes && row.notes.trim()) lines.push(row.notes.trim())
    const readingCells = {
      urineSugar: row.urine_sugar ?? '',
      urineKetones: row.urine_ketones ?? '',
      grbs: row.grbs !== null ? String(row.grbs) : (row.grbs_mark ?? ''),
      grbsMark: row.grbs === null && row.grbs_mark !== null,
    }
    const recorder = row.by?.name ?? 'Not known'
    const marks = row.late && row.entered_at ? [enteredWords(row.at, row.entered_at)] : []
    const doses = oldestFirst(row.insulin, (d) => d.at, (d) => d.dose_id)
    if (doses.length === 0) {
      out.push({ key: `r${index}`, day: row.at.slice(0, 10), date: dayLabel(row.at), time: hm(row.at), marks, ...readingCells, insulin: '', insulinNote: null, dose: '', omitted: false, doseNote: null, doseAt: null, sign: reading ? recorder : '', lines })
      return
    }
    // Two doses on one reading print as two rows, the reading on the first.
    doses.forEach((dose, i) => {
      const given = doseOf(dose)
      const signed = [dose.route && dose.route.trim() ? dose.route.trim() : '', dose.given_by?.name ?? 'Not known'].filter(Boolean).join(' · ')
      const first = i === 0
      const at = first ? row.at : dose.at
      out.push({
        key: `r${index}-${dose.dose_id}`,
        day: at.slice(0, 10),
        date: dayLabel(at),
        time: hm(at),
        marks: first ? marks : [],
        ...(first ? readingCells : { urineSugar: '', urineKetones: '', grbs: '', grbsMark: false }),
        insulin: dose.title,
        insulinNote: dose.group === 'not_marked' ? 'dose decided at each time, not marked insulin' : dose.group === 'other' ? 'not marked insulin' : null,
        dose: given.dose,
        omitted: given.omitted,
        doseNote: given.note,
        // Every entry carries its own time: a dose recorded on a reading taken earlier says when it was given.
        doseAt: dose.at === at ? null : `at ${dose.at.slice(0, 10) === at.slice(0, 10) ? hm(dose.at) : `${dayLabel(dose.at)} ${hm(dose.at)}`}`,
        sign: first && reading ? `GRBS: ${recorder} · ${signed}` : signed,
        lines: first ? lines : [],
      })
    })
  })
  return out
}

/** The whole sheet: the health summary's block, and the log a group a day. */
export function diabeticPrint(dm: DmBlock | null, rows: SugarRow[]): SugarPrint {
  return { dm: dmPrint(dm), days: byDay(sugarPrint(rows), (row) => row.day) }
}
