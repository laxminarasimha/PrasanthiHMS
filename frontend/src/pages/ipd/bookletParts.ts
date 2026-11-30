import type { Paper } from '../../printPaper'
import type { Admission, AdmissionNote, DischargeSummary, LabOrder } from '../../types'
import type { Chart } from './IpdChartPrint'
import type { Mar } from './marTypes'
import { fluidDayEnd, nextDate } from './nursingPrint'
import type { InfusionRow, MorseScore, PainRow, Rounds, SugarRow } from './nursingTypes'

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
 * The parts of the case sheet that exist so far, in the booklet's order: the pain scale and the fall-risk score after
 * the admission pages (they share the booklet's page), the notes and the lab reports, the chart, then the nurse's own
 * pages as the booklet has them (diabetic, TPR and intake / output, IV fluids, nurse notes), the discharge summary,
 * the medication administration record, as on the booklet's last page, and the hospital's own papers last.
 */
export type PartKey = 'admission' | 'pain' | 'morse' | 'notes' | 'lab' | 'chart' | 'diabetic' | 'tpr' | 'iv' | 'nursing' | 'summary' | 'mar' | 'papers'
export const PART_ORDER: PartKey[] = ['admission', 'pain', 'morse', 'notes', 'lab', 'chart', 'diabetic', 'tpr', 'iv', 'nursing', 'summary', 'mar', 'papers']
export const PART_LABEL: Record<PartKey, string> = {
  admission: 'Admission pages',
  pain: 'Pain assessment',
  morse: 'Fall risk (Morse)',
  notes: 'Notes',
  lab: 'Lab reports',
  chart: 'Chart: observations, medicines, intake and output',
  diabetic: 'Diabetic chart',
  tpr: 'TPR and intake / output',
  iv: 'IV fluid infusion chart',
  nursing: 'Nurse notes and handover',
  summary: 'Discharge summary',
  mar: 'Medication administration record',
  papers: 'Certificates, letters and forms',
}

/**
 * Each part named inside a sentence ("Nothing on these days: …", "Still loading: …"): the label as it reads there,
 * its capitals kept where they are a name (TPR, IV, Morse), never the label lowercased whole.
 */
export const PART_WORDS: Record<PartKey, string> = {
  admission: 'admission pages',
  pain: 'pain assessment',
  morse: 'fall risk (Morse)',
  notes: 'notes',
  lab: 'lab reports',
  chart: 'chart: observations, medicines, intake and output',
  diabetic: 'diabetic chart',
  tpr: 'TPR and intake / output',
  iv: 'IV fluid infusion chart',
  nursing: 'nurse notes and handover',
  summary: 'discharge summary',
  mar: 'medication administration record',
  papers: 'certificates, letters and forms',
}

/** The parts read under the bedside chart's own rule: for those who chart or may read clinical records. */
export const CHART_RULE_PARTS: PartKey[] = ['pain', 'morse', 'chart', 'diabetic', 'tpr', 'iv', 'mar']

/** One part of the case sheet as the server describes it: whether it has anything, and whether this login may read it. */
export type BookletPart = { ready: boolean; readable: boolean }
/** What GET /ipd/admissions/{id}/booklet answers: the parts of the case sheet and the days of the stay. */
export type BookletContents = {
  parts: {
    admission: BookletPart
    /** `count`: the pain scores of the stay. */
    pain: BookletPart & { count: number }
    /** `count`: the fall-risk (Morse) scores. */
    morse: BookletPart & { count: number }
    notes: BookletPart & { count: number }
    lab: BookletPart & { orders: number[] }
    chart: BookletPart & { count: number }
    /** `count`: the sugar and urine readings and the insulin doses. */
    diabetic: BookletPart & { count: number }
    /** `count`: the observations of the rounds and the intake and output entries. */
    tpr: BookletPart & { count: number }
    /** `count`: the bottles and runs started. */
    iv: BookletPart & { count: number }
    /** `count`: the nursing notes. */
    nursing: BookletPart & { count: number }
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
  pain: { ready: false, readable: false, count: 0 },
  morse: { ready: false, readable: false, count: 0 },
  notes: { ready: false, readable: false, count: 0 },
  lab: { ready: false, readable: false, orders: [] },
  chart: { ready: false, readable: false, count: 0 },
  diabetic: { ready: false, readable: false, count: 0 },
  tpr: { ready: false, readable: false, count: 0 },
  iv: { ready: false, readable: false, count: 0 },
  nursing: { ready: false, readable: false, count: 0 },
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
    parts: {
      admission: part('admission'),
      pain: part('pain'),
      morse: part('morse'),
      notes: part('notes'),
      lab: part('lab'),
      chart: part('chart'),
      diabetic: part('diabetic'),
      tpr: part('tpr'),
      iv: part('iv'),
      nursing: part('nursing'),
      summary: part('summary'),
      mar: part('mar'),
      papers: part('papers'),
    },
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

/** How tall, in screen pixels, the writing room of one A4 page is on this paper. */
const pagePx = (paper: Pick<Paper, 'letterhead' | 'top' | 'bottom'>) => ((297 - (paper.letterhead ? paper.top + paper.bottom : 2 * PLAIN_MARGIN_MM)) * 96) / 25.4

/** About how many A4 sheets a part this tall on screen takes, with the room the paper leaves for writing. */
export function sheetsFor(heightPx: number, paper: Pick<Paper, 'letterhead' | 'top' | 'bottom'>): number {
  if (heightPx <= 0) return 0
  return Math.max(1, Math.ceil(heightPx / pagePx(paper)))
}

/**
 * A ruled log of a nursing page as measured on screen: its heading rows, which print again at the top of every page it
 * runs on, and its groups, each kept whole on one page where it fits (a day of the log, or a nurse note).
 */
export type MeasuredLog = { head: number; groups: number[] }

/**
 * About how many A4 sheets a page of ruled logs takes, laid out as the printer lays it out: `other` (whose sheet it
 * is, the headings, the scales) runs on as text before the logs; each log's heading rows print again at the top of
 * every page it reaches; a group that does not fit what is left of a page moves whole to the next, under the heading;
 * and one taller than a page runs on over as many as it needs. Counting the screen height alone leaves out the
 * repeated headings and the room left when a day moves on, about a page short in seven on a long stay.
 */
export function sheetsForGroups(other: number, logs: MeasuredLog[], paper: Pick<Paper, 'letterhead' | 'top' | 'bottom'>): number {
  const page = pagePx(paper)
  const rows = logs.reduce((sum, log) => sum + log.groups.length, 0)
  if (rows === 0) return sheetsFor(other + logs.reduce((sum, log) => sum + log.head, 0), paper)
  let pages = 1
  let used = 0
  const runOn = (height: number, top: number) => {
    // Text, or a group taller than a page: it fills what is left, then each next page under its heading rows.
    let rest = height
    while (used + rest > page) {
      rest -= Math.max(0, page - used)
      pages += 1
      used = top
    }
    used += rest
  }
  runOn(Math.max(0, other), 0)
  for (const log of logs) {
    // Heading rows taller than a page would never let a row in: such a log is counted by its height alone.
    const head = log.head < page ? log.head : 0
    log.groups.forEach((group, i) => {
      const need = (i === 0 ? head : 0) + group
      if (used + need <= page) {
        used += need
        return
      }
      if (used > head) {
        pages += 1
        used = head
      } else if (i === 0) used += head
      if (used + group <= page) used += group
      else runOn(group, head)
    })
  }
  return pages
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
 * The date of the fluid day an intake or output entry is in, by the server's rule: a day runs from its start to the
 * next start, the start itself excluded and the next included (an entry at 8:00 AM closes the day ending then), and
 * the first day starts at the admission itself. The chart lists only the days that hold an entry, each by its start,
 * so an entry is in the latest day that started before it, or in the first day when nothing started before it.
 */
export function fluidDateOf(at: string, days: { date: string; from?: string }[]): string | null {
  return fluidDayOf(at, days)?.date ?? null
}

/** The fluid day an entry is in, by fluidDateOf's rule: told apart by its start, as two days may share a date. */
export function fluidDayOf(at: string, days: { date: string; from?: string }[]): { date: string; from: string } | null {
  let found: { date: string; from: string } | null = null
  let first: { date: string; from: string } | null = null
  for (const { date, from } of days) {
    if (!from) continue
    if (from < at && (found === null || from > found.from)) found = { date, from }
    if (first === null || from < first.from) first = { date, from }
  }
  return found ?? first
}

/**
 * The chart of the chosen days. An order is kept while it ran on any of them (started by the last day and not stopped
 * before the first), with only the doses given on those days. Intake and output are kept by whole fluid days dated on
 * the chosen days, when the server names each day by its window (8 AM to 8 AM): the entries printed are then always
 * those the day totals printed add up. A server that does not, sends calendar days, and they are kept by their own
 * date. The TPR and intake / output chart also keeps the fluid day that holds the first day's early hours; while it
 * prints, the chart leaves intake and output to it.
 */
export function chartBetween(chart: Chart, from: string, to: string): Chart {
  // Days asked back to front hold nothing, as on every other part.
  if (from > to) return { ...chart, vitals: [], orders: [], fluids: [], fluid_days: [] }
  const byWindow = chart.fluid_days.length > 0 && chart.fluid_days.every((d) => Boolean(d.from))
  const opens = `${from} 00:00`
  // The fluid day that holds the first day's early hours (it started the day before): kept whole, with its total, when
  // something was charted in it on the first day, as the TPR sheet keeps it, so an entry at 3 AM is never lost.
  const early = byWindow ? fluidDayOf(opens, chart.fluid_days) : null
  const earlyKept = early !== null && early.from < opens && chart.fluids.some((f) => f.recorded_at >= opens && fluidDayOf(f.recorded_at, chart.fluid_days)?.from === early.from)
  const fluidKept = (at: string) => {
    const day = byWindow ? fluidDayOf(at, chart.fluid_days) : null
    if (day === null) return onDays(at, from, to)
    return (day.date >= from && day.date <= to) || (earlyKept && day.from === early?.from)
  }
  return {
    ...chart,
    vitals: chart.vitals.filter((v) => onDays(v.recorded_at, from, to)),
    orders: chart.orders
      .filter((o) => o.started_at.slice(0, 10) <= to && !(o.stopped_at && o.stopped_at.slice(0, 10) < from))
      .map((o) => ({ ...o, doses: o.doses.filter((d) => onDays(d.given_at, from, to)) })),
    fluids: chart.fluids.filter((f) => fluidKept(f.recorded_at)),
    fluid_days: chart.fluid_days.filter((d) => onDays(d.date, from, to) || (earlyKept && d.from === early?.from)),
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

/**
 * The TPR and intake / output chart of the chosen days: every fluid day (8 AM to 8 AM, the first from the admission)
 * that runs into them, from midnight of the first day chosen to midnight after the last, printed whole, so a day is
 * never cut and its total stays as the server sent it. A round of the first day before 8 AM belongs to the fluid day
 * before, as on paper, which then prints with it. The pain scores are kept by their own day.
 */
export function tprBetween(rounds: Rounds, from: string, to: string): Rounds {
  // Days asked back to front hold nothing, as on every other part.
  if (from > to) return { ...rounds, days: [], pain: [] }
  const opens = `${from} 00:00`
  const closes = `${nextDate(to)} 00:00`
  // A day runs from its start, left out, to the next start, kept (an entry at 8:00 AM closes the day ending then): it
  // runs into the days chosen when it starts before the midnight after the last and ends at or after the first's. A day
  // that started before the first day chosen comes only when something was charted in it on that day: never a whole
  // earlier day for the empty early hours of a day with nothing charted.
  const days = rounds.days.filter(
    (day) => day.from < closes && fluidDayEnd(day.from, rounds.day_starts) >= opens && (day.from >= opens || day.rows.some((row) => row.at >= opens)),
  )
  return { ...rounds, days, pain: painBetween(rounds.pain, from, to) }
}

/** The pain scores recorded on the chosen days. */
export const painBetween = (rows: PainRow[], from: string, to: string) => rows.filter((row) => onDays(row.at, from, to))

/** The fall-risk scores made on the chosen days. */
export const morseBetween = (scores: MorseScore[], from: string, to: string) => scores.filter((score) => onDays(score.scored_at, from, to))

/** The diabetic chart's readings and doses of the chosen days. */
export const sugarBetween = (rows: SugarRow[], from: string, to: string) => rows.filter((row) => onDays(row.at, from, to))

/**
 * The bottles and runs that went in on any of the chosen days: started by the last day, and not ended before the
 * first. One with no end recorded is kept for every day after its start. Days asked back to front hold nothing.
 */
export const ivBetween = (rows: InfusionRow[], from: string, to: string) =>
  from > to ? [] : rows.filter((row) => row.started_at.slice(0, 10) <= to && !(row.ended_at && row.ended_at.slice(0, 10) < from))

/** The nursing notes written on the chosen days: the nurse notes and handover sheet. */
export const nursingBetween = (notes: AdmissionNote[], from: string, to: string) => notesBetween(notes, from, to).filter((note) => note.kind === 'nursing')
