import { clock, fullName } from '../../format'
import type { Admission } from '../../types'
import type { Capped, Chart, ObservationsShown, Vital } from './IpdChartPrint'
import { dayLabel } from './marPrint'
import type { NotCounted } from './nursingTypes'

/*
 * What the nursing pages of the case sheet (pain, fall risk, diabetic, TPR and intake / output, IV, nurse notes) write
 * the same way: times and days, millilitres, the line that says whose sheet it is. Every time is the server's
 * "YYYY-MM-DD HH:mm", read as text and never by the device's clock, so a sheet reads the same whenever it is printed.
 */

/** "2026-11-29 14:00" → "14:00", the 24-hour time of the booklet's columns. */
export const hm = (at: string) => at.slice(11, 16)

/** "2026-11-29 14:00" → "29 Nov 14:00": every row of every nursing sheet carries its day, as the medicine record's do. */
export const dateTime = (at: string) => `${dayLabel(at)} ${hm(at)}`

/** "2026-11-29" → "29 Nov 2026", for the line that starts a day. */
export const fullDay = (at: string) => `${dayLabel(at)} ${at.slice(0, 4)}`

/** A time in words, "2:10 PM", with its day ("30 Nov 2:10 PM") when it is not on `day` ("YYYY-MM-DD"). */
export const atWords = (at: string, day?: string | null) => (day && at.slice(0, 10) === day.slice(0, 10) ? clock(at) : `${dayLabel(at)} ${clock(at)}`)

/** Millilitres as the booklet's columns read them: "1,450". */
export const ml = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** A balance with its sign: "+650", "-300", "0". */
export const signedMl = (n: number) => (n > 0 ? `+${ml(n)}` : n < 0 ? `-${ml(-n)}` : '0')

/**
 * A bottle a fluid day's intake leaves out, as the server lists it, in the words of the owner's answer (30 Nov): one
 * finished and not added to the intake, one finished with no volume, one still running ("counted when finished"). Its
 * time is said with its day when that is not `day`'s.
 */
export function notCountedWords(item: NotCounted, day: string): string {
  const when = atWords(item.at, day)
  if (item.why === 'running' && item.ended_at) {
    const ended = atWords(item.ended_at, day)
    return item.added ? `${item.title} running since ${when}, counted when it finished (${ended})` : `${item.title} running since ${when}, finished ${ended}, not added to intake`
  }
  if (item.why === 'running') return `${item.title} running since ${when}, counted when finished`
  if (item.why === 'no_volume') return `${item.title} finished ${when}, volume not recorded`
  return `${item.title} finished ${when}${item.volume_ml !== null ? `, ${ml(item.volume_ml)} ml` : ''}, not added to intake`
}

/** The booklet's long words, each with where it may break, with a hyphen, in a narrow printed cell (never elsewhere). */
const BREAKS: Record<string, string> = {
  Uncomfortable: 'Uncom\u00ADfortable',
  Noticeable: 'Notice\u00ADable',
  Ambulatory: 'Ambu\u00ADlatory',
  Transferring: 'Trans\u00ADferring',
  Secondary: 'Second\u00ADary',
  Diagnosis: 'Diag\u00ADnosis',
  Limitations: 'Limit\u00ADations',
}

/**
 * A narrow cell's words with soft hyphens in the booklet's long ones: "Ambu-latory" when the column is too narrow,
 * never "Ambulator y". A printer's Chrome may have no hyphenation dictionary, so the break points are given here.
 */
export const softHyphens = (text: string) => text.replace(/[A-Za-z]{9,}/g, (word) => BREAKS[word] ?? word)

/** When an entry made late was entered: "entered 10:40", or "entered 30 Nov 10:40" on another day than its own. */
export const enteredWords = (at: string, enteredAt: string) => `entered ${enteredAt.slice(0, 10) === at.slice(0, 10) ? hm(enteredAt) : dateTime(enteredAt)}`

const pad = (n: number) => String(n).padStart(2, '0')

/** The day after a "YYYY-MM-DD" date, worked out by the calendar, never by the device's clock. */
export function nextDate(date: string): string {
  const [y, m, d] = [Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10))]
  const inMonth = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
  if (d < inMonth) return `${y}-${pad(m)}-${pad(d + 1)}`
  if (m < 12) return `${y}-${pad(m + 1)}-01`
  return `${y + 1}-01-01`
}

/**
 * When the fluid day holding `from` ends: the first `starts` ("08:00") after it. A day that ends there ran its full
 * course; one that ends before (a discharge, or the hours charted so far) did not.
 */
export const fluidDayEnd = (from: string, starts: string) => (hm(from) < starts ? `${from.slice(0, 10)} ${starts}` : `${nextDate(from.slice(0, 10))} ${starts}`)

/** A time window in words: "8:00 AM to 8:00 AM 30 Nov", the end's day named when it is not the start's. */
export const windowWords = (from: string, to: string) => `${clock(from)} to ${clock(to)}${to.slice(0, 10) === from.slice(0, 10) ? '' : ` ${dayLabel(to)}`}`

/** The first line of a sheet's every printed page: the sheet, whose it is, and their numbers, as the booklet's running header. */
export const whoseLine = (sheet: string, a: Pick<Admission, 'patient' | 'ipd_no'>) => `${sheet} · ${fullName(a.patient)} · ${a.patient.uhid} · ${a.ipd_no}`

/** Oldest first, by a time and then by an id, whatever order the server sent. */
export const oldestFirst = <T,>(rows: T[], at: (row: T) => string, id: (row: T) => number) => [...rows].sort((x, y) => at(x).localeCompare(at(y)) || id(x) - id(y))

/** Rows already in order, in a group for each day ("YYYY-MM-DD"), so a day's rows are kept on one page where they fit. */
export function byDay<T>(rows: T[], dayOf: (row: T) => string): { date: string; rows: T[] }[] {
  const days: { date: string; rows: T[] }[] = []
  for (const row of rows) {
    const date = dayOf(row)
    const last = days[days.length - 1]
    if (last && last.date === date) last.rows.push(row)
    else days.push({ date, rows: [row] })
  }
  return days
}

// ---- The chart's own print (the "Inpatient chart" part), beside the nursing pages ----

/** A fluid day of the chart's list named by its window: "29 Nov, 2:00 AM to 8:00 AM", "29 Nov, 8:00 AM to 8:00 AM 30 Nov". */
export const fluidDayWords = (from: string, to?: string) => `${dayLabel(from)}, ${to ? windowWords(from, to) : `from ${clock(from)}`}`

/** A urine strip's reading in words, "Urine sugar ++ · ketones Nil", or '' when the urine was not tested. */
export function urineWords(v: Pick<Vital, 'urine_sugar' | 'urine_ketones'>): string {
  const sugar = v.urine_sugar ? `Urine sugar ${v.urine_sugar}` : ''
  const ketones = v.urine_ketones ? `${sugar ? 'ketones' : 'Urine ketones'} ${v.urine_ketones}` : ''
  return [sugar, ketones].filter(Boolean).join(' · ')
}

/** An observation that is a row of the diabetic chart: the meter's number, its HI or LO, or a urine check. */
export const hasSugar = (v: Pick<Vital, 'blood_sugar' | 'blood_sugar_mark' | 'urine_sugar' | 'urine_ketones'>) => v.blood_sugar !== null || Boolean(v.blood_sugar_mark) || urineWords(v) !== ''

/** An observation that carries a pain score. */
export const hasPain = (v: Pick<Vital, 'pain_score'>) => v.pain_score !== null

/** An observation that is a row of the TPR chart: it carries a temperature, pulse, BP, breathing rate or SpO₂. */
export const hasTpr = (v: Pick<Vital, 'temperature_f' | 'pulse' | 'bp_systolic' | 'bp_diastolic' | 'resp_rate' | 'spo2'>) =>
  v.temperature_f !== null || v.pulse !== null || v.bp_systolic !== null || v.bp_diastolic !== null || v.resp_rate !== null || v.spo2 !== null

/**
 * Whether the TPR sheet prints a round, its readings and its note: any round, when the rounds it holds are not said
 * (`onTprSheet`, by reading); else only those. It holds every round of the days chosen that its own read found, so a
 * round charted after that read is not among them.
 */
export const leftToTpr = (v: Pick<Vital, 'id' | 'temperature_f' | 'pulse' | 'bp_systolic' | 'bp_diastolic' | 'resp_rate' | 'spo2'>, onTprSheet?: ReadonlySet<number>) =>
  hasTpr(v) && (!onTprSheet || onTprSheet.has(v.id))

/**
 * The observations the chart's table keeps: every one, or, beside the TPR sheet, those with a sugar reading (a urine
 * check among them) or a pain score whose own sheet does not print, the rounds the TPR sheet does not print
 * (`onTprSheet`, by reading), and any whose note no sheet prints (a pain score's own note: the pain page has no note
 * column). The TPR sheet prints the note of every round it holds, the diabetic chart that of every reading.
 */
export function observationsKept<V extends Vital>(vitals: V[], shown: ObservationsShown, onTprSheet?: ReadonlySet<number>): V[] {
  if (shown === 'all') return vitals
  const sugar = shown === 'sugar_pain' || shown === 'sugar'
  const pain = shown === 'sugar_pain' || shown === 'pain'
  const noteElsewhere = (v: V) => leftToTpr(v, onTprSheet) || (!sugar && hasSugar(v))
  return vitals.filter((v) => (sugar && hasSugar(v)) || (pain && hasPain(v)) || (hasTpr(v) && !leftToTpr(v, onTprSheet)) || (Boolean(v.notes && v.notes.trim()) && !noteElsewhere(v)))
}

/** "08:00" → "8 AM": when a fluid day starts, as the bar and the sheets say it. */
export const startWords = (starts: string) => clock(`0000-00-00 ${starts}`).replace(':00 ', ' ')

/**
 * What the chart's latest readings leave out of the stay, by the server's own counts: the chart sends the latest 300
 * observations and 500 entries. `from`: the first day printed, when days are chosen; those left out are older than the
 * oldest one sent, so on days after it nothing was left out. `fluidsFrom`: the first moment the intake and output print
 * from, when it is earlier than that day (a fluid day holding the first day's early hours, printed whole from its 8 AM
 * start the day before). Nothing is said when the server sent no counts.
 */
export function cappedOf(chart: Pick<Chart, 'vitals' | 'fluids' | 'counts'>, from?: string, fluidsFrom?: string): Capped {
  const moment = (at?: string) => (at === undefined ? undefined : at.length === 10 ? `${at} 00:00` : at)
  const part = (times: string[], of: number | undefined, first: string | undefined) => {
    if (of === undefined || of <= times.length) return null
    const oldest = times.reduce<string | null>((was, at) => (was === null || at < was ? at : was), null)
    // Nothing printed is as old as the oldest one read: nothing of it was left out.
    if (first && oldest && first > oldest) return null
    return { shown: times.length, of }
  }
  return {
    vitals: part(
      chart.vitals.map((v) => v.recorded_at),
      chart.counts?.vitals,
      moment(from),
    ),
    fluids: part(
      chart.fluids.map((f) => f.recorded_at),
      chart.counts?.fluids,
      moment(fluidsFrom ?? from),
    ),
  }
}

/** The line under a table of the chart that does not hold the whole stay: "The latest 300 of the stay's 412 observations …". */
export const cappedWords = (what: string, part: { shown: number; of: number }, where: string) => `The latest ${part.shown} of the stay’s ${part.of} ${what} were read for this chart: ${where} them all.`
