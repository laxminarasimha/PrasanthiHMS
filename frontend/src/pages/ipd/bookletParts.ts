import type { Paper } from '../../printPaper'
import type { Admission, AdmissionNote, DischargeSummary, LabOrder } from '../../types'
import type { Chart } from './IpdChartPrint'
import type { Mar } from './marTypes'

/** The heading of a printed discharge summary: a summary not yet approved says so on paper. */
export const summaryTitle = (s: Pick<DischargeSummary, 'approved_at'>) => `Discharge summary${s.approved_at ? '' : ' (draft, not yet approved)'}`

/**
 * The admission pages, as the booklet's own sheets: the cover with the patient particulars, the information record
 * with the payment declaration, and the general consent. Stage 4 puts the informed consent before the general
 * consent; Stage 5 adds the "For medical record use" block to the foot of the record.
 */
export const ADMISSION_SHEETS = ['cover', 'record', 'general'] as const
export type AdmissionSheetKey = (typeof ADMISSION_SHEETS)[number]

/**
 * The admission sheets this case prints. The general consent is left out only for a login that may not see the
 * admission papers, since its words come with them.
 */
export const admissionSheets = (a: Pick<Admission, 'papers'>): AdmissionSheetKey[] =>
  ADMISSION_SHEETS.filter((sheet) => sheet !== 'general' || Boolean(a.papers?.general || a.papers?.blank.general))

/** The heading printed at the top of an admission sheet. The general consent's is the hospital's own wording. */
export function sheetTitle(sheet: AdmissionSheetKey, a: Pick<Admission, 'papers'>): string {
  if (sheet === 'cover') return 'Admission booklet'
  if (sheet === 'record') return 'Patient information record'
  return a.papers?.general?.details.title || a.papers?.blank.general?.title || 'General consent'
}

/** The language an admission sheet's heading is printed in: the general consent's is that of the consent as issued. */
export const sheetLanguage = (sheet: AdmissionSheetKey, a: Pick<Admission, 'papers'>): 'en' | 'te' => (sheet === 'general' ? (a.papers?.general?.language ?? 'en') : 'en')

/**
 * The parts of the case sheet that exist so far, in the booklet's order: the medication administration record follows
 * the discharge summary, as on the booklet's last page, and the hospital's own papers come last.
 */
export type PartKey = 'admission' | 'notes' | 'lab' | 'chart' | 'summary' | 'mar' | 'papers'
export const PART_ORDER: PartKey[] = ['admission', 'notes', 'lab', 'chart', 'summary', 'mar', 'papers']
export const PART_LABEL: Record<PartKey, string> = {
  admission: 'Admission pages',
  notes: 'Notes',
  lab: 'Lab reports',
  chart: 'Chart: observations, medicines, intake and output',
  summary: 'Discharge summary',
  mar: 'Medication administration record',
  papers: 'Certificates, letters and forms',
}

/** One part of the case sheet as the server describes it: whether it has anything, and whether this login may read it. */
export type BookletPart = { ready: boolean; readable: boolean }
/** What GET /ipd/admissions/{id}/booklet answers: the parts of the case sheet and the days of the stay. */
export type BookletContents = {
  parts: {
    admission: BookletPart
    notes: BookletPart & { count: number }
    lab: BookletPart & { orders: number[] }
    chart: BookletPart & { count: number }
    summary: BookletPart & { approved: boolean }
    /** `count`: the medicine orders of the stay. */
    mar: BookletPart & { count: number }
    papers: BookletPart & { documents: number[]; forms: number[] }
  }
  stay: { from: string; to: string }
}

/** Every part as it reads when there is nothing in it to print and nothing this login may read. */
const EMPTY_PARTS: BookletContents['parts'] = {
  admission: { ready: false, readable: false },
  notes: { ready: false, readable: false, count: 0 },
  lab: { ready: false, readable: false, orders: [] },
  chart: { ready: false, readable: false, count: 0 },
  summary: { ready: false, readable: false, approved: false },
  mar: { ready: false, readable: false, count: 0 },
  papers: { ready: false, readable: false, documents: [], forms: [] },
}

/**
 * The contents with every part this page knows of. A part the server does not name yet (a server one release behind
 * the page, while a new release is being uploaded) reads as empty and unreadable: it is never ticked or asked for, and
 * nothing on the page reads a part that is not there.
 */
export function withEveryPart(contents: BookletContents): BookletContents {
  const sent: Partial<BookletContents['parts']> = contents.parts ?? {}
  const part = <K extends PartKey>(key: K): BookletContents['parts'][K] => sent[key] ?? EMPTY_PARTS[key]
  return {
    ...contents,
    parts: { admission: part('admission'), notes: part('notes'), lab: part('lab'), chart: part('chart'), summary: part('summary'), mar: part('mar'), papers: part('papers') },
  }
}

/**
 * The parts to print, always in the booklet's order. `asked` is the address's ?parts=: left out, every part that has
 * something and may be read; a list, those of them; empty, none. A part with nothing in it, one this login may not
 * read, or one the server did not name, is never chosen.
 */
export function chosenParts(asked: string | null, parts: BookletContents['parts']): PartKey[] {
  const sent: Partial<BookletContents['parts']> = parts
  const usable = PART_ORDER.filter((key) => Boolean(sent[key]?.ready && sent[key]?.readable))
  if (asked === null) return usable
  const wanted = asked.split(',').map((word) => word.trim())
  return usable.filter((key) => wanted.includes(key))
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A day asked for in the address, kept only when it is a YYYY-MM-DD date inside the stay; otherwise `fallback`. */
export const dayOf = (value: string | null, stay: BookletContents['stay'], fallback: string) => (value && DAY.test(value) && value >= stay.from && value <= stay.to ? value : fallback)

/** The margin Chrome leaves on plain paper when the page sets none. */
export const PLAIN_MARGIN_MM = 10

/** About how many A4 sheets a part this tall on screen takes, with the room the paper leaves for writing. */
export function sheetsFor(heightPx: number, paper: Pick<Paper, 'letterhead' | 'top' | 'bottom'>): number {
  if (heightPx <= 0) return 0
  const usableMm = 297 - (paper.letterhead ? paper.top + paper.bottom : 2 * PLAIN_MARGIN_MM)
  return Math.max(1, Math.ceil(heightPx / ((usableMm * 96) / 25.4)))
}

/** Whether a date or a time ("2026-11-24" or "2026-11-24 09:00") falls on one of the days from `from` to `to`. */
const onDays = (at: string, from: string, to: string) => {
  const day = at.slice(0, 10)
  return day >= from && day <= to
}

/** The notes written on the chosen days. */
export const notesBetween = (notes: AdmissionNote[], from: string, to: string) => notes.filter((n) => onDays(n.noted_at, from, to))

/** The lab orders made on the chosen days. */
export const labBetween = (orders: LabOrder[], from: string, to: string) => orders.filter((o) => onDays(o.ordered_at, from, to))

/**
 * The chart of the chosen days. An order is kept while it ran on any of them (started by the last day and not stopped
 * before the first), with only the doses given on those days.
 */
export function chartBetween(chart: Chart, from: string, to: string): Chart {
  return {
    ...chart,
    vitals: chart.vitals.filter((v) => onDays(v.recorded_at, from, to)),
    orders: chart.orders
      .filter((o) => o.started_at.slice(0, 10) <= to && !(o.stopped_at && o.stopped_at.slice(0, 10) < from))
      .map((o) => ({ ...o, doses: o.doses.filter((d) => onDays(d.given_at, from, to)) })),
    fluids: chart.fluids.filter((f) => onDays(f.recorded_at, from, to)),
    fluid_days: chart.fluid_days.filter((d) => onDays(d.date, from, to)),
  }
}

/**
 * The medication administration record of the chosen days. The server files each dose on the day of the chart time it
 * was given for (a 22:00 dose given after midnight stays on its evening), so days are kept by their own date, never by
 * when a dose was given. The medicines listed are those with a row on one of the days: the server gives an order a row
 * on every day it ran and on any day holding one of its entries, and a STAT only on its own day.
 */
export function marBetween(mar: Mar, from: string, to: string): Mar {
  const days = mar.days.filter((day) => day.date >= from && day.date <= to)
  const shown = new Set<number>()
  for (const day of days) for (const row of day.rows) shown.add(row.order_id)
  return { ...mar, days, orders: mar.orders.filter((o) => shown.has(o.id)) }
}
