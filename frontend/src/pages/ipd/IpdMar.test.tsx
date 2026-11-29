import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARRIVED } from '../../notices'
import { serverMs, serverStamp } from './chartClock'
import { IpdCharts } from './IpdCharts'
import type { BedsideChart, ChartOrder } from './marGrid'
import type { Mar, MarCell, MarDose, MarOrder, MarRow } from './marTypes'

const get = vi.fn()
const post = vi.fn()
const del = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args), put: vi.fn() },
  // As the real one: the first message of each field, or one message for the whole form.
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]])) : { _: err.response?.data?.message ?? 'Something went wrong. Please try again.' },
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  del.mockReset()
  vi.restoreAllMocks()
})

// ---- Sample charts, in the server's shape, on the server's clock ----

const plus = (stamp: string, minutes: number) => serverStamp(serverMs(stamp) + minutes * 60000)
const cell = (at: string, until: string | null, over: Partial<MarCell> = {}): MarCell => ({
  slot: at.slice(11, 16),
  at,
  due_from: plus(at, -60),
  late_from: plus(at, 60),
  reach_from: plus(at, -180),
  window_to: until ?? plus(at, 660),
  chase_until: until,
  state: 'upcoming',
  doses: [],
  covered_by: null,
  other_order_dose: null,
  ...over,
})
const dose = (over: Partial<MarDose> = {}): MarDose => ({
  id: 50,
  given_at: '2026-11-29 10:05',
  status: 'given',
  remarks: null,
  dose_given: null,
  slot: '10:00',
  slot_on: '2026-11-29',
  placed: false,
  giver: { id: 9, name: 'Sample Nurse' },
  given_by: 9,
  created_at: '2026-11-29 10:05',
  removable: false,
  ...over,
})
const marOrder = (over: Partial<MarOrder> = {}): MarOrder => ({
  id: 1,
  title: 'Inj Sample 1 g',
  dose: '1 g',
  route: 'IV',
  frequency: 'BD',
  instructions: null,
  started_at: '2026-11-27 09:00',
  stopped_at: null,
  timing: 'times',
  ticks: ['10:00', '22:00'],
  ticks_from: 'word',
  reason_needed: false,
  first_at: null,
  last_given: null,
  given_24h: 0,
  about_next: null,
  course_ended_on: null,
  planned_stop_on: null,
  dose_each_time: false,
  orderer: { id: 2, name: 'Dr Sample Rao' },
  stopper: null,
  telephone: null,
  ...over,
})
const chartOrder = (o: MarOrder): ChartOrder => ({ id: o.id, kind: 'medicine', title: o.title, dose: o.dose, route: o.route, frequency: o.frequency, instructions: o.instructions, started_at: o.started_at, stopped_at: o.stopped_at, orderer: o.orderer, stopper: null, doses: [] })
const row = (orderId: number, cells: Record<string, MarCell>, over: Partial<MarRow> = {}): MarRow => ({ order_id: orderId, cells, stat: null, prn: [], other: [], ...over })

/** A BD order on 28 and 29 Nov, yesterday's doses recorded; today's 10 AM and 10 PM as given. */
const bdMar = (now: string, ten: Partial<MarCell> = {}, over: Partial<MarOrder> = {}, extra: Partial<Mar> = {}): Mar => ({
  now,
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
  orders: [marOrder(over)],
  days: [
    {
      date: '2026-11-28',
      rows: [
        row(1, {
          '10:00': cell('2026-11-28 10:00', null, { state: 'done', doses: [dose({ id: 40, given_at: '2026-11-28 10:02', slot_on: '2026-11-28' })] }),
          '22:00': cell('2026-11-28 22:00', null, { state: 'done', doses: [dose({ id: 41, given_at: '2026-11-28 22:04', slot: '22:00', slot_on: '2026-11-28' })] }),
        }),
      ],
    },
    { date: '2026-11-29', rows: [row(1, { '10:00': cell('2026-11-29 10:00', '2026-11-29 21:00', { state: 'due', ...ten }), '22:00': cell('2026-11-29 22:00', '2026-11-30 09:00') })] },
  ],
  words: [],
  doctors: [{ id: 2, name: 'Dr Sample Rao' }],
  ...extra,
})

const bedside = (mar: Mar | null | undefined, open = true): BedsideChart => ({
  open,
  vitals: [],
  orders: (mar?.orders ?? [marOrder()]).map(chartOrder),
  fluids: [],
  fluid_days: [],
  fluid_kinds: { in: ['Oral'], out: ['Urine'] },
  ...(mar === undefined ? {} : { mar }),
})

/** The server's answers: the whole chart, and the medicine chart alone when that is asked for. */
const answer = (chart: BedsideChart) => get.mockImplementation((url: string) => Promise.resolve({ data: url.endsWith('/chart/mar') ? chart.mar : chart }))
const refusal = (errors: Record<string, string>, status = 422) => ({ response: { status, data: { message: 'Not saved', errors: Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])) } } })

const showChart = (chart: BedsideChart, props: { canOrder?: boolean; userId?: number } = {}) => {
  answer(chart)
  return render(
    <MemoryRouter initialEntries={['/ipd/5?tab=charts&part=medicines']}>
      <IpdCharts admissionId={5} userId={props.userId ?? 9} canChart canOrder={props.canOrder ?? false} canTelephone={!props.canOrder} usualPart="medicines" caseDoctor={{ id: 2, name: 'Dr Sample Rao' }} />
    </MemoryRouter>,
  )
}
const cellButton = (name: RegExp) => screen.findByRole('button', { name })
const dialog = () => screen.getByRole('dialog')
const inDialog = (name: string | RegExp) => within(dialog()).getByRole('button', { name })
const DOSES = '/ipd/admissions/5/chart/orders/1/doses'

describe('recording a dose in a cell of the medicine chart', () => {
  it('records a dose due now with its cell, and leaves the time to the server', async () => {
    const chart = bedside(bdMar('2026-11-29 09:30'))
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose()] })) })
    showChart(chart)
    fireEvent.click(await cellButton(/^10 AM: Due/))
    expect(within(dialog()).getByText('Inj Sample 1 g')).toBeTruthy()
    fireEvent.click(inDialog('Given now'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29' }])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await cellButton(/^10 AM: Given, SN 10:05 AM/)).toBeTruthy()
  })

  it('gives Enter to Given now only on a due cell', async () => {
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose()] })) })
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.submit(dialog())
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29' }))
  })

  it('after a refusal shows what is recorded, closes on Enter, and records a second dose only on its own tap a second later', async () => {
    const refused = 'The 10 AM dose of 29 Nov was already recorded as given at 10:05 AM by Sample Nurse. Record another only if a second dose really was given.'
    showChart(bedside(bdMar('2026-11-29 10:20')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    // Meanwhile another nurse gave it: the refusal, and the chart read again shows her entry.
    answer(bedside(bdMar('2026-11-29 10:21', { state: 'done', chase_until: null, doses: [dose({ giver: { id: 12, name: 'Sr. Sample' } })] })))
    post.mockRejectedValueOnce(refusal({ confirm_repeat: refused }))
    fireEvent.click(inDialog('Given now'))
    expect(await within(dialog()).findByText(refused)).toBeTruthy()
    expect(within(dialog()).getByText('Given 10:05 AM by Sr. Sample')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart')
    const second = inDialog('Yes, a second dose was given') as HTMLButtonElement
    expect(second.disabled).toBe(true)

    // Enter closes the window and records nothing more.
    fireEvent.submit(dialog())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('records a second dose with the deliberate tap, once it is offered', async () => {
    const refused = 'The 10 AM dose of 29 Nov was already recorded as given at 10:05 AM by Sample Nurse. Record another only if a second dose really was given.'
    showChart(bedside(bdMar('2026-11-29 10:20')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    post.mockRejectedValueOnce(refusal({ confirm_repeat: refused }))
    fireEvent.click(inDialog('Given now'))
    await within(dialog()).findByText(refused)
    post.mockResolvedValueOnce({ data: bedside(bdMar('2026-11-29 10:22', { state: 'done', chase_until: null, doses: [dose(), dose({ id: 51, given_at: '2026-11-29 10:22' })] })) })
    const second = inDialog('Yes, a second dose was given') as HTMLButtonElement
    await waitFor(() => expect(second.disabled).toBe(false), { timeout: 2500 })
    fireEvent.click(second)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1][1]).toEqual({ status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29', confirm_repeat: true })
  })

  it('offers no Given now on a missed cell, only the time it was given or not given', async () => {
    showChart(bedside(bdMar('2026-11-29 21:30', { state: 'missed', chase_until: null })))
    fireEvent.click(await cellButton(/^10 AM: not recorded/))
    expect(within(dialog()).queryByRole('button', { name: 'Given now' })).toBeNull()
    expect(inDialog('It was given at…')).toBeTruthy()
    expect(inDialog('Not given…')).toBeTruthy()
  })

  it('asks "Given early?" before a cell is due', async () => {
    showChart(bedside(bdMar('2026-11-29 20:30', { state: 'done', chase_until: null, doses: [dose()] })))
    fireEvent.click(await cellButton(/^10 PM: not yet due/))
    expect(within(dialog()).getByText('Not due until 9 PM. Given early?')).toBeTruthy()
    expect(inDialog('Given now (early)')).toBeTruthy()
  })

  it('keeps the time box within the cell’s reach and the server’s now, and starts it empty', async () => {
    showChart(bedside(bdMar('2026-11-29 11:30', { state: 'overdue' })))
    fireEvent.click(await cellButton(/^10 AM: Overdue/))
    expect(within(dialog()).getByText('Nothing recorded since 9 AM. Check whether it was given before giving it.')).toBeTruthy()
    fireEvent.click(inDialog('It was given at…'))
    const box = within(dialog()).getByLabelText(/Time it was given/) as HTMLInputElement
    expect(box.value).toBe('')
    expect(box.min).toBe('2026-11-29T07:00')
    expect(box.max).toBe('2026-11-29T11:30')
    fireEvent.click(inDialog('Record as given'))
    expect(within(dialog()).getByText('Enter the time it was given.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()

    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 11:31', { state: 'done', chase_until: null, doses: [dose({ given_at: '2026-11-29 10:10' })] })) })
    fireEvent.change(box, { target: { value: '2026-11-29T10:10' } })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29', given_at: '2026-11-29 10:10' }))
  })

  it('takes a covered cell’s dose only through the refusal step', async () => {
    const covered = { state: 'covered' as const, chase_until: null, covered_by: { dose_id: 41, at: '2026-11-29 08:30', slot: '10:00', slot_on: '2026-11-28' } }
    showChart(bedside(bdMar('2026-11-29 09:30', covered)))
    fireEvent.click(await cellButton(/^10 AM: Covered/))
    expect(within(dialog()).getByText('Covered by the 8:30 AM dose (28 Nov 10 AM dose). Not asked.')).toBeTruthy()
    fireEvent.click(inDialog('Record a dose anyway…'))
    fireEvent.change(within(dialog()).getByLabelText(/Time it was given/), { target: { value: '2026-11-29T09:25' } })
    const close = 'Inj Sample 1 g was given at 8:30 AM (for the 10 AM dose), 55 minutes from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.'
    post.mockRejectedValueOnce(refusal({ confirm_repeat: close }))
    fireEvent.click(inDialog('Record as given'))
    expect(await within(dialog()).findByText(close)).toBeTruthy()
    expect(post.mock.calls[0][1]).toEqual({ status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29', given_at: '2026-11-29 09:25' })
    post.mockResolvedValueOnce({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose({ given_at: '2026-11-29 09:25' })] })) })
    const second = inDialog('Yes, a second dose was given') as HTMLButtonElement
    await waitFor(() => expect(second.disabled).toBe(false), { timeout: 2500 })
    fireEvent.click(second)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1][1]).toEqual({ status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29', given_at: '2026-11-29 09:25', confirm_repeat: true })
  })

  it('asks the amount of a dose decided at each time, empty, with no unit chosen', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Insulin Sample', dose: null, dose_each_time: true })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Given now'))
    const amount = within(dialog()).getByLabelText(/Amount given/) as HTMLInputElement
    expect(amount.value).toBe('')
    expect(within(dialog()).queryAllByRole('button', { pressed: true })).toEqual([])
    fireEvent.click(inDialog('Record as given now'))
    expect(within(dialog()).getByText('Enter the amount given, as a number.')).toBeTruthy()
    fireEvent.change(amount, { target: { value: '8' } })
    fireEvent.click(inDialog('Record as given now'))
    expect(within(dialog()).getByText('Choose the unit of the amount given.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('units'))
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29', dose_given: '8 units' }))
  })

  it('records a dose not given with the reason chosen: a refusal, or held', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Not given…'))
    fireEvent.click(inDialog('Record as not given'))
    expect(within(dialog()).getByText('Choose why it was not given.')).toBeTruthy()
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Nil by mouth'))
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'held', remarks: 'Nil by mouth', slot: '10:00', slot_on: '2026-11-29' }))

    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Not given…'))
    fireEvent.click(inDialog('Patient refused'))
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(DOSES, { status: 'refused', remarks: 'Patient refused', slot: '10:00', slot_on: '2026-11-29' }))
  })

  it('shows a refusal it cannot place in the window, and reads the chart again', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    post.mockRejectedValueOnce(refusal({ slot: 'This dose could not be placed on the chart. Record it with the time it was given.' }))
    get.mockClear()
    fireEvent.click(inDialog('Given now'))
    expect(await within(dialog()).findByText('This dose could not be placed on the chart. Record it with the time it was given.')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart')
  })
})

describe('the rest of the medicine chart', () => {
  it('shows yesterday’s 10 PM dose still asked at the top of today’s page, tapped as on its own day', async () => {
    const mar = bdMar('2026-11-29 00:30', { state: 'upcoming' })
    mar.days[0].rows[0].cells['22:00'] = cell('2026-11-28 22:00', '2026-11-29 09:00', { state: 'overdue' })
    showChart(bedside(mar))
    const band = await screen.findByRole('region', { name: 'From yesterday' })
    fireEvent.click(within(band).getByRole('button', { name: /Yesterday 10 PM/ }))
    expect(within(dialog()).getByText(/10 PM dose, yesterday/)).toBeTruthy()
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 00:31')) })
    fireEvent.click(inDialog('Not given…'))
    fireEvent.click(inDialog('Doctor said hold'))
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'held', remarks: 'Doctor said hold', slot: '22:00', slot_on: '2026-11-28' }))
  })

  it('asks why for a dose given as needed, and says how many were given in the last day', async () => {
    const sos = { title: 'Tab Sample SOS', frequency: 'SOS', timing: 'prn' as const, ticks: [], reason_needed: true, given_24h: 2, last_given: { dose_id: 7, at: '2026-11-29 08:00', by: 'Sample Nurse', slot: 'PRN', slot_on: '2026-11-29', order_id: 1, other_title: null } }
    const mar = bdMar('2026-11-29 09:30', {}, sos)
    mar.days = mar.days.map((d) => ({ ...d, rows: [row(1, {}, { prn: d.date === '2026-11-29' ? [dose({ id: 7, given_at: '2026-11-29 08:00', slot: 'PRN', remarks: 'Fever 101°F' })] : [] })] }))
    showChart(bedside(mar))
    expect(await screen.findByText('Last given 8:00 AM by Sample Nurse · 2 doses in the last 24 h')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Give a dose…' }))
    fireEvent.click(inDialog('Given now'))
    fireEvent.click(inDialog('Record as given now'))
    expect(within(dialog()).getByText('Say why it was given.')).toBeTruthy()
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', {}, sos)) })
    fireEvent.change(within(dialog()).getByLabelText(/Why it was given/), { target: { value: 'Pain' } })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: 'Pain', slot: 'PRN' }))
  })

  it('records a medicine with no set times without a slot, with the time shown and sent', async () => {
    const unset = { title: 'Inj Paracetamol 1 g', frequency: '6 hourly', timing: 'unset' as const, ticks: [], about_next: '2026-11-29 14:05' }
    const mar = bdMar('2026-11-29 09:30', {}, unset)
    mar.days = mar.days.map((d) => ({ ...d, rows: [row(1, {})] }))
    showChart(bedside(mar))
    expect(await screen.findByText('Times not set: nothing will show as due')).toBeTruthy()
    expect(screen.getByText(/next about 2:05 PM/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Record a dose…' }))
    fireEvent.click(inDialog('Given now'))
    expect((within(dialog()).getByLabelText(/Time it was given/) as HTMLInputElement).value).toBe('2026-11-29T09:30')
    post.mockResolvedValue({ data: bedside(mar) })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, given_at: '2026-11-29 09:30' }))
  })

  it('lists telephone orders not yet confirmed, with Confirm for the named doctor only', async () => {
    const to = { telephone: { doctor: { id: 2, name: 'Dr Sample Rao' }, confirmed_at: null, confirmer: null }, orderer: { id: 9, name: 'Sample Nurse' } }
    const chart = bedside(bdMar('2026-11-29 09:30', {}, to))
    const nurse = showChart(chart)
    const strip = await screen.findByRole('region', { name: 'Telephone orders not yet confirmed' })
    expect(within(strip).getByText(/From Dr Sample Rao · taken by Sample Nurse/)).toBeTruthy()
    expect(within(strip).queryByRole('button', { name: 'Confirm' })).toBeNull()
    nurse.unmount()

    showChart(chart, { canOrder: true, userId: 2 })
    const doctorStrip = await screen.findByRole('region', { name: 'Telephone orders not yet confirmed' })
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(within(doctorStrip).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/chart/orders/1/confirm'))
    expect(await screen.findByText('Telephone order confirmed: Inj Sample 1 g.')).toBeTruthy()
  })

  it('shows a refused confirm beside the order it was about, and reads the chart again', async () => {
    const to = { telephone: { doctor: { id: 2, name: 'Dr Sample Rao' }, confirmed_at: null, confirmer: null }, orderer: { id: 9, name: 'Sample Nurse' } }
    showChart(bedside(bdMar('2026-11-29 09:30', {}, to)), { canOrder: true, userId: 2 })
    const strip = await screen.findByRole('region', { name: 'Telephone orders not yet confirmed' })
    post.mockRejectedValueOnce(refusal({ order: 'This telephone order was already confirmed.' }))
    get.mockClear()
    fireEvent.click(within(strip).getByRole('button', { name: 'Confirm' }))
    expect(await within(strip).findByText('This telephone order was already confirmed.')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart')
  })

  it('shows the medicines as a plain list when the chart could not be worked out, never an empty grid', async () => {
    showChart(bedside(null))
    expect(await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Record a dose…' }))
    expect(within(dialog()).queryByRole('button', { name: 'Given now' })).toBeNull()
    fireEvent.click(inDialog('It was given at…'))
    fireEvent.change(within(dialog()).getByLabelText(/Time it was given/), { target: { value: '2026-11-29T09:00' } })
    post.mockResolvedValue({ data: bedside(null) })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, given_at: '2026-11-29 09:00' }))
  })

  it('does the same for a server a release behind, which sends no medicine chart at all', async () => {
    showChart(bedside(undefined))
    expect(await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /\+ Telephone order/ })).toBeNull()
  })

  it('links to the medicine chart print', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    expect((await screen.findByRole('link', { name: 'Print medicine chart' })).getAttribute('href')).toBe('/ipd/5/booklet?parts=mar')
  })
})

describe('writing an order', () => {
  const WORDS = [
    { key: 'od', label: 'OD', frequency: 'OD', ticks: ['10:00'] },
    { key: 'bd', label: 'BD', frequency: 'BD', ticks: ['10:00', '22:00'] },
    { key: 'sos', label: 'SOS / PRN', frequency: 'SOS', ticks: [], prn: true },
    { key: 'stat', label: 'STAT', frequency: 'STAT', ticks: [], stat: true },
  ]
  const ORDERS = '/ipd/admissions/5/chart/orders'
  /** The chart after the order was saved: the new order, its first cell as the server worked it out. */
  const savedWith = (first: string, state: MarCell['state']) => {
    const mar = bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })
    const added = marOrder({ id: 2, title: 'Inj New Sample', first_at: first })
    mar.orders = [...mar.orders, added]
    mar.days[1].rows.push(row(2, { [first.slice(11, 16)]: cell(first, plus(first, 600), { state }) }))
    return bedside(mar)
  }
  const field = (label: RegExp) => within(dialog()).getByLabelText(label) as HTMLInputElement

  it('fills how often from a word and ticks its times, sends the word, and says when the first dose falls', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('BD'))
    expect(field(/How often, in words/).value).toBe('BD')
    expect(within(dialog()).getByRole('button', { name: '10 AM', pressed: true })).toBeTruthy()
    expect(within(dialog()).getByRole('button', { name: '10 PM', pressed: true })).toBeTruthy()
    post.mockResolvedValue({ data: savedWith('2026-11-29 22:00', 'upcoming') })
    fireEvent.click(inDialog('Save order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([ORDERS, { kind: 'medicine', title: 'Inj New Sample', instructions: null, dose: null, route: null, frequency: 'BD', slots: ['10:00', '22:00'], prn: false, stat: false, dose_each_time: false }])
    expect(await screen.findByText('First dose: 10 PM today. If a dose is needed sooner, also write it as a STAT.')).toBeTruthy()
  })

  it('says a first dose is due now when it is', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('OD'))
    post.mockResolvedValue({ data: savedWith('2026-11-29 10:00', 'due') })
    fireEvent.click(inDialog('Save order'))
    expect(await screen.findByText('First dose: 10 AM today (due now).')).toBeTruthy()
  })

  it('asks for the times, and asks again before an order with no set times', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('Save order'))
    expect(within(dialog()).getByText('Tick the times it is given, or choose As needed, STAT or No set times.')).toBeTruthy()
    fireEvent.click(inDialog('No set times'))
    fireEvent.change(field(/How often, in words/), { target: { value: '6 hourly' } })
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(inDialog('Save order'))
    expect(ask).toHaveBeenCalledWith('Nothing will ever be shown as due for this medicine. Save it without set times?')
    expect(post).not.toHaveBeenCalled()
  })

  it('leaves the dose empty when it is decided at each time, and shows the server’s words by the box they are about', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj Insulin Sample' } })
    fireEvent.change(field(/^Dose$/), { target: { value: '8 units' } })
    fireEvent.click(within(dialog()).getByLabelText(/Dose decided at each time/))
    expect(field(/^Dose$/).value).toBe('')
    expect(field(/^Dose$/).disabled).toBe(true)
    fireEvent.click(inDialog('BD'))
    post.mockRejectedValueOnce(refusal({ slots: 'BD is twice a day: tick two times, or write another word.' }))
    fireEvent.click(inDialog('Save order'))
    expect(await within(dialog()).findByText('BD is twice a day: tick two times, or write another word.')).toBeTruthy()
    expect(post.mock.calls[0][1]).toMatchObject({ dose: null, dose_each_time: true, frequency: 'BD' })
  })

  it('takes a telephone order from a nurse: the doctor is always chosen, the case doctor listed first', async () => {
    const doctors = [
      { id: 4, name: 'Dr Other Sample' },
      { id: 2, name: 'Dr Sample Rao' },
    ]
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS, doctors })))
    fireEvent.click(await screen.findByRole('button', { name: '+ Telephone order (T.O.)' }))
    expect(within(dialog()).queryByRole('button', { name: 'Instruction' })).toBeNull()
    const from = within(dialog()).getByLabelText(/From the doctor/) as HTMLSelectElement
    expect(from.value).toBe('')
    expect([...from.options].map((o) => o.textContent)).toEqual(['Choose the doctor who gave it', 'Dr Sample Rao (the patient’s doctor)', 'Dr Other Sample'])
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj Stat Sample' } })
    fireEvent.click(inDialog('STAT'))
    fireEvent.click(inDialog('Save telephone order'))
    expect(within(dialog()).getByText('Choose the doctor who gave this order by telephone.')).toBeTruthy()
    fireEvent.change(from, { target: { value: '2' } })
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Save telephone order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toEqual({ kind: 'medicine', title: 'Inj Stat Sample', instructions: null, dose: null, route: null, frequency: 'STAT', slots: [], prn: false, stat: true, dose_each_time: false, telephone_doctor_id: 2 })
  })
})

describe('staying current', () => {
  const afterGathering = () => new Promise((done) => setTimeout(done, 700))

  it('reads yesterday and today again when a STAT is written, by the server’s dates', async () => {
    const chart = bedside(bdMar('2026-11-29 09:30'))
    showChart(chart)
    await cellButton(/^10 AM: Due/)
    const stat = marOrder({ id: 3, title: 'Inj Stat Sample', timing: 'stat', ticks: [], frequency: 'STAT', started_at: '2026-11-29 09:31' })
    const fresh = bdMar('2026-11-29 09:32')
    fresh.orders = [stat, ...fresh.orders]
    fresh.days[1].rows.push(row(3, {}, { stat: cell('2026-11-29 09:31', '2026-11-30 09:31', { slot: 'STAT', due_from: '2026-11-29 09:31', late_from: '2026-11-29 10:01', state: 'due' }) }))
    get.mockImplementation((url: string) => Promise.resolve({ data: url.endsWith('/chart/mar') ? fresh : chart }))
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', { params: { from: '2026-11-28', to: '2026-11-29' } })
    expect(await cellButton(/^STAT 9:31 AM: Due/)).toBeTruthy()
  })

  it('keeps what it shows when a look fails, and says since when it is not updated', async () => {
    const chart = bedside(bdMar('2026-11-29 10:42'))
    showChart(chart)
    await cellButton(/^10 AM: Due/)
    get.mockImplementation((url: string) => (url.endsWith('/chart/mar') ? Promise.reject({ response: undefined }) : Promise.resolve({ data: chart })))
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()
    expect(await screen.findByText(/Not updated since 10:42 AM\./)).toBeTruthy()
    expect(screen.getByRole('button', { name: /^10 AM: Due/ })).toBeTruthy()
  })

  it('stops at a refusal: the chart is no longer this login’s', async () => {
    const chart = bedside(bdMar('2026-11-29 10:42'))
    showChart(chart)
    await cellButton(/^10 AM: Due/)
    get.mockImplementation((url: string) => (url.endsWith('/chart/mar') ? Promise.reject({ response: { status: 403, data: {} } }) : Promise.resolve({ data: chart })))
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()
    expect(await screen.findByText('The bedside chart is for doctors and nurses.')).toBeTruthy()
  })
})
