import { clock } from '../../format'
import { addDays, roundClock, serverStamp, shortDate, whenAt } from './chartClock'
import type { ChartOrder, ChartVital } from './marGrid'
import type { FluidDay, IoColumn, NotCounted, Rounds, TprDay, TprFluid, TprRow } from './nursingTypes'
import { painWords } from './painScales'

/**
 * The TPR and intake / output chart as the screen words it: the red marks, the latest of each reading, each fluid
 * day's name, a round as the lines of a card, and what a day's intake leaves out. Pure: the server sends every figure,
 * total and day; nothing here works one out, it only says them.
 */

// ---- Red marks ----

/** The readings that may be shown red, as outside the usual range. Breathing rate and diastolic BP have no mark. */
export type MarkedReading = 'temperature_f' | 'pulse' | 'bp_systolic' | 'spo2' | 'blood_sugar'
type Marks = Partial<Record<MarkedReading, (value: number) => boolean>>

/** The adult limits, the same everywhere a reading is shown. */
const ADULT: Marks = {
  temperature_f: (v) => v >= 100.4,
  pulse: (v) => v > 110 || v < 50,
  bp_systolic: (v) => v >= 160 || v < 90,
  spo2: (v) => v < 94,
  blood_sugar: (v) => v < 70 || v > 250,
}

/** Under this age no pulse or BP mark is shown until the hospital gives children's limits (the owner, 30 Nov). */
export const CHILD_UNDER_YEARS = 12

/**
 * The marks for a patient of this age in whole years: the adult limits; for a child under 12, only fever, SpO₂ and
 * sugar (a baby's normal pulse of 130 would otherwise be red on every round, and a mark always red is passed over).
 * With no age known, the adult limits, as before.
 */
export function marksFor(ageYears: number | null | undefined): Marks {
  if (typeof ageYears === 'number' && ageYears < CHILD_UNDER_YEARS) return { temperature_f: ADULT.temperature_f, spo2: ADULT.spo2, blood_sugar: ADULT.blood_sugar }
  return ADULT
}

/** Whether a reading is shown red. */
export const isOut = (marks: Marks, reading: MarkedReading, value: number | null | undefined): boolean => typeof value === 'number' && marks[reading]?.(value) === true

/** The words under the chart that say which readings are red. */
export function legendFor(ageYears: number | null | undefined): string {
  if (typeof ageYears === 'number' && ageYears < CHILD_UNDER_YEARS) {
    return 'Readings shown in red: fever from 100.4°F, SpO₂ below 94%, sugar below 70 or above 250, and a meter’s HI or LO. Pulse and blood pressure are not marked for children under 12 until the hospital gives children’s ranges.'
  }
  return 'Readings shown in red are outside the usual range: fever from 100.4°F, pulse below 50 or above 110, systolic BP below 90 or from 160, SpO₂ below 94%, sugar below 70 or above 250, and a meter’s HI or LO.'
}

// ---- The latest of each reading ----

export type LatestTile = { key: string; label: string; value: string | null; unit: string; at: string | null; out: boolean }

/**
 * The latest of each reading, each from the newest entry that holds it: the chart's own list of observations and the
 * rounds its look last read, whichever is newer. Sugar is the newest of the meter's number and its HI or LO (a HI is
 * the reading that matters most, and must never hide behind an older number).
 */
export function latestTiles(vitals: ChartVital[], rows: TprRow[], marks: Marks): LatestTile[] {
  const newest = <T>(items: T[], at: (item: T) => string): T | null => items.reduce<T | null>((best, item) => (best === null || at(item) > at(best) ? item : best), null)
  const reading = (key: 'temperature_f' | 'pulse' | 'resp_rate' | 'spo2') => {
    const v = newest(vitals.filter((x) => x[key] !== null), (x) => x.recorded_at)
    const r = newest(rows.filter((x) => x[key] !== null), (x) => x.at)
    if (r && (!v || r.at > v.recorded_at)) return { value: r[key], at: r.at }
    return v ? { value: v[key], at: v.recorded_at } : null
  }
  const tile = (key: 'temperature_f' | 'pulse' | 'resp_rate' | 'spo2', label: string, unit: string): LatestTile => {
    const got = reading(key)
    return { key, label, unit, value: got ? String(got.value) : null, at: got?.at ?? null, out: got !== null && key !== 'resp_rate' && isOut(marks, key, got.value) }
  }
  const bpVital = newest(vitals.filter((x) => x.bp_systolic !== null), (x) => x.recorded_at)
  const bpRow = newest(rows.filter((x) => x.bp !== null), (x) => x.at)
  const bp = bpRow && (!bpVital || bpRow.at > bpVital.recorded_at)
    ? { value: bpRow.bp, at: bpRow.at, systolic: Number((bpRow.bp ?? '').split('/')[0]) }
    : bpVital
      ? { value: `${bpVital.bp_systolic}/${bpVital.bp_diastolic ?? '–'}`, at: bpVital.recorded_at, systolic: bpVital.bp_systolic }
      : null
  const sugar = newest(vitals.filter((x) => x.blood_sugar !== null || (x.blood_sugar_mark ?? null) !== null), (x) => x.recorded_at)
  const painVital = newest(vitals.filter((x) => x.pain_score !== null), (x) => x.recorded_at)
  const painRow = newest(rows.filter((x) => x.pain !== null), (x) => x.at)
  const pain = painRow && (!painVital || painRow.at > painVital.recorded_at) ? { score: painRow.pain!.score, scale: painRow.pain!.scale, at: painRow.at } : painVital ? { score: painVital.pain_score as number, scale: painVital.pain_scale ?? null, at: painVital.recorded_at } : null
  const mark = sugar?.blood_sugar_mark ?? null
  return [
    tile('temperature_f', 'Temp', '°F'),
    tile('pulse', 'Pulse', '/min'),
    { key: 'bp', label: 'BP', unit: 'mmHg', value: bp?.value ?? null, at: bp?.at ?? null, out: bp !== null && isOut(marks, 'bp_systolic', bp.systolic) },
    tile('resp_rate', 'Resp', '/min'),
    tile('spo2', 'SpO₂', '%'),
    { key: 'sugar', label: 'Sugar', unit: mark ? 'on the meter' : 'mg/dL', value: sugar ? (mark ?? String(sugar.blood_sugar)) : null, at: sugar?.recorded_at ?? null, out: sugar !== null && (mark !== null || isOut(marks, 'blood_sugar', sugar.blood_sugar)) },
    { key: 'pain', label: 'Pain', unit: pain?.scale === 'flacc' ? 'FLACC' : '/10', value: pain ? String(pain.score) : null, at: pain?.at ?? null, out: false },
  ]
}

// ---- Fluid days ----

/** A day's window in words: "29 Nov, 8:00 AM to 8:00 AM 30 Nov"; "29 Nov, from admission at 2:00 AM to 8:00 AM"; "so far, to 9:40 AM". */
export function dayTitle(day: Pick<TprDay, 'from' | 'to' | 'whole'>, dayStarts: string, last: { open: boolean } | null): string {
  const startsTheDay = day.from.slice(11, 16) === dayStarts
  const start = `${shortDate(day.from)}, ${startsTheDay ? clock(day.from) : `from admission at ${clock(day.from)}`}`
  const sameDate = day.to.slice(0, 10) === day.from.slice(0, 10)
  const on = sameDate ? '' : ` ${shortDate(day.to)}`
  if (last && isLastDay(day, true, dayStarts)) return `${start}, ${last.open ? `so far, to ${clock(day.to)}${on}` : `to the discharge at ${clock(day.to)}${on}`}`
  return `${start} to ${clock(day.to)}${on}`
}

/**
 * A tile's name for a fluid day: "Since 8 AM" for the one running now (on the server's date; "Since 8 AM yesterday"
 * before 8 AM; "Since admission, 2:00 PM" on a first day), else its date and window ("29 Nov · 8 AM to 8 AM", a part
 * day "29 Nov, 2:00 AM to 8:00 AM"). A server one release behind sends no window: its calendar day, as before.
 */
export function tileLabel(day: FluidDay, nowMs: number, dayStarts: string, current: boolean): string {
  const today = serverStamp(nowMs).slice(0, 10)
  if (!day.from || !day.to) return day.date === today ? 'Today' : shortDate(day.date)
  if (current && day.from.slice(11, 16) !== dayStarts) return `Since admission, ${whenAt(day.from, today)}`
  if (current) return `Since ${roundClock(dayStarts)}${day.from.slice(0, 10) === today ? '' : ` ${day.from.slice(0, 10) === addDays(today, -1) ? 'yesterday' : shortDate(day.from)}`}`
  if (day.whole) return `${shortDate(day.date)} · ${roundClock(dayStarts)} to ${roundClock(dayStarts)}`
  return `${shortDate(day.from)}, ${clock(day.from)} to ${clock(day.to)}`
}

/**
 * Whether the newest day of a list is the one still running (an open stay's day not yet whole) or the day of the
 * discharge (a closed stay's last, cut short): its window is then said "so far" or "to the discharge". A past first
 * day, from the admission, ends at the day's start like any other.
 */
export const isLastDay = (day: Pick<TprDay, 'whole' | 'to'>, newest: boolean, dayStarts: string) => newest && !day.whole && day.to.slice(11, 16) !== dayStarts

/** A tile's key: the day's start, since two fluid days may share a date; its date from an older server. */
export const dayKey = (day: { date: string; from?: string }) => day.from ?? day.date

/** "+650 ml", "−200 ml", "0 ml". */
export const balanceWords = (ml: number) => `${ml > 0 ? '+' : ml < 0 ? '−' : ''}${Math.abs(ml).toLocaleString('en-IN')} ml`

/** The 24-hour line under a day's rows: in, out and balance, each with what it is made of. */
export function totalLine(day: Pick<TprDay, 'totals' | 'whole'>, label: string): string {
  const t = day.totals
  const n = (ml: number) => ml.toLocaleString('en-IN')
  const inParts = [t.iv ? `IV ${n(t.iv)}` : null, t.oral_rt ? `oral / RT ${n(t.oral_rt)}` : null, t.other_in ? `other ${n(t.other_in)}` : null].filter(Boolean)
  const outOther = t.out - t.output - t.others
  const outParts = [t.output ? `urine ${n(t.output)}` : null, t.others ? `other output ${n(t.others)}` : null, outOther ? `not on a column ${n(outOther)}` : null].filter(Boolean)
  return `${label} · in ${n(t.intake)}${inParts.length > 1 ? ` (${inParts.join(' · ')})` : ''} · out ${n(t.out)}${outParts.length > 1 ? ` (${outParts.join(' · ')})` : ''} · balance ${balanceWords(t.balance)}`
}

/**
 * What a day's intake leaves out, in words: "Sample saline 500 ml finished 2:10 PM, not added to intake"; a bottle
 * still running at the day's end in the owner's words (30 Nov), "bottle running since 6:30 AM, counted when finished".
 */
export function notCountedWords(item: NotCounted, dayDate: string): string {
  const when = whenAt(item.at, dayDate)
  if (item.why === 'not_added') return `${item.title} finished ${when}${item.volume_ml ? ` (${item.volume_ml.toLocaleString('en-IN')} ml)` : ''}, not added to intake`
  if (item.why === 'no_volume') return `${item.title} finished ${when}, volume not recorded`
  // Running at the day's end: the owner's words while it runs; once finished, when, and where its volume went.
  if (item.ended_at) {
    const ended = whenAt(item.ended_at, dayDate)
    return item.added ? `${item.title}, bottle running since ${when}, counted when it finished (${ended})` : `${item.title}, bottle running since ${when}, finished ${ended}, not added to intake`
  }
  return `${item.title}, bottle running since ${when}, counted when finished`
}

/**
 * The fluid days' tiles, newest first, keyed by their start (two fluid days may share a date). The chart's own line a
 * day is read with the whole chart; the rounds of the last two days are read again every two minutes, so the days
 * they hold are taken from them when they were read as late or later, and a tile never says other figures than the
 * total under the same day in the table. A day of the rounds holding no intake or output (readings only) is no tile,
 * as the chart's own list has none for it.
 */
export function dayTiles(fluidDays: FluidDay[], rounds: Rounds | null | undefined, chartNow: string | undefined): FluidDay[] {
  if (!rounds || !chartNow || rounds.now < chartNow) return fluidDays
  const tiles = new Map<string, FluidDay>(fluidDays.map((d) => [dayKey(d), d]))
  for (const d of rounds.days) {
    const holds = d.rows.some((r) => r.fluids.length > 0) || d.not_counted.some((n) => n.why !== 'running')
    if (!holds && !tiles.has(d.from)) continue
    const t = d.totals
    tiles.set(d.from, { date: d.date, in: t.intake, out: t.out, balance: t.balance, from: d.from, to: d.to, whole: d.whole, iv: t.iv, oral_rt: t.oral_rt, other_in: t.other_in, output: t.output, others: t.others, not_counted: d.not_counted })
  }
  return [...tiles.values()].sort((a, b) => (dayKey(a) < dayKey(b) ? 1 : dayKey(a) > dayKey(b) ? -1 : 0))
}

// ---- A round, as a row's cells and as the lines of a card ----

/** Each reading of a round with its mark: "BP 120/80", "P 84" (red when out), in the booklet's order. */
export function readingParts(row: TprRow, marks: Marks): { text: string; out: boolean }[] {
  const parts: { text: string; out: boolean }[] = []
  if (row.bp !== null) parts.push({ text: `BP ${row.bp}`, out: isOut(marks, 'bp_systolic', Number(row.bp.split('/')[0])) })
  if (row.pulse !== null) parts.push({ text: `P ${row.pulse}`, out: isOut(marks, 'pulse', row.pulse) })
  if (row.resp_rate !== null) parts.push({ text: `R ${row.resp_rate}`, out: false })
  if (row.temperature_f !== null) parts.push({ text: `T ${row.temperature_f}`, out: isOut(marks, 'temperature_f', row.temperature_f) })
  if (row.spo2 !== null) parts.push({ text: `SpO₂ ${row.spo2}`, out: isOut(marks, 'spo2', row.spo2) })
  if (row.pain !== null) parts.push({ text: `Pain ${painWords(row.pain.scale, row.pain.score)}`, out: false })
  return parts
}

/** An entry's amount as a cell shows it: "500", "Nil", "200 blood" when it is not the column's usual kind. */
const USUAL: Record<IoColumn, string> = { iv: 'IV fluid', oral_rt: 'Oral', output: 'Urine', others: '' }
export function amountWords(fluid: TprFluid): string {
  const amount = fluid.direction === 'out' && fluid.amount_ml === 0 ? 'Nil' : fluid.amount_ml.toLocaleString('en-IN')
  const kind = fluid.column === null ? fluid.kind : fluid.kind === USUAL[fluid.column] ? '' : fluid.kind === 'Ryles tube' ? 'Ryle’s tube' : fluid.kind.toLowerCase()
  return kind ? `${amount} ${kind}` : amount
}

/** A column's cell: each entry's amount ("500 + 100"), or nothing. */
export const cellWords = (row: TprRow, column: IoColumn): string => row.fluids.filter((f) => f.column === column).map(amountWords).join(' + ')

/** The round's intake in all (IV, Oral / RT and the rest), and whether "other" intake is in it (marked on the chart). */
export const totalIn = (row: TprRow): { ml: number | null; other: boolean } => {
  const ins = row.fluids.filter((f) => f.direction === 'in')
  return { ml: ins.length > 0 ? ins.reduce((sum, f) => sum + f.amount_ml, 0) : null, other: row.other_in > 0 }
}

/** A card's intake and output line: "In 700 (IV 500, oral 200) · Out 350 urine". */
export function inOutWords(row: TprRow): string {
  const ins = row.fluids.filter((f) => f.direction === 'in')
  const outs = row.fluids.filter((f) => f.direction === 'out')
  const sum = (list: TprFluid[]) => list.reduce((s, f) => s + f.amount_ml, 0)
  const what = (f: TprFluid) => (f.kind === 'Ryles tube' ? 'Ryle’s tube' : f.kind === 'IV fluid' ? 'IV' : f.kind.toLowerCase())
  const parts: string[] = []
  if (ins.length > 0) parts.push(`In ${sum(ins).toLocaleString('en-IN')}${ins.length > 1 ? ` (${ins.map((f) => `${what(f)} ${f.amount_ml.toLocaleString('en-IN')}`).join(', ')})` : ` ${what(ins[0])}`}`)
  if (outs.length > 0) {
    const total = sum(outs)
    const each = outs.map((f) => `${what(f)} ${f.amount_ml === 0 ? 'nil' : f.amount_ml.toLocaleString('en-IN')}`)
    parts.push(total === 0 ? `Out nil (${outs.map(what).join(', ')})` : `Out ${total.toLocaleString('en-IN')}${outs.length > 1 ? ` (${each.join(', ')})` : ` ${what(outs[0])}`}`)
  }
  return parts.join(' · ')
}

/** "entered 10:40 AM", or with its date when it was entered on another day than the round's. */
export const enteredWords = (row: Pick<TprRow, 'at' | 'entered_at'>) => `entered ${row.entered_at.slice(0, 10) === row.at.slice(0, 10) ? clock(row.entered_at) : `${shortDate(row.entered_at)} ${clock(row.entered_at)}`}`

/** Who recorded a row: "Sample Nurse A", or both names when two entries of one minute were joined. */
export const byWords = (row: Pick<TprRow, 'by'>) => row.by.map((who) => who?.name).filter(Boolean).join(', ') || '—'

/** "from the 9:00 AM bottle": an intake that came from a finished bottle, named by the bottle's start. */
export function bottleWords(row: TprRow, orders: ChartOrder[], dayDate: string): string | null {
  const doseId = row.fluids.find((f) => f.dose_id !== null)?.dose_id ?? null
  if (doseId === null) return null
  for (const order of orders) {
    const dose = order.doses.find((d) => d.id === doseId)
    if (dose) return `from the ${whenAt(dose.given_at, dayDate)} bottle of ${order.title}`
  }
  return 'from a finished bottle'
}

/**
 * A row's note cell: which bottle an intake came from, then the row's own note. The intake a bottle adds carries its
 * order's name as its note (for screens that do not know the link), so that name is never said twice.
 */
export function rowNotes(row: TprRow, orders: ChartOrder[], dayDate: string): string {
  const bottle = bottleWords(row, orders, dayDate)
  const own = row.notes && !(bottle && bottle.endsWith(` of ${row.notes}`)) ? row.notes : null
  return [bottle, own].filter(Boolean).join(' · ')
}

/**
 * Whether a day holds intake typed by hand as IV fluid while a bottle of this stay ran in it: a warning, never a
 * block, since the same bottle added to the intake would count twice.
 */
export function typedIvWhileBottleRan(day: Pick<TprDay, 'from' | 'to' | 'rows'>, orders: ChartOrder[]): boolean {
  const typed = day.rows.some((row) => row.fluids.some((f) => f.kind === 'IV fluid' && f.dose_id === null))
  if (!typed) return false
  return orders.some((order) => Boolean(order.infusion) && order.doses.some((d) => d.status === 'given' && d.given_at <= day.to && (d.ended_at == null || d.ended_at > day.from)))
}
