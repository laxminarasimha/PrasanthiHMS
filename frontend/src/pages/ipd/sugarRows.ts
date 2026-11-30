import { clock } from '../../format'
import { shortDate, whenAt } from './chartClock'
import { isInfusion, openBottles, rateNow } from './ivRows'
import type { BedsideChart, ChartOrder, ChartVital } from './marGrid'
import type { MarOrder } from './marTypes'
import type { SugarBody, SugarDrip, SugarInsulin, SugarMark, SugarRow, SugarRunning, SugarSheet, UrineKetones, UrineSugar } from './nursingTypes'

/**
 * The diabetic chart laid out for the screen: the sugar round's form as it is sent, the insulin orders offered for it,
 * the log, and the words for each. The system never works out an insulin dose: nothing here reads a number from a
 * reading into an amount, a scale or a choice. Only an order the doctor marked insulin is called insulin.
 */

/** A sugar round as it is typed: the meter's number or its HI or LO, the urine strip, a note, and its time. */
export type SugarDraft = {
  grbs: string
  mark: SugarMark | ''
  urineSugar: UrineSugar | ''
  urineKetones: UrineKetones | ''
  notes: string
  /** null: "Now", stamped by the server at save; or "YYYY-MM-DD HH:mm". */
  at: string | null
}

export const BLANK_SUGAR: SugarDraft = { grbs: '', mark: '', urineSugar: '', urineKetones: '', notes: '', at: null }

/** Whether anything of a reading has been typed (the note alone is not a reading). */
export const hasSugarReading = (d: SugarDraft) => d.grbs.trim() !== '' || d.mark !== '' || d.urineSugar !== '' || d.urineKetones !== ''

/** Whether anything at all has been typed, a note included: what leaving the form would lose. */
export const sugarStarted = (d: SugarDraft) => hasSugarReading(d) || d.notes.trim() !== '' || d.at !== null

/** What the form can say before it is sent, as the server would: nothing, both a number and a mark, a number not one. */
export function sugarProblems(d: SugarDraft): Record<string, string> {
  const out: Record<string, string> = {}
  const n = d.grbs.trim()
  if (!hasSugarReading(d)) out.blood_sugar = 'Enter the sugar reading (or HI or LO), or a urine check.'
  else if (n !== '' && d.mark !== '') out.blood_sugar_mark = 'Enter the number, or HI or LO as the meter shows it: not both.'
  else if (n !== '' && !(/^\d{1,4}$/.test(n) && Number(n) >= 10 && Number(n) <= 1500)) out.blood_sugar = 'Enter the sugar in mg/dL, from 10 to 1,500, or tap HI or LO.'
  return out
}

/** The reading of a sugar round as the server takes it; the time left out for "Now". */
export function sugarBody(d: SugarDraft): Omit<SugarBody, 'insulin' | 'confirm_repeat'> {
  const body: Omit<SugarBody, 'insulin' | 'confirm_repeat'> = {}
  if (d.at) body.recorded_at = d.at
  if (d.grbs.trim() !== '') body.blood_sugar = Number(d.grbs.trim())
  if (d.mark) body.blood_sugar_mark = d.mark
  if (d.urineSugar) body.urine_sugar = d.urineSugar
  if (d.urineKetones) body.urine_ketones = d.urineKetones
  if (d.notes.trim()) body.notes = d.notes.trim()
  return body
}

/**
 * Said once, in place of the server's own words, when a reading was sent and no reply came back (status null) or the
 * server failed: it may be in, so the list is looked at before it is saved again, and it is never offered to be saved
 * on its own meanwhile, which could save it twice (W11).
 */
export const mayBeSaved = (status: number | null, what: string, where: string) => `${status === null ? 'No reply came back' : 'The server failed'}, so ${what} may or may not be saved: check ${where} before saving again.`

/** "GRBS 286 mg/dL · urine sugar ++ · ketones Trace", or "GRBS HI": a reading in words. */
export function readingLine(r: { grbs?: number | null; grbs_mark?: SugarMark | null; urine_sugar?: string | null; urine_ketones?: string | null }): string {
  const parts: string[] = []
  if (r.grbs_mark) parts.push(`GRBS ${r.grbs_mark}`)
  else if (r.grbs !== null && r.grbs !== undefined) parts.push(`GRBS ${r.grbs} mg/dL`)
  if (r.urine_sugar) parts.push(`urine sugar ${r.urine_sugar}`)
  if (r.urine_ketones) parts.push(`ketones ${r.urine_ketones}`)
  return parts.join(' · ')
}

/** The same reading from the form, as it will be saved. */
export const draftLine = (d: SugarDraft) => readingLine({ grbs: d.grbs.trim() !== '' && d.mark === '' ? Number(d.grbs.trim()) : null, grbs_mark: d.mark || null, urine_sugar: d.urineSugar || null, urine_ketones: d.urineKetones || null })

/** The reason an as-needed insulin may be given, tapped in from the reading ("GRBS 286 mg/dL"), never filled by itself. */
export const reasonFrom = (d: SugarDraft): string | null => (d.mark ? `GRBS ${d.mark}` : d.grbs.trim() !== '' ? `GRBS ${d.grbs.trim()} mg/dL` : null)

/** A reading shown red: below 70 or above 250 mg/dL (the chart's usual range), and a meter's HI or LO always. */
export const sugarOut = (grbs: number | null | undefined, mark?: SugarMark | null) => Boolean(mark) || (grbs !== null && grbs !== undefined && (grbs < 70 || grbs > 250))

/** The newest sugar of the chart's readings, a meter's HI or LO included: the latest-reading tile. */
export const latestSugar = (vitals: ChartVital[]) => newestSugar(vitals, null)

/**
 * The latest sugar of the chart's readings and the log's together, by its time and then the later entry: the newer of
 * the two, so a HI or LO recorded on another screen shows as the latest once the log's look brings it (A13).
 */
export function newestSugar(vitals: ChartVital[], rows: SugarRow[] | null | undefined): { at: string; grbs: number | null; mark: SugarMark | null } | null {
  const readings = [
    ...vitals.map((v) => ({ at: v.recorded_at, id: v.id, grbs: v.blood_sugar, mark: v.blood_sugar_mark ?? null })),
    ...(rows ?? []).map((r) => ({ at: r.at, id: r.vital_id ?? 0, grbs: r.grbs, mark: r.grbs_mark })),
  ]
  let best: (typeof readings)[number] | null = null
  for (const r of readings) {
    if (r.grbs === null && !r.mark) continue
    if (!best || r.at > best.at || (r.at === best.at && r.id > best.id)) best = r
  }
  return best ? { at: best.at, grbs: best.mark ? null : best.grbs, mark: best.mark } : null
}

/** The insulin drips running, from the chart's own orders and doses: each open bottle at its rate now, as the log sends them. */
export function runningFromChart(orders: ChartOrder[]): SugarRunning[] {
  return orders
    .filter((o) => o.insulin === true && isInfusion(o))
    .flatMap((o) =>
      openBottles(o).map((b) => {
        const last = b.rates && b.rates.length > 0 ? b.rates[b.rates.length - 1] : null
        return { dose_id: b.id, order_id: o.id, title: o.title, rate: rateNow(b), since: last ? last.changed_at : b.given_at, by: last ? last.changer : b.giver, started_at: b.given_at, stopped_at: o.stopped_at, stopped_by: o.stopper }
      }),
    )
}

/**
 * The insulin drips the Diabetic part shows: the log's, once its answer is newer than the chart's by the server's clock
 * each carries, or of the same minute with no chart come since it (`over`, the chart on screen when the log came, as
 * the IV part decides): so a rate changed or an order stopped on another screen shows with the log's look, and a look
 * of the same minute never puts back what a write here answered since. The chart's until then, and with a server that
 * does not send them.
 */
export function dripsNow(chart: Pick<BedsideChart, 'orders' | 'now' | 'mar'>, log: { sheet: Pick<SugarSheet, 'running' | 'now'>; over: unknown } | null): SugarRunning[] {
  const chartAt = chart.now ?? chart.mar?.now ?? null
  const running = log?.sheet.running
  if (log && running && (chartAt === null || log.sheet.now > chartAt || (log.sheet.now === chartAt && log.over === chart))) return running
  return runningFromChart(chart.orders)
}

/** How the sugar round offers an order for the insulin given with it. */
export type OfferedInsulin = { id: number; title: string; group: 'insulin' | 'not_marked' | 'other'; order: ChartOrder }

/**
 * The orders a sugar round offers, never one chosen for the nurse: those the doctor marked insulin; then, in a group of
 * their own, older ones whose dose is decided at each time with nothing marked ("not marked insulin"); then every other
 * running medicine, under "Another medicine…". Never an order given as an infusion (a drip is on the IV chart), nor
 * one the doctor marked as not insulin among the first two groups.
 */
export function offeredInsulin(orders: ChartOrder[]): OfferedInsulin[] {
  const running = orders.filter((o) => o.kind === 'medicine' && !o.stopped_at && !o.infusion)
  const groupOf = (o: ChartOrder): OfferedInsulin['group'] => (o.insulin === true ? 'insulin' : o.dose_each_time === true && (o.insulin === null || o.insulin === undefined) ? 'not_marked' : 'other')
  const rank = { insulin: 0, not_marked: 1, other: 2 }
  return running
    .map((o) => ({ id: o.id, title: o.title, group: groupOf(o), order: o }))
    .sort((a, b) => rank[a.group] - rank[b.group] || a.title.localeCompare(b.title) || a.id - b.id)
}

/** The heading of a group of offered orders. */
export const GROUP_WORDS: Record<OfferedInsulin['group'], string> = {
  insulin: 'Insulin',
  not_marked: 'Dose decided at each time (not marked insulin)',
  other: 'Another medicine…',
}

/** "Inj Sample insulin · 6 units · SC · Sample Nurse A 6:10 AM", or "Not given: Not needed (sugar in range)". */
export function insulinLine(i: SugarInsulin, day: string): string {
  const amount = i.dose_given ?? i.dose
  const what = i.status === 'given' ? [i.title, amount, i.route].filter(Boolean).join(' · ') : `${i.title} · ${i.status === 'refused' ? 'Refused' : 'Not given'}${i.remarks ? `: ${i.remarks}` : ''}`
  const why = i.status === 'given' && i.remarks ? ` · ${i.remarks}` : ''
  return `${what}${why} · ${i.given_by ? `${i.given_by.name} ` : ''}${whenAt(i.at, day)}`
}

/** "Insulin infusion running · 5 ml/hr since 10:00 PM, Sample Nurse A": read from the bottle, never turned into units. */
export const dripLine = (d: SugarDrip, day: string) => `Insulin infusion running${d.rate ? ` · ${d.rate}` : ''} since ${whenAt(d.since, day)}${d.by ? `, ${d.by.name}` : ''}`

/** The log's days, newest first, each with its rows newest first. */
export function sugarDays(rows: SugarRow[]): { date: string; rows: SugarRow[] }[] {
  const days: { date: string; rows: SugarRow[] }[] = []
  for (const row of [...rows].sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : (b.vital_id ?? 0) - (a.vital_id ?? 0)))) {
    const date = row.at.slice(0, 10)
    const day = days.find((d) => d.date === date)
    if (day) day.rows.push(row)
    else days.push({ date, rows: [row] })
  }
  return days
}

/** "entered 10:40", or "entered 30 Nov 10:40": a reading entered more than an hour after its time. */
export const enteredLine = (row: Pick<SugarRow, 'late' | 'entered_at' | 'at'>) =>
  row.late && row.entered_at ? `entered ${row.entered_at.slice(0, 10) === row.at.slice(0, 10) ? clock(row.entered_at) : `${shortDate(row.entered_at)} ${clock(row.entered_at)}`}` : null

/** "From the health summary, last changed 12 Mar 2025 by Dr Sample": where the diabetes and the home drugs come from. */
export const fromSummary = (changedAt: string | null | undefined, by: string | null | undefined) =>
  `From the health summary${changedAt ? `, last changed ${shortDate(changedAt)} ${changedAt.slice(0, 4)}` : ''}${by ? ` by ${by}` : ''}`

/** "No insulin needed": a dose not given because the sugar was in range, a reason of its own (the server checks it as written). */
export const NOT_NEEDED = 'Not needed (sugar in range)'

/**
 * Whether an order is an insulin whose dose is decided at each time, or one given as needed: the only ones "Not needed
 * (sugar in range)" is offered for (T22). An older order decided at each time with the insulin mark left empty keeps it
 * (the owner's answer 6); one the doctor marked not insulin (heparin by APTT) never has it, and an as-needed order only
 * when marked insulin. Never a fixed dose, whose hold for a low sugar is "Doctor said hold", with the reading in the note.
 */
export const mayBeNotNeeded = (o: Pick<MarOrder, 'dose_each_time' | 'timing' | 'insulin'> | null | undefined, chart?: Pick<ChartOrder, 'dose_each_time' | 'prn' | 'stat' | 'insulin'> | null) =>
  Boolean(
    o
      ? (o.dose_each_time && o.insulin !== false) || (o.timing === 'prn' && o.insulin === true)
      : chart && ((chart.dose_each_time === true && chart.insulin !== false) || (chart.prn === true && chart.stat !== true && chart.insulin === true)),
  )
