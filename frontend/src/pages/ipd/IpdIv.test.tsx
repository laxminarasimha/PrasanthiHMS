import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { serverMs, serverStamp } from './chartClock'
import { IpdCharts } from './IpdCharts'
import type { BedsideChart, ChartDose, ChartFluid, ChartOrder } from './marGrid'
import type { Mar, MarCell, MarDose, MarOrder } from './marTypes'
import type { InfusionRow, IvSheet } from './nursingTypes'

const get = vi.fn()
const post = vi.fn()
const del = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args), put: vi.fn() },
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]])) : { _: err.response?.data?.message ?? 'Something went wrong. Please try again.' },
  shownOnScreen: { shownOnScreen: true },
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  del.mockReset()
  vi.restoreAllMocks()
})

// ---- Made-up bottles of saline on a stay, in the server's shape, on the server's clock ----

const URL = '/ipd/admissions/5/chart'
const A = { id: 9, name: 'Sample Nurse A' }
const B = { id: 12, name: 'Sample Nurse B' }
const DR = { id: 2, name: 'Dr Sample Rao' }
const plus = (stamp: string, minutes: number) => serverStamp(serverMs(stamp) + minutes * 60000)

const marOrder = (over: Partial<MarOrder> = {}): MarOrder => ({
  id: 1,
  title: 'IVF Sample NS 500 ml',
  dose: '500 ml',
  route: 'IV',
  frequency: 'TDS',
  instructions: null,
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
  dose_each_time: false,
  infusion: 'fluid',
  insulin: null,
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
const entry = (over: Partial<MarDose> = {}): MarDose => ({
  id: 70,
  given_at: '2026-11-29 06:05',
  status: 'given',
  remarks: null,
  dose_given: null,
  slot: '06:00',
  slot_on: '2026-11-29',
  placed: false,
  giver: A,
  given_by: 9,
  created_at: '2026-11-29 06:05',
  removable: true,
  rate: '100 ml/hr',
  rates: [],
  ended_at: null,
  ender: null,
  volume_ml: null,
  intake_id: null,
  end_removable: false,
  intake_addable: false,
  ...over,
})
const chartDose = (over: Partial<ChartDose> = {}): ChartDose => ({ id: 70, given_at: '2026-11-29 06:05', status: 'given', remarks: null, giver: A, given_by: 9, created_at: '2026-11-29T00:35:00Z', rate: '100 ml/hr', ended_at: null, ...over })
const chartOrder = (o: MarOrder, doses: ChartDose[]): ChartOrder => ({ id: o.id, kind: 'medicine', title: o.title, dose: o.dose, route: o.route, frequency: o.frequency, instructions: o.instructions, started_at: o.started_at, stopped_at: o.stopped_at, orderer: o.orderer, stopper: o.stopper, doses, infusion: o.infusion, insulin: o.insulin, dose_each_time: o.dose_each_time })

/** The TDS saline with its 6 AM bottle running, and an RL drip with no set times; the medicine chart of 29 Nov. */
const tds = marOrder()
const rl = marOrder({ id: 2, title: 'IVF Sample RL 500 ml', frequency: 'continuous', timing: 'unset', ticks: [] })
const mar = (now: string, cells: Record<string, MarCell>, orders: MarOrder[] = [tds, rl], open = true): Mar => ({
  now,
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open,
  columns: ['06:00', '14:00', '22:00'],
  orders,
  days: [
    { date: '2026-11-28', rows: [] },
    { date: '2026-11-29', rows: orders.map((o) => ({ order_id: o.id, cells: o.id === 1 ? cells : {}, stat: null, prn: [], other: [] })) },
  ],
  words: [],
  doctors: [DR],
})
const chartOf = (m: Mar | null, orders: ChartOrder[], fluids: ChartFluid[] = [], open = true): BedsideChart => ({ open, vitals: [], orders, fluids, fluid_days: [], fluid_kinds: { in: ['IV fluid'], out: ['Urine'] }, mar: m })
const running = (now = '2026-11-29 09:00', more: ChartOrder[] = [], fluids: ChartFluid[] = []) =>
  chartOf(mar(now, { '06:00': cell('2026-11-29 06:00', { state: 'done', chase_until: null, window_to: '2026-11-29 13:00', doses: [entry()] }), '14:00': cell('2026-11-29 14:00'), '22:00': cell('2026-11-29 22:00') }), [chartOrder(tds, [chartDose()]), chartOrder(rl, []), ...more], fluids)

const row = (over: Partial<InfusionRow> = {}): InfusionRow => ({
  dose_id: 70,
  order_id: 1,
  title: 'IVF Sample NS 500 ml',
  dose: '500 ml',
  route: 'IV',
  instructions: null,
  side: 'fluid',
  started_at: '2026-11-29 06:05',
  started_by: A,
  rate: '100 ml/hr',
  rates: [],
  ended_at: null,
  ended_by: null,
  volume_ml: null,
  intake_id: null,
  remarks: null,
  removable: true,
  end_removable: false,
  intake_addable: false,
  ...over,
})
const sheet = (rows: InfusionRow[], open = true): IvSheet => ({ rows, open, now: '2026-11-29 09:00' })

/** The server: the chart, and the IV sheet on its own address. */
const serve = (chart: BedsideChart, iv: IvSheet | (() => Promise<{ data: IvSheet }>)) =>
  get.mockImplementation((url: string) => {
    if (url === `${URL}/iv`) return typeof iv === 'function' ? iv() : Promise.resolve({ data: iv })
    if (url === `${URL}/mar`) return Promise.resolve({ data: chart.mar })
    return Promise.resolve({ data: chart })
  })
const refusal = (errors: Record<string, string>) => ({ response: { status: 422, data: { message: 'Not saved', errors: Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])) } } })

const show = (chart: BedsideChart, iv: IvSheet | (() => Promise<{ data: IvSheet }>), canChart = true) => {
  serve(chart, iv)
  return render(
    <MemoryRouter initialEntries={['/ipd/5?tab=charts&part=iv']}>
      <IpdCharts admissionId={5} userId={9} canChart={canChart} canOrder={false} canTelephone usualPart="vitals" caseDoctor={DR} />
      <AskHost />
    </MemoryRouter>,
  )
}
const dialog = () => screen.getByRole('dialog')
const inDialog = (name: string | RegExp) => within(dialog()).getByRole('button', { name })
const infusions = () => screen.findByRole('list', { name: 'Infusions' })

describe('the IV part: each order given as an infusion, with its running bottle', () => {
  it('lists each infusion order with its running bottle (rate, Change rate, Finished) or Start a bottle, and no plain medicine', async () => {
    const plain = chartOrder(marOrder({ id: 3, title: 'Inj Sample 1 g', infusion: null }), [chartDose({ id: 90 })])
    const stoppedEmpty = chartOrder(marOrder({ id: 4, title: 'IVF Sample DNS 500 ml', stopped_at: '2026-11-29 07:00', stopper: DR }), [])
    show(running('2026-11-29 09:00', [plain, stoppedEmpty]), sheet([row()]))
    const list = await infusions()
    const items = within(list).getAllByRole('listitem')
    expect(items.map((li) => li.querySelector('strong')?.textContent)).toEqual(['IVF Sample NS 500 ml', 'IVF Sample RL 500 ml'])
    expect(within(items[0]).getByText('Running since 6:05 AM · 100 ml/hr · Sample Nurse A')).toBeTruthy()
    expect(within(items[0]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Change rate…', 'Finished…', 'Start another bottle…'])
    expect(within(items[1]).getByText('No bottle running.')).toBeTruthy()
    expect(within(items[1]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Start a bottle…'])
  })

  it('says a stopped order’s bottle still running, "take it down", with Finished and nothing else (A4)', async () => {
    const stopped = marOrder({ stopped_at: '2026-11-29 08:30', stopper: DR })
    const chart = chartOf(mar('2026-11-29 09:00', {}, [stopped]), [chartOrder(stopped, [chartDose()])])
    show(chart, sheet([row({ order_stopped: { at: '2026-11-29 08:30', by: DR } })]))
    const list = await infusions()
    expect(within(list).getByText('Order stopped 8:30 AM by Dr Sample Rao')).toBeTruthy()
    expect(within(list).getByText('Take it down, then record Finished.')).toBeTruthy()
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Finished…'])
    fireEvent.click(within(list).getByRole('button', { name: 'Finished…' }))
    // The order's own volume is not offered for a bottle taken down.
    expect(within(dialog()).queryByRole('button', { name: /the whole bottle/ })).toBeNull()
    expect(within(dialog()).getByText('Order stopped 8:30 AM by Dr Sample Rao')).toBeTruthy()
  })

  /** The first look answers as the chart does; each later look, at 11 AM, with what was written since on another device. */
  const looks = (later: InfusionRow[]) => {
    let asked = 0
    return () => {
      asked += 1
      return Promise.resolve({ data: asked === 1 ? sheet([row()]) : { rows: later, open: true, now: '2026-11-29 11:00' } })
    }
  }
  const lookAgain = async () => {
    await screen.findByRole('table')
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('keeps its running list as current as the log: an end recorded on another device takes the bottle off at the next look (W5)', async () => {
    show(running(), looks([row({ ended_at: '2026-11-29 10:30', ended_by: B })]))
    const list = await infusions()
    expect(within(list).getByText('Running since 6:05 AM · 100 ml/hr · Sample Nurse A')).toBeTruthy()
    await lookAgain()
    await waitFor(() => expect(within(screen.getByRole('table')).getByText('Ended 10:30 AM by Sample Nurse B · volume not recorded')).toBeTruthy())
    const ns = within(list).getAllByRole('listitem')[0]
    expect(within(ns).queryByText(/Running since 6:05 AM/)).toBeNull()
    expect(within(ns).getByText('No bottle running.')).toBeTruthy()
    expect(within(ns).getAllByRole('button').map((b) => b.textContent)).toEqual(['Start a bottle…'])
  })

  it('says a stop written on another device at the next look: take it down, with Finished only, in the list and its window (W5, A4)', async () => {
    show(running(), looks([row({ order_stopped: { at: '2026-11-29 10:40', by: DR } })]))
    const list = await infusions()
    await lookAgain()
    expect(await within(list).findByText('Order stopped 10:40 AM by Dr Sample Rao')).toBeTruthy()
    const ns = within(list).getAllByRole('listitem')[0]
    expect(within(ns).getByText('Take it down, then record Finished.')).toBeTruthy()
    expect(within(ns).getAllByRole('button').map((b) => b.textContent)).toEqual(['Finished…'])
    fireEvent.click(within(ns).getByRole('button', { name: 'Finished…' }))
    expect(within(dialog()).getByText('Order stopped 10:40 AM by Dr Sample Rao')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: /the whole bottle/ })).toBeNull()
  })

  it('lists a bottle started on another device at the next look, with its rate and who started it (W5)', async () => {
    show(running(), looks([row(), row({ dose_id: 75, order_id: 2, title: 'IVF Sample RL 500 ml', started_at: '2026-11-29 10:45', started_by: B, rate: '80 ml/hr' })]))
    const list = await infusions()
    await lookAgain()
    expect(await within(list).findByText('Running since 10:45 AM · 80 ml/hr · Sample Nurse B')).toBeTruthy()
    const rlItem = within(list).getAllByRole('listitem')[1]
    expect(within(rlItem).getAllByRole('button').map((b) => b.textContent)).toEqual(['Change rate…', 'Finished…', 'Start another bottle…'])
  })

  it('opens a bottle’s window as the log’s look brought it: its rate since 10:30, and no time before then (W5, B3)', async () => {
    show(running(), looks([row({ rates: [{ id: 3, at: '2026-11-29 10:30', rate: '60 ml/hr', by: B, removable: false }] })]))
    const list = await infusions()
    await lookAgain()
    const line = 'Running · 60 ml/hr since 10:30 AM · started 6:05 AM at 100 ml/hr · Sample Nurse A'
    expect(await within(list).findByText(line)).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: 'Finished…' }))
    expect(within(dialog()).getByText(line)).toBeTruthy()
    fireEvent.click(inDialog('At another time…'))
    expect((within(dialog()).getByLabelText(/Time it finished/) as HTMLInputElement).min).toBe('2026-11-29T10:30')
  })

  it('opens a bottle’s window as the chart has it while the chart is newer than the log: the list and the window agree (W5)', async () => {
    // A rate change at 9:02 from another device reached this screen with the whole chart (no medicine chart worked out);
    // the log, read at 9:00, still has the bottle at its start rate.
    const changed = chartDose({ rates: [{ id: 3, admission_dose_id: 70, changed_at: '2026-11-29 09:02', rate: '60 ml/hr', changed_by: 12, changer: B }] })
    show({ ...chartOf(null, [chartOrder(tds, [changed]), chartOrder(rl, [])]), now: '2026-11-29 09:05' }, sheet([row()]))
    const list = await infusions()
    await screen.findByRole('table')
    const line = 'Running · 60 ml/hr since 9:02 AM · started 6:05 AM at 100 ml/hr · Sample Nurse A'
    expect(within(list).getByText(line)).toBeTruthy()
    fireEvent.click(within(list).getByRole('button', { name: 'Finished…' }))
    expect(within(dialog()).getByText(line)).toBeTruthy()
    fireEvent.click(inDialog('At another time…'))
    expect((within(dialog()).getByLabelText(/Time it finished/) as HTMLInputElement).min).toBe('2026-11-29T09:02')
  })

  it('says so when the log’s Add to intake meets a newer chart that has the end taken back: never a broken "Ended" line', async () => {
    // The log, read at 9:00, has the bottle ended at 8:58 and offers Add to intake; the chart, read at 9:05, has that end
    // taken back (the bottle runs again).
    show({ ...chartOf(null, [chartOrder(tds, [chartDose()]), chartOrder(rl, [])]), now: '2026-11-29 09:05' }, sheet([row({ ended_at: '2026-11-29 08:58', ended_by: A, volume_ml: 500, intake_addable: true })]))
    const log = await screen.findByRole('table')
    fireEvent.click(within(log).getByRole('button', { name: 'Add to intake…' }))
    expect(within(dialog()).getByText('This bottle is recorded as running again: record Finished first, then add it to the intake.')).toBeTruthy()
    expect(within(dialog()).queryByText(/^Ended/)).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: 'Add to intake' })).toBeNull()
  })

  it('names an order the chart does not hold yet in its bottle’s window from the log’s row, never "Medicine" (W5)', async () => {
    const dns = row({ dose_id: 76, order_id: 3, title: 'IVF Sample DNS 500 ml', started_at: '2026-11-29 10:50', started_by: B, rate: '80 ml/hr' })
    show(running(), looks([row(), dns]))
    const list = await infusions()
    await lookAgain()
    expect(await within(list).findByText('Running since 10:50 AM · 80 ml/hr · Sample Nurse B')).toBeTruthy()
    fireEvent.click(within(within(list).getAllByRole('listitem')[2]).getByRole('button', { name: 'Finished…' }))
    expect(within(dialog()).getByRole('heading', { name: 'IVF Sample DNS 500 ml' })).toBeTruthy()
    expect(within(dialog()).getByText('500 ml · IV · Bottle started 10:50 AM')).toBeTruthy()
    expect(within(dialog()).getByText('Running since 10:50 AM · 80 ml/hr · Sample Nurse B')).toBeTruthy()
  })

  it('follows the chart its own Finished answered until the log is read again, so the bottle never shows as running meanwhile (W5)', async () => {
    let asked = 0
    let answer: (a: { data: IvSheet }) => void = () => undefined
    show(running(), () => {
      asked += 1
      return asked === 1 ? Promise.resolve({ data: sheet([row()]) }) : new Promise<{ data: IvSheet }>((done) => (answer = done))
    })
    await screen.findByRole('table')
    const list = await infusions()
    fireEvent.click(within(list).getByRole('button', { name: 'Finished…' }))
    // Answered in the same minute as the look: the bottle ended.
    const six = cell('2026-11-29 06:00', { state: 'done', chase_until: null, window_to: '2026-11-29 13:00', doses: [entry({ ended_at: '2026-11-29 09:00', ender: A })] })
    post.mockResolvedValue({ data: chartOf(mar('2026-11-29 09:00', { '06:00': six }), [chartOrder(tds, [chartDose({ ended_at: '2026-11-29 09:00' })]), chartOrder(rl, [])]) })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(asked).toBe(2))
    expect(within(within(list).getAllByRole('listitem')[0]).getByText('No bottle running.')).toBeTruthy()
    answer({ data: sheet([row({ ended_at: '2026-11-29 09:00', ended_by: A })]) })
    await waitFor(() => expect(within(screen.getByRole('table')).getByText('Ended 9:00 AM by Sample Nurse A · volume not recorded')).toBeTruthy())
    expect(within(within(list).getAllByRole('listitem')[0]).getByText('No bottle running.')).toBeTruthy()
  })

  it('names an older bottle left open when a later one was started, with Finished still offered for it (A3)', async () => {
    const chart = running('2026-11-29 15:00')
    chart.orders[0].doses = [chartDose({ id: 71, given_at: '2026-11-29 14:10' }), chartDose()]
    show(chart, sheet([row(), row({ dose_id: 71, started_at: '2026-11-29 14:10' })]))
    const first = within(await infusions()).getAllByRole('listitem')[0]
    expect(within(first).getByText('No end recorded · a later bottle started 2:10 PM')).toBeTruthy()
    expect(within(first).getAllByRole('button', { name: 'Finished…' })).toHaveLength(2)
  })
})

describe('starting, changing and finishing a bottle', () => {
  it('starts a bottle of an order with no set times now, its rate as the nurse sets it, none filled in', async () => {
    show(running(), sheet([row()]))
    const rlItem = within(await infusions()).getAllByRole('listitem')[1]
    fireEvent.click(within(rlItem).getByRole('button', { name: 'Start a bottle…' }))
    fireEvent.click(inDialog('Started now'))
    const rate = within(dialog()).getByLabelText(/Rate set/) as HTMLInputElement
    expect(rate.value).toBe('')
    expect(within(dialog()).queryAllByRole('button', { pressed: true })).toEqual([])
    fireEvent.change(rate, { target: { value: '80' } })
    fireEvent.click(inDialog('ml/hr'))
    post.mockResolvedValue({ data: running('2026-11-29 09:01') })
    fireEvent.click(inDialog('Record as started'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][0]).toBe(`${URL}/orders/2/doses`)
    expect(post.mock.calls[0][1]).toMatchObject({ status: 'given', remarks: null, rate: '80 ml/hr' })
    expect(post.mock.calls[0][1].given_at).toMatch(/^2026-11-29 09:0\d$/)
  })

  it('changes a running bottle’s rate as an entry of its own, never working anything out from it (A5)', async () => {
    show(running(), sheet([row()]))
    fireEvent.click(within(await infusions()).getByRole('button', { name: 'Change rate…' }))
    expect(within(dialog()).getByText('Nothing is worked out from a rate. A new bag is recorded as Finished, then a new bottle.')).toBeTruthy()
    fireEvent.change(within(dialog()).getByLabelText(/New rate/), { target: { value: '60' } })
    fireEvent.click(inDialog('ml/hr'))
    post.mockResolvedValue({ data: running('2026-11-29 09:01') })
    fireEvent.click(inDialog('Record the new rate'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`${URL}/doses/70/rate`, { rate: '60 ml/hr' }))
  })

  it('names the stop in the rate step once the chart has it, beside the server’s refusal of a change after it (W4)', async () => {
    show(running(), sheet([row()]))
    fireEvent.click(within(await infusions()).getByRole('button', { name: 'Change rate…' }))
    fireEvent.change(within(dialog()).getByLabelText(/New rate/), { target: { value: '60' } })
    fireEvent.click(inDialog('ml/hr'))
    // Stopped meanwhile on another device: the server refuses the change, and the chart read again has the stop.
    const stopped = marOrder({ stopped_at: '2026-11-29 08:50', stopper: DR })
    const six = cell('2026-11-29 06:00', { state: 'done', chase_until: null, window_to: '2026-11-29 13:00', doses: [entry()] })
    serve(chartOf(mar('2026-11-29 09:00', { '06:00': six }, [stopped, rl]), [chartOrder(stopped, [chartDose()]), chartOrder(rl, [])]), sheet([row({ order_stopped: { at: '2026-11-29 08:50', by: DR } })]))
    post.mockRejectedValue(refusal({ rate: 'This order was stopped at 8:50 AM: take the bottle down and record Finished.' }))
    fireEvent.click(inDialog('Record the new rate'))
    expect(await within(dialog()).findByText('This order was stopped at 8:50 AM: take the bottle down and record Finished.')).toBeTruthy()
    expect(within(dialog()).getByText('Order stopped 8:50 AM by Dr Sample Rao')).toBeTruthy()
  })

  it('finishes a bottle with no set times and starts the next one, one post after the other; a refused start leaves the end standing (A6)', async () => {
    const chart = running()
    chart.orders[1].doses = [chartDose({ id: 75, given_at: '2026-11-29 01:00' })]
    show(chart, sheet([row({ dose_id: 75, order_id: 2, title: 'IVF Sample RL 500 ml', started_at: '2026-11-29 01:00' })]))
    const rlItem = within(await infusions()).getAllByRole('listitem')[1]
    fireEvent.click(within(rlItem).getByRole('button', { name: 'Finished…' }))
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: /And start the next bottle now/ }))
    fireEvent.change(within(dialog()).getByLabelText(/next bottle’s rate/), { target: { value: '80' } })
    fireEvent.click(inDialog('ml/hr'))
    post.mockResolvedValueOnce({ data: running('2026-11-29 09:01') })
    post.mockRejectedValueOnce(refusal({ confirm_repeat: 'A bottle of IVF Sample RL 500 ml is still recorded as running since 1:00 AM: record Finished for it first.' }))
    fireEvent.click(inDialog('Record Finished'))
    expect(await within(dialog()).findByText('The bottle’s end is recorded. The next bottle was not started:')).toBeTruthy()
    expect(within(dialog()).getByText(/still recorded as running since 1:00 AM/)).toBeTruthy()
    expect(post.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [`${URL}/doses/75/end`, {}],
      [`${URL}/orders/2/doses`, { status: 'given', rate: '80 ml/hr' }],
    ])
  })

  it('lets a bottle running at discharge be finished, up to the discharge, and nothing else on the closed chart (A6)', async () => {
    const closedMar = mar('2026-11-29 12:00', { '06:00': cell('2026-11-29 06:00', { state: 'done', chase_until: null, doses: [entry({ removable: false })] }) }, [tds], false)
    show(chartOf(closedMar, [chartOrder(tds, [chartDose()])], [], false), sheet([row({ removable: false })], false))
    expect(await screen.findByText(/The patient has gone home\. A bottle that was still running then can be finished here/)).toBeTruthy()
    const list = await infusions()
    expect(within(list).getAllByRole('button').map((b) => b.textContent)).toEqual(['Finished…'])
    fireEvent.click(within(list).getByRole('button', { name: 'Finished…' }))
    // No "Finished now" on a closed case: the time it finished is asked.
    expect(within(dialog()).queryByRole('button', { name: 'Finished now' })).toBeNull()
    fireEvent.click(inDialog('Record Finished'))
    expect(within(dialog()).getByText('Enter the time it finished.')).toBeTruthy()
    fireEvent.change(within(dialog()).getByLabelText(/Time it finished/), { target: { value: '2026-11-29T08:50' } })
    post.mockResolvedValue({ data: chartOf(closedMar, [chartOrder(tds, [chartDose({ ended_at: '2026-11-29 08:50' })])], [], false) })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`${URL}/doses/70/end`, { ended_at: '2026-11-29 08:50' }))
  })

  it('keeps Finished’s time, and a later rate change’s, from going before the bottle’s last rate change, as the server does (B3)', async () => {
    const changed = { id: 3, at: '2026-11-29 11:00', rate: '60 ml/hr', by: B, removable: false }
    const chart = running('2026-11-29 11:30')
    chart.mar = mar('2026-11-29 11:30', { '06:00': cell('2026-11-29 06:00', { state: 'done', chase_until: null, window_to: '2026-11-29 13:00', doses: [entry({ rates: [changed] })] }) })
    show(chart, sheet([row({ rates: [changed] })]))
    const list = await infusions()
    fireEvent.click(within(list).getByRole('button', { name: 'Finished…' }))
    fireEvent.click(inDialog('At another time…'))
    expect((within(dialog()).getByLabelText(/Time it finished/) as HTMLInputElement).min).toBe('2026-11-29T11:00')
    fireEvent.click(inDialog('Cancel'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(within(list).getByRole('button', { name: 'Change rate…' }))
    fireEvent.click(inDialog('At another time…'))
    expect((within(dialog()).getByLabelText(/Time the rate was changed/) as HTMLInputElement).min).toBe('2026-11-29T11:00')
  })

  it('offers nothing to a login that only reads the chart', async () => {
    show(running(), sheet([row({ removable: false })]), false)
    const list = await infusions()
    expect(within(list).queryAllByRole('button')).toEqual([])
  })
})

describe('the log of every bottle', () => {
  const ended = row({ ended_at: '2026-11-29 10:30', ended_by: B, volume_ml: 500, removable: false, end_removable: true, intake_addable: true })

  it('lists every bottle, newest first, with its rates, its end and volume and whether it is on the intake', async () => {
    const night = row({ dose_id: 60, started_at: '2026-11-28 22:05', rates: [{ id: 3, at: '2026-11-29 01:00', rate: '60 ml/hr', by: B, removable: false }], ended_at: '2026-11-29 05:00', ended_by: B, volume_ml: 500, intake_id: 12, removable: false })
    show(running(), sheet([night, row()]))
    const table = await screen.findByRole('table')
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map((r) => r.querySelector('td.start')?.textContent)).toEqual(['6:05 AMSample Nurse A', '28 Nov 10:05 PMSample Nurse A'])
    expect(rows[1].querySelector('td.rate')?.textContent).toBe('100 ml/hr from yesterday 10:05 PM · 60 ml/hr from 1:00 AM (Sample Nurse B)')
    expect(rows[1].querySelector('td.end')?.textContent).toBe('Ended 5:00 AM by Sample Nurse B · 500 ml (added to intake)')
    expect(rows[0].querySelector('td.end')?.textContent).toBe('Running')
    expect(get).toHaveBeenCalledWith(`${URL}/iv`, { shownOnScreen: true })
  })

  it('adds a finished bottle to the intake later, with its volume as Finished recorded it, warning of an IV row typed meanwhile (A8)', async () => {
    const typed: ChartFluid = { id: 31, recorded_at: '2026-11-29 08:00', direction: 'in', kind: 'IV fluid', amount_ml: 500, notes: null, recorder: B, recorded_by: 12, created_at: '2026-11-29T02:30:00Z' }
    const chart = running('2026-11-29 11:00', [], [typed])
    chart.orders[0].doses = [chartDose({ ended_at: '2026-11-29 10:30', ender: B, volume_ml: 500 })]
    chart.mar = mar('2026-11-29 11:00', {})
    show(chart, sheet([ended]))
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Add to intake…' }))
    expect(within(dialog()).getByText('as recorded at Finished')).toBeTruthy()
    expect(within(dialog()).getByText('IV fluid 500 ml typed at 8:00 AM by Sample Nurse B: if that was this bottle, do not add it')).toBeTruthy()
    post.mockResolvedValue({ data: chart })
    fireEvent.click(inDialog('Add to intake'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(`${URL}/doses/70/intake`, { kind: 'IV fluid' }))
  })

  it('takes back an end recorded by mistake, asked first in the app’s own box', async () => {
    show(running('2026-11-29 11:00'), sheet([ended]))
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Take back the end' }))
    const question = await screen.findByRole('alertdialog', { name: 'Take back this end?' })
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Keep it' }))
    del.mockResolvedValue({ data: running('2026-11-29 11:01') })
    fireEvent.click(within(question).getByRole('button', { name: 'Take back the end' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith(`${URL}/doses/70/end`))
  })

  it('takes back an end whose intake entry goes with it only once asked, and tells the server so (R2)', async () => {
    const both = row({ ended_at: '2026-11-29 10:30', ended_by: A, volume_ml: 1500, intake_id: 31, removable: false, end_removable: true, end_takes_intake: true })
    show(running('2026-11-29 11:00'), sheet([both]))
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Take back the end' }))
    const question = await screen.findByRole('alertdialog', { name: 'Its 1,500 ml is on the intake: take that off too?' })
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Keep it' }))
    del.mockResolvedValue({ data: running('2026-11-29 11:01') })
    fireEvent.click(within(question).getByRole('button', { name: 'Take back the end and the intake' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith(`${URL}/doses/70/end`, { data: { with_intake: true } }))
  })

  it('shows a refused removal in the server’s words, and reads the log again', async () => {
    show(running(), sheet([row()]))
    const table = await screen.findByRole('table')
    fireEvent.click(within(table).getByRole('button', { name: 'Remove' }))
    del.mockRejectedValue(refusal({ entry: 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.' }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove the entry' }))
    expect(await screen.findByText('This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.')).toBeTruthy()
    await waitFor(() => expect(get.mock.calls.filter((c) => c[0] === `${URL}/iv`).length).toBeGreaterThan(1))
  })

  it('never lets a look asked before a write put back what the write changed (A34)', async () => {
    let stale: (answer: { data: IvSheet }) => void = () => undefined
    let calls = 0
    const after = sheet([row({ ended_at: '2026-11-29 09:01', ended_by: A, volume_ml: 500 })])
    show(running(), () => {
      calls += 1
      return calls === 1 ? new Promise<{ data: IvSheet }>((done) => (stale = done)) : Promise.resolve({ data: after })
    })
    fireEvent.click(within(await infusions()).getByRole('button', { name: 'Finished…' }))
    post.mockResolvedValue({ data: running('2026-11-29 09:01') })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const table = await screen.findByRole('table')
    expect(within(table).getByText('Ended 9:01 AM by Sample Nurse A · 500 ml (not on the intake)')).toBeTruthy()
    // The first look, asked before Finished, answers now with the bottle running: it is not shown.
    stale({ data: sheet([row()]) })
    await new Promise((done) => setTimeout(done, 30))
    expect(within(screen.getByRole('table')).getByText('Ended 9:01 AM by Sample Nurse A · 500 ml (not on the intake)')).toBeTruthy()
    expect(within(screen.getByRole('table')).queryByText('Running')).toBeNull()
  })

  it('says when the log could not be read, and offers to try again', async () => {
    show(running(), () => Promise.reject({ response: undefined }))
    expect(await screen.findByText('The IV chart’s list could not be loaded.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('brings itself into view when a link named it, once its chart has come', async () => {
    const scrolled = vi.fn()
    const before = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrolled
    try {
      show(running(), sheet([]))
      await infusions()
      await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1))
      expect((scrolled.mock.contexts[0] as Element).textContent).toBe('IV fluid infusion chart')
    } finally {
      Element.prototype.scrollIntoView = before
    }
  })
})
