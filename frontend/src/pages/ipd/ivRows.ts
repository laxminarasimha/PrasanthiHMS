import { clock } from '../../format'
import { serverMs, shortDate, slotWord, whenAt } from './chartClock'
import { findDose, stateAt, type ChartDose, type ChartFluid, type ChartOrder } from './marGrid'
import type { Mar, MarCell, MarOrder } from './marTypes'
import type { InfusionRow, RateEntry } from './nursingTypes'

/**
 * The IV fluid chart laid out for the screen: the bottles running, the times a bottle may be started now, the log of
 * every bottle, and the words for each. Nothing here works out a rate, a volume or a time: the server's answers say
 * what was recorded, and these only put it in words.
 */

/** A rate as it may be written: a number and its unit, as the server takes it ("100 ml/hr", "20 drops/min"). */
export const RATE_UNITS = ['ml/hr', 'drops/min'] as const
export type RateUnit = (typeof RATE_UNITS)[number]

/** "100" and "ml/hr" as the server takes a rate, or null when the number is not one (a typed 0 included). */
export function rateOf(amount: string, unit: RateUnit | ''): string | null {
  const n = amount.trim()
  if (!unit || !/^\d{1,4}(\.\d{1,2})?$/.test(n) || Number(n) <= 0) return null
  return `${n} ${unit}`
}

/** What a bottle may say of its rate: the rate it was started at, and its changes, oldest first. */
type Rated = { rate?: string | null; rates?: { rate: string; at?: string | null; changed_at?: string }[] }

/** A bottle's rate now: its latest change, or the rate it was started at. Never worked out. */
export function rateNow(b: Rated): string | null {
  const changes = b.rates ?? []
  return changes.length > 0 ? changes[changes.length - 1].rate : (b.rate ?? null)
}

/** When a change took effect, from the chart's raw rows (changed_at) or the server's words for them (at). */
const changedAt = (r: { at?: string | null; changed_at?: string }) => r.at ?? r.changed_at ?? null

/**
 * The earliest a bottle can have finished, or had its rate changed again: its last rate change, else its start. The
 * server refuses anything earlier; the time box starts there.
 */
export function notBefore(b: Rated & { given_at: string }): string {
  let floor = b.given_at
  for (const r of b.rates ?? []) {
    const at = changedAt(r)
    if (at !== null && at > floor) floor = at
  }
  return floor
}

/**
 * "Running since 6:05 AM · 100 ml/hr · Sample Nurse A", or, once its rate was changed, "Running · 60 ml/hr since 11:00
 * AM · started 6:05 AM at 100 ml/hr": what the running bottle's line says.
 */
export function runningLine(b: Rated & { given_at: string; giver?: { name: string } | null }, day: string): string {
  const changes = b.rates ?? []
  const by = b.giver?.name ? ` · ${b.giver.name}` : ''
  if (changes.length > 0) {
    const latest = changes[changes.length - 1]
    const at = changedAt(latest)
    return `Running · ${latest.rate}${at ? ` since ${whenAt(at, day)}` : ''} · started ${whenAt(b.given_at, day)}${b.rate ? ` at ${b.rate}` : ''}${by}`
  }
  return `Running since ${whenAt(b.given_at, day)}${b.rate ? ` · ${b.rate}` : ''}${by}`
}

/** An order the doctor marked as given as an infusion: its doses given are bottles. Never read from its name or route. */
export const isInfusion = (o: { kind?: string; infusion?: string | null }) => (o.kind === undefined || o.kind === 'medicine') && (o.infusion === 'fluid' || o.infusion === 'drug')

/**
 * The bottles of an order still recorded as running (given, no end), oldest first, from the chart's own list of its
 * doses. None for an order not given as an infusion, whose doses have no end at all.
 */
export function openBottles(order: Pick<ChartOrder, 'doses' | 'infusion'> & { kind?: string }): ChartDose[] {
  if (!isInfusion(order)) return []
  return order.doses.filter((d) => d.status === 'given' && d.ended_at === null).sort((a, b) => (a.given_at < b.given_at ? -1 : a.given_at > b.given_at ? 1 : a.id - b.id))
}

/** "No end recorded · a later bottle started 2:10 PM": an open bottle of the order with a newer one started after it. */
export function laterStartLine(order: Pick<ChartOrder, 'doses'>, bottle: Pick<ChartDose, 'id' | 'given_at'>, day: string): string | null {
  const later = order.doses
    .filter((d) => d.status === 'given' && d.id !== bottle.id && (d.given_at > bottle.given_at || (d.given_at === bottle.given_at && d.id > bottle.id)))
    .sort((a, b) => (a.given_at < b.given_at ? -1 : 1))[0]
  return later ? `No end recorded · a later bottle started ${whenAt(later.given_at, day)}` : null
}

/**
 * Said on the medicine chart once a doctor stops an order whose bottle is still recorded as running (A4): "A bottle of
 * this is still running since 9:00 AM; it shows on the Ward view and To do until it is recorded as finished." Null when
 * none runs.
 */
export function stillRunningWords(bottles: Pick<ChartDose, 'given_at'>[], day: string): string | null {
  if (bottles.length === 0) return null
  const since = bottles.map((b) => whenAt(b.given_at, day))
  if (since.length === 1) return `A bottle of this is still running since ${since[0]}; it shows on the Ward view and To do until it is recorded as finished.`
  return `${since.length} bottles of this are still running (since ${since.join(' and ')}); they show on the Ward view and To do until each is recorded as finished.`
}

/** "Order stopped 3:10 PM by Dr Sample": a stopped order whose bottle still runs. */
export const stoppedLine = (order: Pick<ChartOrder, 'stopped_at' | 'stopper'>, day: string) =>
  order.stopped_at ? `Order stopped ${whenAt(order.stopped_at, day)}${order.stopper ? ` by ${order.stopper.name}` : ''}` : null

/** The infusion orders of the chart: those the doctor marked as given as an infusion (an IV fluid, or a medicine run in). */
export const infusionOrders = (orders: ChartOrder[]) => orders.filter((o) => o.kind === 'medicine' && isInfusion(o))

/**
 * The infusion orders with their bottles as the IV sheet last read them (W5): its look keeps them current, where the
 * chart is read on opening and after a write. Each infusion order of the chart takes its bottles, and a stop, from the
 * sheet's rows (an order with none has no bottle); an order the chart does not hold yet (written since it was read) is
 * taken from its rows alone, once one of them runs. The doses carry what the running list reads; the sheet does not say
 * when a start was entered, so its start time stands for that.
 */
export function ordersFromSheet(orders: ChartOrder[], rows: InfusionRow[]): ChartOrder[] {
  const rowsOf = (orderId: number) => rows.filter((r) => r.order_id === orderId)
  const stopOf = (mine: InfusionRow[]) => mine.find((r) => r.order_stopped)?.order_stopped ?? null
  const asDose = (r: InfusionRow): ChartDose => ({
    id: r.dose_id,
    given_at: r.started_at,
    status: 'given',
    remarks: r.remarks,
    giver: r.started_by,
    given_by: r.started_by?.id ?? null,
    created_at: r.started_at,
    rate: r.rate,
    ended_at: r.ended_at,
    ender: r.ended_by,
    volume_ml: r.volume_ml,
    intake: r.intake_id !== null ? { id: r.intake_id, admission_dose_id: r.dose_id } : null,
    rates: r.rates.map((x) => ({ id: x.id, admission_dose_id: r.dose_id, changed_at: x.at, rate: x.rate, changed_by: x.by?.id ?? null, changer: x.by })),
  })
  const listed: ChartOrder[] = infusionOrders(orders).map((o) => {
    const mine = rowsOf(o.id)
    // A stop is never taken back: the chart's stands; else the sheet's, when it has heard of one first.
    const stop = o.stopped_at ? null : stopOf(mine)
    return { ...o, doses: mine.map(asDose), ...(stop ? { stopped_at: stop.at, stopper: stop.by } : {}) }
  })
  const held = new Set(orders.map((o) => o.id))
  for (const r of rows) {
    if (r.ended_at !== null || held.has(r.order_id)) continue
    held.add(r.order_id)
    const mine = rowsOf(r.order_id)
    const stop = stopOf(mine)
    listed.push({
      id: r.order_id,
      kind: 'medicine',
      title: r.title,
      dose: r.dose,
      route: r.route,
      frequency: null,
      instructions: r.instructions,
      started_at: mine[0].started_at,
      stopped_at: stop?.at ?? null,
      orderer: null,
      stopper: stop?.by ?? null,
      doses: mine.map(asDose),
      infusion: r.side,
      insulin: r.insulin ?? null,
    })
  }
  return listed
}

/** A cell a bottle of this order may be started in at this moment: within the cell's reach and window, and not one stopped before. */
export type StartCell = { day: string; slot: string; cell: MarCell }

/** The cells of a timed order that can take a start now: one, or two (the time just gone and the next), never chosen for the nurse. */
export function startCells(mar: Mar | null | undefined, orderId: number, nowMs: number): StartCell[] {
  const out: StartCell[] = []
  for (const day of mar?.days ?? []) {
    const row = day.rows.find((r) => r.order_id === orderId)
    if (!row) continue
    for (const slot of Object.keys(row.cells).sort()) {
      const cell = row.cells[slot]
      if (stateAt(cell, nowMs) === 'stopped') continue
      if (nowMs >= serverMs(cell.reach_from) && nowMs <= serverMs(cell.window_to)) out.push({ day: day.date, slot, cell })
    }
  }
  return out.sort((a, b) => (a.cell.at < b.cell.at ? -1 : a.cell.at > b.cell.at ? 1 : 0))
}

/**
 * The words of the two times a bottle may be started in now (A5), neither chosen: "The 2 PM bottle, started early (2 PM
 * is then done)", and "Another bottle for the 6 AM time (a replacement, or a second line)" when that time had its
 * bottle; otherwise "The 6 AM bottle (overdue)" and the like. An insulin at a sugar round is asked the same of a dose.
 */
export function startChoiceLabel(c: StartCell, nowMs: number, today: string, noun: 'bottle' | 'dose' = 'bottle'): string {
  const time = slotWord(c.slot)
  const on = c.day === today ? '' : ` of ${shortDate(c.day)}`
  const state = stateAt(c.cell, nowMs)
  const early = noun === 'bottle' ? 'started early' : 'given early'
  const the = `The ${time} ${noun}${on}`
  if (state === 'upcoming') return `${the}, ${early} (${time} is then done)`
  if (state === 'done') return noun === 'bottle' ? `Another bottle for the ${time} time${on} (a replacement, or a second line)` : `Another dose for the ${time} time${on} (a second dose)`
  if (state === 'not_given') return `${the} (recorded as not given)`
  if (state === 'overdue') return `${the} (overdue)`
  if (state === 'covered') return `${the} (not asked: ${c.cell.running ? 'a bottle was running' : 'covered by a nearby dose'})`
  return the
}

/** The order's dose, when it is plainly a volume ("500 ml"): offered as a chip at Finished, never filled in. */
export function plainVolume(dose: string | null | undefined): number | null {
  const m = /^\s*(\d{1,5})\s*ml\s*$/i.exec(dose ?? '')
  const n = m ? Number(m[1]) : NaN
  return n >= 1 && n <= 10000 ? n : null
}

/** "IV fluid 500 ml typed at 2:05 PM by Sample Nurse A": a hand-typed IV or blood intake while the bottle ran, which may be this bottle. */
export function typedWhileRunning(fluids: ChartFluid[], startedAt: string, endedAt: string | null, day: string): string[] {
  const until = endedAt ?? '9999-12-31 23:59'
  return fluids
    .filter((f) => f.direction === 'in' && (f.kind === 'IV fluid' || f.kind === 'Blood') && !f.admission_dose_id && f.recorded_at >= startedAt && f.recorded_at <= until)
    .sort((a, b) => (a.recorded_at < b.recorded_at ? -1 : 1))
    .map((f) => `${f.kind} ${f.amount_ml} ml typed at ${whenAt(f.recorded_at, day)}${f.recorder ? ` by ${f.recorder.name}` : ''}: if that was this bottle, do not add it`)
}

/** The log's days, newest first, each with its bottles oldest first, by the day each was started. */
export function logDays(rows: InfusionRow[]): { date: string; rows: InfusionRow[] }[] {
  const days: { date: string; rows: InfusionRow[] }[] = []
  for (const row of [...rows].sort((a, b) => (a.started_at < b.started_at ? -1 : a.started_at > b.started_at ? 1 : a.dose_id - b.dose_id))) {
    const date = row.started_at.slice(0, 10)
    const day = days.find((d) => d.date === date)
    if (day) day.rows.push(row)
    else days.push({ date, rows: [row] })
  }
  return days.reverse()
}

/** "100 ml/hr from 6:05 AM · 60 ml/hr from 11:00 AM (Sample Nurse B)": every rate the bottle ran at, as recorded. */
export function ratesLine(row: Pick<InfusionRow, 'rate' | 'started_at' | 'rates'>, day: string): string {
  const parts: string[] = []
  if (row.rate) parts.push(`${row.rate} from ${whenAt(row.started_at, day)}`)
  for (const r of row.rates) parts.push(`${r.rate} from ${whenAt(r.at, day)}${r.by ? ` (${r.by.name})` : ''}`)
  return parts.length > 0 ? parts.join(' · ') : 'Rate not written'
}

/** "Ended 10:30 AM by Sample Nurse B · 300 ml (added to intake)", "Running", or, on a closed case, "End not recorded". */
export function endLine(row: Pick<InfusionRow, 'ended_at' | 'ended_by' | 'volume_ml' | 'intake_id'>, day: string, open: boolean): string {
  if (!row.ended_at) return open ? 'Running' : 'End not recorded'
  const volume = row.volume_ml ? ` · ${row.volume_ml} ml${row.intake_id ? ' (added to intake)' : ' (not on the intake)'}` : ' · volume not recorded'
  return `Ended ${whenAt(row.ended_at, day)}${row.ended_by ? ` by ${row.ended_by.name}` : ''}${volume}`
}

/** A rate change's own words, for its removal: "60 ml/hr from 11:00 AM". */
export const rateEntryLine = (r: Pick<RateEntry, 'rate' | 'at'>, day: string) => `${r.rate} from ${whenAt(r.at, day)}`

/**
 * A bottle as the window shows and ends it: from the medicine chart's entry when the chart holds its day, or from the
 * IV sheet's row (each says what this login may do with it, as the server worked it out), else from the chart's own
 * list of doses, which says nothing of that: its end is then not offered to be taken back, and it is offered to the
 * intake only while the stay is open (the server says no to anything else). From the sheet's row first (`rowFirst`)
 * when the IV part's list is the sheet's, newer than the chart.
 */
export type Bottle = {
  id: number
  orderId: number
  given_at: string
  giver: { id: number; name: string } | null
  rate: string | null
  rates: { id: number; at: string | null; rate: string; by: { id: number; name: string } | null; removable: boolean }[]
  ended_at: string | null
  ender: { id: number; name: string } | null
  volume_ml: number | null
  intake_id: number | null
  end_removable: boolean
  /** Taking the end back takes its intake entry too: asked first, then said to the server (with_intake). */
  end_takes_intake: boolean
  intake_addable: boolean
}

/**
 * What is asked before an end is taken back: the end alone, or, when the intake entry made from the bottle goes with
 * it (made by who entered the end, that day), "Its 1,500 ml is on the intake: take that off too?" (R2).
 */
export function takeBackQuestion(b: { volume_ml: number | null; end_takes_intake?: boolean }): { title: string; body: string; yes: string } {
  if (!b.end_takes_intake) return { title: 'Take back this end?', body: 'The bottle reads as running again, and the volume written with its end goes with it. Only if it was recorded by mistake.', yes: 'Take back the end' }
  return {
    title: `${b.volume_ml !== null ? `Its ${b.volume_ml.toLocaleString('en-IN')} ml` : 'Its volume'} is on the intake: take that off too?`,
    body: 'The end is taken back, and its entry comes off the TPR and I/O chart with it. The bottle reads as running again. Only if they were recorded by mistake.',
    yes: 'Take back the end and the intake',
  }
}

export function bottleFrom(orders: ChartOrder[], mar: Mar | null | undefined, doseId: number, rows: InfusionRow[] = [], open = true, rowFirst = false): Bottle | null {
  const order = orders.find((o) => o.doses.some((d) => d.id === doseId))
  const row = rows.find((r) => r.dose_id === doseId)
  const fromRow = (r: InfusionRow): Bottle => ({
    id: r.dose_id,
    orderId: r.order_id,
    given_at: r.started_at,
    giver: r.started_by,
    rate: r.rate,
    rates: r.rates.map((x) => ({ id: x.id, at: x.at, rate: x.rate, by: x.by, removable: x.removable })),
    ended_at: r.ended_at,
    ender: r.ended_by,
    volume_ml: r.volume_ml,
    intake_id: r.intake_id,
    end_removable: r.end_removable,
    end_takes_intake: Boolean(r.end_removable && r.end_takes_intake),
    intake_addable: r.intake_addable,
  })
  // The IV sheet's look is newer than the chart (its running list is the log's): the bottle as its row has it (W5).
  if (row && rowFirst) return fromRow(row)
  const entry = findDose(mar, doseId)
  if (entry && entry.ended_at !== undefined) {
    return {
      id: entry.id,
      orderId: order?.id ?? 0,
      given_at: entry.given_at,
      giver: entry.giver,
      rate: entry.rate ?? null,
      rates: (entry.rates ?? []).map((r) => ({ id: r.id, at: r.at, rate: r.rate, by: r.by, removable: r.removable })),
      ended_at: entry.ended_at ?? null,
      ender: entry.ender ?? null,
      volume_ml: entry.volume_ml ?? null,
      intake_id: entry.intake_id ?? null,
      end_removable: Boolean(entry.end_removable),
      end_takes_intake: Boolean(entry.end_removable && entry.end_takes_intake),
      intake_addable: Boolean(entry.intake_addable),
    }
  }
  const d = order?.doses.find((x) => x.id === doseId)
  if (!order || !d) return row ? fromRow(row) : null
  const own: Bottle = {
    id: d.id,
    orderId: order.id,
    given_at: d.given_at,
    giver: d.giver,
    rate: d.rate ?? null,
    rates: (d.rates ?? []).map((r) => ({ id: r.id, at: r.changed_at, rate: r.rate, by: r.changer, removable: false })),
    ended_at: d.ended_at ?? null,
    ender: d.ender ?? null,
    volume_ml: d.volume_ml ?? null,
    intake_id: d.intake?.id ?? null,
    end_removable: false,
    end_takes_intake: false,
    intake_addable: open && Boolean(d.ended_at) && !d.intake,
  }
  if (!row) return own
  // The chart is newer than the log (its list is the chart's): the bottle as the chart has it, its start, rates and end,
  // so the window says what the list says; what may be done with it (removals, intake) as the log's row says, but only
  // while the row and the chart agree on its end and its intake: never Nurse A's take-back offered on Nurse B's newer
  // end, nor "Add to intake" on a volume the chart has added already (W5).
  const same = row.ended_at === own.ended_at && (row.intake_id ?? null) === own.intake_id
  return {
    ...own,
    rates: own.rates.map((r) => ({ ...r, removable: row.rates.find((x) => x.id === r.id)?.removable ?? false })),
    ...(same ? { end_removable: row.end_removable, end_takes_intake: Boolean(row.end_removable && row.end_takes_intake), intake_addable: row.intake_addable } : {}),
  }
}

/** "IVF Sample NS 500 ml · 500 ml · IV": an infusion order as its line on the IV part reads. */
export const infusionLine = (o: Pick<MarOrder, 'title' | 'dose' | 'route'> | Pick<ChartOrder, 'title' | 'dose' | 'route'>) => [o.title, o.dose, o.route].filter(Boolean).join(' · ')

/** "6:05 AM" when it is today, else "29 Nov 6:05 AM": a start or end in the log. */
export const logTime = (stamp: string, day: string) => (stamp.slice(0, 10) === day ? clock(stamp) : `${shortDate(stamp)} ${clock(stamp)}`)
