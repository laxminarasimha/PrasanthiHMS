import type { FieldErrors } from '../../api'
import { clock } from '../../format'
import type { Question } from '../../questions'
import { addDays, ago, inputValue, serverMs, serverStamp, shortDate, slotWord, whenAt, whenSlot } from './chartClock'
import { initialsOf, type ActionsFor, type Mar, type MarAction, type MarCell, type MarDay, type MarDose, type MarOrder, type MarRow, type MarState } from './marTypes'
import type { Flacc, FluidDay, InfusionSide, PainScale, Rounds, SugarMark, UrineKetones, UrineSugar } from './nursingTypes'

/**
 * The medicine chart laid out for the screen. Nothing here works out what is due: the server sends each cell with its
 * state and the times it changes. Between answers a cell only moves forward by the clock, at those times: upcoming →
 * due → overdue → missed. It never moves back, never leaves done, not given, missed, covered or stopped, and a cell the
 * server gave no chase time is final.
 */

/** Who wrote or recorded something on the chart. */
export type ChartWho = { id: number; name: string } | null

/** A dose as the chart's own list of orders carries it. The fields Stage 2 and the nursing chart added are missing from an older server's answer. */
export type ChartDose = {
  id: number
  given_at: string
  status: 'given' | 'held' | 'refused'
  remarks: string | null
  giver: ChartWho
  given_by: number | null
  created_at: string
  slot?: string | null
  slot_on?: string | null
  dose_given?: string | null
  /** A bottle: its rate as started, when it ended and who recorded that, when that was entered, the volume that went in. */
  rate?: string | null
  ended_at?: string | null
  ended_by?: number | null
  ended_entered_at?: string | null
  volume_ml?: number | null
  /** An insulin dose: the sugar reading it was decided on. */
  admission_vital_id?: number | null
  ender?: ChartWho
  /** The intake entry the finished bottle was added to. */
  intake?: { id: number; admission_dose_id: number } | null
  /** The running bottle's rate changes, oldest first. */
  rates?: { id: number; admission_dose_id: number; changed_at: string; rate: string; changed_by: number | null; changer: ChartWho }[]
}

/** An order as the chart's own list carries it: every medicine and instruction of the stay, running ones first. */
export type ChartOrder = {
  id: number
  kind: 'medicine' | 'instruction'
  title: string
  dose: string | null
  route: string | null
  frequency: string | null
  instructions: string | null
  started_at: string
  stopped_at: string | null
  orderer: ChartWho
  stopper: ChartWho
  doses: ChartDose[]
  slots?: string[] | null
  prn?: boolean | null
  stat?: boolean | null
  planned_stop_on?: string | null
  dose_each_time?: boolean | null
  telephone_doctor_id?: number | null
  confirmed_at?: string | null
  infusion?: InfusionSide | null
  insulin?: boolean | null
}

export type ChartVital = {
  id: number
  recorded_at: string
  temperature_f: number | null
  pulse: number | null
  bp_systolic: number | null
  bp_diastolic: number | null
  resp_rate: number | null
  spo2: number | null
  blood_sugar: number | null
  pain_score: number | null
  notes: string | null
  recorder: ChartWho
  recorded_by: number | null
  created_at: string
  /** Empty on an older row: the scale was not said. */
  pain_scale?: PainScale | null
  pain_detail?: Flacc | null
  /** Empty: not tested. */
  urine_sugar?: UrineSugar | null
  urine_ketones?: UrineKetones | null
  /** The meter's HI or LO; blood_sugar is then empty. */
  blood_sugar_mark?: SugarMark | null
}
export type ChartFluid = {
  id: number
  recorded_at: string
  direction: 'in' | 'out'
  kind: string
  amount_ml: number
  notes: string | null
  recorder: ChartWho
  recorded_by: number | null
  created_at: string
  /** The round it was written with; a link to a row that is gone is read as none. */
  admission_vital_id?: number | null
  /** The finished bottle this intake came from. */
  admission_dose_id?: number | null
}

/**
 * What GET …/chart answers, and every write to the chart answers with. `mar` is the medicine chart for yesterday and
 * today; it is null when the server could not work it out, and missing from a server one release behind. The nursing
 * chart's keys are each left out when the server could not work them out.
 */
export type BedsideChart = {
  open: boolean
  vitals: ChartVital[]
  orders: ChartOrder[]
  fluids: ChartFluid[]
  fluid_days: FluidDay[]
  fluid_kinds: { in: string[]; out: string[] }
  mar?: Mar | null
  /** The server's clock when it answered: the host's clock offset when `mar` is null. */
  now?: string
  /** The stay's entries, uncapped: the sub-tabs and the phone app's "sets recorded". */
  counts?: { vitals: number; fluids: number }
  /** The rounds of the last two fluid days. */
  rounds?: Rounds
  /** The pain scale for the patient's age now, or null when there is no birth date. */
  pain_scale_for_age?: PainScale | null
}

/** What came of one write to the chart: the chart it answered with, or the server's words for each field it refused. */
export type Sent = { ok: true; chart: BedsideChart } | { ok: false; errors: FieldErrors; status: number | null }

const RANK: Partial<Record<MarState, number>> = { upcoming: 0, due: 1, overdue: 2, missed: 3 }
const BY_RANK: MarState[] = ['upcoming', 'due', 'overdue', 'missed']

/** The state of a cell at this moment: the server's, moved forward only, at the times the server gave. */
export function stateAt(cell: MarCell, nowMs: number): MarState {
  const from = RANK[cell.state]
  if (from === undefined || cell.chase_until === null) return cell.state
  let by = 0
  if (nowMs >= serverMs(cell.chase_until)) by = 3
  else if (nowMs >= serverMs(cell.late_from)) by = 2
  else if (nowMs >= serverMs(cell.due_from)) by = 1
  return BY_RANK[Math.max(from, by)]
}

/** A cell that is asking for a dose now: due or overdue. */
export const asking = (state: MarState) => state === 'due' || state === 'overdue'

/** The server's "now", carried forward on this device: the clock every cell is moved by. */
export const serverNow = (offset: number, deviceMs: number) => deviceMs + offset

/** The server's date at this moment. */
export const serverDay = (nowMs: number) => serverStamp(nowMs).slice(0, 10)

/**
 * "Covered by the 8:30 AM dose (28 Nov 10 AM dose)": a dose of the same order given near this time. A time held off by
 * a bottle of an infusion order: "Running since 6:05 AM (29 Nov 6 AM bottle)" while it runs, or, once its end is
 * recorded after this time's whole window, "The 6:05 AM bottle was still running" (the bottle, when it is to hand).
 */
export function coveredLabel(cell: MarCell, bottle?: MarDose | null): string {
  const by = cell.covered_by
  if (!by) return cell.running ? 'A bottle was running' : 'Covered by another dose'
  const cellDay = cell.at.slice(0, 10)
  const time = by.at.slice(0, 10) === cellDay ? clock(by.at) : `${shortDate(by.at)} ${clock(by.at)}`
  if (cell.running) {
    if (bottle && bottle.ended_at) return `The ${time} bottle was still running (ended ${by.at.slice(0, 10) === bottle.ended_at.slice(0, 10) ? clock(bottle.ended_at) : `${shortDate(bottle.ended_at)} ${clock(bottle.ended_at)}`})`
    return `Running since ${time}${bottle ? rateWords(bottle) : ''}`
  }
  const filed = by.slot && by.slot_on ? ` (${shortDate(by.slot_on)} ${slotWord(by.slot)} dose)` : ''
  return `Covered by the ${time} dose${filed}`
}

/** A bottle's rate now, " · 60 ml/hr", from its latest change or the rate it was started at; nothing when none was written. */
function rateWords(bottle: Pick<MarDose, 'rate' | 'rates'>): string {
  const latest = bottle.rates && bottle.rates.length > 0 ? bottle.rates[bottle.rates.length - 1].rate : null
  const rate = latest ?? bottle.rate ?? null
  return rate ? ` · ${rate}` : ''
}

/** A dose of an order given as an infusion: a bottle, which has an end (or none yet). Other doses carry no such key. */
export const isBottle = (d: MarDose) => d.ended_at !== undefined

/** A bottle still recorded as running: started, no end. */
export const stillRunning = (d: MarDose) => d.status === 'given' && d.ended_at === null

/** Any entry of the chart's answer by its id: in a cell, the STAT, the as-needed lane or under other times. */
export function findDose(mar: Mar | null | undefined, id: number): MarDose | null {
  for (const day of mar?.days ?? []) {
    for (const row of day.rows) {
      const lists = [...Object.keys(row.cells).map((slot) => row.cells[slot].doses), row.stat ? row.stat.doses : [], row.prn, row.other]
      for (const list of lists) {
        const found = list.find((d) => d.id === id)
        if (found) return found
      }
    }
  }
  return null
}

/**
 * "The 6:05 AM bottle is still recorded as running: check it, …", for a later time of the order that is asked (A3); a
 * bottle of another day is named by when it was started ("The bottle started yesterday 6:05 AM is …").
 */
export function openBottleLine(cell: MarCell, day: string): string | null {
  if (!cell.open_bottle) return null
  const at = cell.open_bottle.at
  const which = at.slice(0, 10) === day ? `The ${clock(at)} bottle` : `The bottle started ${whenAt(at, day)}`
  return `${which} is still recorded as running: check it, record Finished, or record this bottle if a second line runs.`
}

/**
 * Asked, in the app's own box, before one's own entry is taken off the chart: the medicine and the entry as the chart
 * says it, so the right one is removed. It starts on the button that keeps it.
 */
export const removeQuestion = (d: MarDose, title: string, day: string): Question => ({
  title: 'Remove this entry?',
  sub: `${title} · ${entryLine(d, day)}`,
  body: 'Only do this if it was entered by mistake.',
  yes: 'Remove the entry',
  no: 'Keep it',
  danger: true,
})

/** The target of a tap or a button on the chart: a cell of a day, the as-needed doses of a day, a dose at no set time, one written by hand when the chart could not be worked out, or a start of a bottle (or an insulin at a sugar round) whose time the window works out. */
export type DoseTarget =
  | { kind: 'cell'; orderId: number; day: string; slot: string }
  | { kind: 'prn'; orderId: number; day: string }
  | { kind: 'free'; orderId: number; day: string }
  | { kind: 'plain'; orderId: number }
  | { kind: 'start'; orderId: number }

/** The order another order's dose was given under, with "(STAT)" when it was a STAT. */
function underOrder(title: string, orderId: number, orders: MarOrder[]): string {
  const other = orders.find((o) => o.id === orderId)
  return `${title}${other?.timing === 'stat' ? ' (STAT)' : ''}`
}

/** "Given 9:45 AM under Inj Ceftriaxone 1g (STAT): check before giving." The same medicine given under another order near this time. */
export function otherOrderLine(cell: MarCell, orders: MarOrder[]): string | null {
  const other = cell.other_order_dose
  if (!other) return null
  return `Given ${whenAt(other.at, cell.at.slice(0, 10))} under ${underOrder(other.title, other.order_id, orders)}: check before giving.`
}

/** Who wrote a STAT: the doctor, and for a telephone order also who took it. */
function orderedBy(order: MarOrder): string {
  const t = order.telephone
  if (t) return `${t.doctor?.name ?? 'a doctor'} (T.O. taken by ${order.orderer?.name ?? 'staff'})`
  return order.orderer?.name ?? 'a doctor'
}

/**
 * What tapping a cell offers, by its state at this moment. Enter does the first button only where that is plainly what
 * happened (a dose due now, given now); wherever the nurse must first check something, Enter does nothing.
 */
export const actionsFor: ActionsFor = (cell, order, nowMs) => {
  const state = stateAt(cell, nowMs)
  const today = serverDay(nowMs)
  if (state === 'done' || state === 'not_given') {
    const actions: MarAction[] = cell.doses.some((d) => d.removable) ? ['remove', 'record_another'] : ['record_another']
    return { prompt: null, actions, enter: null }
  }
  if (state === 'stopped') {
    // Stopped before this time: only a dose given before the stop is written up here, with the time it was given.
    const stop = order.stopped_at ?? cell.window_to
    const when = stop.slice(0, 10) === today ? `at ${clock(stop)}` : whenAt(stop, today)
    return { prompt: `Stopped ${when}, before this dose. Record a dose only if it was given before then.`, actions: ['give_at'], enter: null }
  }
  // A bottle running holds the order's next time: never asked, a second bottle only through the check for one.
  if (state === 'covered') return { prompt: `${coveredLabel(cell)}. Not asked.`, actions: ['record_anyway'], enter: null }
  if (state === 'missed' || nowMs > serverMs(cell.window_to)) return { prompt: null, actions: ['give_at', 'not_given'], enter: null }
  // An earlier bottle still recorded as running: the time is asked, but nothing is given on Enter until it is checked.
  const open = openBottleLine(cell, today)
  if (state === 'upcoming') {
    if (!(nowMs >= serverMs(cell.reach_from))) return { prompt: null, actions: [], enter: null }
    return { prompt: [open, `Not due until ${whenSlot(cell.due_from, today)}. Given early?`].filter(Boolean).join(' '), actions: ['give_early', 'not_given', 'give_at'], enter: null }
  }
  if (state === 'due') return { prompt: open, actions: ['give_now', 'not_given', 'give_at'], enter: open ? null : 'give_now' }
  const prompt =
    cell.slot === 'STAT'
      ? `STAT ordered ${whenAt(order.started_at, today)} by ${orderedBy(order)}, not recorded. Check whether it was given before giving it.`
      : `Nothing recorded since ${whenSlot(cell.due_from, today)}. Check whether it was given before giving it.`
  return { prompt: [open, prompt].filter(Boolean).join(' '), actions: ['give_at', 'give_now', 'not_given'], enter: null }
}

/** Whether a tap on the cell opens anything: a cell not yet within reach of its time offers nothing. */
export const tappable = (cell: MarCell, order: MarOrder, nowMs: number) => actionsFor(cell, order, nowMs).actions.length > 0

/**
 * The time a dose given in this cell may be written as, for a date-time box: not before the cell's reach, and not after
 * the server's now or the end of the cell's window, whichever is earlier.
 */
export function timeBox(cell: MarCell, nowMs: number): { min: string; max: string } {
  const end = Math.min(nowMs, serverMs(cell.window_to))
  return { min: inputValue(cell.reach_from), max: inputValue(serverStamp(Number.isNaN(end) ? nowMs : end)) }
}

/**
 * A box for an as-needed dose or one at no set time on a given day: within that day, never after now, and for an order
 * since stopped (`until`), never after its stop.
 */
export function dayBox(day: string, nowMs: number, from?: string, until?: string | null): { min: string; max: string } {
  const start = from && from.slice(0, 10) === day ? from : `${day} 00:00`
  const stop = until ? serverMs(until) : NaN
  const end = Math.min(nowMs, serverMs(`${day} 23:59`), Number.isNaN(stop) ? Infinity : stop)
  return { min: inputValue(start), max: inputValue(serverStamp(end)) }
}

/** "Last given 8:55 AM by Sample Nurse · 1 h 10 min ago (6 AM dose)", or "… under Inj X (STAT)". */
export function lastGivenLine(order: MarOrder, orders: MarOrder[], nowMs: number): string {
  const last = order.last_given
  if (!last) return 'No dose recorded yet'
  const today = serverDay(nowMs)
  const minutes = Math.max(0, Math.round((nowMs - serverMs(last.at)) / 60000))
  const under = last.other_title ? ` under ${underOrder(last.other_title, last.order_id, orders)}` : ''
  let filed = ''
  if (last.slot && /^\d{2}:\d{2}$/.test(last.slot)) filed = ` (${last.slot_on && last.slot_on !== last.at.slice(0, 10) ? `${shortDate(last.slot_on)} ` : ''}${slotWord(last.slot)} dose)`
  else if (last.slot === 'STAT') filed = ' (STAT dose)'
  return `Last given ${whenAt(last.at, today)}${last.by ? ` by ${last.by}` : ''}${Number.isNaN(minutes) ? '' : ` · ${ago(minutes)}`}${under}${filed}`
}

/** "Last given 2:00 PM by Sr. A · 2 doses in the last 24 h", for a medicine given only when needed. */
export function asNeededLine(order: MarOrder, nowMs: number): string {
  const last = order.last_given
  const count = `${order.given_24h} dose${order.given_24h === 1 ? '' : 's'} in the last 24 h`
  if (!last) return `No dose recorded yet · ${count}`
  return `Last given ${whenAt(last.at, serverDay(nowMs))}${last.by ? ` by ${last.by}` : ''} · ${count}`
}

/** The doctor's words for how the medicine is given: "1 g · IV · BD", or the dose left to each time. */
export const orderLine = (o: Pick<MarOrder, 'dose' | 'route' | 'frequency' | 'dose_each_time'>) =>
  [o.dose_each_time ? 'dose decided at each time' : o.dose, o.route, o.frequency].filter(Boolean).join(' · ')

/** "Times: 10 AM, 10 PM (from the word BD)", "As needed", "STAT: given once", or "Times not set". */
export function timingLine(o: MarOrder): string {
  if (o.timing === 'stat') return 'STAT: given once'
  if (o.timing === 'prn') return 'As needed'
  if (o.timing === 'unset') return 'Times not set: nothing will show as due'
  const times = o.ticks.map(slotWord).join(', ')
  return `Times: ${times}${o.ticks_from === 'word' && o.frequency ? ` (from the word ${o.frequency})` : ''}`
}

/** "Course: last day 3 Dec", or "Course ended 3 Dec · still running until a doctor stops it". */
export function courseLine(o: MarOrder): string | null {
  if (o.course_ended_on) return `Course ended ${shortDate(o.course_ended_on)} · still running until a doctor stops it`
  if (o.planned_stop_on && !o.stopped_at) return `Course: last day ${shortDate(o.planned_stop_on)}`
  return null
}

/** "T.O. · Dr X · not yet confirmed", or who confirmed it. */
export function telephoneLine(o: MarOrder): string | null {
  const t = o.telephone
  if (!t) return null
  const from = t.doctor?.name ?? 'a doctor'
  if (t.confirmed_at) return `T.O. from ${from} · confirmed${t.confirmer ? ` by ${t.confirmer.name}` : ''} ${shortDate(t.confirmed_at)} ${clock(t.confirmed_at)}`
  return `T.O. · ${from} · not yet confirmed`
}

/** Telephone orders a doctor has still to confirm, whatever day is shown. */
export const unconfirmed = (mar: Mar) => mar.orders.filter((o) => o.telephone && !o.telephone.confirmed_at)

/** The named doctor, while they may approve IPD, confirms a telephone order; nobody else. */
export const mayConfirm = (o: MarOrder, userId: number | undefined, canApprove: boolean) =>
  Boolean(o.telephone && !o.telephone.confirmed_at && o.telephone.doctor && userId !== undefined && o.telephone.doctor.id === userId && canApprove)

/** One medicine's row on a day, with its order. */
export type DayRow = { order: MarOrder; row: MarRow }

/** The rows of a day in the server's order of the medicines: a STAT not yet given first, then as written. */
export function rowsOf(mar: Mar, date: string): DayRow[] {
  const day = mar.days.find((d) => d.date === date)
  if (!day) return []
  const out: DayRow[] = []
  for (const order of mar.orders) {
    const row = day.rows.find((r) => r.order_id === order.id)
    if (row) out.push({ order, row })
  }
  return out
}

/** The cell an entry of this order would go in: by its column on that day, or the STAT cell. */
export function cellOf(day: MarDay | undefined, orderId: number, slot: string): MarCell | null {
  const row = day?.rows.find((r) => r.order_id === orderId)
  if (!row) return null
  if (slot === 'STAT') return row.stat
  return row.cells[slot] ?? null
}

/** A cell of yesterday still asked for this morning, shown at the top of today's page. */
export type Carried = { order: MarOrder; cell: MarCell; day: string; state: MarState; label: string }

/**
 * "From yesterday": the cells of the day before today still being asked for, after the clock has moved them, and a
 * STAT of yesterday still listed (not recorded, or held, within its 24 hours). Each is tapped as on its own day.
 */
export function fromYesterday(mar: Mar, nowMs: number): Carried[] {
  const date = addDays(mar.to, -1)
  const day = mar.days.find((d) => d.date === date)
  if (!mar.open || !day) return []
  const stat: Carried[] = []
  const timed: Carried[] = []
  for (const { order, row } of rowsOf(mar, date)) {
    if (row.stat) {
      const state = stateAt(row.stat, nowMs)
      const held = state === 'not_given' && row.stat.chase_until !== null && nowMs < serverMs(row.stat.chase_until)
      if (asking(state) || held) stat.push({ order, cell: row.stat, day: date, state, label: `Yesterday ${clock(row.stat.at)} STAT` })
    }
    for (const slot of Object.keys(row.cells).sort()) {
      const cell = row.cells[slot]
      const state = stateAt(cell, nowMs)
      if (asking(state)) timed.push({ order, cell, day: date, state, label: `Yesterday ${slotWord(slot)}` })
    }
  }
  timed.sort((a, b) => (a.cell.at < b.cell.at ? -1 : a.cell.at > b.cell.at ? 1 : 0))
  return [...stat, ...timed]
}

/** Every day of the stay the chart can show, newest first. */
export function stayDays(mar: Mar): string[] {
  const days: string[] = []
  for (let d = mar.stay.to; d >= mar.stay.from && days.length < 400; d = addDays(d, -1)) days.push(d)
  return days
}

/**
 * A cell as the grid shows it at this moment: the word under its time, who recorded it (initials, as on the paper
 * chart, and "+1" for a second entry) and when, and the look that goes with its state. `by` says all of it in one line.
 */
export function cellShown(cell: MarCell, nowMs: number): { state: MarState; word: string; who: string; time: string; by: string; className: string } {
  const state = stateAt(cell, nowMs)
  const given = cell.doses.filter((d) => d.status === 'given')
  const first: MarDose | undefined = given[0] ?? cell.doses[0]
  const who = first ? `${initialsOf(first.giver?.name)}${cell.doses.length > 1 ? ` +${cell.doses.length - 1}` : ''}` : ''
  const time = first ? clock(first.given_at) : ''
  // A bottle started in this time and still running, or the time a running bottle holds off: "Running".
  const running = (state === 'done' && given.some(stillRunning)) || (state === 'covered' && Boolean(cell.running))
  const word: Record<MarState, string> = { upcoming: '', due: 'Due', overdue: 'Overdue', missed: '', done: 'Given', not_given: first?.status === 'refused' ? 'Refused' : 'Not given', covered: 'Covered', stopped: 'Stopped' }
  return { state, word: running ? 'Running' : word[state], who, time, by: first ? `${initialsOf(first.giver?.name)} ${time}${cell.doses.length > 1 ? ` +${cell.doses.length - 1}` : ''}` : '', className: `mar-cell mar-${state.replace('_', '-')}` }
}

/**
 * An entry in words, for the list in a cell's window: "Given 10:05 AM by Sr. Sample · 8 units · note". A bottle says
 * when it was started and at what rate, and its end and volume once recorded: "Started 6:05 AM by Sr. A · 100 ml/hr ·
 * ended 10:30 AM by Sr. B · 300 ml".
 */
export function entryLine(d: MarDose, day: string): string {
  const bottle = isBottle(d) && d.status === 'given'
  const what = bottle ? 'Started' : d.status === 'given' ? 'Given' : d.status === 'refused' ? 'Refused' : 'Not given'
  const parts = [`${what} ${whenAt(d.given_at, day)}${d.giver ? ` by ${d.giver.name}` : ''}`]
  if (d.dose_given) parts.push(d.dose_given)
  if (bottle && d.rate) parts.push(d.rate)
  if (bottle && d.rates) for (const r of d.rates) parts.push(`${r.rate} from ${r.at ? whenAt(r.at, day) : 'a later time'}`)
  if (bottle && d.ended_at) parts.push(`ended ${whenAt(d.ended_at, day)}${d.ender ? ` by ${d.ender.name}` : ''}${d.volume_ml ? ` · ${d.volume_ml} ml` : ''}${d.intake_id ? ' (on the intake)' : ''}`)
  if (bottle && !d.ended_at) parts.push('running')
  if (d.remarks) parts.push(d.remarks)
  return parts.join(' · ')
}
