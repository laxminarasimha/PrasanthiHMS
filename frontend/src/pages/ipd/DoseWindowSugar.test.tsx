import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { serverMs, serverStamp } from './chartClock'
import { DoseWindow } from './DoseWindow'
import type { BedsideChart, DoseTarget, Sent } from './marGrid'
import type { Mar, MarCell, MarOrder } from './marTypes'

const post = vi.fn()
vi.mock('../../api', () => ({
  api: { get: vi.fn(), post: (...args: unknown[]) => post(...args), delete: vi.fn(), put: vi.fn() },
  shownOnScreen: { shownOnScreen: true },
}))

afterEach(() => {
  cleanup()
  post.mockReset()
})

// ---- A made-up insulin on the medicine chart, in the server's shape, on the server's clock ----

const URL = '/ipd/admissions/5/chart'
const SUGAR = `${URL}/sugar`
const DOSES = `${URL}/orders/1/doses`
const DR = { id: 2, name: 'Dr Sample Rao' }
const plus = (stamp: string, minutes: number) => serverStamp(serverMs(stamp) + minutes * 60000)
const cell = (at: string, over: Partial<MarCell> = {}): MarCell => ({
  slot: at.slice(11, 16),
  at,
  due_from: plus(at, -60),
  late_from: plus(at, 60),
  reach_from: plus(at, -180),
  window_to: plus(at, 660),
  chase_until: plus(at, 660),
  state: 'upcoming',
  doses: [],
  covered_by: null,
  other_order_dose: null,
  ...over,
})
/** A BD basal insulin at 10 AM and 10 PM, at a fixed dose, marked insulin by the doctor. */
const glargine = (over: Partial<MarOrder> = {}): MarOrder => ({
  id: 1,
  title: 'Inj Sample glargine',
  dose: '10 units',
  route: 'SC',
  frequency: 'BD',
  instructions: null,
  started_at: '2026-11-27 09:00',
  stopped_at: null,
  timing: 'times',
  ticks: ['10:00', '22:00'],
  ticks_from: 'order',
  reason_needed: false,
  first_at: null,
  last_given: null,
  given_24h: 0,
  about_next: null,
  course_ended_on: null,
  planned_stop_on: null,
  dose_each_time: false,
  infusion: null,
  insulin: true,
  orderer: DR,
  stopper: null,
  telephone: null,
  ...over,
})
const marOf = (now: string, order: MarOrder, cells: Record<string, Record<string, MarCell>>): Mar => ({
  now,
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns: ['10:00', '22:00'],
  orders: [order],
  days: ['2026-11-28', '2026-11-29'].map((date) => ({ date, rows: [{ order_id: order.id, cells: cells[date] ?? {}, stat: null, prn: [], other: [] }] })),
  words: [],
  doctors: [DR],
})
const chartOf = (mar: Mar | null, orders: MarOrder[] = mar?.orders ?? []): BedsideChart => ({
  open: true,
  vitals: [],
  orders: orders.map((o) => ({
    id: o.id,
    kind: 'medicine' as const,
    title: o.title,
    dose: o.dose,
    route: o.route,
    frequency: o.frequency,
    instructions: o.instructions,
    started_at: o.started_at,
    stopped_at: o.stopped_at,
    orderer: o.orderer,
    stopper: null,
    doses: [],
    dose_each_time: o.dose_each_time,
    prn: o.timing === 'prn',
    infusion: o.infusion,
    insulin: o.insulin,
  })),
  fluids: [],
  fluid_days: [],
  fluid_kinds: { in: ['IV fluid'], out: ['Urine'] },
  mar,
})

/** The api's own words for a write that got no reply at all. */
const NO_REPLY = 'No reply came back from the server, so this may or may not have been saved. Check the internet connection, then look whether it is there before entering it again.'

/** As the chart host sends a write: the chart it answered with, or the server's words and its status (null: no reply). */
const send = async (request: () => Promise<{ data: BedsideChart }>): Promise<Sent> => {
  try {
    return { ok: true, chart: (await request()).data }
  } catch (err) {
    const response = (err as { response?: { status: number; data?: { errors?: Record<string, string[]>; message?: string } } }).response
    if (!response) return { ok: false, errors: { _: NO_REPLY }, status: null }
    const errors = response.data?.errors ? Object.fromEntries(Object.entries(response.data.errors).map(([k, v]) => [k, v[0]])) : { _: response.data?.message ?? 'Not saved' }
    return { ok: false, errors, status: response.status }
  }
}

const open = (target: DoseTarget, mar: Mar | null, now: string, chart: BedsideChart = chartOf(mar)) => {
  const onClose = vi.fn()
  render(
    <>
      <DoseWindow target={target} mar={mar} chart={chart} nowMs={serverMs(now)} write url={URL} send={send} onClose={onClose} />
      <AskHost />
    </>,
  )
  return onClose
}
const dialog = () => screen.getByRole('dialog')
const inDialog = (name: string | RegExp) => within(dialog()).getByRole('button', { name })
const ELSEWHERE = 'Record a sugar reading taken earlier on the Sugar part, with the time it was taken.'

/** Last night's 10 PM dose, still asked at 7:30 AM: overdue, its window open until 9 AM. */
const lastNight = () => marOf('2026-11-29 07:30', glargine(), { '2026-11-28': { '22:00': cell('2026-11-28 22:00', { state: 'overdue', window_to: '2026-11-29 09:00', chase_until: '2026-11-29 09:00' }) } })
const LAST_NIGHT: DoseTarget = { kind: 'cell', orderId: 1, day: '2026-11-28', slot: '22:00' }
/** This morning's 10 AM dose, due at 9:30 AM. */
const dueNow = (order: MarOrder = glargine()) => marOf('2026-11-29 09:30', order, { '2026-11-29': { '10:00': cell('2026-11-29 10:00', { state: 'due' }) } })
const TEN: DoseTarget = { kind: 'cell', orderId: 1, day: '2026-11-29', slot: '10:00' }

describe('the sugar reading in the dose window goes only with a dose recorded now (W1)', () => {
  it('takes no reading with a dose given at an earlier time: it says where a reading taken then is recorded, and sends the dose alone', async () => {
    open(LAST_NIGHT, lastNight(), '2026-11-29 07:30')
    fireEvent.click(inDialog('It was given at…'))
    expect(within(dialog()).queryByLabelText('GRBS (mg/dL)')).toBeNull()
    expect(within(dialog()).getByText(ELSEWHERE)).toBeTruthy()
    fireEvent.change(within(dialog()).getByLabelText(/Time it was given/), { target: { value: '2026-11-28T22:05' } })
    post.mockResolvedValue({ data: chartOf(lastNight()) })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([DOSES, { status: 'given', remarks: null, slot: '22:00', slot_on: '2026-11-28', given_at: '2026-11-28 22:05' }])
  })

  it('takes the reading with a dose given now, its time left to the server for both, and with a dose not given now', async () => {
    open(LAST_NIGHT, lastNight(), '2026-11-29 07:30')
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText('GRBS (mg/dL)'), { target: { value: '286' } })
    expect(within(dialog()).queryByText(ELSEWHERE)).toBeNull()
    post.mockResolvedValue({ data: chartOf(lastNight()) })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(SUGAR, { blood_sugar: 286, insulin: { order_id: 1, status: 'given', remarks: null, slot: '22:00', slot_on: '2026-11-28' } }))
    cleanup()

    open(TEN, dueNow(), '2026-11-29 09:30')
    fireEvent.click(inDialog('Not given…'))
    fireEvent.click(within(within(dialog()).getByRole('group', { name: 'Or the meter shows' })).getByRole('button', { name: 'LO (meter)' }))
    fireEvent.click(inDialog('Doctor said hold'))
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(SUGAR, { blood_sugar_mark: 'LO', insulin: { order_id: 1, status: 'held', remarks: 'Doctor said hold', slot: '10:00', slot_on: '2026-11-29' } }))
  })

  it('takes no reading with an overdue dose not given, of an earlier day or of today: it says where a reading is recorded, and sends the dose alone', async () => {
    open(LAST_NIGHT, lastNight(), '2026-11-29 07:30')
    fireEvent.click(inDialog('Not given…'))
    // No time box (its window is still open), and still no reading: the bedtime reading would be filed at 7:30 AM.
    expect(within(dialog()).queryByLabelText(/^Time/)).toBeNull()
    expect(within(dialog()).queryByLabelText('GRBS (mg/dL)')).toBeNull()
    expect(within(dialog()).getByText(ELSEWHERE)).toBeTruthy()
    fireEvent.click(inDialog('Doctor said hold'))
    post.mockResolvedValue({ data: chartOf(lastNight()) })
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([DOSES, { status: 'held', remarks: 'Doctor said hold', slot: '22:00', slot_on: '2026-11-28' }])
    cleanup()

    // This morning's 10 AM dose at 11:30 AM: overdue, its window open until 9 PM.
    open(TEN, marOf('2026-11-29 11:30', glargine(), { '2026-11-29': { '10:00': cell('2026-11-29 10:00', { state: 'overdue' }) } }), '2026-11-29 11:30')
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).queryByLabelText('GRBS (mg/dL)')).toBeNull()
    expect(within(dialog()).getByText(ELSEWHERE)).toBeTruthy()
  })

  it('still takes the reading with "Not given…" after a refused Given now, while the time is not yet overdue (A14)', async () => {
    const already = 'The 10 AM dose of 29 Nov was already recorded as given at 9:20 AM by Sample Nurse B. Record another only if a second dose really was given.'
    post.mockRejectedValueOnce({ response: { status: 422, data: { errors: { confirm_repeat: [already] } } } })
    const view = render(
      <>
        <DoseWindow target={TEN} mar={dueNow()} chart={chartOf(dueNow())} nowMs={serverMs('2026-11-29 09:30')} write url={URL} send={send} onClose={vi.fn()} />
        <AskHost />
      </>,
    )
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText('GRBS (mg/dL)'), { target: { value: '286' } })
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText(already)).toBeTruthy()
    // The chart read again after the refusal: the 10 AM time now holds that dose.
    const done = marOf('2026-11-29 09:31', glargine(), { '2026-11-29': { '10:00': cell('2026-11-29 10:00', { state: 'done', chase_until: null }) } })
    view.rerender(
      <>
        <DoseWindow target={TEN} mar={done} chart={chartOf(done)} nowMs={serverMs('2026-11-29 09:31')} write url={URL} send={send} onClose={vi.fn()} />
        <AskHost />
      </>,
    )
    fireEvent.click(inDialog('Not given…'))
    expect((within(dialog()).getByLabelText('GRBS (mg/dL)') as HTMLInputElement).value).toBe('286')
    fireEvent.click(inDialog('Doctor said hold'))
    post.mockResolvedValueOnce({ data: chartOf(done) })
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1]).toEqual([SUGAR, { blood_sugar: 286, insulin: { order_id: 1, status: 'held', remarks: 'Doctor said hold', slot: '10:00', slot_on: '2026-11-29' } }])
  })

  it('takes no reading with a dose not given that is written with its own time, past its time', async () => {
    const missed = marOf('2026-11-29 09:30', glargine(), { '2026-11-28': { '22:00': cell('2026-11-28 22:00', { state: 'missed', window_to: '2026-11-29 05:00', chase_until: '2026-11-29 05:00' }) } })
    open(LAST_NIGHT, missed, '2026-11-29 09:30')
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).getByLabelText(/^Time/)).toBeTruthy()
    expect(within(dialog()).queryByRole('group', { name: 'The sugar reading this dose is for (optional)' })).toBeNull()
    expect(within(dialog()).getByText(ELSEWHERE)).toBeTruthy()
  })

  it('names a reading typed for a dose given now that is then given at another time: it is not sent with it', async () => {
    open(LAST_NIGHT, lastNight(), '2026-11-29 07:30')
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText('GRBS (mg/dL)'), { target: { value: '286' } })
    fireEvent.click(inDialog('Back'))
    fireEvent.click(inDialog('It was given at…'))
    expect(within(dialog()).queryByLabelText('GRBS (mg/dL)')).toBeNull()
    expect(within(dialog()).getByText('GRBS 286 mg/dL is not saved here. Record it on the Sugar part, with the time it was taken.')).toBeTruthy()
    fireEvent.change(within(dialog()).getByLabelText(/Time it was given/), { target: { value: '2026-11-28T22:05' } })
    post.mockResolvedValue({ data: chartOf(lastNight()) })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][0]).toBe(DOSES)
  })

  it('takes no reading with an as-needed insulin given at another time, nor with one at no set time, whose time is typed', async () => {
    const sos = glargine({ title: 'Inj Sample aspart', dose: '6 units', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true })
    open({ kind: 'prn', orderId: 1, day: '2026-11-29' }, marOf('2026-11-29 09:30', sos, {}), '2026-11-29 09:30')
    fireEvent.click(inDialog('Given now'))
    expect(within(dialog()).getByLabelText('GRBS (mg/dL)')).toBeTruthy()
    fireEvent.click(inDialog('Back'))
    fireEvent.click(inDialog('Given at another time…'))
    expect(within(dialog()).queryByLabelText('GRBS (mg/dL)')).toBeNull()
    expect(within(dialog()).getByText(ELSEWHERE)).toBeTruthy()
    cleanup()

    const untimed = glargine({ title: 'Inj Sample untimed insulin', timing: 'unset', ticks: [], frequency: '8 hourly' })
    open({ kind: 'free', orderId: 1, day: '2026-11-29' }, marOf('2026-11-29 09:30', untimed, {}), '2026-11-29 09:30')
    fireEvent.click(inDialog('Given now'))
    expect(within(dialog()).getByLabelText(/Time/)).toBeTruthy()
    expect(within(dialog()).queryByLabelText('GRBS (mg/dL)')).toBeNull()
    expect(within(dialog()).getByText(ELSEWHERE)).toBeTruthy()
  })
})

describe('a reading that may already be in is never offered on its own (W11)', () => {
  const PAST = 'The 10 AM dose of 29 Nov is past. If it was given, enter the time it was given.'
  const refused = { response: { status: 422, data: { errors: { 'insulin.given_at': [PAST] } } } }
  const givenNowWith286 = () => {
    open(TEN, dueNow(), '2026-11-29 09:30')
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText('GRBS (mg/dL)'), { target: { value: '286' } })
  }

  it('after no reply says once to check the Sugar part’s list, and offers no "Save the reading only", even after a later refusal', async () => {
    givenNowWith286()
    post.mockRejectedValueOnce({ message: 'Network Error' })
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText('No reply came back, so this dose and its reading may or may not be saved: check the Sugar part’s list before saving again.')).toBeTruthy()
    expect(within(dialog()).queryByText(NO_REPLY)).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: 'Save the reading only' })).toBeNull()
    // Sent again and refused: the first may have gone in with its reading, so the reading is still not offered alone.
    post.mockRejectedValueOnce(refused)
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText(PAST)).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Save the reading only' })).toBeNull()
    expect(post).toHaveBeenCalledTimes(2)
  })

  it('says the same after the server failed, and after "Save the reading only" itself got no reply', async () => {
    givenNowWith286()
    post.mockRejectedValueOnce({ response: { status: 500, data: { message: 'Server Error' } } })
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText('The server failed, so this dose and its reading may or may not be saved: check the Sugar part’s list before saving again.')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Save the reading only' })).toBeNull()
    cleanup()

    // Refused: offered; sent, and no reply: no longer offered.
    givenNowWith286()
    post.mockRejectedValueOnce(refused)
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText(PAST)).toBeTruthy()
    post.mockRejectedValueOnce({ message: 'Network Error' })
    fireEvent.click(inDialog('Save the reading only'))
    expect(await within(dialog()).findByText('No reply came back, so the reading may or may not be saved: check the Sugar part’s list before saving again.')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Save the reading only' })).toBeNull()
    expect(post.mock.calls.map((c) => c[0])).toEqual([SUGAR, SUGAR, SUGAR])
  })
})

describe('a reading tapped in by its chips is asked about before it is lost (W10)', () => {
  it('asks before closing once HI, LO or a strip is tapped in "Not given…"', async () => {
    const onClose = open(TEN, dueNow(), '2026-11-29 09:30')
    fireEvent.click(inDialog('Not given…'))
    fireEvent.click(within(within(dialog()).getByRole('group', { name: 'Or the meter shows' })).getByRole('button', { name: 'LO (meter)' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    const question = await screen.findByRole('alertdialog', { name: 'Close without saving?' })
    expect(onClose).not.toHaveBeenCalled()
    // Answered, as the app's box holds a question until it is.
    fireEvent.click(within(question).getByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
  })

  it('still asks on the choices after Back, the reading kept', async () => {
    const onClose = open(TEN, dueNow(), '2026-11-29 09:30')
    fireEvent.click(inDialog('Given now'))
    fireEvent.click(within(within(dialog()).getByRole('group', { name: 'Urine ketones' })).getByRole('button', { name: '++' }))
    fireEvent.click(inDialog('Back'))
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Close without saving?' })).getByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(inDialog('Given now'))
    expect(within(within(dialog()).getByRole('group', { name: 'Urine ketones' })).getByRole('button', { name: '++', pressed: true })).toBeTruthy()
  })
})

describe('"Not needed (sugar in range)" only for an insulin (W9, T22)', () => {
  it('is not offered for a medicine decided at each time that the doctor marked not insulin, nor one as needed not marked insulin', () => {
    open(TEN, dueNow(glargine({ title: 'Inj Sample heparin', dose: null, dose_each_time: true, insulin: false })), '2026-11-29 09:30')
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).queryByRole('button', { name: 'Not needed (sugar in range)' })).toBeNull()
    expect(inDialog('Doctor said hold')).toBeTruthy()
    cleanup()

    // As needed, written by hand when the medicine chart could not be worked out: only one marked insulin.
    const asNeeded = (over: Partial<MarOrder>) => glargine({ dose: '4 mg', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true, ...over })
    open({ kind: 'plain', orderId: 1 }, null, '2026-11-29 09:30', chartOf(null, [asNeeded({ title: 'Inj Sample ondansetron', insulin: false })]))
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).queryByRole('button', { name: 'Not needed (sugar in range)' })).toBeNull()
    cleanup()

    open({ kind: 'plain', orderId: 1 }, null, '2026-11-29 09:30', chartOf(null, [asNeeded({ title: 'Inj Sample older actrapid', dose: '6 units', insulin: null })]))
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).queryByRole('button', { name: 'Not needed (sugar in range)' })).toBeNull()
  })

  it('is offered for an older order decided at each time with nothing marked (the owner’s answer 6), and an as-needed insulin', () => {
    open(TEN, dueNow(glargine({ title: 'Inj Sample older scale', dose: null, dose_each_time: true, insulin: null })), '2026-11-29 09:30')
    fireEvent.click(inDialog('Not given…'))
    expect(inDialog('Not needed (sugar in range)')).toBeTruthy()
    cleanup()

    open({ kind: 'plain', orderId: 1 }, null, '2026-11-29 09:30', chartOf(null, [glargine({ title: 'Inj Sample aspart', dose: '6 units', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true, insulin: true })]))
    fireEvent.click(inDialog('Not given…'))
    expect(inDialog('Not needed (sugar in range)')).toBeTruthy()
  })
})
