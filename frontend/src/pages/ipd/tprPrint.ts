import { initialsKey, initialsMap, recorderKey, recorderOf, type Recorder } from './marPrint'
import type { IoColumn, TprDay, TprFluid, TprRow } from './nursingTypes'
import { atWords, dateTime, enteredWords, fluidDayEnd, fullDay, ml, notCountedWords, oldestFirst, signedMl, windowWords } from './nursingPrint'

/*
 * The TPR and intake / output chart laid out for paper, from the server's rounds and nothing else: one row per round
 * in the booklet's 11 columns, a line starting each fluid day and its total ending it. The server files every entry in
 * its fluid day and row and adds up each day; this only lays them out. It adds up nothing of a day, and works nothing
 * out: a round's "Total in" is that round's own intake, as the nurse adds it on the booklet's page.
 */

export type TprColumn = 'when' | 'bp' | 'pulse' | 'resp' | 'temp' | 'spo2' | IoColumn | 'intake'

/**
 * The column heads as they print: each says what its column holds, with the booklet's own words small under it where
 * they differ (the owner, 30 Nov): "Total in" holds every intake, "Urine" the urine and "Other output" every other
 * output, where the booklet says "Total (IV+Oral/RT)", "Output" and "Total / Others".
 */
export const TPR_HEADS: { key: TprColumn; head: string; unit?: string; booklet?: string }[] = [
  { key: 'when', head: 'Date & Time' },
  { key: 'bp', head: 'BP', unit: 'mmHg' },
  { key: 'pulse', head: 'PR', unit: '/min' },
  { key: 'resp', head: 'RR', unit: '/min' },
  { key: 'temp', head: 'Temp', unit: '°F' },
  { key: 'spo2', head: 'SpO₂', unit: '%' },
  { key: 'iv', head: 'IV', unit: 'ml' },
  { key: 'oral_rt', head: 'Oral / RT', unit: 'ml' },
  { key: 'intake', head: 'Total in', unit: 'ml', booklet: 'Total (IV+Oral/RT)' },
  { key: 'output', head: 'Urine', unit: 'ml', booklet: 'Output' },
  { key: 'others', head: 'Other output', unit: 'ml', booklet: 'Total / Others' },
]

/** A cell of intake or output: its figure, and what it is made of, small under it, when that says more than the figure. */
export type TprCell = { value: string; parts: string | null }

export type TprPrintRow = {
  key: string
  /** "29 Nov 14:00". */
  when: string
  /** Who recorded the round, by initials: "SN", or "SN, AK" when two wrote parts of it. */
  by: string
  /** "entered 15:40", "after the discharge time". */
  marks: string[]
  bp: string
  pulse: string
  resp: string
  temp: string
  spo2: string
  iv: TprCell
  oral_rt: TprCell
  intake: TprCell
  output: TprCell
  others: TprCell
  /** The round's note and its entries' own notes, printed small across the row under it. */
  note: string | null
}

export type TprPrintDay = {
  key: string
  /** "29 Nov 2026 · 8:00 AM to 8:00 AM 30 Nov". */
  line: string
  rows: TprPrintRow[]
  /** The day's total, from the server: its words across the observations, each column's sum under its heading. */
  total: { words: string; iv: string; oral_rt: string; intake: TprCell; output: string; others: string }
  /** What the day's intake leaves out, in words, printed small under its total. */
  notCounted: string[]
}

export type TprPrint = { days: TprPrintDay[]; key: { initials: string; name: string }[] }

export type TprOptions = {
  /** The case sheet's initials (initialsMap); left out, this sheet's own. */
  labels?: Map<string, string>
  /** The case is still open: its last day is "so far". */
  open: boolean
  /** When a fluid day starts ("08:00"). */
  dayStarts: string
  /** The `from` of the stay's last fluid day with an entry, whatever days are printed. */
  lastFrom: string | null
  /** When the case was discharged, if it was. */
  dischargedAt: string | null
}

/** The kind each column holds first: an entry of another kind says what it is. Other output always does. */
const USUAL: Partial<Record<IoColumn, string>> = { iv: 'IV fluid', oral_rt: 'Oral', output: 'Urine' }

const amountWord = (f: TprFluid) => (f.direction === 'out' && f.amount_ml === 0 ? 'Nil' : ml(f.amount_ml))

/** A column's cell: the server's sum, "Nil" for an output of none, and its entries when the sum alone does not say what they were. */
function cellOf(row: TprRow, column: IoColumn): TprCell {
  const entries = row.fluids.filter((f) => f.column === column)
  const sum = row.io[column]
  if (entries.length === 0 && sum === undefined) return { value: '', parts: null }
  const total = sum ?? 0
  const value = total === 0 && entries.some((f) => f.direction === 'out') ? 'Nil' : ml(total)
  const telling = entries.length > 1 || entries.some((f) => f.dose_id !== null || f.kind !== USUAL[column])
  return { value, parts: telling ? entries.map((f) => `${amountWord(f)} ${f.dose_id !== null ? 'from a bottle' : f.kind}`).join(' + ') : null }
}

/**
 * The round's "Total in": every intake of the round, "Other" intake (and an older kind) with it and named, as the
 * owner asked (30 Nov). Only the round's own figures are added.
 */
function intakeOf(row: TprRow): TprCell {
  const intake = row.fluids.filter((f) => f.direction === 'in')
  if (intake.length === 0 && row.io.iv === undefined && row.io.oral_rt === undefined && !row.other_in) return { value: '', parts: null }
  const others = intake.filter((f) => f.column === null)
  return { value: ml((row.io.iv ?? 0) + (row.io.oral_rt ?? 0) + (row.other_in ?? 0)), parts: others.length > 0 ? `incl. ${others.map((f) => `${ml(f.amount_ml)} ${f.kind}`).join(' + ')}` : null }
}

/** Output in no column (a kind written before the columns): never in "Other output"'s figure, so named beside it. */
function othersOf(row: TprRow): TprCell {
  const cell = cellOf(row, 'others')
  const loose = row.fluids.filter((f) => f.direction === 'out' && f.column === null)
  if (loose.length === 0) return cell
  const named = `${loose.map((f) => `${amountWord(f)} ${f.kind}`).join(' + ')}, in no column`
  return { value: cell.value, parts: cell.parts ? `${cell.parts}; ${named}` : named }
}

const show = (n: number | null) => (n === null ? '' : String(n))

/** Everyone who recorded part of a round on the days printed. */
export const tprRecorders = (days: TprDay[]): Recorder[] => days.flatMap((day) => day.rows.flatMap((row) => row.by.map((who) => recorderOf(who))))

/** The chart laid out for paper. `days` are already kept to the days to print, whole fluid days. */
export function tprPrint(days: TprDay[], options: TprOptions): TprPrint {
  const shown = oldestFirst(days, (d) => d.from, () => 0).filter((day) => day.rows.length > 0)
  const people = tprRecorders(shown)
  const labels = options.labels ?? initialsMap(people)
  const initials = (row: TprRow) => [...new Set(row.by.map((who) => labels.get(recorderKey(recorderOf(who))) ?? '?'))].join(', ')

  const printed = shown.map((day): TprPrintDay => {
    const date = day.from.slice(0, 10)
    // A day that ran its full course is a 24-hour day, whatever its last entry; one cut short is the open case's
    // last day so far, the first day after the admission, or the day of the discharge.
    const whole = day.whole
    const soFar = !whole && options.open && day.from === options.lastFrom && day.to < fluidDayEnd(day.from, options.dayStarts)
    const discharged = !options.open && options.dischargedAt !== null && day.to === options.dischargedAt
    const window = soFar ? `${atWords(day.from, date)}, so far to ${atWords(day.to, date)}` : `${windowWords(day.from, day.to)}${discharged ? ', the discharge' : ''}`
    const totalsOf = day.totals
    const totalWords = whole ? '24-hour total' : soFar ? `Total so far, to ${atWords(day.to, date)}` : `Total, ${atWords(day.from)} to ${atWords(day.to, date)}`
    return {
      key: day.from,
      line: `${fullDay(day.from)} · ${window}`,
      rows: oldestFirst(day.rows, (r) => r.at, (r) => r.vital_id ?? 0).map((row, i) => {
        // The round's note, and an entry's own note the round's does not already carry (the server may fold them in).
        const own = (row.notes ?? '').trim()
        const entryNotes = row.fluids.filter((f) => f.notes && f.notes.trim() && !own.includes(f.notes.trim())).map((f) => `${f.kind}: ${(f.notes ?? '').trim()}`)
        const notes = [own, ...entryNotes].filter(Boolean)
        return {
          key: `${row.at}-${row.vital_id ?? 'f'}-${row.fluids.map((f) => f.id).join('.')}-${i}`,
          when: dateTime(row.at),
          by: initials(row),
          marks: [row.late ? enteredWords(row.at, row.entered_at) : '', row.after_discharge ? 'after the discharge time' : ''].filter(Boolean),
          bp: row.bp ?? '',
          pulse: show(row.pulse),
          resp: show(row.resp_rate),
          temp: show(row.temperature_f),
          spo2: show(row.spo2),
          iv: cellOf(row, 'iv'),
          oral_rt: cellOf(row, 'oral_rt'),
          intake: intakeOf(row),
          output: cellOf(row, 'output'),
          others: othersOf(row),
          note: notes.length > 0 ? notes.join(' · ') : null,
        }
      }),
      total: {
        words: `${totalWords} · in ${ml(totalsOf.intake)} · out ${ml(totalsOf.out)} · balance ${signedMl(totalsOf.balance)} ml`,
        iv: ml(totalsOf.iv),
        oral_rt: ml(totalsOf.oral_rt),
        intake: { value: ml(totalsOf.intake), parts: totalsOf.other_in > 0 ? `incl. ${ml(totalsOf.other_in)} other` : null },
        output: ml(totalsOf.output),
        others: ml(totalsOf.others),
      },
      notCounted: (day.not_counted ?? []).map((item) => notCountedWords(item, date)),
    }
  })

  return { days: printed, key: initialsKey(people, labels) }
}
