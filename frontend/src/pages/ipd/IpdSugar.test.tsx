import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { leaveThen } from '../../unsaved'
import { serverMs, serverStamp } from './chartClock'
import { IpdCharts } from './IpdCharts'
import type { BedsideChart, ChartDose, ChartOrder, ChartVital } from './marGrid'
import type { Mar, MarCell, MarOrder } from './marTypes'
import type { DmBlock, SugarRow, SugarRunning, SugarSheet } from './nursingTypes'

const get = vi.fn()
const post = vi.fn()
const put = vi.fn()
const del = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args), put: (...args: unknown[]) => put(...args) },
  // As the real one: the first message of each field; for a write with no reply at all, its own words.
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors
      ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]]))
      : !err.response
        ? { _: 'No reply came back from the server, so this may or may not have been saved. Check the internet connection, then look whether it is there before entering it again.' }
        : { _: err.response.data?.message ?? 'Something went wrong. Please try again.' },
  shownOnScreen: { shownOnScreen: true },
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  put.mockReset()
  del.mockReset()
  vi.restoreAllMocks()
  delete (document as Partial<Document> & { visibilityState?: unknown }).visibilityState
})

// ---- A made-up diabetic patient's chart, in the server's shape, on the server's clock ----

const URL = '/ipd/admissions/5/chart'
const SUGAR = `${URL}/sugar`
const A = { id: 9, name: 'Sample Nurse A' }
const B = { id: 10, name: 'Sample Nurse B' }
const DR = { id: 2, name: 'Dr Sample Rao' }
const SCALE = 'Sample scale: 151-200 4 units, 201-250 6 units, above 250 8 units'
const plus = (stamp: string, minutes: number) => serverStamp(serverMs(stamp) + minutes * 60000)

const marOrder = (over: Partial<MarOrder> = {}): MarOrder => ({
  id: 1,
  title: 'Inj Sample actrapid',
  dose: null,
  route: 'SC',
  frequency: 'TDS',
  instructions: SCALE,
  started_at: '2026-11-28 09:00',
  stopped_at: null,
  timing: 'times',
  ticks: ['06:00', '14:00', '22:00'],
  ticks_from: 'order',
  reason_needed: false,
  first_at: null,
  last_given: null,
  given_24h: 0,
  about_next: null,
  course_ended_on: null,
  planned_stop_on: null,
  dose_each_time: true,
  infusion: null,
  insulin: true,
  orderer: DR,
  stopper: null,
  telephone: null,
  ...over,
})
const cell = (at: string, over: Partial<MarCell> = {}): MarCell => ({
  slot: at.slice(11, 16),
  at,
  due_from: plus(at, -60),
  late_from: plus(at, 60),
  reach_from: plus(at, -180),
  window_to: plus(at, 420),
  chase_until: plus(at, 420),
  state: 'upcoming',
  doses: [],
  covered_by: null,
  other_order_dose: null,
  ...over,
})
const chartOrder = (o: MarOrder, doses: ChartDose[] = []): ChartOrder => ({
  id: o.id,
  kind: 'medicine',
  title: o.title,
  dose: o.dose,
  route: o.route,
  frequency: o.frequency,
  instructions: o.instructions,
  started_at: o.started_at,
  stopped_at: o.stopped_at,
  orderer: o.orderer,
  stopper: o.stopper,
  doses,
  dose_each_time: o.dose_each_time,
  prn: o.timing === 'prn',
  infusion: o.infusion,
  insulin: o.insulin,
})

/** The orders: a sliding scale marked insulin (TDS, decided at each time), a fixed basal insulin, an older scale not marked, an as-needed insulin, heparin by APTT, an insulin drip. */
const scale = marOrder()
const basal = marOrder({ id: 2, title: 'Inj Sample glargine', dose: '10 units', frequency: 'OD', ticks: ['22:00'], dose_each_time: false, instructions: 'Sample: hold if GRBS below 100' })
const older = marOrder({ id: 3, title: 'Inj Sample older scale', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true, insulin: null, instructions: null })
const sos = marOrder({ id: 4, title: 'Inj Sample aspart', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true, instructions: 'Sample: GRBS above 300, 6 units' })
const heparin = marOrder({ id: 5, title: 'Inj Sample heparin', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true, insulin: false, instructions: null })
const drip = marOrder({ id: 6, title: 'Inj Sample insulin drip', dose: '50 units in 50 ml', timing: 'unset', ticks: [], frequency: 'continuous', dose_each_time: false, infusion: 'drug', instructions: null })
const ORDERS = [scale, basal, older, sos, heparin, drip]

const mar = (now: string, orders: MarOrder[] = ORDERS, scaleCells: Record<string, MarCell> = { '06:00': cell('2026-11-29 06:00', { state: 'due' }), '14:00': cell('2026-11-29 14:00'), '22:00': cell('2026-11-29 22:00') }): Mar => ({
  now,
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns: ['06:00', '14:00', '22:00'],
  orders,
  days: [
    { date: '2026-11-28', rows: [] },
    {
      date: '2026-11-29',
      rows: orders.map((o) => ({ order_id: o.id, cells: o.id === 1 ? scaleCells : o.id === 2 ? { '22:00': cell('2026-11-29 22:00') } : {}, stat: null, prn: [], other: [] })),
    },
  ],
  words: [],
  doctors: [DR],
})
const vital = (over: Partial<ChartVital>): ChartVital => ({ id: 1, recorded_at: '2026-11-29 03:00', temperature_f: null, pulse: null, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, pain_score: null, notes: null, recorder: A, recorded_by: 9, created_at: '2026-11-28T21:30:00Z', ...over })
const dripDose: ChartDose = { id: 80, given_at: '2026-11-28 22:00', status: 'given', remarks: null, giver: A, given_by: 9, created_at: '2026-11-28T16:30:00Z', rate: '5 ml/hr', ended_at: null }
const chartOf = (m: Mar | null = mar('2026-11-29 06:00'), vitals: ChartVital[] = []): BedsideChart => ({
  open: true,
  vitals,
  orders: ORDERS.map((o) => chartOrder(o, o.id === 6 ? [dripDose] : [])),
  fluids: [],
  fluid_days: [],
  fluid_kinds: { in: ['IV fluid'], out: ['Urine'] },
  mar: m,
})
const dm = (over: Partial<DmBlock> = {}): DmBlock => ({
  since: null,
  home: [{ title: 'Tab Sample metformin 500mg', detail: '1-0-1 after food', since: '2019', changed_at: '2025-03-12 10:00', changed_by: 'Dr Sample' }],
  conditions: [
    { id: 3, title: 'Type 2 diabetes', since: '2018', names_diabetes: true },
    { id: 4, title: 'Sample hypertension', since: null, names_diabetes: false },
  ],
  ...over,
})
const sheet = (rows: SugarRow[] = [], block: DmBlock | null = dm()): SugarSheet => ({ dm: block, rows, open: true, now: '2026-11-29 06:00' })
/** The drip's bottle 80 running now, as the log's answer sends it. */
const running = (over: Partial<SugarRunning> = {}): SugarRunning => ({ dose_id: 80, order_id: 6, title: 'Inj Sample insulin drip', rate: '5 ml/hr', since: '2026-11-28 22:00', by: A, started_at: '2026-11-28 22:00', stopped_at: null, stopped_by: null, ...over })
/** The page shown again: the log's look. */
const look = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
}

const serve = (chart: BedsideChart, sugar: SugarSheet | (() => Promise<{ data: SugarSheet }>)) =>
  get.mockImplementation((url: string) => {
    if (url === SUGAR) return typeof sugar === 'function' ? sugar() : Promise.resolve({ data: sugar })
    if (url === `${URL}/mar`) return Promise.resolve({ data: chart.mar })
    return Promise.resolve({ data: chart })
  })
const refusal = (errors: Record<string, string>) => ({ response: { status: 422, data: { message: 'Not saved', errors: Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])) } } })

const show = (chart: BedsideChart = chartOf(), sugar: SugarSheet | (() => Promise<{ data: SugarSheet }>) = sheet()) => {
  serve(chart, sugar)
  return render(
    <MemoryRouter initialEntries={['/ipd/5?tab=charts&part=sugar']}>
      <IpdCharts admissionId={5} userId={9} canChart canOrder={false} canTelephone usualPart="vitals" caseDoctor={DR} />
      <AskHost />
    </MemoryRouter>,
  )
}
const form = () => screen.findByRole('form', { name: 'Sugar round' })
const dialog = () => screen.getByRole('dialog')
const inDialog = (name: string | RegExp) => within(dialog()).getByRole('button', { name })
const typeGrbs = async (value: string) => fireEvent.change(within(await form()).getByLabelText('GRBS (mg/dL)'), { target: { value } })

describe('the sugar round: the reading', () => {
  it('saves a reading alone, the time left to the server for Now, the strips as they read, and clears the form', async () => {
    show()
    await typeGrbs('286')
    fireEvent.click(within(within(await form()).getByRole('group', { name: 'Urine ketones (strip)' })).getByRole('button', { name: 'Trace' }))
    post.mockResolvedValue({ data: chartOf(mar('2026-11-29 06:01')) })
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith(SUGAR, { blood_sugar: 286, urine_ketones: 'Trace' }))
    expect(await screen.findByText('Reading saved.')).toBeTruthy()
    expect((within(await form()).getByLabelText('GRBS (mg/dL)') as HTMLInputElement).value).toBe('')
  })

  it('records the meter’s HI or LO as it shows, never a number, and a reading taken at another time with its time', async () => {
    show()
    const box = within(await form()).getByLabelText('GRBS (mg/dL)') as HTMLInputElement
    fireEvent.click(within(await form()).getByRole('button', { name: 'HI (meter)' }))
    expect(box.disabled).toBe(true)
    fireEvent.click(within(await form()).getByRole('button', { name: 'Taken at another time…' }))
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    expect(screen.getByText('Enter the time the reading was taken.')).toBeTruthy()
    fireEvent.change(within(await form()).getByLabelText(/Time the reading was taken/), { target: { value: '2026-11-29T05:40' } })
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith(SUGAR, { blood_sugar_mark: 'HI', recorded_at: '2026-11-29 05:40' }))
  })

  it('sends nothing with no reading, and shows the server’s refusals by the box they are about', async () => {
    show()
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    expect(screen.getByText('Enter the sugar reading (or HI or LO), or a urine check.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    await typeGrbs('286')
    post.mockRejectedValue(refusal({ blood_sugar: 'The sugar must be between 10 and 1500.', admission: 'This patient is no longer admitted.' }))
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    expect(await screen.findByText('The sugar must be between 10 and 1500.')).toBeTruthy()
    expect(screen.getByText('This patient is no longer admitted.')).toBeTruthy()
  })

  it('reads the list again after a reading got no reply, keeping what was typed, and says to check it before saving again (W11)', async () => {
    const saved: SugarRow = { at: '2026-11-29 06:00', vital_id: 9, grbs: 286, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: A, insulin: [], removable: true }
    let answer = sheet([])
    show(chartOf(), () => Promise.resolve({ data: answer }))
    const looks = () => get.mock.calls.filter((c) => c[0] === SUGAR).length
    await waitFor(() => expect(looks()).toBe(1))
    await typeGrbs('286')
    // The reading went in; the reply was lost on the way back.
    answer = sheet([saved])
    post.mockRejectedValue({ message: 'Network Error' })
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    // One instruction, in place of the server's own "look whether it is there" (W11).
    const said = await within(await form()).findByRole('alert')
    expect(said.textContent).toBe('No reply came back, so this reading may or may not be saved: check the list below before saving again.')
    await waitFor(() => expect(looks()).toBe(2))
    expect(await within(screen.getByRole('table')).findByText('286')).toBeTruthy()
    expect((within(await form()).getByLabelText('GRBS (mg/dL)') as HTMLInputElement).value).toBe('286')
  })

  it('says the same once when the server failed on a reading', async () => {
    show()
    await typeGrbs('286')
    post.mockRejectedValueOnce({ response: { status: 500, data: { message: 'Server Error' } } })
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    expect((await within(await form()).findByRole('alert')).textContent).toBe('The server failed, so this reading may or may not be saved: check the list below before saving again.')
  })

  it('never offers the reading alone after an insulin sent with it got no reply: it says to check the list, read again once the window closes (W11)', async () => {
    const saved: SugarRow = {
      at: '2026-11-29 06:00',
      vital_id: 9,
      grbs: 286,
      grbs_mark: null,
      urine_sugar: null,
      urine_ketones: null,
      by: A,
      insulin: [{ dose_id: 51, order_id: 1, title: 'Inj Sample actrapid', group: 'insulin', dose_given: '6 units', dose: null, route: 'SC', status: 'given', remarks: null, given_by: A, at: '2026-11-29 06:00', removable: true }],
      removable: false,
    }
    let answer = sheet([])
    show(chartOf(), () => Promise.resolve({ data: answer }))
    const looks = () => get.mock.calls.filter((c) => c[0] === SUGAR).length
    await waitFor(() => expect(looks()).toBe(1))
    await typeGrbs('286')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample actrapid' }))
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText(/Amount given/), { target: { value: '6' } })
    fireEvent.click(inDialog('units'))
    // The round went in; the reply was lost on the way back.
    answer = sheet([saved])
    post.mockRejectedValueOnce({ message: 'Network Error' })
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText('No reply came back, so this dose and its reading may or may not be saved: check the Sugar part’s list before saving again.')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Save the reading only' })).toBeNull()
    expect(looks()).toBe(1)
    // Closed: the list, not read while the window was open, is read again, and says whether it went in.
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Close without saving?' })).getByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(looks()).toBe(2))
    expect(await within(screen.getByRole('table')).findByText('286')).toBeTruthy()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('asks before a typed reading is lost on leaving the part', async () => {
    show()
    await typeGrbs('286')
    const left = vi.fn()
    leaveThen(left)
    const question = await screen.findByRole('alertdialog', { name: 'Leave without saving it?' })
    expect(within(question).getByText('This sugar reading is not saved yet.')).toBeTruthy()
    expect(left).not.toHaveBeenCalled()
    // Staying keeps what was typed (and answers the question, which the app's box holds until it is answered).
    fireEvent.click(within(question).getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect((within(await form()).getByLabelText('GRBS (mg/dL)') as HTMLInputElement).value).toBe('286')
  })
})

describe('the sugar round: the insulin given for it (owner answer 6, A14, A15)', () => {
  it('offers the orders marked insulin, then older ones decided at each time "not marked insulin", the rest under Another medicine; never a drip', async () => {
    show()
    const insulin = within(await form()).getByText('Insulin given with this reading').parentElement!
    const groups = Array.from(insulin.querySelectorAll('.sugar-group')).map((g) => [g.querySelector('.sugar-group-head, summary')?.textContent, Array.from(g.querySelectorAll('button')).map((b) => b.textContent)])
    expect(groups).toEqual([
      ['Insulin', ['Inj Sample actrapid', 'Inj Sample aspart', 'Inj Sample glargine']],
      ['Dose decided at each time (not marked insulin)', ['Inj Sample older scale']],
      ['Another medicine…', ['Inj Sample heparin']],
    ])
    expect(within(insulin).queryByRole('button', { name: 'Inj Sample insulin drip' })).toBeNull()
    // The doctor's own note, as written, beside the order it belongs to.
    expect(within(insulin).getByText(SCALE)).toBeTruthy()
  })

  it('gives an as-needed insulin with the reading in one post: its amount as typed, its reason tapped in from the reading', async () => {
    show()
    await typeGrbs('286')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample aspart' }))
    expect(within(dialog()).getByText('GRBS 286 mg/dL')).toBeTruthy()
    expect(within(dialog()).getByText('Sample: GRBS above 300, 6 units')).toBeTruthy()
    fireEvent.click(inDialog('Given now'))
    const amount = within(dialog()).getByLabelText(/Amount given/) as HTMLInputElement
    expect(amount.value).toBe('')
    expect(within(dialog()).getByLabelText(/Why it was given/)).toHaveProperty('value', '')
    fireEvent.change(amount, { target: { value: '6' } })
    fireEvent.click(inDialog('units'))
    fireEvent.click(inDialog('Use: GRBS 286 mg/dL'))
    post.mockResolvedValue({ data: chartOf(mar('2026-11-29 06:01')) })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    // Given now: the server stamps the time.
    expect(post.mock.calls[0]).toEqual([SUGAR, { blood_sugar: 286, insulin: { order_id: 4, status: 'given', remarks: 'GRBS 286 mg/dL', slot: 'PRN', dose_given: '6 units' } }])
    expect(await screen.findByText('Sugar round saved.')).toBeTruthy()
  })

  it('gives a timed scale in its time, the doctor’s note above the amount, and the reading saved with it', async () => {
    show()
    await typeGrbs('220')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample actrapid' }))
    fireEvent.click(inDialog('Given now'))
    const note = within(dialog()).getByText('Doctor’s note').parentElement!
    const amountBox = within(dialog()).getByLabelText(/Amount given/)
    expect(note.compareDocumentPosition(amountBox) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.change(amountBox, { target: { value: '6' } })
    fireEvent.click(inDialog('units'))
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(SUGAR, { blood_sugar: 220, insulin: { order_id: 1, status: 'given', remarks: null, slot: '06:00', slot_on: '2026-11-29', dose_given: '6 units' } }))
  })

  it('keeps the reading when the insulin is refused: Save the reading only, a second dose only a second later, or Not given', async () => {
    show()
    await typeGrbs('210')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample actrapid' }))
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText(/Amount given/), { target: { value: '6' } })
    fireEvent.click(inDialog('units'))
    const refused = 'The 6 AM dose of 29 Nov was already recorded as given at 5:50 AM by Sample Nurse B. Record another only if a second dose really was given.'
    post.mockRejectedValueOnce(refusal({ confirm_repeat: refused }))
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText(refused)).toBeTruthy()
    // Nothing of the round was kept: the reading waits here.
    expect(within(dialog()).getByText('GRBS 210 mg/dL')).toBeTruthy()
    expect((inDialog('Yes, a second dose was given') as HTMLButtonElement).disabled).toBe(true)
    expect(inDialog('Not given…')).toBeTruthy()
    post.mockResolvedValueOnce({ data: chartOf() })
    fireEvent.click(inDialog('Save the reading only'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1]).toEqual([SUGAR, { blood_sugar: 210 }])
    expect(await screen.findByText('Sugar round saved.')).toBeTruthy()
  })

  it('offers "Not needed (sugar in range)" for a dose decided at each time, and shows a fixed dose’s note as written (A14)', async () => {
    show()
    await typeGrbs('132')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample actrapid' }))
    fireEvent.click(inDialog('Not given…'))
    fireEvent.click(inDialog('Not needed (sugar in range)'))
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(inDialog('Record as not given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(SUGAR, { blood_sugar: 132, insulin: { order_id: 1, status: 'held', remarks: 'Not needed (sugar in range)', slot: '06:00', slot_on: '2026-11-29' } }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The basal insulin is not due at 6 AM: its window says so, with the doctor's note in full, and offers nothing.
    await typeGrbs('92')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample glargine' }))
    expect(within(dialog()).getByText('Sample: hold if GRBS below 100')).toBeTruthy()
    expect(within(dialog()).getByText('No time of this order can take a dose now. Record it on the medicine chart with the time it was given.')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: /^(Given now|Not given…)$/ })).toBeNull()
  })

  it('never fixes a fixed dose’s hold as "not needed": the reasons are the medicine chart’s', async () => {
    show(chartOf(mar('2026-11-29 21:30')))
    await typeGrbs('92')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample glargine' }))
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).queryByRole('button', { name: 'Not needed (sugar in range)' })).toBeNull()
    expect(inDialog('Doctor said hold')).toBeTruthy()
  })

  it('asks which time a timed insulin is for when two of its times can take it, neither chosen, and names that time', async () => {
    const cells = { '06:00': cell('2026-11-29 06:00', { state: 'overdue', window_to: '2026-11-29 13:00', chase_until: '2026-11-29 13:00' }), '14:00': cell('2026-11-29 14:00'), '22:00': cell('2026-11-29 22:00') }
    show(chartOf(mar('2026-11-29 11:00', ORDERS, cells)))
    await typeGrbs('240')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample actrapid' }))
    const which = within(dialog()).getByRole('group', { name: 'Which time is this dose for?' })
    expect(within(which).getAllByRole('button').map((b) => b.textContent)).toEqual(['The 6 AM dose (overdue)', 'The 2 PM dose, given early (2 PM is then done)'])
    expect(within(dialog()).queryByRole('button', { name: 'Given now' })).toBeNull()
    fireEvent.click(within(which).getByRole('button', { name: 'The 6 AM dose (overdue)' }))
    fireEvent.change(within(dialog()).getByLabelText(/Amount given/), { target: { value: '6' } })
    fireEvent.click(inDialog('units'))
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(SUGAR, { blood_sugar: 240, insulin: { order_id: 1, status: 'given', remarks: null, slot: '06:00', slot_on: '2026-11-29', dose_given: '6 units' } }))
  })

  it('asks the reading before an insulin window opens, and with no medicine chart writes the insulin with its time (trap 40)', async () => {
    show(chartOf(null))
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample aspart' }))
    expect(screen.getByText('Enter the sugar reading (or HI or LO), or a urine check.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    await typeGrbs('286')
    fireEvent.click(within(await form()).getByRole('button', { name: 'Inj Sample aspart' }))
    expect(inDialog('It was given at…')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Given now' })).toBeNull()
  })
})

describe('the diabetic part around the round', () => {
  it('shows the latest sugar, a meter’s HI in red, and a drip running at its rate, never in units, with its rate change', async () => {
    show(chartOf(mar('2026-11-29 06:00'), [vital({ id: 3, recorded_at: '2026-11-29 03:00', blood_sugar_mark: 'HI' }), vital({ id: 2, recorded_at: '2026-11-28 22:00', blood_sugar: 180 })]))
    const latest = await screen.findByLabelText('Latest sugar')
    expect(within(latest).getByText('HI (meter)').className).toBe('due')
    expect(screen.getByText('Insulin infusion running · 5 ml/hr since yesterday 10:00 PM, Sample Nurse A')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Change the drip’s rate…' }))
    fireEvent.change(within(dialog()).getByLabelText(/New rate/), { target: { value: '3' } })
    fireEvent.click(inDialog('ml/hr'))
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(inDialog('Record the new rate'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`${URL}/doses/80/rate`, { rate: '3 ml/hr' }))
  })

  it('shows a HI recorded on another screen as the latest sugar as soon as the log’s look brings it (W2, A13)', async () => {
    const tenPm: SugarRow = { at: '2026-11-28 22:00', vital_id: 2, grbs: 180, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: A, insulin: [], removable: false }
    const hi: SugarRow = { at: '2026-11-29 03:00', vital_id: 3, grbs: null, grbs_mark: 'HI', urine_sugar: null, urine_ketones: null, by: B, insulin: [], removable: false }
    let answer = sheet([tenPm])
    show(chartOf(mar('2026-11-29 06:00'), [vital({ id: 2, recorded_at: '2026-11-28 22:00', blood_sugar: 180 })]), () => Promise.resolve({ data: answer }))
    expect(await within(await screen.findByLabelText('Latest sugar')).findByText('180 mg/dL')).toBeTruthy()
    answer = { ...sheet([hi, tenPm]), now: '2026-11-29 06:02' }
    look()
    const latest = await within(screen.getByLabelText('Latest sugar')).findByText('HI (meter)')
    expect(latest.className).toBe('due')
    expect(within(screen.getByLabelText('Latest sugar')).queryByText('180 mg/dL')).toBeNull()
  })

  it('draws a drip from the log’s look once it is as new as the chart: a rate changed on another screen shows (W2)', async () => {
    let answer: SugarSheet = { ...sheet(), running: [running()] }
    show(chartOf(), () => Promise.resolve({ data: answer }))
    expect(await screen.findByText('Insulin infusion running · 5 ml/hr since yesterday 10:00 PM, Sample Nurse A')).toBeTruthy()
    answer = { ...sheet(), now: '2026-11-29 06:02', running: [running({ rate: '2 ml/hr', since: '2026-11-29 05:50', by: B })] }
    look()
    expect(await screen.findByText('Insulin infusion running · 2 ml/hr since 5:50 AM, Sample Nurse B')).toBeTruthy()
    expect(screen.queryByText(/5 ml\/hr since yesterday/)).toBeNull()
  })

  it('follows the chart its own rate change answered in the same minute as the log’s last look, also when the log cannot be read again (W2)', async () => {
    let looks = 0
    show(chartOf(), () => {
      looks += 1
      return looks === 1 ? Promise.resolve({ data: { ...sheet(), running: [running()] } }) : Promise.reject({ response: undefined })
    })
    expect(await screen.findByText('Insulin infusion running · 5 ml/hr since yesterday 10:00 PM, Sample Nurse A')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Change the drip’s rate…' }))
    fireEvent.change(within(dialog()).getByLabelText(/New rate/), { target: { value: '3' } })
    fireEvent.click(inDialog('ml/hr'))
    // Answered at 6:00 too, the minute of the log's last look: the rate is now 3 ml/hr.
    const changed = chartOf()
    const rates = [{ id: 1, admission_dose_id: 80, changed_at: '2026-11-29 06:00', rate: '3 ml/hr', changed_by: 9, changer: A }]
    changed.orders = changed.orders.map((o) => (o.id === 6 ? { ...o, doses: [{ ...dripDose, rates }] } : o))
    post.mockResolvedValue({ data: changed })
    fireEvent.click(inDialog('Record the new rate'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // The log is read again after the write, and that read fails: the older look of the same minute stays the log's.
    await waitFor(() => expect(looks).toBe(2))
    expect(await screen.findByText('Insulin infusion running · 3 ml/hr since 6:00 AM, Sample Nurse A')).toBeTruthy()
    expect(screen.queryByText(/5 ml\/hr since yesterday/)).toBeNull()
  })

  it('says a drip whose order was stopped is to be taken down, and offers Finished, never a rate change (W4, A4)', async () => {
    const chart = chartOf()
    chart.orders = chart.orders.map((o) => (o.id === 6 ? { ...o, stopped_at: '2026-11-29 03:10', stopper: DR } : o))
    show(chart)
    expect(await screen.findByText('Order stopped 3:10 AM by Dr Sample Rao: take it down, then record Finished')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Change the drip’s rate…' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Finished…' }))
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`${URL}/doses/80/end`, {}))
  })

  it('says so too when the order was stopped on another screen, as the log’s look brings it (W4)', async () => {
    let answer: SugarSheet = { ...sheet(), running: [running()] }
    show(chartOf(), () => Promise.resolve({ data: answer }))
    expect(await screen.findByRole('button', { name: 'Change the drip’s rate…' })).toBeTruthy()
    answer = { ...sheet(), now: '2026-11-29 06:02', running: [running({ stopped_at: '2026-11-29 06:01', stopped_by: DR })] }
    look()
    expect(await screen.findByText('Order stopped 6:01 AM by Dr Sample Rao: take it down, then record Finished')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Change the drip’s rate…' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Finished…' })).toBeTruthy()
  })

  it('reads the whole chart before Finished’s window of a drip stopped as only the log’s look knows: the window says so, and offers no next bottle (W4)', async () => {
    let answer: SugarSheet = { ...sheet(), running: [running()] }
    show(chartOf(), () => Promise.resolve({ data: answer }))
    expect(await screen.findByRole('button', { name: 'Change the drip’s rate…' })).toBeTruthy()
    answer = { ...sheet(), now: '2026-11-29 06:02', running: [running({ stopped_at: '2026-11-29 06:01', stopped_by: DR })] }
    look()
    const finished = await screen.findByRole('button', { name: 'Finished…' })
    // The server now: the drip's order stopped at 6:01 on the doctor's phone; the chart on screen was read before.
    const stop = { stopped_at: '2026-11-29 06:01', stopper: DR }
    const now = chartOf(mar('2026-11-29 06:02', ORDERS.map((o) => (o.id === 6 ? { ...o, ...stop } : o))))
    now.orders = now.orders.map((o) => (o.id === 6 ? { ...o, ...stop } : o))
    serve(now, answer)
    get.mockClear()
    fireEvent.click(finished)
    await waitFor(() => expect(get).toHaveBeenCalledWith(URL, { shownOnScreen: true }))
    const window = await screen.findByRole('dialog')
    expect(await within(window).findByText('Order stopped 6:01 AM by Dr Sample Rao')).toBeTruthy()
    expect(within(window).queryByRole('checkbox', { name: /And start the next bottle now/ })).toBeNull()
    expect(within(window).getByRole('button', { name: 'Record Finished' })).toBeTruthy()
  })

  it('reads the whole chart before the rate window of a drip whose rate the log’s look brought: the window says the line’s rate', async () => {
    let answer: SugarSheet = { ...sheet(), running: [running()] }
    show(chartOf(), () => Promise.resolve({ data: answer }))
    expect(await screen.findByText('Insulin infusion running · 5 ml/hr since yesterday 10:00 PM, Sample Nurse A')).toBeTruthy()
    answer = { ...sheet(), now: '2026-11-29 06:02', running: [running({ rate: '2 ml/hr', since: '2026-11-29 05:50', by: B })] }
    look()
    expect(await screen.findByText('Insulin infusion running · 2 ml/hr since 5:50 AM, Sample Nurse B')).toBeTruthy()
    // The server now: the rate changed to 2 ml/hr at 5:50 on Nurse B's phone; the chart on screen was read before it.
    const rates = [{ id: 1, admission_dose_id: 80, changed_at: '2026-11-29 05:50', rate: '2 ml/hr', changed_by: 12, changer: B }]
    const now = chartOf(mar('2026-11-29 06:02'))
    now.orders = now.orders.map((o) => (o.id === 6 ? { ...o, doses: [{ ...dripDose, rates }] } : o))
    serve(now, answer)
    get.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Change the drip’s rate…' }))
    await waitFor(() => expect(get).toHaveBeenCalledWith(URL, { shownOnScreen: true }))
    const window = await screen.findByRole('dialog')
    expect(await within(window).findByText(/2 ml\/hr since 5:50 AM/)).toBeTruthy()
    expect(within(window).queryByText(/5 ml\/hr since yesterday/)).toBeNull()
  })

  it('reads the chart before opening a drip the log shows and the chart does not hold yet, so its window finds it (W2)', async () => {
    const without = chartOf()
    without.orders = without.orders.map((o) => (o.id === 6 ? { ...o, doses: [] } : o))
    show(without, { ...sheet(), now: '2026-11-29 06:02', running: [running()] })
    const change = await screen.findByRole('button', { name: 'Change the drip’s rate…' })
    // The bottle was started on another screen: the chart read now holds it.
    serve(chartOf(), { ...sheet(), now: '2026-11-29 06:02', running: [running()] })
    get.mockClear()
    fireEvent.click(change)
    await waitFor(() => expect(get).toHaveBeenCalledWith(URL, { shownOnScreen: true }))
    expect(await within(await screen.findByRole('dialog')).findByLabelText(/New rate/)).toBeTruthy()
  })

  it('chooses the diabetes with Use, a pointer read live, nothing chosen for the nurse, and lets it go', async () => {
    show()
    const block = await screen.findByText('From the health summary: diabetes and regular medicines')
    const details = block.closest('details')!
    expect(within(details).getByText('Tab Sample metformin 500mg')).toBeTruthy()
    expect(within(details).getByText('From the health summary, last changed 12 Mar 2025 by Dr Sample')).toBeTruthy()
    put.mockResolvedValue({ data: sheet([], dm({ since: { item_id: 3, title: 'Type 2 diabetes', since: '2018', changed_at: '2026-11-01 10:00', changed_by: 'Dr Sample' } })) })
    fireEvent.click(within(details).getAllByRole('button', { name: 'Use' })[0])
    await waitFor(() => expect(put).toHaveBeenCalledWith(`${SUGAR}/dm`, { item_id: 3 }))
    expect(await within(details).findByText('Type 2 diabetes')).toBeTruthy()
    put.mockResolvedValue({ data: sheet() })
    fireEvent.click(within(details).getByRole('button', { name: 'Not this one' }))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith(`${SUGAR}/dm`, { item_id: null }))
  })

  it('shows no health-summary block to a login that may not read it', async () => {
    show(chartOf(), sheet([], null))
    await form()
    await waitFor(() => expect(get.mock.calls.some((c) => c[0] === SUGAR)).toBe(true))
    expect(screen.queryByText('From the health summary: diabetes and regular medicines')).toBeNull()
  })

  it('puts the form first and folds the health summary’s block under it on a phone (A16); a computer shows it open', async () => {
    const phone = (query: string) => ({ matches: query.indexOf('max-width: 700px') !== -1, media: query })
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: phone })
    try {
      show()
      const roundForm = await form()
      const details = (await screen.findByText('From the health summary: diabetes and regular medicines')).closest('details')!
      expect(details.open).toBe(false)
      expect(roundForm.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
    cleanup()
    show()
    expect((await screen.findByText('From the health summary: diabetes and regular medicines')).closest('details')!.open).toBe(true)
  })

  it('lists every reading with its insulin, "not marked insulin" said, a drip’s line, the red marks and one’s own removals', async () => {
    const rows: SugarRow[] = [
      { at: '2026-11-29 03:00', vital_id: 3, grbs: null, grbs_mark: 'HI', urine_sugar: null, urine_ketones: '++', by: A, insulin: [], drips: [{ dose_id: 80, title: 'Inj Sample insulin drip', rate: '5 ml/hr', since: '2026-11-28 22:00', by: A }], removable: true },
      {
        at: '2026-11-28 22:00',
        vital_id: 2,
        grbs: 240,
        grbs_mark: null,
        urine_sugar: null,
        urine_ketones: null,
        by: A,
        insulin: [{ dose_id: 50, order_id: 3, title: 'Inj Sample older scale', group: 'not_marked', dose_given: '6 units', dose: null, route: 'SC', status: 'given', remarks: null, given_by: A, at: '2026-11-28 22:00', removable: true }],
        removable: false,
        late: true,
        entered_at: '2026-11-28 23:30',
      },
    ]
    show(chartOf(), sheet(rows))
    const table = await screen.findByRole('table')
    const [hi, night] = within(table).getAllByRole('row').slice(1)
    expect(within(hi).getByText('HI (meter)').className).toBe('due')
    expect(within(hi).getByText('Insulin infusion running · 5 ml/hr since yesterday 10:00 PM, Sample Nurse A')).toBeTruthy()
    expect(within(night).getByText('240').className).toBe('')
    expect(within(night).getByText('(not marked insulin)')).toBeTruthy()
    expect(within(night).getByText('entered 11:30 PM')).toBeTruthy()
    // The reading an insulin names is not removed first; the insulin is.
    expect(within(night).getAllByRole('button').map((b) => b.textContent)).toEqual(['Remove'])
    del.mockResolvedValue({ data: chartOf() })
    fireEvent.click(within(hi).getByRole('button', { name: 'Remove' }))
    fireEvent.click(within(await screen.findByRole('alertdialog', { name: 'Remove this reading?' })).getByRole('button', { name: 'Remove the entry' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith(`${URL}/vitals/3`))
  })

  it('says "not marked insulin" of a medicine recorded under "Another medicine…" too, and nothing of one marked insulin', async () => {
    const given = (doseId: number, title: string, group: 'insulin' | 'other', dose: string) => ({ dose_id: doseId, order_id: doseId, title, group, dose_given: null, dose, route: 'SC', status: 'given' as const, remarks: null, given_by: A, at: '2026-11-29 06:10', removable: false })
    const rows: SugarRow[] = [
      { at: '2026-11-29 06:10', vital_id: 4, grbs: 180, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: A, insulin: [given(61, 'Inj Sample premix', 'other', '18 units')], removable: false },
      { at: '2026-11-29 06:00', vital_id: 3, grbs: 190, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: A, insulin: [given(62, 'Inj Sample glargine', 'insulin', '10 units')], removable: false },
    ]
    show(chartOf(), sheet(rows))
    const table = await screen.findByRole('table')
    const [other, marked] = within(table).getAllByRole('row').slice(1)
    expect(within(other).getByText('(not marked insulin)')).toBeTruthy()
    expect(within(marked).queryByText('(not marked insulin)')).toBeNull()
  })

  it('says when the log could not be read, and offers to try again', async () => {
    show(chartOf(), () => Promise.reject({ response: undefined }))
    expect(await screen.findByText('The diabetic chart’s list could not be loaded.')).toBeTruthy()
  })

  it('never lets a look asked before a reading was saved take it off the log again (A34)', async () => {
    let stale: (answer: { data: SugarSheet }) => void = () => undefined
    let calls = 0
    const saved: SugarRow = { at: '2026-11-29 06:00', vital_id: 9, grbs: 286, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: A, insulin: [], removable: true }
    show(chartOf(), () => {
      calls += 1
      return calls === 1 ? new Promise<{ data: SugarSheet }>((done) => (stale = done)) : Promise.resolve({ data: sheet([saved]) })
    })
    await typeGrbs('286')
    post.mockResolvedValue({ data: chartOf() })
    fireEvent.click(within(await form()).getByRole('button', { name: 'Save the reading' }))
    const table = await screen.findByRole('table')
    expect(within(table).getByText('286')).toBeTruthy()
    // The first look, asked before the reading was saved, answers now with no reading: it is not shown.
    stale({ data: sheet([]) })
    await new Promise((done) => setTimeout(done, 30))
    expect(within(screen.getByRole('table')).getByText('286')).toBeTruthy()
  })
})
