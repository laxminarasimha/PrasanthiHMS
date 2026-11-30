import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { api, type FieldErrors } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { Popup } from '../../components/Popup'
import { ask } from '../../questions'
import { useSendOnce } from '../../sendOnce'
import { addDays, inputValue, serverMs, serverStamp, shortDate, slotWord, stamp, whenAt } from './chartClock'
import { bottleFrom, laterStartLine, notBefore, plainVolume, RATE_UNITS, rateOf, runningLine, startCells, startChoiceLabel, stoppedLine, takeBackQuestion, typedWhileRunning, type Bottle, type RateUnit, type StartCell } from './ivRows'
import { actionsFor, asNeededLine, cellOf, dayBox, entryLine, isBottle, lastGivenLine, orderLine, otherOrderLine, removeQuestion, serverDay, stateAt, timeBox, type BedsideChart, type DoseTarget, type Sent } from './marGrid'
import type { DoseBody, Mar, MarAction, MarDose } from './marTypes'
import { URINE_KETONES, URINE_SUGAR, type EndBody, type InfusionRow, type IntakeBody, type RateBody, type SugarMark, type UrineKetones, type UrineSugar } from './nursingTypes'
import { BLANK_SUGAR, draftLine, hasSugarReading, mayBeNotNeeded, mayBeSaved, NOT_NEEDED, reasonFrom, sugarBody, sugarProblems, type SugarDraft } from './sugarRows'

/** The reasons a dose was not given, as the ward says them. Only "Patient refused" is a refusal; the rest are held. */
const NOT_GIVEN = ['Patient refused', 'Nil by mouth', 'Not available on the ward', 'Away from the ward (scan or OT)', 'Doctor said hold', 'Vomiting', 'Other']
/** The units an amount decided at each time is written in. None is chosen at first. */
const UNITS = ['units', 'ml', 'mg', 'mcg', 'g'].map((u) => ({ value: u, label: u }))
const RATE_CHIPS = RATE_UNITS.map((u) => ({ value: u, label: u }))
const SUGAR_MARKS = [
  { value: 'HI', label: 'HI (meter)' },
  { value: 'LO', label: 'LO (meter)' },
]
const KINDS = [
  { value: 'IV fluid', label: 'IV fluid' },
  { value: 'Blood', label: 'Blood' },
]

type Step =
  | { name: 'choose' }
  | { name: 'given'; now: boolean; anyway?: boolean }
  | { name: 'not_given' }
  | { name: 'repeat'; message: string | null; body: DoseBody | null }
  | { name: 'finish'; doseId: number }
  | { name: 'rate'; doseId: number }
  | { name: 'intake'; doseId: number }

type Props = {
  target: DoseTarget
  /** The answer that holds the target's day: the chart's own for yesterday and today, or one read for an older day. */
  mar: Mar | null
  /** The chart: its orders (a bottle's doses, an order's note) and its intake (a hand-typed IV row while a bottle ran). */
  chart: BedsideChart
  nowMs: number
  write: boolean
  /** The login charts, whether or not the stay is open: a bottle running at discharge can still be finished. */
  canChart?: boolean
  url: string
  send: (request: () => Promise<{ data: BedsideChart }>) => Promise<Sent>
  /** From the sugar round: the reading typed there, saved together with the insulin given for it, or alone. */
  reading?: SugarDraft | null
  /** Opened on one of a bottle's own steps (the IV part, a bottle's line): Finished, a rate change, or adding it to the intake. */
  bottle?: BottleStep | null
  /** The IV sheet's rows, when the window is opened from it: what this login may do with a bottle the chart's two days do not hold. */
  sheetRows?: InfusionRow[]
  /** The IV sheet's look is newer than the chart (the IV part's list is the sheet's): a bottle is read from its row first (W5). */
  sheetFirst?: boolean
  onClose: (wrote: boolean, day?: string) => void
}

/** One of a bottle's own steps, opened on its own. */
export type BottleStep = { doseId: number; step: 'finish' | 'rate' | 'intake' }

/** The step a window opens at: a bottle's own, or the choices. */
const openingStep = (opened: BottleStep | null | undefined): Step => {
  if (!opened) return { name: 'choose' }
  if (opened.step === 'finish') return { name: 'finish', doseId: opened.doseId }
  if (opened.step === 'rate') return { name: 'rate', doseId: opened.doseId }
  return { name: 'intake', doseId: opened.doseId }
}

/**
 * The window a tap on the medicine chart opens, and the one the IV and sugar parts open: one dose recorded, given or
 * not given, or a bottle started, finished, its rate changed or added to the intake. It reads its cell and its bottle
 * afresh from the latest chart each time it is drawn, so after a refusal or a look it shows what is really recorded.
 * One touch never records anything: every entry is a choice made in here, nothing is filled in for the nurse (no
 * amount, rate, volume or intake), and a choice between two times is asked with neither chosen.
 */
export function DoseWindow({ target, mar, chart, nowMs, write, canChart, url, send, reading, bottle: opened, sheetRows, sheetFirst, onClose }: Props) {
  const today = serverDay(nowMs)
  const [step, setStepState] = useState<Step>(() => openingStep(opened))
  // A start whose time the window works out: the time picked (of two), or the one there is.
  const [picked, setPicked] = useState<DoseTarget | null>(null)
  const [time, setTime] = useState('')
  // The time the window itself put in the box (now, for a dose at no set time): a time left as it was is nothing typed.
  const [filledTime, setFilledTime] = useState('')
  const [amount, setAmount] = useState('')
  const [unit, setUnit] = useState('')
  const [why, setWhy] = useState('')
  const [reason, setReason] = useState('')
  const [otherReason, setOtherReason] = useState('')
  const [rateAmount, setRateAmount] = useState('')
  const [rateUnit, setRateUnit] = useState<RateUnit | ''>('')
  const [finishedAt, setFinishedAt] = useState('')
  // Finished: when, the volume, the intake (never ticked for the nurse), and the next bottle of an order with no set times.
  const [endNow, setEndNow] = useState(true)
  const [volume, setVolume] = useState('')
  const [toIntake, setToIntake] = useState(false)
  const [kind, setKind] = useState('IV fluid')
  const [startNext, setStartNext] = useState(false)
  const [nextAmount, setNextAmount] = useState('')
  const [nextUnit, setNextUnit] = useState<RateUnit | ''>('')
  // A sugar reading typed in this window, for an insulin given from the medicine chart (A16): optional.
  const [sugar, setSugar] = useState<SugarDraft>(BLANK_SUGAR)
  const [errors, setErrors] = useState<FieldErrors>({})
  // One write on its way at a time: a double tap or Enter pressed twice records once. `pressed` names the button.
  const [saving, once] = useSendOnce()
  const [pressed, setPressed] = useState<string | null>(null)
  const [removing, setRemoving] = useState<number | null>(null)
  // "Yes, a second dose was given" waits a second after it appears, so a tap meant for the button before cannot press it.
  const [ready, setReady] = useState(false)
  // The plain list has no chart to say a reason is needed: once the server asks why, the box for it stays.
  const [whyAsked, setWhyAsked] = useState(false)
  // A Finished whose next bottle was refused: the end stands, and the window says so.
  const [endStood, setEndStood] = useState(false)
  // An insulin sent with its reading was refused: the reading is never lost, "Save the reading only" is offered (A14).
  const [readingKept, setReadingKept] = useState(false)
  // A send carrying the reading got no reply, or the server failed: the reading may be in, so from then on this window
  // never offers it on its own, which could save it twice; the Sugar part's list says whether it went in (W11).
  const [readingUnsure, setReadingUnsure] = useState(false)

  useEffect(() => {
    if (step.name !== 'repeat') return
    const timer = window.setTimeout(() => setReady(true), 1000)
    return () => window.clearTimeout(timer)
  }, [step])

  // At each new step the cursor goes to its first box, or to its first button that Enter may press (Close, after a
  // refusal). On opening, the window itself has it, so Enter does only what the cell's state allows, and so it has
  // again on going Back to the choices: never Given now, which a key held down from Back would press.
  const windowBox = useRef<HTMLDivElement>(null)
  const firstStep = useRef(step)
  useEffect(() => {
    if (step === firstStep.current) return
    if (step.name === 'choose') windowBox.current?.closest<HTMLElement>('[role="dialog"]')?.focus()
    else windowBox.current?.querySelector<HTMLElement>('input:not([disabled]), .mar-actions .btn.primary:not([disabled])')?.focus()
  }, [step])

  // ---- What this window is about ----

  const chartOrder = chart.orders.find((o) => o.id === target.orderId) ?? null
  const marOrder = mar?.orders.find((o) => o.id === target.orderId) ?? null
  // An order the IV sheet's look names and neither chart holds yet (written on another device): named from its row.
  const sheetOrder = !chartOrder && !marOrder ? (sheetRows?.find((r) => r.order_id === target.orderId) ?? null) : null
  // A start: the one time it can go in now, a time picked of two, or the as-needed lane, no set times or the STAT. A
  // window opened on a bottle's own step is about that bottle, not a time.
  const resolved: DoseTarget = (() => {
    if (picked) return picked
    if (target.kind !== 'start' || opened) return target
    if (!mar || !marOrder) return { kind: 'plain', orderId: target.orderId }
    if (marOrder.timing === 'prn') return { kind: 'prn', orderId: target.orderId, day: today }
    if (marOrder.timing === 'unset') return { kind: 'free', orderId: target.orderId, day: today }
    if (marOrder.timing === 'stat') {
      const day = mar.days.find((d) => d.rows.some((r) => r.order_id === target.orderId && r.stat))
      return day ? { kind: 'cell', orderId: target.orderId, day: day.date, slot: 'STAT' } : target
    }
    const cells = startCells(mar, target.orderId, nowMs)
    return cells.length === 1 ? { kind: 'cell', orderId: target.orderId, day: cells[0].day, slot: cells[0].slot } : target
  })()
  const t = resolved
  const order = t.kind === 'plain' ? null : marOrder
  const day = t.kind === 'plain' || t.kind === 'start' ? null : t.day
  const dayRows = day ? mar?.days.find((d) => d.date === day) : undefined
  const row = dayRows?.rows.find((r) => r.order_id === target.orderId) ?? null
  const cell = t.kind === 'cell' ? cellOf(dayRows, target.orderId, t.slot) : null
  const title = order?.title ?? chartOrder?.title ?? sheetOrder?.title ?? 'Medicine'
  const infusion = order?.infusion ?? chartOrder?.infusion ?? null
  const eachTime = Boolean(order ? order.dose_each_time : chartOrder?.dose_each_time)
  const insulin = (order?.insulin ?? chartOrder?.insulin) === true
  // The doctor's own note (a sliding scale, say) for a dose decided at each time or an insulin: shown in full above the
  // amount, labelled, never read for a number and never filling anything (A14).
  const doctorsNote = eachTime || insulin ? (order?.instructions ?? chartOrder?.instructions ?? null) : null
  // In the plain list a medicine marked as needed asks why from the start, any other once the server asks.
  const needsWhy = Boolean(order?.reason_needed) || (t.kind === 'plain' && (whyAsked || (chartOrder?.prn === true && chartOrder.stat !== true)))
  const slotless = t.kind === 'free' || t.kind === 'plain'
  const stoppedAt = t.kind === 'prn' ? (order?.stopped_at ?? null) : null
  const sugarRound = Boolean(reading)
  // An insulin given from the medicine chart may carry its reading too, saved with it (A16); never one from a sugar round.
  const offersReading = insulin && !sugarRound && !infusion
  const readingDraft = reading ?? sugar

  const setStep = (next: Step) => {
    setErrors({})
    setReady(false)
    setStepState(next)
  }
  const fillTime = (value: string) => {
    setTime(value)
    setFilledTime(value)
  }

  // ---- What it offers ----

  let offered: { prompt: string | null; actions: MarAction[]; enter: MarAction | null } = { prompt: null, actions: [], enter: null }
  if (cell && order) offered = actionsFor(cell, order, nowMs)
  else if (t.kind === 'prn' && stoppedAt) offered = { prompt: `Stopped ${whenAt(stoppedAt, today)}: record a dose only if it was given before then.`, actions: ['give_at'], enter: null }
  else if (t.kind === 'prn') offered = { prompt: null, actions: day === today ? ['give_now', 'give_at'] : ['give_at'], enter: null }
  else if (t.kind === 'free') offered = { prompt: null, actions: day === today ? ['give_now', 'give_at', 'not_given'] : ['give_at', 'not_given'], enter: null }
  else if (t.kind === 'plain') offered = { prompt: null, actions: ['give_at', 'not_given'], enter: null }
  if (!write) offered = { ...offered, actions: [], enter: null }
  const state = cell ? stateAt(cell, nowMs) : null
  // A start (a bottle from the IV part, an insulin at a sugar round) of a timed order at a moment two of its times can
  // take it, or a tap on one of those two times of a bottle: which one is asked, neither chosen (A5).
  const choices: StartCell[] = marOrder?.timing === 'times' && write && !opened && (t.kind === 'start' || (infusion && t.kind === 'cell')) ? startCells(mar, target.orderId, nowMs) : []
  const asksWhich = choices.length === 2 && (t.kind === 'start' || (t.kind === 'cell' && choices.some((c) => c.day === t.day && c.slot === t.slot)))
  if (asksWhich) offered = { ...offered, actions: offered.actions.filter((a) => a === 'not_given' || a === 'give_at' || a === 'remove'), enter: null }
  const late = Boolean(cell && (state === 'missed' || state === 'stopped' || nowMs > serverMs(cell.window_to)))
  // A time of today that is not yet overdue: due or upcoming, or one whose dose was recorded meanwhile (a Given now
  // refused as already given) while the time is still not late. Not given there is not given now; overdue, or of an
  // earlier day, it may be charted hours later.
  const notOverdueToday = Boolean(cell && day === today && !late && state !== 'overdue' && nowMs < serverMs(cell.late_from))
  // The reading goes with a dose only when the dose is recorded as happening now: given now (its time is then the
  // server's now, overdue or not), or not given at a time of today not yet overdue. One recorded with a time of its own,
  // or not given for a time gone by, never carries it (nothing here asks when the reading was taken), and the window
  // says where such a reading is recorded instead (W1). A second dose asked after a refusal goes as the first.
  const readingNow = offersReading && ((step.name === 'given' && step.now && !slotless) || (step.name === 'not_given' && notOverdueToday))
  const resentNow = offersReading && step.name === 'repeat' && step.body !== null && !step.body.given_at
  const withReading = sugarRound || ((readingNow || resentNow) && hasSugarReading(sugar))
  const entries: MarDose[] = cell ? cell.doses : t.kind === 'prn' ? (row?.prn ?? []) : t.kind === 'free' ? (row?.other ?? []) : []
  // The server's now, as a date-time box holds it: no time after it is taken.
  const nowBox = inputValue(serverStamp(nowMs))
  const box = cell ? timeBox(cell, nowMs) : day ? dayBox(day, nowMs, undefined, stoppedAt) : { min: undefined, max: nowBox }

  // The bottle this cell is about when it is not one of its own entries: the one that holds this time off, or an earlier
  // one still recorded as running when this time is asked.
  const heldBy = cell?.running && cell.covered_by ? cell.covered_by.dose_id : (cell?.open_bottle?.dose_id ?? null)
  const bottleOf = (doseId: number) => bottleFrom(chart.orders, mar, doseId, sheetRows, chart.open, sheetFirst)
  const outside = heldBy !== null && !entries.some((d) => d.id === heldBy) ? bottleOf(heldBy) : null
  // The order's stop, from the chart or from the medicine chart's own answer, whose look may have brought it first.
  const stopLine = chartOrder?.stopped_at ? stoppedLine(chartOrder, today) : marOrder?.stopped_at ? stoppedLine(marOrder, today) : null
  // Finished on a closed case: the chart can be read but a bottle running at discharge can still be ended.
  const mayEnd = write || Boolean(canChart && !chart.open)

  // ---- Sending ----

  const bodyFor = (status: DoseBody['status'], remarks: string | null, givenAt: string | null, confirm: boolean): DoseBody => {
    const body: DoseBody = { status, remarks }
    if (cell && day) {
      body.slot = cell.slot
      body.slot_on = day
    }
    if (t.kind === 'prn') body.slot = 'PRN'
    if (givenAt) body.given_at = givenAt
    if (status === 'given' && eachTime) body.dose_given = `${amount.trim()} ${unit}`
    if (status === 'given' && infusion) {
      const rate = rateOf(rateAmount, rateUnit)
      if (rate) body.rate = rate
      if (infusion === 'drug' && finishedAt) body.ended_at = stamp(finishedAt)
    }
    if (confirm) body.confirm_repeat = true
    return body
  }

  /** Where a dose goes: with its reading to the sugar round (the two saved together or not at all), else as a dose. */
  const request = (body: DoseBody) => {
    if (!withReading) return () => api.post<BedsideChart>(`${url}/orders/${target.orderId}/doses`, body)
    const { confirm_repeat, ...dose } = body
    return () => api.post<BedsideChart>(`${url}/sugar`, { ...sugarBody(readingDraft), insulin: { order_id: target.orderId, ...dose }, ...(confirm_repeat ? { confirm_repeat: true } : {}) })
  }

  /** The sugar round's refusals of the insulin come keyed under insulin.: shown by the boxes here as any dose's. */
  const plainErrors = (errs: FieldErrors): FieldErrors => {
    const out: FieldErrors = {}
    for (const key of Object.keys(errs)) out[key.indexOf('insulin.') === 0 ? key.slice(8) : key] = errs[key]
    return out
  }

  /** Sends one dose. A refusal a deliberate second press can pass turns this window into that question. */
  const post = async (body: DoseBody, by: string | null = null) => {
    if (saving) return
    if (withReading) {
      const problems = sugarProblems(readingDraft)
      if (Object.keys(problems).length) return setErrors(problems)
    }
    const sent = await once(() => {
      setErrors({})
      setPressed(by)
      return send(request(body))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    if (withReading && (sent.status === null || sent.status >= 500)) {
      // No reply, or the server failing: the dose and its reading may both be in (they are saved together or not at all).
      setReadingUnsure(true)
      setReadingKept(false)
      return setErrors({ _: mayBeSaved(sent.status, 'this dose and its reading', 'the Sugar part’s list') })
    }
    // Refused: nothing of the round was kept, so the reading waits here and may be saved on its own, unless an earlier
    // send of it got no reply.
    if (withReading && !readingUnsure) setReadingKept(true)
    const errs = plainErrors(sent.errors)
    if (t.kind === 'plain' && body.status === 'given' && errs.remarks) {
      setWhyAsked(true)
      return setErrors(errs)
    }
    const close = slotless && errs.given_at !== undefined && errs.given_at.indexOf('less than 30 minutes') !== -1 ? errs.given_at : undefined
    const again = errs.confirm_repeat ?? close
    if (again && !body.confirm_repeat) return setStep({ name: 'repeat', message: again, body })
    setErrors(errs)
  }

  /** "Save the reading only": a questioned insulin never loses the reading (A14). */
  const readingOnly = async () => {
    const problems = sugarProblems(readingDraft)
    if (Object.keys(problems).length) return setErrors(problems)
    const sent = await once(() => {
      setPressed('reading')
      return send(() => api.post<BedsideChart>(`${url}/sugar`, sugarBody(readingDraft)))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    if (sent.status === null || sent.status >= 500) {
      setReadingUnsure(true)
      setReadingKept(false)
      return setErrors({ _: mayBeSaved(sent.status, 'the reading', 'the Sugar part’s list') })
    }
    setErrors(plainErrors(sent.errors))
  }

  const remove = async (d: MarDose) => {
    if (!(await ask(removeQuestion(d, title, day ?? today)))) return
    const sent = await once(() => {
      setRemoving(d.id)
      return send(() => api.delete(`${url}/doses/${d.id}`))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    setErrors({ _: sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not remove it.' })
  }

  /** One of a bottle's own writes: its end taken back, a rate change removed. */
  const bottleWrite = async (which: string, call: () => Promise<{ data: BedsideChart }>, question: { title: string; body: string; yes: string }) => {
    if (!(await ask({ ...question, no: 'Keep it', danger: true }))) return
    const sent = await once(() => {
      setPressed(which)
      return send(call)
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    setErrors({ _: sent.errors.entry ?? Object.values(sent.errors)[0] ?? 'Could not save.' })
  }

  const givenChecks = (): FieldErrors => {
    const missing: FieldErrors = {}
    if (eachTime && !(/^\d{1,5}(\.\d{1,2})?$/.test(amount.trim()) && Number(amount) > 0)) missing.dose_given = 'Enter the amount given, as a number.'
    else if (eachTime && !unit) missing.dose_given = 'Choose the unit of the amount given.'
    if (needsWhy && !why.trim()) missing.remarks = 'Say why it was given.'
    if (infusion && (rateAmount.trim() !== '' || rateUnit !== '') && !rateOf(rateAmount, rateUnit)) missing.rate = 'Write the rate as a number, and choose ml/hr or drops/min.'
    if (withReading) Object.assign(missing, sugarProblems(readingDraft))
    return missing
  }

  const choose = (action: MarAction) => {
    if (action === 'give_now' || action === 'give_early') {
      // Given now goes at once when nothing more is needed; a bottle (its rate), an amount, a reason or a reading ask first.
      if (eachTime || needsWhy || slotless || infusion || offersReading) {
        fillTime(slotless ? inputValue(serverStamp(nowMs)) : '')
        return setStep({ name: 'given', now: !slotless })
      }
      return void post(bodyFor('given', null, null, false), action)
    }
    fillTime('')
    if (action === 'give_at') return setStep({ name: 'given', now: false })
    if (action === 'not_given') return setStep({ name: 'not_given' })
    if (action === 'record_anyway') return setStep({ name: 'given', now: false, anyway: true })
    if (action === 'record_another') {
      // Another bottle in a time that had its bottle: its time, then the server asks whether it is a replacement.
      if (infusion) return setStep({ name: 'given', now: false })
      return setStep(state === 'done' ? { name: 'repeat', message: null, body: null } : { name: 'given', now: false })
    }
  }

  /** One of the two times picked: the bottle goes in it, started now. */
  const pick = (c: StartCell) => {
    setPicked({ kind: 'cell', orderId: target.orderId, day: c.day, slot: c.slot })
    fillTime('')
    setStep({ name: 'given', now: true })
  }

  const saveGiven = () => {
    const missing = givenChecks()
    if (step.name === 'given' && !step.now && !time) missing.given_at = 'Enter the time it was given.'
    if (Object.keys(missing).length) return setErrors(missing)
    void post(bodyFor('given', needsWhy ? why.trim() : null, step.name === 'given' && step.now ? null : stamp(time), false))
  }

  const saveNotGiven = () => {
    const missing: FieldErrors = {}
    if (!reason) missing.remarks = 'Choose why it was not given.'
    else if (reason === 'Other' && !otherReason.trim()) missing.remarks = 'Write why it was not given.'
    if ((late || slotless || t.kind === 'prn') && !time) missing.given_at = 'Enter the time.'
    if (withReading) Object.assign(missing, sugarProblems(readingDraft))
    if (Object.keys(missing).length) return setErrors(missing)
    const remarks = reason === 'Other' ? otherReason.trim() : reason
    void post(bodyFor(reason === 'Patient refused' ? 'refused' : 'held', remarks, time ? stamp(time) : null, false))
  }

  const secondDose = () => {
    if (step.name !== 'repeat') return
    if (step.body) return void post({ ...step.body, confirm_repeat: true })
    const missing = givenChecks()
    if (!time) missing.given_at = 'Enter the time the second dose was given.'
    if (Object.keys(missing).length) return setErrors(missing)
    void post(bodyFor('given', needsWhy ? why.trim() : null, stamp(time), true))
  }

  // ---- A bottle's own steps ----

  const stepBottle: Bottle | null = step.name === 'finish' || step.name === 'rate' || step.name === 'intake' ? bottleOf(step.doseId) : null
  /**
   * "Order stopped 3:10 AM by Dr Sample" for a bottle whose order was stopped: from the chart, from the medicine chart's
   * answer this window was given (its look may have brought the stop first), or from the IV sheet's row, which may
   * have too. A bottle the chart does not hold yet is the order this window is about.
   */
  const stopOf = (b: Bottle): string | null => {
    const orderId = b.orderId || target.orderId
    const o = chart.orders.find((x) => x.id === orderId)
    if (o?.stopped_at) return stoppedLine(o, today)
    const m = mar?.orders.find((x) => x.id === orderId)
    if (m?.stopped_at) return stoppedLine(m, today)
    const stop = sheetRows?.find((r) => r.dose_id === b.id)?.order_stopped
    return stop ? stoppedLine({ stopped_at: stop.at, stopper: stop.by }, today) : null
  }
  const stepStop = stepBottle ? stopOf(stepBottle) : null

  const saveFinish = async () => {
    if (!stepBottle || saving) return
    const missing: FieldErrors = {}
    const v = volume.trim()
    if (v !== '' && !(/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 10000)) missing.volume_ml = 'Enter the volume in millilitres, from 1 to 10,000.'
    if (toIntake && v === '') missing.volume_ml = 'Enter the volume that went in, to add it to the intake.'
    if ((!endNow || !chart.open) && !time) missing.ended_at = 'Enter the time it finished.'
    const next = startNext ? rateOf(nextAmount, nextUnit) : null
    if (startNext && (nextAmount.trim() !== '' || nextUnit !== '') && !next) missing.rate = 'Write the next bottle’s rate as a number, and choose ml/hr or drops/min.'
    if (Object.keys(missing).length) return setErrors(missing)
    const body: EndBody = {}
    if (!endNow || !chart.open) body.ended_at = stamp(time)
    if (v !== '') body.volume_ml = Number(v)
    if (toIntake) {
      body.to_intake = true
      body.kind = kind === 'Blood' ? 'Blood' : 'IV fluid'
    }
    let ended = false
    const sent = await once(async () => {
      setErrors({})
      setPressed('finish')
      const end = await send(() => api.post<BedsideChart>(`${url}/doses/${stepBottle.id}/end`, body))
      if (!end.ok || !startNext) return end
      ended = true
      // Then the next bottle, one after the other; if it is refused, the end stands and the window says so (A6).
      const start: DoseBody = { status: 'given' }
      if (next) start.rate = next
      return send(() => api.post<BedsideChart>(`${url}/orders/${stepBottle.orderId || target.orderId}/doses`, start))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    if (ended) setEndStood(true)
    setErrors(sent.errors)
  }

  const saveRate = async () => {
    if (!stepBottle || saving) return
    const missing: FieldErrors = {}
    const rate = rateOf(rateAmount, rateUnit)
    if (!rate) missing.rate = 'Write the new rate as a number, and choose ml/hr or drops/min.'
    if (!endNow && !time) missing.changed_at = 'Enter the time the rate was changed.'
    if (Object.keys(missing).length) return setErrors(missing)
    const body: RateBody = { rate: rate ?? '' }
    if (!endNow) body.changed_at = stamp(time)
    const sent = await once(() => {
      setErrors({})
      setPressed('rate')
      return send(() => api.post<BedsideChart>(`${url}/doses/${stepBottle.id}/rate`, body))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    setErrors(sent.errors)
  }

  const saveIntake = async () => {
    if (!stepBottle || saving) return
    const v = volume.trim()
    if (stepBottle.volume_ml === null && !(/^\d{1,5}$/.test(v) && Number(v) >= 1 && Number(v) <= 10000)) return setErrors({ volume_ml: 'Enter the volume that went in, in millilitres.' })
    const body: Partial<IntakeBody> = { kind: kind === 'Blood' ? 'Blood' : 'IV fluid' }
    if (stepBottle.volume_ml === null) body.volume_ml = Number(v)
    const sent = await once(() => {
      setErrors({})
      setPressed('intake')
      return send(() => api.post<BedsideChart>(`${url}/doses/${stepBottle.id}/intake`, body))
    })
    if (!sent) return
    if (sent.ok) return onClose(true, day ?? undefined)
    setErrors(sent.errors)
  }

  /** What Enter does: the one action the cell's state gives it, the step's save, or Close after a refusal. */
  const enter = () => {
    if (saving) return
    if (step.name === 'choose' && offered.enter) return choose(offered.enter)
    if (step.name === 'given') return saveGiven()
    if (step.name === 'not_given') return saveNotGiven()
    if (step.name === 'finish') return void saveFinish()
    if (step.name === 'rate') return void saveRate()
    if (step.name === 'intake') return void saveIntake()
    if (step.name === 'repeat' && step.message) return onClose(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    enter()
  }

  // Enter pressed on the window itself (where it opens, with no box) is taken here; a key held down never repeats it.
  useEffect(() => {
    const dialog = windowBox.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      if (e.repeat) {
        e.preventDefault()
        return
      }
      if (e.target !== e.currentTarget) return
      e.preventDefault()
      enter()
    }
    dialog.addEventListener('keydown', key)
    return () => dialog.removeEventListener('keydown', key)
  })

  // ---- Drawn ----

  const label: Record<MarAction, string> = {
    give_now: infusion ? 'Started now' : 'Given now',
    give_early: infusion ? 'Started now (early)' : 'Given now (early)',
    give_at: infusion ? 'Started at another time…' : state === 'overdue' || late || t.kind === 'plain' || stoppedAt ? 'It was given at…' : 'Given at another time…',
    not_given: 'Not given…',
    record_another: infusion ? 'Another bottle for this time…' : state === 'done' ? 'Record another dose…' : 'Record a dose…',
    record_anyway: infusion ? 'Start a bottle anyway…' : 'Record a dose anyway…',
    remove: 'Remove',
  }

  const what = stepBottle
    ? `Bottle started ${whenAt(stepBottle.given_at, today)}`
    : cell
      ? cell.slot === 'STAT'
        ? `STAT, ordered ${whenAt(order?.started_at ?? cell.at, today)}`
        : `${slotWord(cell.slot)} ${infusion ? 'bottle' : 'dose'}`
      : t.kind === 'prn'
        ? 'As needed'
        : t.kind === 'free'
          ? 'No set times'
          : t.kind === 'start'
            ? infusion
              ? 'A bottle now'
              : 'A dose now'
            : 'Recorded by hand'
  const orderWords = order
    ? orderLine(order)
    : chartOrder
      ? orderLine({ dose: chartOrder.dose, route: chartOrder.route, frequency: chartOrder.frequency, dose_each_time: Boolean(chartOrder.dose_each_time) })
      : sheetOrder
        ? orderLine({ dose: sheetOrder.dose, route: sheetOrder.route, frequency: null, dose_each_time: false })
        : ''
  const sub = [orderWords, day && !stepBottle ? `${what}, ${day === today ? 'today' : day === addDays(today, -1) ? 'yesterday' : shortDate(day)}` : what].filter(Boolean).join(' · ')
  const other = cell && mar ? otherOrderLine(cell, mar.orders) : null
  // A start resolved to the plain list (no medicine chart) is written by hand, as the plain list is: never "gone".
  const gone = t.kind !== 'plain' && t.kind !== 'start' && (!order || (t.kind === 'cell' && !cell)) && !stepBottle
  const field = (key: string) => errors[key] && <span className="field-error">{errors[key]}</span>
  const timeField = (labelText: string, key = 'given_at', withBox = box) => (
    <label className="field">
      <span className="field-label">
        {labelText}
        <span className="req"> *</span>
      </span>
      <input type="datetime-local" min={withBox.min} max={withBox.max} value={time} onChange={(e) => setTime(e.target.value)} aria-invalid={Boolean(errors[key])} />
      {field(key)}
    </label>
  )
  const noteField = doctorsNote && (
    <div className="dose-note">
      <span className="field-label">Doctor’s note</span>
      <p>{doctorsNote}</p>
    </div>
  )
  const amountFields = eachTime && (
    <>
      <label className="field">
        <span className="field-label">
          Amount given<span className="req"> *</span>
        </span>
        <input type="number" min={0} step="any" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={Boolean(errors.dose_given)} />
      </label>
      <ChoiceChips label="Unit" required options={UNITS} value={unit} onChange={setUnit} />
      {field('dose_given')}
    </>
  )
  const reasonChip = reasonFrom(readingDraft)
  const whyField = needsWhy && (
    <label className="field">
      <span className="field-label">
        Why it was given<span className="req"> *</span>
      </span>
      <input maxLength={255} placeholder="e.g. fever 101°F, pain" value={why} onChange={(e) => setWhy(e.target.value)} aria-invalid={Boolean(errors.remarks)} />
      {reasonChip && (
        <span className="dose-use">
          <button type="button" className="chip" onClick={() => setWhy(reasonChip)}>
            Use: {reasonChip}
          </button>
        </span>
      )}
      {field('remarks')}
    </label>
  )
  const rateFields = (amountValue: string, setAmountValue: (v: string) => void, unitValue: RateUnit | '', setUnitValue: (v: RateUnit | '') => void, labelText: string, key = 'rate') => (
    <div className="dose-rate">
      <label className="field">
        <span className="field-label">{labelText}</span>
        <input type="number" min={0} step="any" inputMode="decimal" value={amountValue} onChange={(e) => setAmountValue(e.target.value)} aria-invalid={Boolean(errors[key])} />
      </label>
      <ChoiceChips label="Unit" options={RATE_CHIPS} value={unitValue} onChange={(v) => setUnitValue(v === 'ml/hr' || v === 'drops/min' ? v : '')} />
      {field(key)}
    </div>
  )
  const bottleFields = infusion && (
    <>
      {rateFields(rateAmount, setRateAmount, rateUnit, setRateUnit, 'Rate set (optional)')}
      {infusion === 'drug' && (
        <label className="field">
          <span className="field-label">Finished at, if it has (optional)</span>
          <input type="datetime-local" min={box.min} max={nowBox} value={finishedAt} onChange={(e) => setFinishedAt(e.target.value)} aria-invalid={Boolean(errors.ended_at)} />
          {field('ended_at')}
        </label>
      )}
    </>
  )
  // The sugar round's reading, typed on the round's form: saved with this insulin, or (after a refusal) on its own. On
  // the medicine chart, the reading an insulin given or not given now is for; with a dose at a time of its own, where a
  // reading is recorded instead, naming one typed earlier in this window, which is not sent with it.
  const readingFields = sugarRound ? (
    <p className="dose-reading">
      With the reading: <strong>{draftLine(readingDraft) || 'no reading'}</strong>
    </p>
  ) : !readingNow ? (
    offersReading && (
      <p className={hasSugarReading(sugar) ? 'small mar-warn' : 'muted small'}>
        {hasSugarReading(sugar) ? `${draftLine(sugar)} is not saved here. Record it on the Sugar part, with the time it was taken.` : 'Record a sugar reading taken earlier on the Sugar part, with the time it was taken.'}
      </p>
    )
  ) : (
    offersReading && (
      <fieldset className="dose-sugar">
        <legend>The sugar reading this dose is for (optional)</legend>
        <label className="field">
          <span className="field-label">GRBS (mg/dL)</span>
          <input type="number" inputMode="numeric" min={10} max={1500} value={sugar.grbs} disabled={sugar.mark !== ''} onChange={(e) => setSugar({ ...sugar, grbs: e.target.value })} aria-invalid={Boolean(errors.blood_sugar)} />
        </label>
        <ChoiceChips label="Or the meter shows" options={SUGAR_MARKS} value={sugar.mark} onChange={(v) => setSugar({ ...sugar, mark: v === 'HI' || v === 'LO' ? (v as SugarMark) : '', grbs: v ? '' : sugar.grbs })} error={errors.blood_sugar_mark} />
        <ChoiceChips label="Urine sugar" options={URINE_SUGAR.map((w) => ({ value: w, label: w }))} value={sugar.urineSugar} onChange={(v) => setSugar({ ...sugar, urineSugar: v as UrineSugar | '' })} />
        <ChoiceChips label="Urine ketones" options={URINE_KETONES.map((w) => ({ value: w, label: w }))} value={sugar.urineKetones} onChange={(v) => setSugar({ ...sugar, urineKetones: v as UrineKetones | '' })} />
        {field('blood_sugar')}
      </fieldset>
    )
  )
  const notGivenReasons = (mayBeNotNeeded(order, chartOrder) ? [NOT_NEEDED, ...NOT_GIVEN] : NOT_GIVEN).map((r) => ({ value: r, label: r }))

  /** A bottle's line and what may be done with it: Finished and a rate change while it runs, its intake and its end once ended. */
  const bottleBox = (b: Bottle, extra: ReactNode = null) => {
    const running = b.ended_at === null
    // An older bottle still open while a later one of its order was started: "No end recorded · a later bottle started …".
    const bottleOrder = chart.orders.find((o) => o.id === b.orderId)
    const later = running && bottleOrder ? laterStartLine(bottleOrder, { id: b.id, given_at: b.given_at }, today) : null
    return (
      <div className="bottle-box" key={b.id}>
        <p className="bottle-line">{running ? runningLine({ given_at: b.given_at, giver: b.giver, rate: b.rate, rates: b.rates }, today) : `Ended ${whenAt(b.ended_at ?? '', today)}${b.ender ? ` by ${b.ender.name}` : ''}${b.volume_ml ? ` · ${b.volume_ml} ml${b.intake_id ? ' (added to intake)' : ''}` : ''}`}</p>
        {later && <p className="small mar-warn">{later}</p>}
        {extra}
        {mayEnd && (
          <div className="mar-actions">
            {running && (
              <button type="button" className="btn" disabled={saving} onClick={() => setStep({ name: 'finish', doseId: b.id })}>
                Finished…
              </button>
            )}
            {/* A stopped order's bottle is taken down and finished, never run on at a new rate (A4). */}
            {running && write && !stopOf(b) && (
              <button type="button" className="btn" disabled={saving} onClick={() => setStep({ name: 'rate', doseId: b.id })}>
                Change rate…
              </button>
            )}
            {!running && b.intake_addable && (
              <button type="button" className="btn" disabled={saving} onClick={() => setStep({ name: 'intake', doseId: b.id })}>
                Add to intake…
              </button>
            )}
            {/* The intake entry the ender made from it that day goes with it, once asked (R2). */}
            {!running && b.end_removable && (
              <button type="button" className="btn ghost" disabled={saving} onClick={() => void bottleWrite(`undo-${b.id}`, () => (b.end_takes_intake ? api.delete(`${url}/doses/${b.id}/end`, { data: { with_intake: true } }) : api.delete(`${url}/doses/${b.id}/end`)), takeBackQuestion(b))}>
                {saving && pressed === `undo-${b.id}` ? 'Taking back…' : 'Take back the end'}
              </button>
            )}
          </div>
        )}
        {write &&
          b.rates
            .filter((r) => r.removable)
            .map((r) => (
              <p key={r.id} className="small muted">
                {r.rate} from {r.at ? whenAt(r.at, today) : 'a later time'}
                <button type="button" className="link danger mar-inline-btn" disabled={saving} onClick={() => void bottleWrite(`rate-${r.id}`, () => api.delete(`${url}/doses/${b.id}/rates/${r.id}`), { title: 'Remove this rate change?', body: `${r.rate}, recorded by mistake.`, yes: 'Remove the rate change' })}>
                  Remove
                </button>
              </p>
            ))}
      </div>
    )
  }

  const timeChoice = (key: string, labelText: string, max: string, nowWords = 'Now') => (
    <>
      {chart.open && (
        <ChoiceChips
          label="When"
          allowClear={false}
          options={[
            { value: 'now', label: nowWords },
            { value: 'at', label: 'At another time…' },
          ]}
          value={endNow ? 'now' : 'at'}
          onChange={(v) => setEndNow(v === 'now')}
        />
      )}
      {(!endNow || !chart.open) && timeField(labelText, key, { min: stepBottle ? inputValue(notBefore(stepBottle)) : undefined, max })}
    </>
  )

  // What is typed in the step shown and not yet sent: Escape, Close or a click outside ask before it is lost.
  const filled =
    !gone &&
    ((step.name !== 'choose' && time !== filledTime) ||
      ((step.name === 'given' || (step.name === 'repeat' && !step.body)) && ((eachTime && (amount.trim() !== '' || unit !== '')) || (needsWhy && why.trim() !== '') || rateAmount.trim() !== '' || rateUnit !== '' || finishedAt !== '')) ||
      (step.name === 'not_given' && (reason !== '' || otherReason.trim() !== '')) ||
      // A reading typed or only tapped in (HI, LO, a strip), in whatever step: it stays until the window closes (W10).
      (offersReading && hasSugarReading(sugar)) ||
      ((step.name === 'finish' || step.name === 'intake') && (volume.trim() !== '' || toIntake || startNext)) ||
      (step.name === 'rate' && (rateAmount.trim() !== '' || rateUnit !== '')))
  const timeShown = (step.name === 'given' && (!step.now || slotless)) || (step.name === 'not_given' && (late || slotless)) || (step.name === 'repeat' && !step.body) || ((step.name === 'finish' || step.name === 'rate') && (!endNow || !chart.open))
  const askingMore = step.name === 'given' || (step.name === 'repeat' && !step.body)
  const inline = [
    ...(timeShown ? ['given_at', 'ended_at', 'changed_at'] : []),
    ...(askingMore && eachTime ? ['dose_given'] : []),
    ...((askingMore && needsWhy) || step.name === 'not_given' ? ['remarks'] : []),
    ...((askingMore && infusion) || step.name === 'rate' || (step.name === 'finish' && startNext) ? ['rate'] : []),
    ...(askingMore && infusion === 'drug' ? ['ended_at'] : []),
    ...(step.name === 'finish' || step.name === 'intake' ? ['volume_ml'] : []),
    ...(readingNow ? ['blood_sugar', 'blood_sugar_mark'] : []),
  ]
  const leftOver = endStood
    ? []
    : Object.keys(errors)
        .filter((key) => inline.indexOf(key) === -1)
        .map((key) => errors[key])

  const back = (
    <button type="button" className="btn ghost" disabled={saving} onClick={() => (opened ? onClose(false) : setStep({ name: 'choose' }))}>
      {opened ? 'Cancel' : 'Back'}
    </button>
  )
  // After a refused insulin the reading is never lost: it may be saved on its own (A14).
  const readingOnlyButton = (
    <button type="button" className="btn" disabled={saving} onClick={() => void readingOnly()}>
      {saving && pressed === 'reading' ? 'Saving…' : 'Save the reading only'}
    </button>
  )

  return (
    <Popup title={title} sub={sub} size="slim" focus="window" busy={saving} unsaved={filled} onClose={() => onClose(false)} onSubmit={submit}>
      <div className="mar-window" ref={windowBox}>
        {gone && <p className="muted">This dose is no longer on the chart as it was. Close this and look again.</p>}
        {!gone && step.name === 'choose' && (
          <>
            {sugarRound && readingFields}
            {offered.prompt && <p className="notice warn">{offered.prompt}</p>}
            {other && <p className="notice warn">{other}</p>}
            {stopLine && infusion && <p className="notice warn">{stopLine}</p>}
            {noteField}
            {outside && bottleBox(outside)}
            {order && <p className="muted small">{order.timing === 'prn' ? asNeededLine(order, nowMs) : lastGivenLine(order, mar?.orders ?? [], nowMs)}</p>}
            {entries.length > 0 && (
              <ul className="mar-entries">
                {entries.map((d) => {
                  const own = isBottle(d) && d.status === 'given' ? bottleOf(d.id) : null
                  return (
                    <li key={d.id} className={d.status}>
                      <span className="grow">
                        {entryLine(d, day ?? today)}
                        {d.placed && <small className="muted"> · filed here by its time</small>}
                        {own && bottleBox(own)}
                      </span>
                      {write && d.removable && (
                        <button type="button" className="link danger" disabled={saving} onClick={() => void remove(d)}>
                          {saving && removing === d.id ? 'Removing…' : 'Remove'}
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
            {entries.length === 0 && state === 'missed' && <p className="muted small">Nothing was recorded for this dose.</p>}
            {t.kind === 'plain' && <p className="muted small">Write the time the dose was given, or the time it was decided not to give it.</p>}
            {t.kind === 'start' && choices.length === 0 && marOrder?.timing === 'times' && (
              <p className="muted small">{infusion ? 'No time of this order can take a bottle now. Record it on the medicine chart with the time it was started.' : 'No time of this order can take a dose now. Record it on the medicine chart with the time it was given.'}</p>
            )}
            {asksWhich && (
              <div className="mar-actions" role="group" aria-label={`Which time is this ${infusion ? 'bottle' : 'dose'} for?`}>
                <p className="field-label dose-which">Which time is this {infusion ? 'bottle' : 'dose'} for?</p>
                {choices.map((c) => (
                  <button key={`${c.day}-${c.slot}`} type="button" className="btn" disabled={saving} onClick={() => pick(c)}>
                    {startChoiceLabel(c, nowMs, today, infusion ? 'bottle' : 'dose')}
                  </button>
                ))}
              </div>
            )}
            {offered.actions.filter((a) => a !== 'remove').length > 0 && (
              <div className="mar-actions">
                {offered.actions
                  .filter((a) => a !== 'remove')
                  .map((a, i) => (
                    <button key={a} type="button" className={`btn ${i === 0 && offered.enter === a ? 'primary' : ''}`} disabled={saving} onClick={() => choose(a)}>
                      {saving && pressed === a ? 'Saving…' : label[a]}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}

        {!gone && step.name === 'given' && (
          <>
            {step.anyway && cell && <p className="notice warn">{offered.prompt ?? 'This time is not asked.'} Record one here only if it really was given.</p>}
            {other && <p className="notice warn">{other}</p>}
            {readingFields}
            {(!step.now || slotless) && timeField(slotless && step.now ? 'Time given' : infusion ? 'Time it was started' : 'Time it was given')}
            {noteField}
            {amountFields}
            {whyField}
            {bottleFields}
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving && pressed !== 'reading' ? 'Saving…' : infusion ? (step.now ? 'Record as started now' : 'Record as started') : step.now ? 'Record as given now' : 'Record as given'}
              </button>
              {readingKept && withReading && readingOnlyButton}
              {back}
            </div>
          </>
        )}

        {!gone && step.name === 'not_given' && (
          <>
            {readingFields}
            {noteField}
            <ChoiceChips label="Why it was not given" required options={notGivenReasons} value={reason} onChange={setReason} error={errors.remarks && reason !== 'Other' ? errors.remarks : undefined} />
            {reason === 'Other' && (
              <label className="field">
                <span className="field-label">
                  Reason<span className="req"> *</span>
                </span>
                <input maxLength={255} value={otherReason} onChange={(e) => setOtherReason(e.target.value)} aria-invalid={Boolean(errors.remarks)} />
                {field('remarks')}
              </label>
            )}
            {(late || slotless || t.kind === 'prn') && timeField('Time')}
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving && pressed !== 'reading' ? 'Saving…' : 'Record as not given'}
              </button>
              {readingKept && withReading && readingOnlyButton}
              {back}
            </div>
          </>
        )}

        {!gone && step.name === 'repeat' && (
          <>
            {sugarRound && readingFields}
            {step.message && <p className="notice warn">{step.message}</p>}
            {entries.length > 0 && (
              <ul className="mar-entries">
                {entries.map((d) => (
                  <li key={d.id} className={d.status}>
                    {entryLine(d, day ?? today)}
                  </li>
                ))}
              </ul>
            )}
            {!step.body && (
              <>
                <p className="muted small">Record another dose here only if a second dose really was given.</p>
                {!sugarRound && readingFields}
                {timeField('Time the second dose was given')}
                {amountFields}
                {whyField}
              </>
            )}
            <div className="mar-actions">
              {step.message && (
                <button className="btn primary" disabled={saving}>
                  Close
                </button>
              )}
              {step.message && readingKept && withReading && readingOnlyButton}
              <button type="button" className={`btn ${step.message ? 'ghost' : 'primary'}`} disabled={!ready || saving} onClick={secondDose}>
                {saving && pressed !== 'reading' ? 'Saving…' : infusion ? 'Yes, record this bottle' : 'Yes, a second dose was given'}
              </button>
              {step.message && withReading && (
                <button type="button" className="btn ghost" disabled={saving} onClick={() => setStep({ name: 'not_given' })}>
                  Not given…
                </button>
              )}
              {!step.message && back}
            </div>
          </>
        )}

        {step.name === 'finish' && endStood && (
          <>
            <p className="notice">The bottle’s end is recorded. The next bottle was not started:</p>
            <p className="form-error" role="alert">
              {Object.values(errors)[0] ?? 'It could not be saved.'}
            </p>
            <div className="mar-actions">
              <button type="button" className="btn primary" onClick={() => onClose(true, day ?? undefined)}>
                Close
              </button>
            </div>
          </>
        )}

        {step.name === 'finish' && stepBottle && !endStood && (
          <>
            <p className="bottle-line">{runningLine({ given_at: stepBottle.given_at, giver: stepBottle.giver, rate: stepBottle.rate, rates: stepBottle.rates }, today)}</p>
            {stepStop && <p className="notice warn">{stepStop}</p>}
            {!chart.open && <p className="muted small">The patient has gone home: enter the time the bottle finished, up to the discharge.</p>}
            {timeChoice('ended_at', 'Time it finished', nowBox, 'Finished now')}
            <label className="field">
              <span className="field-label">Volume that went in, ml (optional)</span>
              <input type="number" inputMode="numeric" min={1} max={10000} value={volume} onChange={(e) => setVolume(e.target.value)} aria-invalid={Boolean(errors.volume_ml)} />
              {/* The order's own volume, offered to tap; never for a bottle taken down after its order was stopped. */}
              {plainVolume(chartOrder?.dose) !== null && !stepStop && (
                <span className="dose-use">
                  <button type="button" className="chip" onClick={() => setVolume(String(plainVolume(chartOrder?.dose)))}>
                    {plainVolume(chartOrder?.dose)} ml (the whole bottle, as ordered)
                  </button>
                </span>
              )}
              {field('volume_ml')}
            </label>
            {/* An IV or blood intake typed by hand while it ran may be this bottle: said before it is added, never a block (A8). */}
            {typedWhileRunning(chart.fluids, stepBottle.given_at, null, today).map((w) => (
              <p key={w} className="notice warn">
                {w}
              </p>
            ))}
            <label className="check two-line">
              <input type="checkbox" checked={toIntake} disabled={volume.trim() === ''} onChange={(e) => setToIntake(e.target.checked)} />
              <span>
                Also add to intake
                <small className="muted block">{volume.trim() === '' ? 'Enter the volume first.' : 'The volume goes on the TPR and I/O chart at the time it finished.'}</small>
              </span>
            </label>
            {toIntake && <ChoiceChips label="Add it as" allowClear={false} options={KINDS} value={kind} onChange={setKind} />}
            {marOrder?.timing === 'unset' && !stepStop && chart.open && write && (
              <>
                <label className="check two-line">
                  <input type="checkbox" checked={startNext} onChange={(e) => setStartNext(e.target.checked)} />
                  <span>And start the next bottle now</span>
                </label>
                {startNext && rateFields(nextAmount, setNextAmount, nextUnit, setNextUnit, 'The next bottle’s rate (optional)')}
              </>
            )}
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving ? 'Saving…' : 'Record Finished'}
              </button>
              {back}
            </div>
          </>
        )}

        {step.name === 'rate' && stepBottle && (
          <>
            <p className="bottle-line">{runningLine({ given_at: stepBottle.given_at, giver: stepBottle.giver, rate: stepBottle.rate, rates: stepBottle.rates }, today)}</p>
            {stepStop && <p className="notice warn">{stepStop}</p>}
            {rateFields(rateAmount, setRateAmount, rateUnit, setRateUnit, 'New rate')}
            {timeChoice('changed_at', 'Time the rate was changed', nowBox)}
            <p className="muted small">Nothing is worked out from a rate. A new bag is recorded as Finished, then a new bottle.</p>
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving ? 'Saving…' : 'Record the new rate'}
              </button>
              {back}
            </div>
          </>
        )}

        {/* A list read before the chart offered it: the chart, newer, has the end taken back, or the volume added already. */}
        {step.name === 'intake' && stepBottle && (!stepBottle.ended_at || stepBottle.intake_id !== null) && (
          <>
            <p className="notice">
              {!stepBottle.ended_at ? 'This bottle is recorded as running again: record Finished first, then add it to the intake.' : 'This bottle’s volume is already on the intake.'}
            </p>
            <div className="mar-actions">{back}</div>
          </>
        )}

        {step.name === 'intake' && stepBottle && stepBottle.ended_at && stepBottle.intake_id === null && (
          <>
            <p className="bottle-line">
              Ended {whenAt(stepBottle.ended_at, today)}
              {stepBottle.ender ? ` by ${stepBottle.ender.name}` : ''}
            </p>
            {stepBottle.volume_ml !== null ? (
              <p>
                <strong>{stepBottle.volume_ml} ml</strong> <span className="muted">as recorded at Finished</span>
              </p>
            ) : (
              <label className="field">
                <span className="field-label">
                  Volume that went in, ml<span className="req"> *</span>
                </span>
                <input type="number" inputMode="numeric" min={1} max={10000} value={volume} onChange={(e) => setVolume(e.target.value)} aria-invalid={Boolean(errors.volume_ml)} />
                {field('volume_ml')}
              </label>
            )}
            <ChoiceChips label="Add it as" allowClear={false} options={KINDS} value={kind} onChange={setKind} />
            {typedWhileRunning(chart.fluids, stepBottle.given_at, stepBottle.ended_at, today).map((w) => (
              <p key={w} className="notice warn">
                {w}
              </p>
            ))}
            <div className="mar-actions">
              <button className="btn primary" disabled={saving}>
                {saving ? 'Saving…' : 'Add to intake'}
              </button>
              {back}
            </div>
          </>
        )}

        {(step.name === 'finish' || step.name === 'rate' || step.name === 'intake') && !stepBottle && <p className="muted">This bottle is no longer on the chart as it was. Close this and look again.</p>}

        {leftOver.length > 0 && (
          <p className="form-error" role="alert">
            {leftOver[0]}
          </p>
        )}
      </div>
    </Popup>
  )
}
