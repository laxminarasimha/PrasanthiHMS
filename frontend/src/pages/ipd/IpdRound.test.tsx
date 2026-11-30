import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { setUnsaved } from '../../unsaved'
import { IpdCharts } from './IpdCharts'
import type { BedsideChart, ChartDose, ChartOrder, ChartVital } from './marGrid'
import type { FluidDay, Rounds, TprDay, TprRow } from './nursingTypes'

const get = vi.fn()
const post = vi.fn()
const del = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args), put: vi.fn() },
  // As the real one: the first message of each field; with no answer at all, one message for the whole form.
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors
      ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]]))
      : err.response
        ? { _: err.response.data?.message ?? 'Something went wrong. Please try again.' }
        : { _: 'No reply came back from the server, so this may or may not have been saved.' },
  shownOnScreen: { shownOnScreen: true },
}))
// The chart's other parts, each its own part's: a line here. This file is about the TPR and intake / output part.
vi.mock('./IpdMar', () => ({ IpdMar: () => <p>The medicine part</p> }))
vi.mock('./IpdIv', () => ({ IpdIv: () => <p>The IV part</p> }))
vi.mock('./IpdSugar', () => ({ IpdSugar: () => <p>The sugar part</p> }))
vi.mock('./IpdMorse', () => ({ IpdMorse: () => <p>The fall-risk part</p> }))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  del.mockReset()
  setUnsaved(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (window.HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView
})

// ---- A sample stay on the server's clock: 30 Nov, 10:00 AM; the fluid day from 8 AM. Made-up names and figures. ----

const NOW = '2026-11-30 10:00'
const URL = '/ipd/admissions/5/chart'

const tprRow = (over: Partial<TprRow> = {}): TprRow => ({
  at: '2026-11-30 09:00',
  vital_id: 70,
  bp: '120/80',
  pulse: 84,
  resp_rate: 18,
  temperature_f: 99.1,
  spo2: 98,
  io: { iv: 500, oral_rt: 200, output: 350 },
  other_in: 0,
  fluids: [
    { id: 1, direction: 'in', kind: 'IV fluid', column: 'iv', amount_ml: 500, notes: null, dose_id: null },
    { id: 2, direction: 'in', kind: 'Oral', column: 'oral_rt', amount_ml: 200, notes: null, dose_id: null },
    { id: 3, direction: 'out', kind: 'Urine', column: 'output', amount_ml: 350, notes: null, dose_id: null },
  ],
  pain: { scale: 'nrs', score: 3 },
  notes: 'Sample: comfortable',
  by: [{ id: 9, name: 'Sample Nurse A' }],
  late: false,
  entered_at: '2026-11-30 09:01',
  after_discharge: false,
  removable: true,
  ...over,
})
const tprDay = (over: Partial<TprDay> = {}): TprDay => ({
  date: '2026-11-30',
  from: '2026-11-30 08:00',
  to: '2026-11-30 09:00',
  whole: false,
  rows: [tprRow()],
  totals: { iv: 500, oral_rt: 200, other_in: 0, intake: 700, output: 350, others: 0, out: 350, balance: 350 },
  not_counted: [],
  ...over,
})
const roundsOf = (over: Partial<Rounds> = {}): Rounds => ({
  day_starts: '08:00',
  columns: [
    { key: 'iv', label: 'IV' },
    { key: 'oral_rt', label: 'Oral / RT' },
    { key: 'output', label: 'Urine' },
    { key: 'others', label: 'Other output' },
  ],
  days: [tprDay()],
  pain: [],
  open: true,
  now: NOW,
  count: 1,
  ...over,
})
const dayLine = (over: Partial<FluidDay> = {}): FluidDay => ({ date: '2026-11-30', in: 700, out: 350, balance: 350, from: '2026-11-30 08:00', to: '2026-11-30 09:00', whole: false, iv: 500, oral_rt: 200, other_in: 0, output: 350, others: 0, not_counted: [], ...over })
const vital = (over: Partial<ChartVital>): ChartVital => ({
  id: 70,
  recorded_at: '2026-11-30 09:00',
  temperature_f: null,
  pulse: null,
  bp_systolic: null,
  bp_diastolic: null,
  resp_rate: null,
  spo2: null,
  blood_sugar: null,
  pain_score: null,
  notes: null,
  recorder: { id: 9, name: 'Sample Nurse A' },
  recorded_by: 9,
  created_at: '2026-11-30 09:01',
  ...over,
})
/** An IV fluid order with one bottle: started 7:00 AM, finished 9:10 AM with 500 ml, not yet on the intake. */
const saline = (bottle: Partial<ChartDose> = {}): ChartOrder => ({
  id: 2,
  kind: 'medicine',
  title: 'Sample saline 500 ml',
  dose: '500 ml',
  route: 'IV',
  frequency: 'SOS',
  instructions: null,
  started_at: '2026-11-29 09:00',
  stopped_at: null,
  orderer: { id: 2, name: 'Dr Sample Rao' },
  stopper: null,
  infusion: 'fluid',
  insulin: null,
  doses: [
    {
      id: 4,
      given_at: '2026-11-30 07:00',
      status: 'given',
      remarks: null,
      giver: { id: 9, name: 'Sample Nurse A' },
      given_by: 9,
      created_at: '2026-11-30 07:00',
      rate: '100 ml/hr',
      ended_at: '2026-11-30 09:10',
      ended_by: 9,
      ender: { id: 9, name: 'Sample Nurse A' },
      volume_ml: 500,
      intake: null,
      rates: [],
      ...bottle,
    },
  ],
})
const chartOf = (over: Partial<BedsideChart> = {}): BedsideChart => ({
  open: true,
  vitals: [],
  orders: [],
  fluids: [],
  fluid_days: [dayLine()],
  fluid_kinds: { in: ['Oral', 'IV fluid', 'Blood', 'Tube feed', 'Other'], out: ['Urine', 'Drain', 'Vomit', 'Stool', 'Ryles tube', 'Other'] },
  mar: null,
  now: NOW,
  counts: { vitals: 1, fluids: 3 },
  rounds: roundsOf(),
  pain_scale_for_age: 'nrs',
  ...over,
})

/** The server: the whole chart, and the rounds when those are read on their own (the part's look, the earlier days). */
const serve = (chart: BedsideChart, rounds: (params: { from?: string; to?: string }) => Promise<{ data: Rounds }> = () => Promise.resolve({ data: chart.rounds as Rounds })) =>
  get.mockImplementation((url: string, config?: { params?: { from?: string; to?: string } }) => (url.endsWith('/chart/rounds') ? rounds(config?.params ?? {}) : Promise.resolve({ data: chart })))
const refusal = (errors: Record<string, string>, status = 422) => ({ response: { status, data: { message: 'Not saved', errors: Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])) } } })
const later = <T,>() => {
  let give: (value: T) => void = () => undefined
  let fail: (err: unknown) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    give = resolve
    fail = reject
  })
  return { promise, give, fail }
}

const show = (chart: BedsideChart, opts: { address?: string; age?: number | null; canChart?: boolean } = {}) => {
  if (get.getMockImplementation() === undefined) serve(chart)
  return render(
    <MemoryRouter initialEntries={[opts.address ?? '/ipd/5?tab=charts&part=vitals']}>
      <IpdCharts admissionId={5} userId={9} canChart={opts.canChart ?? true} canOrder={false} canTelephone usualPart="vitals" caseDoctor={null} patientAge={opts.age} />
      <AskHost />
    </MemoryRouter>,
  )
}
const ready = () => screen.findByText('Record a round')
const box = (label: RegExp | string) => screen.getByLabelText(label) as HTMLInputElement
const type = (label: RegExp | string, value: string) => fireEvent.change(box(label), { target: { value } })
const column = (name: RegExp) => screen.getByRole('group', { name })
const chip = (group: string | RegExp, name: string, inside: HTMLElement = document.body) => within(within(inside).getByRole('group', { name: group })).getByRole('button', { name })
const record = () => fireEvent.click(screen.getByRole('button', { name: /^(Record|Saving…)$/ }))
/** The app's question box: a question that takes something away (a removal, leaving typed work) is an alert dialog. */
const dialog = () => screen.queryByRole('alertdialog') ?? screen.getByRole('dialog')

describe('recording a round', () => {
  it('sends what was typed, with the kinds chosen and no time of its own, and empties the form only once it is in', async () => {
    serve(chartOf())
    post.mockResolvedValue({ data: chartOf({ now: '2026-11-30 10:01', rounds: roundsOf({ now: '2026-11-30 10:01' }) }) })
    show(chartOf())
    await ready()
    type(/^BP systolic/, '120')
    type(/^BP diastolic/, '80')
    type(/^Pulse/, '84')
    type(/^Breathing rate/, '18')
    type(/^Temperature/, '99.1')
    type(/^SpO₂/, '98')
    type('IV (ml)', '500')
    type('Oral / RT (ml)', '200')
    type('Urine (ml)', '350')
    fireEvent.click(chip('Pain score', '3'))
    type('Note', 'Sample: comfortable')
    // The usual kinds are shown chosen; Others has none.
    expect(chip('What', 'IV fluid', column(/^IV ml/)).getAttribute('aria-pressed')).toBe('true')
    expect(within(column(/^Other output ml/)).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([])
    // What will be saved, said beside Record; and "3 · Mild" beside the chosen score.
    expect(screen.getByText('BP, P, R, T, SpO₂ · pain 3 · in 700 ml · out 350 ml')).toBeTruthy()
    expect(document.querySelector('.round-pain-word')?.textContent).toBe('3 · Mild')

    record()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([
      `${URL}/round`,
      {
        bp_systolic: 120,
        bp_diastolic: 80,
        pulse: 84,
        resp_rate: 18,
        temperature_f: 99.1,
        spo2: 98,
        pain_scale: 'nrs',
        pain_score: 3,
        notes: 'Sample: comfortable',
        fluids: [
          { direction: 'in', kind: 'IV fluid', amount_ml: 500 },
          { direction: 'in', kind: 'Oral', amount_ml: 200 },
          { direction: 'out', kind: 'Urine', amount_ml: 350 },
        ],
      },
    ])
    expect('recorded_at' in post.mock.calls[0][1]).toBe(false)
    expect(await screen.findByText('Round recorded.')).toBeTruthy()
    expect([box(/^Pulse/).value, box('Urine (ml)').value, box('Note').value]).toEqual(['', '', ''])
  })

  it('sends two drains and the urine of one round, refuses a typed 0, and takes Nil only from its chip', async () => {
    post.mockResolvedValue({ data: chartOf() })
    show(chartOf())
    await ready()
    type('Urine (ml)', '0')
    record()
    expect(await screen.findByText('Tap Nil if nothing came out; leave it empty if it was not measured.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()

    type('Urine (ml)', '')
    fireEvent.click(within(column(/^Urine ml/)).getByRole('button', { name: 'Nil (none passed)' }))
    const others = column(/^Other output ml/)
    fireEvent.click(within(others).getByRole('button', { name: '+ another output (a second drain)' }))
    const lines = within(others).getAllByRole('group', { name: 'What' })
    fireEvent.click(within(lines[0]).getByRole('button', { name: 'Drain' }))
    fireEvent.click(within(lines[1]).getByRole('button', { name: 'Drain' }))
    type('Other output 1 (ml)', '60')
    type('Other output 2 (ml)', '40')
    expect(screen.getByText('out 100 ml')).toBeTruthy()
    record()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toEqual({
      fluids: [
        { direction: 'out', kind: 'Urine', amount_ml: 0 },
        { direction: 'out', kind: 'Drain', amount_ml: 60 },
        { direction: 'out', kind: 'Drain', amount_ml: 40 },
      ],
    })
  })

  it('is busy while it goes: a second press sends nothing', async () => {
    const answer = later<{ data: BedsideChart }>()
    post.mockReturnValue(answer.promise)
    show(chartOf())
    await ready()
    type(/^Pulse/, '84')
    record()
    record()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy())
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true)
    expect(box(/^Pulse/).disabled).toBe(true)
    await act(async () => {
      answer.give({ data: chartOf() })
      await answer.promise
    })
    expect(post).toHaveBeenCalledTimes(1)
    expect(await screen.findByRole('button', { name: 'Record' })).toBeTruthy()
  })

  it('keeps every figure when the round is refused or no reply comes, says so where it belongs, and reads the chart again', async () => {
    post.mockRejectedValueOnce(refusal({ pulse: 'The pulse field must be between 20 and 250.', admission: 'This patient is no longer admitted, so the chart is closed.' }))
    show(chartOf())
    await ready()
    type(/^Pulse/, '300')
    type('Urine (ml)', '250')
    record()
    expect(await screen.findByText('The pulse field must be between 20 and 250.')).toBeTruthy()
    // A refusal the form has no box for is said at its foot, by Record.
    expect(screen.getByText('This patient is no longer admitted, so the chart is closed.')).toBeTruthy()
    expect([box(/^Pulse/).value, box('Urine (ml)').value]).toEqual(['300', '250'])

    const reads = get.mock.calls.length
    post.mockRejectedValueOnce(new Error('Network Error'))
    type(/^Pulse/, '88')
    record()
    expect(await screen.findByText('No reply came back, so this round may or may not be in: check the table before recording it again.')).toBeTruthy()
    expect([box(/^Pulse/).value, box('Urine (ml)').value]).toEqual(['88', '250'])
    await waitFor(() => expect(get.mock.calls.slice(reads).some(([url]) => url === URL)).toBe(true))
  })

  it('asks before recording the same figures again, and its “yes” works only after a second', async () => {
    const words = 'BP 160/100 was recorded at 9:55 AM by Sample Nurse B. Record this round too only if it was measured again.'
    post.mockRejectedValueOnce(refusal({ confirm_repeat: words })).mockResolvedValueOnce({ data: chartOf() })
    show(chartOf())
    await ready()
    type(/^BP systolic/, '160')
    type(/^BP diastolic/, '100')
    type('Note', 'Sample: rechecked after rest')
    record()
    expect(await screen.findByText(words)).toBeTruthy()
    const yes = screen.getByRole('button', { name: 'Yes, record this round too' }) as HTMLButtonElement
    expect(yes.disabled).toBe(true)
    await waitFor(() => expect(yes.disabled).toBe(false), { timeout: 2000 })
    fireEvent.click(yes)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    // The very round the server asked about, its note with it, now confirmed.
    expect(post.mock.calls[1][1]).toEqual({ bp_systolic: 160, bp_diastolic: 100, notes: 'Sample: rechecked after rest', confirm_repeat: true })
    expect(await screen.findByText('Round recorded.')).toBeTruthy()

    // A figure changed after the question: the question goes, as it was about the round as it stood.
    post.mockRejectedValueOnce(refusal({ confirm_repeat: words }))
    type(/^BP systolic/, '160')
    type(/^BP diastolic/, '100')
    record()
    expect(await screen.findByText(words)).toBeTruthy()
    type(/^BP diastolic/, '98')
    expect(screen.queryByText(words)).toBeNull()
  })

  it('offers the time Now, the 8:00 AM that closes the day in its first hour, or another time; never one of its own', async () => {
    post.mockResolvedValue({ data: chartOf() })
    show(chartOf({ now: '2026-11-30 08:20', rounds: roundsOf({ now: '2026-11-30 08:20' }) }))
    await ready()
    const when = screen.getByRole('group', { name: 'When it was taken' })
    expect(within(when).getByRole('button', { name: 'Now' }).getAttribute('aria-pressed')).toBe('true')
    const eight = within(when).getByRole('button', { name: '8:00 AM (closes the day ending now)' })
    expect(eight.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(eight)
    type('Urine (ml)', '900')
    record()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toEqual({ recorded_at: '2026-11-30 08:00', fluids: [{ direction: 'out', kind: 'Urine', amount_ml: 900 }] })

    // Another time with none given is asked for before anything is sent.
    fireEvent.click(within(when).getByRole('button', { name: 'Taken at another time…' }))
    type(/^Pulse/, '80')
    record()
    expect(await screen.findByText('Enter the time it was taken.')).toBeTruthy()
    expect(post).toHaveBeenCalledTimes(1)
  })
})

describe('pain at a round', () => {
  it('offers FLACC first for a young child, its five items to choose, and sends them for the server to total', async () => {
    post.mockResolvedValue({ data: chartOf() })
    show(chartOf({ pain_scale_for_age: 'flacc' }))
    await ready()
    expect(screen.getByText('Choose all five for the FLACC total.')).toBeTruthy()
    const items: [string, string][] = [
      ['Face', '2'],
      ['Legs', '1'],
      ['Activity', '0'],
      ['Cry', '1'],
      ['Consolability', '1'],
    ]
    for (const [item, points] of items) fireEvent.click(chip(item, points))
    expect(screen.getByText('FLACC total 5')).toBeTruthy()
    record()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toEqual({ pain_scale: 'flacc', pain_detail: { face: 2, legs: 1, activity: 0, cry: 1, consolability: 1 } })
  })

  it('refuses FLACC with an item unchosen, and lets either scale be chosen for one score', async () => {
    show(chartOf({ pain_scale_for_age: 'flacc' }))
    await ready()
    fireEvent.click(chip('Face', '1'))
    record()
    expect(await screen.findByText('Choose 0, 1 or 2 for Legs.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(chip('Pain scale', '0 to 10'))
    expect(screen.queryByRole('group', { name: 'Face' })).toBeNull()
    fireEvent.click(chip('Pain score', '6'))
    expect(screen.getByText('6 · Moderate')).toBeTruthy()
  })

  it('offers the scale last used on the stay before the one for the age', async () => {
    show(chartOf({ pain_scale_for_age: 'nrs', vitals: [vital({ pain_score: 4, pain_scale: 'flacc', pain_detail: { face: 1, legs: 1, activity: 1, cry: 1, consolability: 0 } })] }))
    await ready()
    expect(chip('Pain scale', 'FLACC').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('group', { name: 'Consolability' })).toBeTruthy()
  })
})

describe('what is typed is kept', () => {
  it('across the part’s look at the rounds and another write; only its own save clears it', async () => {
    // What the chart shows is ten minutes old: the part looks at once.
    const look = later<{ data: Rounds }>()
    const chart = chartOf({ rounds: roundsOf({ now: '2026-11-30 09:50' }) })
    serve(chart, () => look.promise)
    del.mockResolvedValue({ data: chartOf({ rounds: roundsOf({ days: [tprDay({ rows: [] })] }) }) })
    show(chart)
    await ready()
    type(/^Pulse/, '88')
    type('Note', 'Sample: restless')
    await waitFor(() => expect(get.mock.calls.some(([url]) => url === `${URL}/rounds`)).toBe(true))
    // Another nurse's round, brought in by the look.
    const theirs = tprRow({ at: '2026-11-30 09:55', vital_id: 71, pulse: 92, fluids: [], io: {}, pain: null, notes: null, by: [{ id: 8, name: 'Sample Nurse B' }], removable: false })
    await act(async () => {
      look.give({ data: roundsOf({ now: NOW, days: [tprDay({ rows: [tprRow(), theirs] })] }) })
      await look.promise
    })
    expect(await screen.findByText('Sample Nurse B')).toBeTruthy()
    expect([box(/^Pulse/).value, box('Note').value]).toEqual(['88', 'Sample: restless'])

    // Another write (a round removed) answers with the chart: still kept.
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0])
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Remove the round' }))
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByText('No rounds recorded this day.')).toBeTruthy())
    expect([box(/^Pulse/).value, box('Note').value]).toEqual(['88', 'Sample: restless'])
  })

  it('asks before another part is shown, and keeps the round when the nurse stays', async () => {
    show(chartOf())
    await ready()
    type(/^Pulse/, '84')
    fireEvent.click(screen.getByRole('button', { name: /^Medicines/ }))
    expect(await screen.findByText('Leave without saving it?')).toBeTruthy()
    expect(within(dialog()).getByText('This round is not saved yet.')).toBeTruthy()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(box(/^Pulse/).value).toBe('84')

    fireEvent.click(screen.getByRole('button', { name: /^Medicines/ }))
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave without saving' }))
    expect(await screen.findByText('The medicine part')).toBeTruthy()
  })

  it('asks nothing when nothing was typed (a scale offered, an empty line, is not typing)', async () => {
    show(chartOf())
    await ready()
    fireEvent.click(within(column(/^Other output ml/)).getByRole('button', { name: '+ another output (a second drain)' }))
    fireEvent.click(screen.getByRole('button', { name: /^Medicines/ }))
    expect(await screen.findByText('The medicine part')).toBeTruthy()
  })
})

describe('the rounds as the chart shows them', () => {
  it('lists each fluid day newest first, with its window, its rows in the booklet’s columns and its 24-hour line', async () => {
    const yesterday = tprDay({
      date: '2026-11-29',
      from: '2026-11-29 08:00',
      to: '2026-11-30 08:00',
      whole: true,
      rows: [tprRow({ at: '2026-11-30 08:00', vital_id: 60, removable: false, pulse: 130, temperature_f: 101.2, entered_at: '2026-11-30 08:02' })],
      totals: { iv: 1500, oral_rt: 600, other_in: 0, intake: 2100, output: 1200, others: 250, out: 1450, balance: 650 },
    })
    show(chartOf({ rounds: roundsOf({ days: [yesterday, tprDay()] }), fluid_days: [dayLine(), dayLine({ date: '2026-11-29', from: '2026-11-29 08:00', to: '2026-11-30 08:00', whole: true, in: 2100, out: 1450, balance: 650 })] }))
    await ready()
    const bands = Array.from(document.querySelectorAll('tr.round-day')).map((r) => r.textContent)
    expect(bands).toEqual(['30 Nov, 8:00 AM, so far, to 9:00 AM', '29 Nov, 8:00 AM to 8:00 AM 30 Nov'])
    const totals = Array.from(document.querySelectorAll('tr.round-total strong')).map((r) => r.textContent)
    expect(totals).toEqual(['Total so far · in 700 (IV 500 · oral / RT 200) · out 350 · balance +350 ml', '24-hour total · in 2,100 (IV 1,500 · oral / RT 600) · out 1,450 (urine 1,200 · other output 250) · balance +650 ml'])
    // The tiles: the day running now "Since 8 AM", yesterday by its date, each keyed by its start.
    const tiles = Array.from(document.querySelectorAll('.round-tiles .tile > span')).map((t) => t.textContent)
    expect(tiles).toEqual(['Since 8 AM', '29 Nov · 8 AM to 8 AM'])
    // An adult's marks: a pulse of 130 and a temperature of 101.2 are red.
    const eight = screen.getByText('30 Nov 8:00 AM').closest('tr') as HTMLTableRowElement
    expect(within(eight).getByText('130').className).toContain('due')
    expect(within(eight).getByText('101.2').className).toContain('due')
  })

  it('marks no pulse or blood pressure red for a child under 12, and still marks fever and SpO₂', async () => {
    show(chartOf({ rounds: roundsOf({ days: [tprDay({ rows: [tprRow({ pulse: 130, bp: '85/50', temperature_f: 101.2, spo2: 91 })] })] }) }), { age: 5 })
    await ready()
    const row = screen.getByText('30 Nov 9:00 AM').closest('tr') as HTMLTableRowElement
    expect(within(row).getByText('130').className).not.toContain('due')
    expect(within(row).getByText('85/50').className).not.toContain('due')
    expect(within(row).getByText('101.2').className).toContain('due')
    expect(within(row).getByText('91').className).toContain('due')
    expect(screen.getByText(/Pulse and blood pressure are not marked for children under 12/)).toBeTruthy()
  })

  it('shows a meter’s HI as the latest sugar, in red, over an older number', async () => {
    show(chartOf({ vitals: [vital({ id: 72, recorded_at: '2026-11-30 09:30', blood_sugar_mark: 'HI' }), vital({ id: 69, recorded_at: '2026-11-30 06:00', blood_sugar: 180 })] }))
    await ready()
    const strip = screen.getByLabelText('Latest readings')
    const sugar = within(strip).getByText('Sugar').parentElement as HTMLElement
    expect(within(sugar).getByText('HI').className).toContain('due')
    expect(within(sugar).queryByText('180')).toBeNull()
  })

  it('names under a day what its intake leaves out, and its Add opens the finished bottle’s own step to add it there', async () => {
    const notAdded = { dose_id: 4, order_id: 2, title: 'Sample saline 500 ml', why: 'not_added' as const, at: '2026-11-30 09:10', volume_ml: 500 }
    const running = { dose_id: 5, order_id: 2, title: 'Sample saline 500 ml', why: 'running' as const, at: '2026-11-30 06:30', volume_ml: null }
    const chart = chartOf({ orders: [saline()], rounds: roundsOf({ days: [tprDay({ not_counted: [notAdded, running] })] }), fluid_days: [dayLine({ not_counted: [notAdded, running] })] })
    post.mockResolvedValue({ data: chartOf({ orders: [saline({ intake: { id: 30, admission_dose_id: 4 } })] }) })
    show(chart)
    await ready()
    expect(screen.getAllByText(/Sample saline 500 ml finished 9:10 AM \(500 ml\), not added to intake/).length).toBe(2)
    expect(screen.getAllByText(/Sample saline 500 ml, bottle running since 6:30 AM, counted when finished/).length).toBe(2)
    // On the day's tile and under its total; never a link away to look for the bottle among every bottle of the stay.
    expect(screen.queryByRole('link', { name: /IV fluids/ })).toBeNull()
    const adds = screen.getAllByRole('button', { name: 'Add to intake…' })
    expect(adds.length).toBe(2)
    fireEvent.click(adds[1])
    const step = await screen.findByRole('dialog')
    expect(within(step).getByText('Sample saline 500 ml')).toBeTruthy()
    expect(within(step).getByText('500 ml')).toBeTruthy()
    fireEvent.click(within(step).getByRole('button', { name: 'Add to intake' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([`${URL}/doses/4/intake`, { kind: 'IV fluid' }])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('adds a bottle left out of an earlier day, then reads the earlier days again', async () => {
    const notAdded = { dose_id: 4, order_id: 2, title: 'Sample saline 500 ml', why: 'not_added' as const, at: '2026-11-29 15:10', volume_ml: 500 }
    const before = tprDay({ date: '2026-11-29', from: '2026-11-29 08:00', to: '2026-11-30 08:00', whole: true, rows: [tprRow({ at: '2026-11-29 14:00', vital_id: 50, pulse: 76, removable: false })], not_counted: [notAdded] })
    serve(chartOf({ orders: [saline({ given_at: '2026-11-29 11:00', ended_at: '2026-11-29 15:10' })] }), (params) => Promise.resolve({ data: params.to === '2026-11-29' ? roundsOf({ days: [before] }) : roundsOf() }))
    post.mockResolvedValue({ data: chartOf({ orders: [saline({ given_at: '2026-11-29 11:00', ended_at: '2026-11-29 15:10', intake: { id: 30, admission_dose_id: 4 } })] }) })
    show(chartOf({ orders: [saline({ given_at: '2026-11-29 11:00', ended_at: '2026-11-29 15:10' })] }))
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Show the days before 30 Nov' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add to intake…' }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add to intake' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][0]).toBe(`${URL}/doses/4/intake`)
    await waitFor(() => expect(get.mock.calls.filter(([url, config]) => url === `${URL}/rounds` && config?.params?.to === '2026-11-29').length).toBe(2))
  })

  it('shows a login that does not chart where the bottle is, with nothing to add', async () => {
    const notAdded = { dose_id: 4, order_id: 2, title: 'Sample saline 500 ml', why: 'not_added' as const, at: '2026-11-30 09:10', volume_ml: 500 }
    show(chartOf({ orders: [saline()], rounds: roundsOf({ days: [tprDay({ not_counted: [notAdded] })] }), fluid_days: [dayLine({ not_counted: [notAdded] })] }), { canChart: false })
    expect((await screen.findAllByText(/Sample saline 500 ml finished 9:10 AM \(500 ml\), not added to intake/)).length).toBe(2)
    expect(screen.queryByRole('button', { name: 'Add to intake…' })).toBeNull()
    expect(screen.getAllByRole('link', { name: 'See it on IV fluids' }).map((a) => a.getAttribute('href'))).toEqual(['/ipd/5?tab=charts&part=iv', '/ipd/5?tab=charts&part=iv'])
  })

  it('removes one’s own round through the question, naming it, and says why when it is refused', async () => {
    del.mockRejectedValueOnce(refusal({ entry: 'This round was already removed. The chart has been read again.' }))
    show(chartOf())
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(within(dialog()).getByText('Remove this round?')).toBeTruthy()
    expect(within(dialog()).getByText('30 Nov 9:00 AM · BP 120/80 · P 84 · R 18 · T 99.1 · SpO₂ 98 · Pain 3 · Mild · In 700 (IV 500, oral 200) · Out 350 urine')).toBeTruthy()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Remove the round' }))
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1))
    expect(del.mock.calls[0]).toEqual([`${URL}/rounds`, { data: { vital_id: 70, fluid_ids: [1, 2, 3] } }])
    expect(await screen.findByText('This round was already removed. The chart has been read again.')).toBeTruthy()
  })

  it('offers no form and no Remove on a closed chart', async () => {
    show(chartOf({ open: false, rounds: roundsOf({ open: false, days: [tprDay({ rows: [tprRow({ removable: false })] })] }) }))
    expect(await screen.findByText(/It can be read but not added to, except ending a bottle that was running at discharge/)).toBeTruthy()
    expect(screen.queryByText('Record a round')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
    expect(screen.getByText('Sample: comfortable')).toBeTruthy()
  })

  it('reads the days before the two the chart holds when asked, once no write is on its way', async () => {
    const before = tprDay({ date: '2026-11-29', from: '2026-11-29 08:00', to: '2026-11-30 08:00', whole: true, rows: [tprRow({ at: '2026-11-29 14:00', vital_id: 50, pulse: 76, removable: false })] })
    serve(chartOf(), (params) => Promise.resolve({ data: roundsOf({ days: params.to === '2026-11-29' ? [before] : [] }) }))
    show(chartOf())
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Show the days before 30 Nov' }))
    expect(await screen.findByText('29 Nov 2:00 PM')).toBeTruthy()
    expect(get.mock.calls.find(([url]) => url === `${URL}/rounds`)?.[1]).toEqual({ params: { to: '2026-11-29' }, shownOnScreen: true })
  })

  it('reads the day 8 AM moves off the chart with the earlier days once, and after a failure again only when asked', async () => {
    const dayBefore = tprDay({ date: '2026-11-29', from: '2026-11-29 08:00', to: '2026-11-30 08:00', whole: true, rows: [tprRow({ at: '2026-11-29 14:00', vital_id: 50, pulse: 76, removable: false })] })
    // A look after 8 AM: the chart's days now start on 1 Dec, so 30 Nov is read with the earlier days; that read fails.
    const rolled = roundsOf({ now: '2026-12-01 08:05', days: [tprDay({ date: '2026-12-01', from: '2026-12-01 08:00', to: '2026-12-01 08:05', rows: [] })] })
    let looked = false
    serve(chartOf(), (params) => {
      if (params.to === '2026-11-29') return Promise.resolve({ data: roundsOf({ days: [dayBefore] }) })
      if (params.to === '2026-11-30') return new Promise((_, fail) => window.setTimeout(() => fail({ response: { status: 500 } }), 10))
      looked = true
      return Promise.resolve({ data: rolled })
    })
    const rolledReads = () => get.mock.calls.filter(([url, config]) => url === `${URL}/rounds` && config?.params?.to === '2026-11-30').length
    // A wait in which the screen runs as it would on a phone: its reads answered and drawn as they come.
    const pause = (ms: number) => {
      const until = Date.now() + ms
      return waitFor(() => expect(Date.now()).toBeGreaterThanOrEqual(until), { timeout: ms + 1000 })
    }
    show(chartOf())
    await ready()
    fireEvent.click(screen.getByRole('button', { name: 'Show the days before 30 Nov' }))
    expect(await screen.findByText('29 Nov 2:00 PM')).toBeTruthy()

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    try {
      document.dispatchEvent(new Event('visibilitychange'))
      await waitFor(() => expect(looked).toBe(true))
      expect(await screen.findByRole('button', { name: 'try again' })).toBeTruthy()
      await pause(300)
      expect(rolledReads()).toBe(1)

      // Asked again: one more read of it, and no more.
      fireEvent.click(screen.getByRole('button', { name: 'try again' }))
      await waitFor(() => expect(rolledReads()).toBe(2))
      await pause(300)
      expect(rolledReads()).toBe(2)
      expect(screen.getByRole('button', { name: 'try again' })).toBeTruthy()
    } finally {
      Reflect.deleteProperty(document, 'visibilityState')
    }
  })

  it('says when its look could not be made, so the table is checked before recording', async () => {
    serve(chartOf({ rounds: roundsOf({ now: '2026-11-30 09:50' }) }), () => Promise.reject(new Error('Network Error')))
    show(chartOf({ rounds: roundsOf({ now: '2026-11-30 09:50' }) }))
    expect(await screen.findByText('Not updated since 9:50 AM: check the table before recording. The connection may be down.')).toBeTruthy()
  })
})

describe('the rounds at a phone’s width', () => {
  it('are cards of at most four lines, the day line and its total bands across the list', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.tagName === 'TABLE' ? 1100 : 375
      return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    })
    show(chartOf({ rounds: roundsOf({ days: [tprDay({ rows: [tprRow({ late: true, entered_at: '2026-11-30 10:40' })] })] }) }))
    await ready()
    const list = document.querySelector('.round-list') as HTMLElement
    await waitFor(() => expect(list.className).toContain('as-cards'))
    const card = list.querySelector('tr.round-card') as HTMLTableRowElement
    const line = (cls: string) => (card.querySelector(`td.${cls}`) as HTMLElement).textContent
    expect(line('round-when')).toBe('30 Nov 9:00 AM · Sample Nurse A · entered 10:40 AM')
    expect(line('round-readings')).toBe('BP 120/80 · P 84 · R 18 · T 99.1 · SpO₂ 98 · Pain 3 · Mild')
    expect(line('round-inout')).toBe('In 700 (IV 500, oral 200) · Out 350 urine')
    expect(line('round-notes')).toBe('Sample: comfortable')
    expect(card.querySelectorAll('td').length).toBe(5)
    expect(within(card.querySelector('td.round-act') as HTMLElement).getByRole('button', { name: 'Remove' })).toBeTruthy()
    expect(list.querySelectorAll('tr.round-band').length).toBe(2)
  })
})

describe('a link that names the TPR part', () => {
  it('brings the round form into view once the chart has come; a tap on its sub-tab does not', async () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    show(chartOf())
    await ready()
    expect(scrolled).toHaveBeenCalledTimes(1)
    // The form's heading, not the whole form: a form taller than a phone's screen, brought into the middle, would
    // leave its top hidden under the pinned lines.
    const landed = scrolled.mock.contexts[0] as HTMLElement
    expect([landed.tagName, landed.textContent, landed.parentElement?.className]).toEqual(['H3', 'Record a round', 'round-form'])
    cleanup()

    const tapped = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = tapped
    show(chartOf(), { address: '/ipd/5?tab=charts&part=medicines' })
    await screen.findByText('The medicine part')
    fireEvent.click(screen.getByRole('button', { name: /^TPR and I\/O/ }))
    await ready()
    expect(tapped).not.toHaveBeenCalled()
  })
})
