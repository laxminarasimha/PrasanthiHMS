/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { StrictMode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { ARRIVED } from '../../notices'
import { leaveThen } from '../../unsaved'
import { serverMs, serverStamp } from './chartClock'
import { IpdCharts } from './IpdCharts'
import type { BedsideChart, ChartDose, ChartOrder } from './marGrid'
import type { Mar, MarCell, MarDose, MarOrder, MarRow } from './marTypes'
import type { Rounds, TprDay } from './nursingTypes'

const get = vi.fn()
const post = vi.fn()
const del = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args), put: vi.fn() },
  // As the real one: the first message of each field, or one message for the whole form.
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

/** The server's answer to …/chart/mar: both dates kept inside the stay, and the sample's days between them. */
const clampedTo = (full: Mar, params: { from: string; to: string }): Mar => {
  const inStay = (d: string) => (d < full.stay.from ? full.stay.from : d > full.stay.to ? full.stay.to : d)
  const from = inStay(params.from)
  const to = inStay(params.to)
  return { ...full, from, to, days: full.days.filter((d) => d.date >= from && d.date <= to) }
}
/** As `answer`, with the medicine chart read for the days asked, as the server reads them. */
const answerByDays = (chart: BedsideChart, full: Mar) =>
  get.mockImplementation((url: string, config?: { params: { from: string; to: string } }) => Promise.resolve({ data: url.endsWith('/chart/mar') && config ? clampedTo(full, config.params) : chart }))

const showChart = (chart: BedsideChart, props: { canOrder?: boolean; userId?: number; strict?: boolean; canChart?: boolean } = {}) => {
  answer(chart)
  // With the app's own question box, as the app has it at its root: every "are you sure?" opens there.
  const page = (
    <MemoryRouter initialEntries={['/ipd/5?tab=charts&part=medicines']}>
      <IpdCharts admissionId={5} userId={props.userId ?? 9} canChart={props.canChart ?? true} canOrder={props.canOrder ?? false} canTelephone={!props.canOrder} usualPart="medicines" caseDoctor={{ id: 2, name: 'Dr Sample Rao' }} />
      <AskHost />
    </MemoryRouter>
  )
  // A development build runs every effect twice on opening; the live app once. Both must behave the same.
  return render(props.strict ? <StrictMode>{page}</StrictMode> : page)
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

  // A browser sends a form on Enter only from a box to type in; these press the key where the cursor really is.
  const pressEnter = (repeat = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter', repeat })
  const aMoment = () => new Promise((done) => setTimeout(done, 50))

  it('gives Enter to Given now on a due cell: the window opens with the cursor on itself, and Enter there records it', async () => {
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose()] })) })
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    expect(document.activeElement).toBe(dialog())
    pressEnter()
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29' }))
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('takes no Enter that a key held down repeats: the press that opened the window records nothing', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    pressEnter(true)
    pressEnter(true)
    await aMoment()
    expect(post).not.toHaveBeenCalled()
    expect(dialog()).toBeTruthy()
  })

  it('leaves Enter on a button inside the window to that button: it never also gives the dose', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    const notGiven = inDialog('Not given…')
    notGiven.focus()
    pressEnter()
    await aMoment()
    expect(post).not.toHaveBeenCalled()
  })

  /** Enter as a browser takes it: the key goes where the cursor is, and a button there is pressed unless the key was taken. */
  const browserEnter = (repeat = false) => {
    const at = document.activeElement ?? document.body
    const free = fireEvent.keyDown(at, { key: 'Enter', repeat })
    if (free && at instanceof HTMLButtonElement && !at.disabled) fireEvent.click(at)
  }

  it('gives the keyboard back to the window on Back, so a key held down from Back records nothing', async () => {
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose()] })) })
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Given at another time…'))
    inDialog('Back').focus()
    browserEnter()
    // Back on the choices, the window itself has the keyboard, as on opening: never Given now.
    expect(document.activeElement).toBe(dialog())
    browserEnter(true)
    browserEnter(true)
    await aMoment()
    expect(post).not.toHaveBeenCalled()
    // Nor is a repeat taken on a button inside the window.
    inDialog('Given now').focus()
    browserEnter(true)
    await aMoment()
    expect(post).not.toHaveBeenCalled()
    // A press of its own on the window records Given now, as on opening.
    dialog().focus()
    browserEnter()
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29' }])
  })

  it('holds the window while its dose is on its way: Close, Escape and a click outside do nothing, and the chart is not read meanwhile', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    let answerIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((done) => (answerIt = done)))
    get.mockClear()
    fireEvent.click(inDialog('Given now'))
    expect(inDialog('Saving…')).toBeTruthy()
    const close = inDialog('Close') as HTMLButtonElement
    expect(close.disabled).toBe(true)
    fireEvent.click(close)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    fireEvent.mouseDown(document.querySelector('.modal-back')!)
    fireEvent.click(document.querySelector('.modal-back')!)
    await aMoment()
    expect(within(dialog()).getByText('Inj Sample 1 g')).toBeTruthy()
    expect(screen.queryByText('Close without saving?')).toBeNull()
    expect(get).not.toHaveBeenCalled()

    // Its answer closes it, and the cell shows the dose given.
    answerIt({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose()] })) })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await cellButton(/^10 AM: Given, SN 10:05 AM/)).toBeTruthy()
    expect(post).toHaveBeenCalledTimes(1)
    expect(get).not.toHaveBeenCalled()
  })

  it('shows a refusal in the window that was held for it, and closes on Close once it has come', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    let refuseIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((_, refuse) => (refuseIt = refuse)))
    fireEvent.click(inDialog('Given now'))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    refuseIt(refusal({ slot: 'This dose could not be placed on the chart. Record it with the time it was given.' }))
    expect(await within(dialog()).findByText('This dose could not be placed on the chart. Record it with the time it was given.')).toBeTruthy()
    fireEvent.click(inDialog('Close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('lets the window go as soon as a dose gets no answer at all, saying so, while the chart is read again behind it', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    post.mockRejectedValueOnce({ response: undefined })
    // On a line that passes nothing, the read after it gets no answer for its own minute either.
    get.mockReset()
    get.mockReturnValue(new Promise(() => undefined))
    fireEvent.click(inDialog('Given now'))
    expect(await within(dialog()).findByText('Something went wrong. Please try again.')).toBeTruthy()
    expect((inDialog('Close') as HTMLButtonElement).disabled).toBe(false)
    expect(inDialog('Given now')).toBeTruthy()
    expect(get.mock.calls).toEqual([['/ipd/admissions/5/chart', { shownOnScreen: true }]])
    fireEvent.click(inDialog('Close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('waits for the chart read again after a refusal, so the refusal shows beside what is really recorded', async () => {
    const refused = 'The 10 AM dose of 29 Nov was already recorded as given at 10:05 AM by Sr. Sample. Record another only if a second dose really was given.'
    showChart(bedside(bdMar('2026-11-29 10:20')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    let answerRead: (value: unknown) => void = () => undefined
    get.mockReset()
    get.mockReturnValue(new Promise((done) => (answerRead = done)))
    post.mockRejectedValueOnce(refusal({ confirm_repeat: refused }))
    fireEvent.click(inDialog('Given now'))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    await aMoment()
    // Held meanwhile: never a refusal saying it was given beside a Given now still on offer.
    expect(inDialog('Saving…')).toBeTruthy()
    expect(within(dialog()).queryByText(refused)).toBeNull()
    answerRead({ data: bedside(bdMar('2026-11-29 10:21', { state: 'done', chase_until: null, doses: [dose({ giver: { id: 12, name: 'Sr. Sample' } })] })) })
    expect(await within(dialog()).findByText(refused)).toBeTruthy()
    expect(within(dialog()).getByText('Given 10:05 AM by Sr. Sample')).toBeTruthy()
  })

  it('takes no Enter on an overdue cell, where it must first be checked whether it was given', async () => {
    showChart(bedside(bdMar('2026-11-29 11:30', { state: 'overdue' })))
    fireEvent.click(await cellButton(/^10 AM: Overdue/))
    expect(document.activeElement).toBe(dialog())
    pressEnter()
    await aMoment()
    expect(post).not.toHaveBeenCalled()
    expect(within(dialog()).getByText('Nothing recorded since 9 AM. Check whether it was given before giving it.')).toBeTruthy()
  })

  it('records once, however quickly Given now is tapped twice or Enter pressed again, saying "Saving…" meanwhile', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    let answerIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((done) => (answerIt = done)))
    const given = inDialog('Given now')
    fireEvent.click(given)
    fireEvent.click(given)
    pressEnter()
    expect(given.textContent).toBe('Saving…')
    expect((inDialog('Not given…') as HTMLButtonElement).disabled).toBe(true)
    answerIt({ data: bedside(bdMar('2026-11-29 09:31', { state: 'done', chase_until: null, doses: [dose()] })) })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('says "Saving…" on the button pressed, also when it is not the one Enter gives', async () => {
    showChart(bedside(bdMar('2026-11-29 11:30', { state: 'overdue' })))
    fireEvent.click(await cellButton(/^10 AM: Overdue/))
    post.mockReturnValue(new Promise(() => undefined))
    const given = inDialog('Given now')
    fireEvent.click(given)
    expect(given.textContent).toBe('Saving…')
    expect(inDialog('It was given at…').textContent).toBe('It was given at…')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('asks in the app’s own box before one’s own entry is removed, naming it, and starts on the button that keeps it', async () => {
    const mine = dose({ removable: true })
    showChart(bedside(bdMar('2026-11-29 10:30', { state: 'done', chase_until: null, doses: [mine] })))
    fireEvent.click(await cellButton(/^10 AM: Given/))
    const browser = vi.spyOn(window, 'confirm')
    fireEvent.click(inDialog('Remove'))
    const question = await screen.findByRole('alertdialog', { name: 'Remove this entry?' })
    expect(within(question).getByText('Inj Sample 1 g · Given 10:05 AM by Sample Nurse')).toBeTruthy()
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Keep it' }))
    fireEvent.click(within(question).getByRole('button', { name: 'Keep it' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(del).not.toHaveBeenCalled()

    del.mockResolvedValue({ data: bedside(bdMar('2026-11-29 10:31')) })
    fireEvent.click(inDialog('Remove'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove the entry' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(del.mock.calls).toEqual([['/ipd/admissions/5/chart/doses/50']])
    expect(browser).not.toHaveBeenCalled()
  })

  it('takes no double click on Remove as its answer: the red answer, opening under the pointer, waits a moment', async () => {
    const mine = dose({ removable: true })
    showChart(bedside(bdMar('2026-11-29 10:30', { state: 'done', chase_until: null, doses: [mine] })))
    fireEvent.click(await cellButton(/^10 AM: Given/))
    del.mockResolvedValue({ data: bedside(bdMar('2026-11-29 10:31')) })
    // The first click of a double click asks; the second lands on "Remove the entry", where Remove was.
    fireEvent.click(inDialog('Remove'), { detail: 1 })
    const question = await screen.findByRole('alertdialog', { name: 'Remove this entry?' })
    fireEvent.click(within(question).getByRole('button', { name: 'Remove the entry' }), { detail: 2 })
    await aMoment()
    expect(del).not.toHaveBeenCalled()
    expect(screen.getByRole('alertdialog', { name: 'Remove this entry?' })).toBeTruthy()

    // A click of its own, a moment later, removes the entry.
    await new Promise((done) => setTimeout(done, 900))
    fireEvent.click(within(question).getByRole('button', { name: 'Remove the entry' }), { detail: 1 })
    await waitFor(() => expect(del.mock.calls).toEqual([['/ipd/admissions/5/chart/doses/50']]))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('asks before a medicine is stopped, naming it and what stopping does, and stops it once', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')), { canOrder: true, userId: 2 })
    const browser = vi.spyOn(window, 'confirm')
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    const question = await screen.findByRole('alertdialog', { name: 'Stop "Inj Sample 1 g"?' })
    expect(within(question).getByText('1 g · IV · BD')).toBeTruthy()
    expect(within(question).getByText('It stays on the chart as stopped, and no more of its doses are asked for. To give it again, write a new order.')).toBeTruthy()
    expect(document.activeElement).toBe(within(question).getByRole('button', { name: 'Keep it' }))
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', {}, { stopped_at: '2026-11-29 09:31', stopper: { id: 2, name: 'Dr Sample Rao' } })) })
    fireEvent.click(within(question).getByRole('button', { name: 'Stop the medicine' }))
    expect(await screen.findByText('Inj Sample 1 g stopped.')).toBeTruthy()
    expect(post.mock.calls).toEqual([['/ipd/admissions/5/chart/orders/1/stop']])
    expect(browser).not.toHaveBeenCalled()
  })

  it('opens with the cursor on the window in a development build too, never on Given now', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')), { strict: true })
    fireEvent.click(await cellButton(/^10 AM: Due/))
    expect(document.activeElement).toBe(dialog())
    expect(document.activeElement).not.toBe(inDialog('Given now'))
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
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart', { shownOnScreen: true })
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

  it('draws a time the medicine was stopped before as Stopped, never as not recorded, and takes only a dose given before the stop', async () => {
    // BD stopped at 9:40, before its 10 AM, and written again under the same name, whose 10 AM was given at 10:05.
    // The server keeps the stopped order's 10 AM, holding nothing, for a dose given before the stop.
    const stopped = { stopped_at: '2026-11-29 09:40', stopper: { id: 2, name: 'Dr Sample Rao' } }
    const again = { at: '2026-11-29 10:05', order_id: 7, title: 'Inj Sample 1 g' }
    const mar = bdMar('2026-11-29 10:30', { state: 'stopped', chase_until: null, window_to: '2026-11-29 09:40', other_order_dose: again }, stopped)
    delete mar.days[1].rows[0].cells['22:00']
    showChart(bedside(mar))
    const ten = await cellButton(/^10 AM: stopped before this time$/)
    expect([ten.className, ten.querySelector('b')?.textContent]).toEqual(['mar-cell mar-stopped', 'Stopped'])
    expect(screen.queryByRole('button', { name: /^10 AM: not recorded/ })).toBeNull()
    // Quiet: a medicine since stopped is not given again, so nothing to check before giving it.
    expect(screen.queryByText(/check before giving/)).toBeNull()

    fireEvent.click(ten)
    expect(within(dialog()).getByText('Stopped at 9:40 AM, before this dose. Record a dose only if it was given before then.')).toBeTruthy()
    expect(within(dialog()).queryByText('Nothing was recorded for this dose.')).toBeNull()
    for (const name of ['Given now', 'Given now (early)', 'Not given…', 'Given at another time…']) expect(within(dialog()).queryByRole('button', { name })).toBeNull()
    fireEvent.click(inDialog('It was given at…'))
    const box = within(dialog()).getByLabelText(/Time it was given/) as HTMLInputElement
    expect([box.value, box.min, box.max]).toEqual(['', '2026-11-29T07:00', '2026-11-29T09:40'])
    fireEvent.click(inDialog('Record as given'))
    expect(within(dialog()).getByText('Enter the time it was given.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 10:31', { state: 'done', chase_until: null, window_to: '2026-11-29 09:40', doses: [dose({ given_at: '2026-11-29 09:30' })] }, stopped)) })
    fireEvent.change(box, { target: { value: '2026-11-29T09:30' } })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29', given_at: '2026-11-29 09:30' }))
    // Written up, it is a time given like any other.
    expect(await cellButton(/^10 AM: Given, SN 9:30 AM/)).toBeTruthy()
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

  it('still asks before the window is closed after a Record that was refused, while what was put in is shown', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Insulin Sample', dose: null, dose_each_time: true })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Given now'))
    const amount = within(dialog()).getByLabelText(/Amount given/) as HTMLInputElement
    fireEvent.input(amount, { target: { value: '8' } })
    fireEvent.click(inDialog('Record as given now'))
    expect(within(dialog()).getByText('Choose the unit of the amount given.')).toBeTruthy()
    fireEvent.keyDown(amount, { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    expect(amount.value).toBe('8')
    fireEvent.mouseDown(document.querySelector('.modal-back')!)
    fireEvent.click(document.querySelector('.modal-back')!)
    expect(dialog().className).toContain('nudge')

    // Back on the choices nothing is put in: Escape closes at once, and the chart is read again.
    fireEvent.click(inDialog('Back'))
    get.mockClear()
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('Close without saving?')).toBeNull()
    await waitFor(() => expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', { params: { from: '2026-11-28', to: '2026-11-29' }, shownOnScreen: true }))
    expect(post).not.toHaveBeenCalled()
  })

  it('asks nothing on Escape for a dose at no set time whose time the window filled in itself', async () => {
    const unset = { title: 'Inj Paracetamol 1 g', frequency: '6 hourly', timing: 'unset' as const, ticks: [] }
    const mar = bdMar('2026-11-29 09:30', {}, unset)
    mar.days = mar.days.map((d) => ({ ...d, rows: [row(1, {})] }))
    showChart(bedside(mar))
    fireEvent.click(await screen.findByRole('button', { name: 'Record a dose…' }))
    fireEvent.click(inDialog('Given now'))
    expect((within(dialog()).getByLabelText(/Time it was given/) as HTMLInputElement).value).toBe('2026-11-29T09:30')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('Close without saving?')).toBeNull()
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
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart', { shownOnScreen: true })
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
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart', { shownOnScreen: true })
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

  it('asks why in the plain list once the server says the medicine needs it, and keeps the reason for a second dose', async () => {
    // An order written "SOS" before the flag existed: only the server knows it is given as needed.
    const sos = marOrder({ title: 'Tab Sample SOS', frequency: 'SOS', timing: 'prn', ticks: [] })
    showChart({ ...bedside(null), orders: [{ ...chartOrder(sos), prn: null }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Record a dose…' }))
    fireEvent.click(inDialog('It was given at…'))
    expect(within(dialog()).queryByLabelText(/Why it was given/)).toBeNull()
    fireEvent.change(within(dialog()).getByLabelText(/Time it was given/), { target: { value: '2026-11-29T09:00' } })
    post.mockRejectedValueOnce(refusal({ remarks: 'Say why it was given.' }))
    fireEvent.click(inDialog('Record as given'))

    // The box appears with the server's words under it, not at the foot of the window.
    const why = (await within(dialog()).findByLabelText(/Why it was given/)) as HTMLInputElement
    expect(why.closest('label')?.textContent).toMatch(/Say why it was given\./)
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    fireEvent.change(why, { target: { value: 'Fever 101°F' } })
    const close = 'This medicine was recorded as given at 8:45 AM, less than 30 minutes from this time. Record it again only if a second dose really was given.'
    post.mockRejectedValueOnce(refusal({ given_at: close }))
    fireEvent.click(inDialog('Record as given'))
    expect(await within(dialog()).findByText(close)).toBeTruthy()
    expect(post.mock.calls[1][1]).toEqual({ status: 'given', remarks: 'Fever 101°F', given_at: '2026-11-29 09:00' })

    post.mockResolvedValueOnce({ data: bedside(null) })
    const second = inDialog('Yes, a second dose was given') as HTMLButtonElement
    await waitFor(() => expect(second.disabled).toBe(false), { timeout: 2500 })
    fireEvent.click(second)
    await waitFor(() => expect(post).toHaveBeenCalledTimes(3))
    expect(post.mock.calls[2][1]).toEqual({ status: 'given', remarks: 'Fever 101°F', given_at: '2026-11-29 09:00', confirm_repeat: true })
  })

  it('asks why from the start in the plain list for a medicine marked as given when needed', async () => {
    const sos = marOrder({ title: 'Tab Sample SOS', frequency: 'SOS', timing: 'prn', ticks: [] })
    const chart = { ...bedside(null), orders: [{ ...chartOrder(sos), prn: true, stat: false }] }
    showChart(chart)
    fireEvent.click(await screen.findByRole('button', { name: 'Record a dose…' }))
    fireEvent.click(inDialog('It was given at…'))
    fireEvent.change(within(dialog()).getByLabelText(/Time it was given/), { target: { value: '2026-11-29T09:00' } })
    fireEvent.click(inDialog('Record as given'))
    expect(within(dialog()).getByText('Say why it was given.')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    post.mockResolvedValue({ data: chart })
    fireEvent.change(within(dialog()).getByLabelText(/Why it was given/), { target: { value: 'Pain' } })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: 'Pain', given_at: '2026-11-29 09:00' }))
  })

  it('offers no Record a dose… on a medicine with no set times once it is stopped: no stopped order takes a dose without a cell', async () => {
    const stopped = { title: 'Inj Paracetamol 1 g', frequency: '6 hourly', timing: 'unset' as const, ticks: [], stopped_at: '2026-11-29 12:00', stopper: { id: 2, name: 'Dr Sample Rao' } }
    const mar = bdMar('2026-11-29 12:10', {}, stopped)
    mar.days = mar.days.map((d) => ({ ...d, rows: [row(1, {})] }))
    showChart(bedside(mar))
    expect(await screen.findByText('Times not set: nothing will show as due')).toBeTruthy()
    expect(screen.getByText(/stopped 12:00 PM by Dr Sample Rao/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Record a dose…' })).toBeNull()
  })

  it('offers a stopped as-needed medicine only the time a dose was given, up to the stop', async () => {
    const stopped = { title: 'Tab Sample SOS', frequency: 'SOS', timing: 'prn' as const, ticks: [], reason_needed: true, stopped_at: '2026-11-29 12:00', stopper: { id: 2, name: 'Dr Sample Rao' } }
    const mar = bdMar('2026-11-29 12:10', {}, stopped)
    mar.days = mar.days.map((d) => ({ ...d, rows: [row(1, {})] }))
    showChart(bedside(mar))
    fireEvent.click(await screen.findByRole('button', { name: 'Record a dose…' }))
    expect(within(dialog()).getByText('Stopped 12:00 PM: record a dose only if it was given before then.')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Given now' })).toBeNull()
    fireEvent.click(inDialog('It was given at…'))
    const box = within(dialog()).getByLabelText(/Time it was given/) as HTMLInputElement
    expect(box.max).toBe('2026-11-29T12:00')
    fireEvent.change(box, { target: { value: '2026-11-29T11:00' } })
    fireEvent.change(within(dialog()).getByLabelText(/Why it was given/), { target: { value: 'Fever 101°F' } })
    post.mockResolvedValue({ data: bedside(mar) })
    fireEvent.click(inDialog('Record as given'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: 'Fever 101°F', slot: 'PRN', given_at: '2026-11-29 11:00' }))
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
    { key: 'tds', label: 'TDS', frequency: 'TDS', ticks: ['06:00', '14:00', '22:00'] },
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
    fireEvent.click(inDialog('BD: 10 AM, 10 PM'))
    expect(field(/How often, in words/).value).toBe('BD')
    expect(within(dialog()).getByRole('button', { name: '10 AM', pressed: true })).toBeTruthy()
    expect(within(dialog()).getByRole('button', { name: '10 PM', pressed: true })).toBeTruthy()
    post.mockResolvedValue({ data: savedWith('2026-11-29 22:00', 'upcoming') })
    fireEvent.click(inDialog('Save order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    // The two marks the form asks are sent either way: unticked is "not an infusion" and "not insulin", never "not said".
    expect(post.mock.calls[0]).toEqual([ORDERS, { kind: 'medicine', title: 'Inj New Sample', instructions: null, dose: null, route: null, frequency: 'BD', slots: ['10:00', '22:00'], prn: false, stat: false, dose_each_time: false, infusion: null, insulin: false }])
    expect(await screen.findByText('First dose: 10 PM today. If a dose is needed sooner, also write it as a STAT.')).toBeTruthy()
  })

  it('names each word for a screen reader by the word and then the times it ticks', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    const words = within(within(dialog()).getByRole('group', { name: 'How often' }))
    const named = (name: string) => words.getByRole('button', { name })
    expect(['OD: 10 AM', 'BD: 10 AM, 10 PM', 'TDS: 6 AM, 2 PM, 10 PM', 'SOS / PRN: as needed', 'STAT: once, now'].map((name) => named(name).textContent)).toEqual(['OD', 'BD', 'TDS', 'SOS / PRN', 'STAT'])
    expect(words.getAllByRole('button')).toHaveLength(WORDS.length)
    // The same words when hovered, and said as pressed once chosen.
    expect(named('TDS: 6 AM, 2 PM, 10 PM').title).toBe('TDS: 6 AM, 2 PM, 10 PM')
    fireEvent.click(named('TDS: 6 AM, 2 PM, 10 PM'))
    expect(words.getByRole('button', { name: 'TDS: 6 AM, 2 PM, 10 PM', pressed: true })).toBeTruthy()
    expect(within(dialog()).getByRole('button', { name: '2 PM', pressed: true })).toBeTruthy()
  })

  it('says a first dose is due now when it is', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('OD: 10 AM'))
    post.mockResolvedValue({ data: savedWith('2026-11-29 10:00', 'due') })
    fireEvent.click(inDialog('Save order'))
    expect(await screen.findByText('First dose: 10 AM today (due now).')).toBeTruthy()
  })

  it('asks for the times, and asks again, in the app’s own box, before an order with no set times', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('Save order'))
    expect(within(dialog()).getByText('Tick the times it is given, or choose As needed, STAT or No set times.')).toBeTruthy()
    fireEvent.click(inDialog('No set times'))
    fireEvent.change(field(/How often, in words/), { target: { value: '6 hourly' } })
    const browser = vi.spyOn(window, 'confirm')
    fireEvent.click(inDialog('Save order'))
    const question = (await screen.findByText('Save it without set times?')).closest('[role="dialog"]') as HTMLElement
    expect(within(question).getByText('Inj New Sample')).toBeTruthy()
    expect(within(question).getByText('Nothing will ever be shown as due for this medicine: the nurses record each dose by hand.')).toBeTruthy()
    fireEvent.click(within(question).getByRole('button', { name: 'Go back' }))
    await waitFor(() => expect(screen.queryByText('Save it without set times?')).toBeNull())
    expect(post).not.toHaveBeenCalled()

    // Asked again and answered: the order goes, once, with no times.
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31', {}, {}, { words: WORDS })) })
    fireEvent.click(inDialog('Save order'))
    fireEvent.click(await screen.findByRole('button', { name: 'Save without set times' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ title: 'Inj New Sample', frequency: '6 hourly', slots: [], prn: false, stat: false })
    expect(browser).not.toHaveBeenCalled()
  })

  it('writes the order once, however quickly Save is pressed twice', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('OD: 10 AM'))
    let answerIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((done) => (answerIt = done)))
    const save = inDialog('Save order') as HTMLButtonElement
    fireEvent.click(save)
    fireEvent.click(save)
    fireEvent.submit(dialog())
    expect(await within(dialog()).findByRole('button', { name: 'Saving…' })).toBeTruthy()
    answerIt({ data: savedWith('2026-11-29 10:00', 'due') })
    expect(await screen.findByText('First dose: 10 AM today (due now).')).toBeTruthy()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('holds the form while the order is on its way: Cancel waits, and Close, Escape and a click outside do nothing', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.input(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('OD: 10 AM'))
    let answerIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((done) => (answerIt = done)))
    get.mockClear()
    fireEvent.click(inDialog('Save order'))
    expect(await within(dialog()).findByRole('button', { name: 'Saving…' })).toBeTruthy()
    expect((inDialog('Cancel') as HTMLButtonElement).disabled).toBe(true)
    expect((inDialog('Close') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(inDialog('Cancel'))
    fireEvent.click(inDialog('Close'))
    fireEvent.keyDown(field(/^Medicine/), { key: 'Escape' })
    fireEvent.mouseDown(document.querySelector('.modal-back')!)
    fireEvent.click(document.querySelector('.modal-back')!)
    await new Promise((done) => setTimeout(done, 50))
    expect(screen.getByRole('dialog', { name: 'New order' })).toBeTruthy()
    expect(screen.queryByText('Close without saving?')).toBeNull()
    expect(get).not.toHaveBeenCalled()

    // Its answer closes it, with what was written.
    answerIt({ data: savedWith('2026-11-29 10:00', 'due') })
    expect(await screen.findByText('First dose: 10 AM today (due now).')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('lets the form go as soon as the order gets no answer at all, saying so, with what was written kept', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.input(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('OD: 10 AM'))
    post.mockRejectedValueOnce({ response: undefined })
    get.mockReset()
    get.mockReturnValue(new Promise(() => undefined))
    fireEvent.click(inDialog('Save order'))
    expect(await within(dialog()).findByText('Something went wrong. Please try again.')).toBeTruthy()
    expect((inDialog('Cancel') as HTMLButtonElement).disabled).toBe(false)
    expect((inDialog('Close') as HTMLButtonElement).disabled).toBe(false)
    expect(field(/^Medicine/).value).toBe('Inj New Sample')
    expect(get.mock.calls).toEqual([['/ipd/admissions/5/chart', { shownOnScreen: true }]])
  })

  /** The chart with the new order in, and the medicine as the server held it then: running, or stopped by the doctor at 9:31. */
  const withNewOrder = (stopped: boolean) => {
    const mar = bdMar('2026-11-29 09:31', {}, stopped ? { stopped_at: '2026-11-29 09:31', stopper: { id: 2, name: 'Dr Sample Rao' } } : {}, { words: WORDS })
    mar.orders = [...mar.orders, marOrder({ id: 2, title: 'Inj New Sample', first_at: '2026-11-29 10:00' })]
    mar.days[1].rows.push(row(2, { '10:00': cell('2026-11-29 10:00', plus('2026-11-29 10:00', 600), { state: 'due' }) }))
    return bedside(mar)
  }
  /** A Stop held up on a slow line, and a new order written and saved meanwhile: two writes on their way together. */
  const stopAndOrderOnTheirWay = async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    let answerStop: (value: unknown) => void = () => undefined
    let answerOrder: (value: unknown) => void = () => undefined
    post.mockReturnValueOnce(new Promise((done) => (answerStop = done)))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop the medicine' }))
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '+ New order' }))
    fireEvent.input(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    fireEvent.click(inDialog('OD: 10 AM'))
    post.mockReturnValueOnce(new Promise((done) => (answerOrder = done)))
    fireEvent.click(inDialog('Save order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    // What the server holds once both are in.
    answer(withNewOrder(true))
    get.mockClear()
    return { stopAnswers: (chart: BedsideChart) => answerStop({ data: chart }), orderAnswers: (chart: BedsideChart) => answerOrder({ data: chart }) }
  }
  const stoppedOnTheChart = async () => {
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart', { shownOnScreen: true })
    expect(await screen.findByText(/stopped 9:31 AM by Dr Sample Rao/)).toBeTruthy()
    // Only the new order is still offered a Stop.
    expect(screen.getAllByRole('button', { name: 'Stop' })).toHaveLength(1)
  }

  it('reads the whole chart once after a Stop and a new order on their way together: the order answered first', async () => {
    const { stopAnswers, orderAnswers } = await stopAndOrderOnTheirWay()
    // The server took the order first: its answer has the medicine still running, and the Stop's, taken after, has it stopped.
    orderAnswers(withNewOrder(false))
    expect(await screen.findByText(/^First dose: 10 AM today/)).toBeTruthy()
    expect(get).not.toHaveBeenCalled()
    stopAnswers(withNewOrder(true))
    await stoppedOnTheChart()
  })

  it('does the same when the Stop answered first, and the order, worked out before the Stop went in, last', async () => {
    const { stopAnswers, orderAnswers } = await stopAndOrderOnTheirWay()
    stopAnswers(withNewOrder(true))
    expect(await screen.findByText('Inj Sample 1 g stopped.')).toBeTruthy()
    expect(get).not.toHaveBeenCalled()
    orderAnswers(withNewOrder(false))
    await stoppedOnTheChart()
  })

  it('still asks before a half-written order is lost after a Save that was refused, here or by the server', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.input(field(/^Medicine/), { target: { value: 'Inj Ceftriaxone 1 g' } })
    fireEvent.input(field(/^Note/), { target: { value: 'After the test dose' } })
    // Refused here, with nothing sent: the times are needed.
    fireEvent.click(inDialog('Save order'))
    expect(within(dialog()).getByText('Tick the times it is given, or choose As needed, STAT or No set times.')).toBeTruthy()
    fireEvent.keyDown(field(/^Medicine/), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())

    // "Go back" on the question about no set times leaves it unsaved too.
    fireEvent.click(inDialog('No set times'))
    fireEvent.input(field(/How often, in words/), { target: { value: '6 hourly' } })
    fireEvent.click(inDialog('Save order'))
    fireEvent.click(await screen.findByRole('button', { name: 'Go back' }))
    await waitFor(() => expect(screen.queryByText('Save it without set times?')).toBeNull())
    fireEvent.keyDown(field(/^Medicine/), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())

    // Refused by the server: Close asks, and a click outside only nudges.
    fireEvent.click(inDialog('BD: 10 AM, 10 PM'))
    post.mockRejectedValueOnce(refusal({ slots: 'BD is twice a day: tick two times, or write another word.' }))
    fireEvent.click(inDialog('Save order'))
    expect(await within(dialog()).findByText('BD is twice a day: tick two times, or write another word.')).toBeTruthy()
    fireEvent.click(inDialog('Close'))
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    fireEvent.mouseDown(document.querySelector('.modal-back')!)
    fireEvent.click(document.querySelector('.modal-back')!)
    expect(dialog().className).toContain('nudge')
    expect([field(/^Medicine/).value, field(/^Note/).value]).toEqual(['Inj Ceftriaxone 1 g', 'After the test dose'])
    expect(post).toHaveBeenCalledTimes(1)

    // Answered "Close without saving", it closes.
    fireEvent.keyDown(field(/^Medicine/), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Close without saving' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('asks before a half-written order is lost: in the window on Escape, and on leaving the page', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    const gone = vi.fn()
    // Nothing written yet: leaving goes straight ahead.
    leaveThen(gone)
    expect(gone).toHaveBeenCalledTimes(1)

    // Typed as a person types: the window then knows something would be lost.
    fireEvent.input(field(/^Medicine/), { target: { value: 'Inj New Sample' } })
    // Escape in the window asks first; "Keep typing" keeps the order as it was.
    fireEvent.keyDown(field(/^Medicine/), { key: 'Escape' })
    fireEvent.click(await screen.findByRole('button', { name: 'Keep typing' }))
    await waitFor(() => expect(screen.queryByText('Close without saving?')).toBeNull())
    expect(field(/^Medicine/).value).toBe('Inj New Sample')

    // Leaving the page (Back, a notice tapped) asks in the app's own box, naming what would be lost.
    leaveThen(gone)
    expect(await screen.findByText('Leave without saving it?')).toBeTruthy()
    expect(screen.getByText('This order is not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving it?')).toBeNull())
    expect(gone).toHaveBeenCalledTimes(1)

    // Cancel is a plain answer: the window closes at once, and nothing is held back any more.
    fireEvent.click(inDialog('Cancel'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    leaveThen(gone)
    expect(gone).toHaveBeenCalledTimes(2)
  })

  it('leaves the dose empty when it is decided at each time, and shows the server’s words by the box they are about', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, { words: WORDS })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj Insulin Sample' } })
    fireEvent.change(field(/^Dose$/), { target: { value: '8 units' } })
    fireEvent.click(within(dialog()).getByLabelText(/Dose decided at each time/))
    expect(field(/^Dose$/).value).toBe('')
    expect(field(/^Dose$/).disabled).toBe(true)
    fireEvent.click(inDialog('BD: 10 AM, 10 PM'))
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
    fireEvent.click(inDialog('STAT: once, now'))
    fireEvent.click(inDialog('Save telephone order'))
    expect(within(dialog()).getByText('Choose the doctor who gave this order by telephone.')).toBeTruthy()
    fireEvent.change(from, { target: { value: '2' } })
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Save telephone order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toEqual({ kind: 'medicine', title: 'Inj Stat Sample', instructions: null, dose: null, route: null, frequency: 'STAT', slots: [], prn: false, stat: true, dose_each_time: false, infusion: null, insulin: false, telephone_doctor_id: 2 })
  })
})

describe('staying current', () => {
  const afterGathering = () => new Promise((done) => setTimeout(done, 700))

  it('reads the chart on opening as a screen that says itself when it could not be loaded', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30')))
    await cellButton(/^10 AM: Due/)
    expect(get.mock.calls[0]).toEqual(['/ipd/admissions/5/chart', { shownOnScreen: true }])
  })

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
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', { params: { from: '2026-11-28', to: '2026-11-29' }, shownOnScreen: true })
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

  /** A case discharged on 1 Dec at 10:30, read on 4 Dec: its answer holds the discharge day and the day before. */
  const closedMar = (): Mar => ({
    ...bdMar('2026-12-04 11:00'),
    from: '2026-11-30',
    to: '2026-12-01',
    stay: { from: '2026-11-27', to: '2026-12-01' },
    open: false,
    days: [
      {
        date: '2026-11-30',
        rows: [
          row(1, {
            '10:00': cell('2026-11-30 10:00', null, { state: 'done', doses: [dose({ id: 60, given_at: '2026-11-30 10:03', slot_on: '2026-11-30' })] }),
            '22:00': cell('2026-11-30 22:00', null, { state: 'done', doses: [dose({ id: 61, given_at: '2026-11-30 22:05', slot: '22:00', slot_on: '2026-11-30' })] }),
          }),
        ],
      },
      { date: '2026-12-01', rows: [row(1, { '10:00': cell('2026-12-01 10:00', null, { state: 'done', doses: [dose({ id: 62, given_at: '2026-12-01 10:02', slot_on: '2026-12-01' })] }) })] },
    ],
  })
  const CLOSED_DAYS = { params: { from: '2026-11-30', to: '2026-12-01' }, shownOnScreen: true }

  it('keeps a closed case’s two days when a window closes: it reads those days again, never yesterday and today', async () => {
    const mar = closedMar()
    const chart = bedside(mar, false)
    showChart(chart)
    answerByDays(chart, mar)
    fireEvent.click(await screen.findByRole('button', { name: '30 Nov' }))
    fireEvent.click(await cellButton(/^10 AM: Given, SN 10:03 AM/))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', CLOSED_DAYS))
    await afterGathering()
    expect(screen.getByRole('button', { name: '30 Nov' }).className).toBe('active')
    expect(screen.getByRole('button', { name: '1 Dec' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^10 AM: Given, SN 10:03 AM/ })).toBeTruthy()
  })

  it('does the same when a STAT is written on the ward while a closed case is open', async () => {
    const mar = closedMar()
    const chart = bedside(mar, false)
    showChart(chart)
    answerByDays(chart, mar)
    fireEvent.click(await screen.findByRole('button', { name: '30 Nov' }))
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', CLOSED_DAYS)
    expect(screen.getByRole('button', { name: '30 Nov' }).className).toBe('active')
    expect(screen.getByRole('button', { name: /^10 PM: Given, SN 10:05 PM/ })).toBeTruthy()
  })

  it('keeps the day chosen when midnight passes: the new answer leaves it out, so it is read on its own, never left blank', async () => {
    // 11:58 PM on 29 Nov, the night nurse looking at yesterday, 28 Nov.
    const before = bdMar('2026-11-29 23:58')
    showChart(bedside(before))
    fireEvent.click(await screen.findByRole('button', { name: 'Yesterday' }))
    await cellButton(/^10 AM: Given, SN 10:02 AM/)

    // Three minutes on, on the server's clock: its yesterday and today are now 29 and 30 Nov.
    const after = bdMar('2026-11-30 00:01')
    after.from = '2026-11-29'
    after.to = '2026-11-30'
    after.stay = { from: '2026-11-27', to: '2026-11-30' }
    after.days = [
      { date: '2026-11-29', rows: [row(1, { '10:00': cell('2026-11-29 10:00', null, { state: 'done', doses: [dose()] }), '22:00': cell('2026-11-29 22:00', '2026-11-30 09:00', { state: 'overdue' }) })] },
      { date: '2026-11-30', rows: [row(1, { '10:00': cell('2026-11-30 10:00', '2026-11-30 21:00'), '22:00': cell('2026-11-30 22:00', '2026-12-01 09:00') })] },
    ]
    const whole = { ...after, from: '2026-11-28', days: [before.days[0], ...after.days] }
    answerByDays(bedside(after), whole)
    const deviceNow = Date.now
    vi.spyOn(Date, 'now').mockImplementation(() => deviceNow() + 3 * 60000)
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()

    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', { params: { from: '2026-11-29', to: '2026-11-30' }, shownOnScreen: true })
    await waitFor(() => expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', { params: { from: '2026-11-28', to: '2026-11-28' }, shownOnScreen: true }))
    expect(await cellButton(/^10 AM: Given, SN 10:02 AM/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /^10 PM: Given, SN 10:04 PM/ })).toBeTruthy()
    // Neither tab is that day now; the box of another day names it.
    expect((screen.getByLabelText('Another day') as HTMLInputElement).value).toBe('2026-11-28')
  })

  it('reads the chart only once a write has answered: a STAT notice during a Stop is read after it, never over it', async () => {
    const running = bedside(bdMar('2026-11-29 09:30'))
    const stopped = bedside(bdMar('2026-11-29 09:31', {}, { stopped_at: '2026-11-29 09:31', stopper: { id: 2, name: 'Dr Sample Rao' } }))
    showChart(running, { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    // The server reads what is in: the medicine still running until the stop has gone in.
    let stopIn = false
    get.mockImplementation((url: string) => {
      const now = stopIn ? stopped : running
      return Promise.resolve({ data: url.endsWith('/chart/mar') ? now.mar : now })
    })
    let answerIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((done) => (answerIt = done)))
    get.mockClear()
    fireEvent.click(await screen.findByRole('button', { name: 'Stop the medicine' }))
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toBeTruthy()

    // A STAT written on the ward meanwhile: its read waits for the stop's answer.
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()
    expect(get).not.toHaveBeenCalled()

    stopIn = true
    answerIt({ data: stopped })
    expect(await screen.findByText('Inj Sample 1 g stopped.')).toBeTruthy()
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5/chart/mar', { params: { from: '2026-11-28', to: '2026-11-29' }, shownOnScreen: true })
    await afterGathering()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(screen.getByText(/stopped 9:31 AM by Dr Sample Rao/)).toBeTruthy()
  })

  it('reads the whole chart once after a write that did not go, also for a read wanted while it was on its way', async () => {
    const to = { telephone: { doctor: { id: 2, name: 'Dr Sample Rao' }, confirmed_at: null, confirmer: null }, orderer: { id: 9, name: 'Sample Nurse' } }
    showChart(bedside(bdMar('2026-11-29 09:30', {}, to)), { canOrder: true, userId: 2 })
    const strip = await screen.findByRole('region', { name: 'Telephone orders not yet confirmed' })
    let refuseIt: (value: unknown) => void = () => undefined
    post.mockReturnValue(new Promise((_, refuse) => (refuseIt = refuse)))
    get.mockClear()
    fireEvent.click(within(strip).getByRole('button', { name: 'Confirm' }))
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await afterGathering()
    expect(get).not.toHaveBeenCalled()

    refuseIt(refusal({ order: 'This telephone order was already confirmed.' }))
    expect(await within(strip).findByText('This telephone order was already confirmed.')).toBeTruthy()
    await afterGathering()
    expect(get.mock.calls).toEqual([['/ipd/admissions/5/chart', { shownOnScreen: true }]])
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

// ---- The app's stylesheet, read as text: jsdom lays nothing out, so the rules a phone takes are worked out here ----

type Rule = { media: string; selectors: string[]; body: string; order: number }
const STYLES = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every rule of a stylesheet in its order, with the media query it sits in ('' at the top). */
function rulesOf(text: string, media = '', out: Rule[] = []): Rule[] {
  let at = 0
  while (at < text.length) {
    const open = text.indexOf('{', at)
    if (open === -1) break
    let depth = 1
    let close = open + 1
    for (; close < text.length && depth > 0; close++) {
      if (text[close] === '{') depth++
      else if (text[close] === '}') depth--
    }
    const head = text.slice(at, open).trim()
    const inner = text.slice(open + 1, close - 1)
    if (head.indexOf('@media') === 0) rulesOf(inner, head.slice(6).trim(), out)
    else if (head[0] !== '@') out.push({ media, selectors: head.split(',').map((s) => s.trim()), body: inner, order: out.length })
    at = close
  }
  return out
}
const RULES = rulesOf(STYLES)

/** Whether a media query holds on a phone 375 px wide. */
const onPhone = (media: string) => media === '' || (!/print|prefers-/.test(media) && [...media.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)].every((m) => (m[1] === 'max' ? Number(m[2]) >= 375 : Number(m[2]) <= 375)))

/** A selector's weight in the cascade: ids, then classes, attributes and states, then elements. */
function weight(selector: string): number {
  const plain = selector.replace(/:not\(([^)]*)\)/g, '$1')
  const ids = (plain.match(/#[\w-]+/g) ?? []).length
  const classes = (plain.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length
  const elements = (plain.replace(/\[[^\]]*\]/g, '').match(/(^|[\s>+~])[a-z][\w-]*/gi) ?? []).length
  return ids * 10000 + classes * 100 + elements
}

/** The least height a phone gives an element: the min-height of the rule that wins for it, by weight and then by order. */
function phoneMinHeight(el: Element): number {
  let best: { weight: number; order: number; px: number } | null = null
  for (const rule of RULES) {
    if (!onPhone(rule.media)) continue
    const set = [...rule.body.matchAll(/min-height:\s*(\d+(?:\.\d+)?)(?:px)?\s*(?:;|$)/g)]
    if (set.length === 0) continue
    for (const selector of rule.selectors) {
      let hit = false
      try {
        hit = el.matches(selector)
      } catch {
        hit = false
      }
      const w = weight(selector)
      if (hit && (!best || w > best.weight || (w === best.weight && rule.order > best.order))) best = { weight: w, order: rule.order, px: Number(set[set.length - 1][1]) }
    }
  }
  return best ? best.px : 0
}

describe('on a phone and on paper', () => {
  /** An open case seen by its doctor: a BD telephone order to confirm, an as-needed and an untimed medicine, own entries to remove. */
  const phoneSample = (): Mar => {
    const to = { telephone: { doctor: { id: 2, name: 'Dr Sample Rao' }, confirmed_at: null, confirmer: null }, orderer: { id: 9, name: 'Sample Nurse' } }
    const mar = bdMar('2026-11-29 21:30', {}, to, { words: [{ key: 'bd', label: 'BD', frequency: 'BD', ticks: ['10:00', '22:00'] }] })
    const sos = marOrder({ id: 2, title: 'Tab Sample SOS', frequency: 'SOS', timing: 'prn', ticks: [], reason_needed: true })
    const unset = marOrder({ id: 3, title: 'Inj Paracetamol 1 g', frequency: '6 hourly', timing: 'unset', ticks: [] })
    mar.orders = [...mar.orders, sos, unset]
    const mine = { removable: true, giver: { id: 2, name: 'Dr Sample Rao' }, given_by: 2 }
    mar.days[1].rows = [
      row(
        1,
        { '10:00': cell('2026-11-29 10:00', null, { state: 'done', doses: [dose(mine)] }), '22:00': cell('2026-11-29 22:00', '2026-11-30 09:00', { state: 'due' }) },
        { other: [dose({ id: 70, given_at: '2026-11-29 15:30', slot: null, slot_on: null, ...mine })] },
      ),
      row(2, {}, { prn: [dose({ id: 71, given_at: '2026-11-29 13:00', slot: 'PRN', remarks: 'Pain', ...mine })] }),
      row(3, {}),
    ]
    return mar
  }

  it('gives every new button and link of the chart, its windows and the order form 44 px or more', async () => {
    const mar = phoneSample()
    showChart(bedside(mar), { canOrder: true, userId: 2 })
    await screen.findByRole('region', { name: 'Telephone orders not yet confirmed' })
    const short: string[] = []
    const check = (el: Element, name: string) => {
      if (phoneMinHeight(el) < 44) short.push(`${name} (${phoneMinHeight(el)} px)`)
    }
    for (const name of ['Print chart', 'Print medicine chart']) check(screen.getByRole('link', { name }), name)
    check(screen.getByLabelText('Another day'), 'Another day')
    const page = screen.getAllByRole('button', { name: /^(Give a dose…|Record a dose…|Confirm|Remove|Stop)$/ })
    expect(page.map((b) => b.textContent).sort()).toEqual(['Confirm', 'Confirm', 'Give a dose…', 'Record a dose…', 'Remove', 'Remove', 'Stop', 'Stop', 'Stop'])
    for (const b of page) check(b, `${b.textContent} on the chart`)

    // A recorded cell's window, with its own entry to remove; a due cell's reasons for a dose not given.
    fireEvent.click(await cellButton(/^10 AM: Given/))
    check(inDialog('Remove'), 'Remove in the window')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))
    fireEvent.click(await cellButton(/^10 PM: Due/))
    fireEvent.click(inDialog('Not given…'))
    for (const chip of Array.from(dialog().querySelectorAll('.chip'))) check(chip, `${chip.textContent} chip in the window`)
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Close' }))

    // The order form's chips: the kind, the words, the times and the other timings.
    fireEvent.click(screen.getByRole('button', { name: '+ New order' }))
    const chips = Array.from(dialog().querySelectorAll('.chip'))
    expect(chips.length).toBeGreaterThan(8)
    for (const chip of chips) check(chip, `${chip.textContent} chip in the order form`)
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }))

    // A day that could not be loaded offers to try again.
    get.mockImplementation((url: string, config?: { params: { from: string } }) => (url.endsWith('/chart/mar') && config?.params.from === '2026-11-27' ? Promise.reject({ response: undefined }) : Promise.resolve({ data: bedside(mar) })))
    fireEvent.change(screen.getByLabelText('Another day'), { target: { value: '2026-11-27' } })
    check(await screen.findByRole('button', { name: 'Try again' }), 'Try again')

    expect(short).toEqual([])
  })

  it('keeps the chart’s own rules off the printed record, which the same app draws with some of the same names', () => {
    const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')
    const printed = new Set(`${read('src/pages/ipd/MarSheet.tsx')}${read('src/pages/ipd/IpdBookletPrint.tsx')}`.match(/\bmar-[a-z0-9-]+/g) ?? [])
    // The grid's own boxes, which the print never draws: a rule kept inside one of them cannot reach the paper.
    const SCREEN = ['mar-row', 'mar-cell', 'mar-cells', 'mar-head', 'mar-window', 'mar-band', 'mar-to-strip', 'mar-days']
    expect(SCREEN.filter((name) => printed.has(name))).toEqual([])
    const classesOf = (compound: string) => (compound.match(/\.[\w-]+/g) ?? []).map((c) => c.slice(1))
    const open = RULES.filter((rule) => rule.media.indexOf('print') === -1)
      .flatMap((rule) => rule.selectors)
      .filter((selector) => {
        const compounds = selector.split(/\s*[>+~]\s*|\s+/)
        const first = compounds.findIndex((c) => classesOf(c).some((name) => printed.has(name)))
        return first !== -1 && !compounds.slice(0, first + 1).some((c) => classesOf(c).some((name) => SCREEN.indexOf(name) !== -1))
      })
    expect(open).toEqual([])
  })

  it('keeps the chart’s rules to what Chrome 73 can lay out', () => {
    const section = STYLES.slice(STYLES.indexOf('.chart-prints {'))
    expect(section).not.toMatch(/\binset\s*:|\b(min|max|clamp)\(|:(has|is|where)\(|aspect-ratio/)
    // gap on a flex row needs Chrome 84: spaced by margins, or grid-gap on a grid.
    expect(rulesOf(section).filter((rule) => /(^|[;\s])gap\s*:/.test(rule.body)).map((rule) => rule.selectors.join(', '))).toEqual([])
    // A phone's rules say "screen", so they never reach a printed page.
    expect(rulesOf(section).filter((rule) => /max-width/.test(rule.media) && rule.media.indexOf('screen and') !== 0)).toEqual([])
  })
})

// ---- Bottles of an order given as an infusion, and insulin, on the medicine chart (case sheet stage 3) ----

const NURSE = { id: 9, name: 'Sample Nurse' }
/** A bottle's entry as the server sends it: started 6:05 AM at 100 ml/hr, no end yet. */
const bottle = (over: Partial<MarDose> = {}): MarDose =>
  dose({ id: 70, given_at: '2026-11-29 06:05', slot: '06:00', rate: '100 ml/hr', rates: [], ended_at: null, ender: null, volume_ml: null, intake_id: null, end_removable: false, intake_addable: false, ...over })
/** The same bottle as the chart's own list of the order's doses carries it. */
const chartBottle = (over: Partial<ChartDose> = {}): ChartDose => ({ id: 70, given_at: '2026-11-29 06:05', status: 'given', remarks: null, giver: NURSE, given_by: 9, created_at: '2026-11-29T00:35:00Z', rate: '100 ml/hr', ended_at: null, ...over })
const saline = (over: Partial<MarOrder> = {}) => marOrder({ title: 'IVF Sample NS 500 ml', dose: '500 ml', route: 'IV', frequency: 'TDS', ticks: ['06:00', '14:00', '22:00'], infusion: 'fluid', ...over })
/** A TDS bottle of saline on 28 and 29 Nov, its times 6 AM, 2 PM and 10 PM as given. */
const ivMar = (now: string, cells: Record<string, MarCell>, over: Partial<MarOrder> = {}): Mar => ({
  now,
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns: ['06:00', '14:00', '22:00'],
  orders: [saline(over)],
  days: [
    { date: '2026-11-28', rows: [row(1, {})] },
    { date: '2026-11-29', rows: [row(1, cells)] },
  ],
  words: [{ key: 'stat', label: 'STAT', frequency: 'STAT', ticks: [], stat: true }],
  doctors: [{ id: 2, name: 'Dr Sample Rao' }],
})
const ivBedside = (mar: Mar, doses: ChartDose[] = [chartBottle()], fluids: BedsideChart['fluids'] = []): BedsideChart => ({
  ...bedside(mar),
  orders: mar.orders.map((o) => ({ ...chartOrder(o), infusion: o.infusion ?? null, insulin: o.insulin ?? null, stopper: o.stopper, doses: o.id === 1 ? doses : [] })),
  fluids,
})
/** The 6 AM time of a TDS order, its bottle in it: its window runs to 1 PM, an hour before the 2 PM time. */
const six = (over: Partial<MarCell> = {}) => cell('2026-11-29 06:00', null, { state: 'done', chase_until: null, window_to: '2026-11-29 13:00', doses: [bottle()], ...over })
const END = '/ipd/admissions/5/chart/doses/70/end'

describe('a bottle on the medicine chart (the IV chart’s orders)', () => {
  it('says a bottle still running in its cell and under its row, and Finished leaves the volume and the intake to the nurse', async () => {
    showChart(ivBedside(ivMar('2026-11-29 09:00', { '06:00': six(), '14:00': cell('2026-11-29 14:00', null), '22:00': cell('2026-11-29 22:00', null) })))
    expect(await cellButton(/^6 AM: Running, SN 6:05 AM/)).toBeTruthy()
    expect(screen.getByText('Running since 6:05 AM · 100 ml/hr · Sample Nurse')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Finished…' })).toBeTruthy()

    fireEvent.click(await cellButton(/^6 AM: Running/))
    expect(within(dialog()).getByText('Started 6:05 AM by Sample Nurse · 100 ml/hr · running')).toBeTruthy()
    fireEvent.click(inDialog('Finished…'))
    const volume = within(dialog()).getByLabelText(/Volume that went in/) as HTMLInputElement
    const intake = within(dialog()).getByRole('checkbox', { name: /Also add to intake/ }) as HTMLInputElement
    // Nothing filled in: the volume box empty, the order's own volume a chip to tap, the intake unticked and waiting for a volume.
    expect([volume.value, intake.checked, intake.disabled]).toEqual(['', false, true])
    fireEvent.click(inDialog('500 ml (the whole bottle, as ordered)'))
    expect([volume.value, intake.checked, intake.disabled]).toEqual(['500', false, false])
    post.mockResolvedValue({ data: ivBedside(ivMar('2026-11-29 09:01', { '06:00': six({ doses: [bottle({ ended_at: '2026-11-29 09:01', ender: NURSE, volume_ml: 500 })] }) }), [chartBottle({ ended_at: '2026-11-29 09:01' })]) })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([END, { volume_ml: 500 }])
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('still offers Finished on a bottle running at discharge to a login that charts, as the closed chart’s notice says (A6)', async () => {
    const closed = { ...ivMar('2026-11-29 09:00', { '06:00': six() }), open: false }
    const gone = (doses?: ChartDose[]): BedsideChart => ({ ...ivBedside(closed, doses), open: false })
    const view = showChart(gone(), {})
    expect(await screen.findByText('Running since 6:05 AM · 100 ml/hr · Sample Nurse')).toBeTruthy()
    expect(screen.getByText(/except ending a bottle that was running at discharge/)).toBeTruthy()
    // Nothing else may be added: no cell is offered for a new dose.
    expect(screen.queryByRole('button', { name: /^2 PM: Due/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Finished…' }))
    // The patient has gone home: the time it finished is asked, never taken as now.
    expect(within(dialog()).getByText(/The patient has gone home: enter the time the bottle finished/)).toBeTruthy()
    fireEvent.click(inDialog('500 ml (the whole bottle, as ordered)'))
    fireEvent.click(inDialog('Record Finished'))
    expect(post).not.toHaveBeenCalled()
    fireEvent.change(within(dialog()).getByLabelText(/Time it finished/), { target: { value: '2026-11-29T08:50' } })
    post.mockResolvedValue({ data: gone([chartBottle({ ended_at: '2026-11-29 08:50' })]) })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([END, { ended_at: '2026-11-29 08:50', volume_ml: 500 }])
    view.unmount()

    // A login that may only read the chart is offered nothing.
    showChart(gone(), { canChart: false })
    expect(await screen.findByText('Running since 6:05 AM · 100 ml/hr · Sample Nurse')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Finished…' })).toBeNull()
  })

  it('adds the volume to the intake only when ticked, as IV fluid or as blood, warning of an IV row typed by hand meanwhile (A8)', async () => {
    const typed = { id: 31, recorded_at: '2026-11-29 08:00', direction: 'in' as const, kind: 'IV fluid', amount_ml: 500, notes: null, recorder: { id: 12, name: 'Sample Nurse B' }, recorded_by: 12, created_at: '2026-11-29T02:30:00Z' }
    showChart(ivBedside(ivMar('2026-11-29 09:00', { '06:00': six() }), [chartBottle()], [typed]))
    fireEvent.click(await screen.findByRole('button', { name: 'Finished…' }))
    // Said before it is added, never a block.
    expect(within(dialog()).getByText('IV fluid 500 ml typed at 8:00 AM by Sample Nurse B: if that was this bottle, do not add it')).toBeTruthy()
    fireEvent.change(within(dialog()).getByLabelText(/Volume that went in/), { target: { value: '450' } })
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: /Also add to intake/ }))
    fireEvent.click(inDialog('Blood'))
    post.mockResolvedValue({ data: ivBedside(ivMar('2026-11-29 09:01', { '06:00': six() })) })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(END, { volume_ml: 450, to_intake: true, kind: 'Blood' }))
  })

  it('holds off only the order’s next time while the bottle runs, offering Finished there and a second bottle only deliberately', async () => {
    const held = cell('2026-11-29 14:00', null, { state: 'covered', chase_until: null, running: true, covered_by: { dose_id: 70, at: '2026-11-29 06:05', slot: '06:00', slot_on: '2026-11-29' } })
    showChart(ivBedside(ivMar('2026-11-29 13:30', { '06:00': six(), '14:00': held, '22:00': cell('2026-11-29 22:00', null) })))
    expect(await screen.findByText('2 PM: Running since 6:05 AM · 100 ml/hr. Not asked.')).toBeTruthy()
    fireEvent.click(await cellButton(/^2 PM: Running/))
    expect(within(dialog()).getByText('Running since 6:05 AM. Not asked.')).toBeTruthy()
    expect(inDialog('Finished…')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Started now' })).toBeNull()
    fireEvent.click(inDialog('Start a bottle anyway…'))
    expect(within(dialog()).getByLabelText(/Time it was started/)).toBeTruthy()
  })

  it('asks a later time as usual naming the bottle still recorded as running, and Enter gives nothing until it is checked (A3)', async () => {
    const ten = cell('2026-11-29 22:00', '2026-11-30 09:00', { state: 'due', open_bottle: { dose_id: 70, at: '2026-11-29 06:05' } })
    showChart(ivBedside(ivMar('2026-11-29 21:30', { '06:00': six(), '22:00': ten })))
    const line = 'The 6:05 AM bottle is still recorded as running: check it, record Finished, or record this bottle if a second line runs.'
    expect(await screen.findByText(`10 PM: ${line}`)).toBeTruthy()
    fireEvent.click(await cellButton(/^10 PM: Due/))
    expect(within(dialog()).getByText(line)).toBeTruthy()
    expect(inDialog('Finished…')).toBeTruthy()
    fireEvent.keyDown(dialog(), { key: 'Enter' })
    await new Promise((done) => setTimeout(done, 50))
    expect(post).not.toHaveBeenCalled()
    expect(inDialog('Started now')).toBeTruthy()
  })

  it('asks which time a bottle started between two of its times is for, neither chosen, and starts it with its rate as set (A5)', async () => {
    const overdue = cell('2026-11-29 06:00', '2026-11-29 13:00', { state: 'overdue', window_to: '2026-11-29 13:00' })
    showChart(ivBedside(ivMar('2026-11-29 11:00', { '06:00': overdue, '14:00': cell('2026-11-29 14:00', '2026-11-30 01:00'), '22:00': cell('2026-11-29 22:00', null) }), []))
    fireEvent.click(await cellButton(/^6 AM: Overdue/))
    const which = within(dialog()).getByRole('group', { name: 'Which time is this bottle for?' })
    expect(within(which).getAllByRole('button').map((b) => b.textContent)).toEqual(['The 6 AM bottle (overdue)', 'The 2 PM bottle, started early (2 PM is then done)'])
    expect(within(dialog()).queryByRole('button', { name: 'Started now' })).toBeNull()
    fireEvent.click(within(which).getByRole('button', { name: 'The 2 PM bottle, started early (2 PM is then done)' }))
    // The rate is the nurse's to write, none filled in.
    const rate = within(dialog()).getByLabelText(/Rate set/) as HTMLInputElement
    expect(rate.value).toBe('')
    fireEvent.change(rate, { target: { value: '100' } })
    fireEvent.click(inDialog('Record as started now'))
    expect(within(dialog()).getByText('Write the rate as a number, and choose ml/hr or drops/min.')).toBeTruthy()
    fireEvent.click(inDialog('ml/hr'))
    post.mockResolvedValue({ data: ivBedside(ivMar('2026-11-29 11:01', {})) })
    fireEvent.click(inDialog('Record as started now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '14:00', slot_on: '2026-11-29', rate: '100 ml/hr' }))
  })

  it('says, on stopping an order while its bottle runs, that the bottle stays on the Ward view and To do until Finished (A4)', async () => {
    showChart(ivBedside(ivMar('2026-11-29 09:00', { '06:00': six() })), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
    const question = await screen.findByRole('alertdialog', { name: 'Stop "IVF Sample NS 500 ml"?' })
    expect(within(question).getByText(/A bottle of it is recorded as running since 6:05 AM: take it down, then record Finished\.$/)).toBeTruthy()
    const stopped = { stopped_at: '2026-11-29 09:01', stopper: { id: 2, name: 'Dr Sample Rao' } }
    post.mockResolvedValue({ data: ivBedside(ivMar('2026-11-29 09:01', { '06:00': six() }, stopped)) })
    fireEvent.click(within(question).getByRole('button', { name: 'Stop the medicine' }))
    expect(await screen.findByText('A bottle of this is still running since 6:05 AM; it shows on the Ward view and To do until it is recorded as finished.')).toBeTruthy()
    expect(screen.getByText('IVF Sample NS 500 ml stopped.')).toBeTruthy()
    // Its row says so, with Finished; the order's own volume is not offered for a bottle taken down.
    expect(screen.getByText('Running since 6:05 AM · 100 ml/hr · Sample Nurse · Order stopped 9:01 AM by Dr Sample Rao: take it down, then record Finished')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Finished…' }))
    expect(within(dialog()).getByText('Order stopped 9:01 AM by Dr Sample Rao')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: /the whole bottle/ })).toBeNull()
  })

  it('offers a stopped order’s running bottle Finished in its window, never a rate change (W4)', async () => {
    const stopped = { stopped_at: '2026-11-29 09:00', stopper: { id: 2, name: 'Dr Sample Rao' } }
    showChart(ivBedside(ivMar('2026-11-29 09:30', { '06:00': six() }, stopped)))
    fireEvent.click(await cellButton(/^6 AM: Running/))
    expect(within(dialog()).getByText('Order stopped 9:00 AM by Dr Sample Rao')).toBeTruthy()
    expect(inDialog('Finished…')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Change rate…' })).toBeNull()
  })

  /** The medicine chart's look answers with the saline stopped at 9:10 on the doctor's phone; the whole chart is not read again. */
  const stopComesWithTheLook = (whole: BedsideChart) => {
    const stopped = ivMar('2026-11-29 09:12', { '06:00': six() }, { stopped_at: '2026-11-29 09:10', stopper: { id: 2, name: 'Dr Sample Rao' } })
    get.mockImplementation((url: string) => Promise.resolve({ data: url.endsWith('/chart/mar') ? stopped : whole }))
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('names a stop the look brought in the bottle’s window, though the whole chart has none: Finished, never a rate change (W4)', async () => {
    const whole = ivBedside(ivMar('2026-11-29 09:00', { '06:00': six() }))
    showChart(whole)
    await cellButton(/^6 AM: Running/)
    stopComesWithTheLook(whole)
    expect(await screen.findByText(/stopped 9:10 AM by Dr Sample Rao/)).toBeTruthy()
    fireEvent.click(await cellButton(/^6 AM: Running/))
    expect(within(dialog()).getByText('Order stopped 9:10 AM by Dr Sample Rao')).toBeTruthy()
    expect(inDialog('Finished…')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Change rate…' })).toBeNull()
    fireEvent.click(inDialog('Finished…'))
    expect(within(dialog()).getByText('Order stopped 9:10 AM by Dr Sample Rao')).toBeTruthy()
    // The order's own volume is not offered for a bottle taken down.
    expect(within(dialog()).queryByRole('button', { name: /the whole bottle/ })).toBeNull()
  })

  it('does the same for a bottle the whole chart does not hold yet, started and stopped since it was read (W4)', async () => {
    const whole = ivBedside(ivMar('2026-11-29 06:00', { '06:00': cell('2026-11-29 06:00', null, { state: 'due', window_to: '2026-11-29 13:00' }) }), [])
    showChart(whole)
    await cellButton(/^6 AM: Due/)
    stopComesWithTheLook(whole)
    fireEvent.click(await cellButton(/^6 AM: Running/))
    expect(within(dialog()).getByText('Order stopped 9:10 AM by Dr Sample Rao')).toBeTruthy()
    expect(inDialog('Finished…')).toBeTruthy()
    expect(within(dialog()).queryByRole('button', { name: 'Change rate…' })).toBeNull()
  })

  it('takes back an end with the intake entry its maker made that day only once asked, from the bottle’s window (R2)', async () => {
    const ended = bottle({ ended_at: '2026-11-29 08:00', ender: NURSE, volume_ml: 1500, intake_id: 31, end_removable: true, end_takes_intake: true })
    showChart(ivBedside(ivMar('2026-11-29 09:00', { '06:00': six({ doses: [ended] }) }), [chartBottle({ ended_at: '2026-11-29 08:00' })]))
    fireEvent.click(await cellButton(/^6 AM: /))
    fireEvent.click(inDialog('Take back the end'))
    const question = await screen.findByRole('alertdialog', { name: 'Its 1,500 ml is on the intake: take that off too?' })
    del.mockResolvedValue({ data: ivBedside(ivMar('2026-11-29 09:01', { '06:00': six() })) })
    fireEvent.click(within(question).getByRole('button', { name: 'Take back the end and the intake' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith(END, { data: { with_intake: true } }))
  })

  it('says a running bottle in the plain list when the medicine chart could not be worked out, and finishes it from the chart’s own list', async () => {
    const chart = ivBedside(ivMar('2026-11-29 09:00', { '06:00': six() }))
    chart.mar = null
    showChart(chart)
    expect(await screen.findByText('The medicine chart could not be worked out. Refresh; if it stays, tell the office.')).toBeTruthy()
    // With no medicine chart the server's clock is not known here, so the bottle's day may be said with its time.
    const line = /^Running since (.+ )?6:05 AM · 100 ml\/hr · Sample Nurse$/
    expect(screen.getByText(line)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Finished…' }))
    expect(within(dialog()).getByText(line)).toBeTruthy()
    post.mockResolvedValue({ data: { ...chart, orders: chart.orders.map((o) => ({ ...o, doses: [chartBottle({ ended_at: '2026-11-29 09:01' })] })) } })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(END, {}))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Finished…' })).toBeNull())
  })

  it('lists a stopped order’s bottle still running apart when its row is not on the day shown', async () => {
    const mar = bdMar('2026-11-29 09:30')
    const chart = bedside(mar)
    chart.orders.push({ ...chartOrder(saline({ id: 2, stopped_at: '2026-11-28 15:10', stopper: { id: 2, name: 'Dr Sample Rao' } })), infusion: 'fluid', stopper: { id: 2, name: 'Dr Sample Rao' }, doses: [chartBottle({ id: 80, given_at: '2026-11-28 09:00' })] })
    showChart(chart)
    const strip = await screen.findByRole('region', { name: 'Stopped while a bottle runs' })
    expect(within(strip).getByText('Running since yesterday 9:00 AM · 100 ml/hr · Sample Nurse · Order stopped yesterday 3:10 PM by Dr Sample Rao: take it down, then record Finished')).toBeTruthy()
    fireEvent.click(within(strip).getByRole('button', { name: 'Finished…' }))
    expect(inDialog('Record Finished')).toBeTruthy()
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Record Finished'))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/chart/doses/80/end', {}))
  })
})

describe('insulin on the medicine chart (owner answer 6, A14, A16)', () => {
  const SUGAR = '/ipd/admissions/5/chart/sugar'

  it('takes the sugar reading an insulin was given for, saved with it on the sugar round; without one, a plain dose', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Sample glargine', dose: '10 units', route: 'SC', insulin: true, instructions: 'Sample: hold if GRBS below 100' })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    // The doctor's note in full, as written.
    expect(within(dialog()).getByText('Sample: hold if GRBS below 100')).toBeTruthy()
    fireEvent.click(inDialog('Given now'))
    expect(within(dialog()).getByRole('group', { name: 'The sugar reading this dose is for (optional)' })).toBeTruthy()
    fireEvent.change(within(dialog()).getByLabelText('GRBS (mg/dL)'), { target: { value: '286' } })
    fireEvent.click(within(within(dialog()).getByRole('group', { name: 'Urine sugar' })).getByRole('button', { name: '++' }))
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0]).toEqual([SUGAR, { blood_sugar: 286, urine_sugar: '++', insulin: { order_id: 1, status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29' } }])
  })

  it('records the dose alone when no reading is typed', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Sample glargine', dose: '10 units', route: 'SC', insulin: true })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Given now'))
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Record as given now'))
    await waitFor(() => expect(post).toHaveBeenCalledWith(DOSES, { status: 'given', remarks: null, slot: '10:00', slot_on: '2026-11-29' }))
  })

  it('keeps the reading when the insulin is refused: "Save the reading only" sends it alone', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Sample glargine', dose: '10 units', insulin: true })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Given now'))
    fireEvent.change(within(dialog()).getByLabelText('GRBS (mg/dL)'), { target: { value: '286' } })
    post.mockRejectedValueOnce(refusal({ 'insulin.given_at': 'The 10 AM dose of 29 Nov is past. If it was given, enter the time it was given.' }))
    fireEvent.click(inDialog('Record as given now'))
    expect(await within(dialog()).findByText('The 10 AM dose of 29 Nov is past. If it was given, enter the time it was given.')).toBeTruthy()
    post.mockResolvedValueOnce({ data: bedside(bdMar('2026-11-29 09:32')) })
    fireEvent.click(inDialog('Save the reading only'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2))
    expect(post.mock.calls[1]).toEqual([SUGAR, { blood_sugar: 286 }])
  })

  it('shows the doctor’s note in full for a dose decided at each time, and offers "Not needed (sugar in range)" only for such a dose', async () => {
    const scale = 'Sample scale: 151-200 4 units, 201-250 6 units'
    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Sample actrapid', dose: null, dose_each_time: true, insulin: true, instructions: scale })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Given now'))
    expect(within(dialog()).getByText('Doctor’s note')).toBeTruthy()
    expect(within(dialog()).getByText(scale)).toBeTruthy()
    // The amount is still the nurse's: nothing is read from the note.
    expect((within(dialog()).getByLabelText(/Amount given/) as HTMLInputElement).value).toBe('')
    fireEvent.click(inDialog('Back'))
    fireEvent.click(inDialog('Not given…'))
    expect(inDialog('Not needed (sugar in range)')).toBeTruthy()
    cleanup()
    get.mockReset()

    showChart(bedside(bdMar('2026-11-29 09:30', {}, { title: 'Inj Sample glargine', dose: '10 units', insulin: true })))
    fireEvent.click(await cellButton(/^10 AM: Due/))
    fireEvent.click(inDialog('Not given…'))
    expect(within(dialog()).queryByRole('button', { name: 'Not needed (sugar in range)' })).toBeNull()
    expect(inDialog('Doctor said hold')).toBeTruthy()
  })
})

describe('the order form’s two marks (owner answers 6 and 7)', () => {
  const field = (label: RegExp) => within(dialog()).getByLabelText(label) as HTMLInputElement
  const words = { words: [{ key: 'stat', label: 'STAT', frequency: 'STAT', ticks: [], stat: true }] }

  it('asks whether a medicine is given as an infusion and whether it is insulin, never guessed from its name, and sends both', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, words)), { canOrder: true, userId: 2 })
    fireEvent.click(await screen.findByRole('button', { name: '+ New order' }))
    fireEvent.change(field(/^Medicine/), { target: { value: 'Inj Sample insulin drip' } })
    const insulin = within(dialog()).getByRole('checkbox', { name: /Insulin \(shows on the diabetic chart\)/ }) as HTMLInputElement
    expect(insulin.checked).toBe(false)
    expect(within(dialog()).queryAllByRole('button', { name: /IV fluid|A medicine run in/, pressed: true })).toEqual([])
    fireEvent.click(inDialog('STAT: once, now'))
    fireEvent.change(within(dialog()).getByLabelText('Dose'), { target: { value: '50 units in 50 ml' } })
    fireEvent.click(inDialog('A medicine run in'))
    fireEvent.click(insulin)
    // Decided at each time, and an infusion: refused as the server refuses it.
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: /Dose decided at each time/ }))
    fireEvent.click(inDialog('Save order'))
    expect(within(dialog()).getByText('An infusion’s dose is not decided at each time: untick that, write its strength in Dose (for example 50 units in 50 ml), and its rate when each bottle is started.')).toBeTruthy()
    fireEvent.click(within(dialog()).getByRole('checkbox', { name: /Dose decided at each time/ }))
    // Insulin in a bottle of IV fluid: refused too.
    fireEvent.click(inDialog('IV fluid'))
    fireEvent.click(inDialog('Save order'))
    expect(within(dialog()).getByText('An insulin drip is given as a medicine run in: choose that, with its strength in Dose (for example 50 units in 50 ml).')).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(inDialog('A medicine run in'))
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Save order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ title: 'Inj Sample insulin drip', dose: '50 units in 50 ml', stat: true, dose_each_time: false, infusion: 'drug', insulin: true })
  })

  it('lets a telephone order carry the marks, as the doctor gave them', async () => {
    showChart(bedside(bdMar('2026-11-29 09:30', {}, {}, words)))
    fireEvent.click(await screen.findByRole('button', { name: '+ Telephone order (T.O.)' }))
    fireEvent.change(within(dialog()).getByLabelText(/From the doctor/), { target: { value: '2' } })
    fireEvent.change(field(/^Medicine/), { target: { value: 'IVF Sample RL 500 ml' } })
    fireEvent.click(inDialog('STAT: once, now'))
    fireEvent.click(inDialog('IV fluid'))
    post.mockResolvedValue({ data: bedside(bdMar('2026-11-29 09:31')) })
    fireEvent.click(inDialog('Save telephone order'))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ infusion: 'fluid', insulin: false, telephone_doctor_id: 2 })
  })
})

describe('the bottles’ buttons on a phone', () => {
  it('gives Finished under a row, the bottle’s buttons and the volume chip in its window 44 px or more', async () => {
    showChart(ivBedside(ivMar('2026-11-29 09:00', { '06:00': six() })))
    const short: string[] = []
    const check = (el: Element, name: string) => {
      if (phoneMinHeight(el) < 44) short.push(`${name} (${phoneMinHeight(el)} px)`)
    }
    check(await screen.findByRole('button', { name: 'Finished…' }), 'Finished… under the row')
    fireEvent.click(await cellButton(/^6 AM: Running/))
    check(inDialog('Finished…'), 'Finished… in the window')
    check(inDialog('Change rate…'), 'Change rate… in the window')
    fireEvent.click(inDialog('Finished…'))
    check(inDialog('500 ml (the whole bottle, as ordered)'), 'the volume chip')
    for (const chip of Array.from(dialog().querySelectorAll('.choice-chips .chip'))) check(chip, `${chip.textContent} chip`)
    expect(short).toEqual([])
  })

  it('gives the IV and sugar parts’ buttons, chips and links 44 px or more', async () => {
    const insulin = marOrder({ id: 2, title: 'Inj Sample actrapid', dose: null, route: 'SC', timing: 'prn', ticks: [], frequency: 'SOS', reason_needed: true, dose_each_time: true, insulin: true })
    // A medicine not marked insulin: offered at the sugar round under "Another medicine…", folded away.
    const other = marOrder({ id: 3, title: 'Tab Sample ondansetron 4 mg', dose: '4 mg', route: 'Oral', timing: 'prn', ticks: [], frequency: 'SOS', insulin: false })
    const mar = ivMar('2026-11-29 09:00', { '06:00': six() })
    mar.orders = [...mar.orders, insulin, other]
    const chart = ivBedside(mar)
    const ivRow = {
      dose_id: 70, order_id: 1, title: 'IVF Sample NS 500 ml', dose: '500 ml', route: 'IV', instructions: null, side: 'fluid', started_at: '2026-11-29 06:05', started_by: NURSE, rate: '100 ml/hr', rates: [],
      ended_at: '2026-11-29 08:00', ended_by: NURSE, volume_ml: 500, intake_id: null, remarks: null, removable: true, end_removable: true, intake_addable: true,
    }
    const reading = { at: '2026-11-29 06:00', vital_id: 7, grbs: 286, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: NURSE, insulin: [], removable: true }
    const dmBlock = { since: { item_id: 3, title: 'Type 2 diabetes', since: '2018' }, home: [], conditions: [{ id: 3, title: 'Type 2 diabetes', since: '2018', names_diabetes: true }] }
    get.mockImplementation((url: string) => {
      if (url.endsWith('/chart/iv')) return Promise.resolve({ data: { rows: [ivRow], open: true, now: '2026-11-29 09:00' } })
      if (url.endsWith('/chart/sugar')) return Promise.resolve({ data: { dm: dmBlock, rows: [reading], open: true, now: '2026-11-29 09:00' } })
      return Promise.resolve({ data: url.endsWith('/chart/mar') ? chart.mar : chart })
    })
    render(
      <MemoryRouter initialEntries={['/ipd/5?tab=charts&part=iv']}>
        <IpdCharts admissionId={5} userId={9} canChart canOrder={false} canTelephone usualPart="medicines" caseDoctor={{ id: 2, name: 'Dr Sample Rao' }} />
        <AskHost />
      </MemoryRouter>,
    )
    const short: string[] = []
    const check = (el: Element, name: string) => {
      if (phoneMinHeight(el) < 44) short.push(`${name} (${phoneMinHeight(el)} px)`)
    }
    for (const b of within(await screen.findByRole('list', { name: 'Infusions' })).getAllByRole('button')) check(b, `${b.textContent} on the IV part`)
    const ivLog = await screen.findByRole('table')
    // A phone shows the log as cards.
    ivLog.parentElement!.classList.add('as-cards')
    const logButtons = within(ivLog).getAllByRole('button')
    expect(logButtons.map((b) => b.textContent)).toEqual(['Add to intake…', 'Take back the end', 'Remove'])
    for (const b of logButtons) check(b, `${b.textContent} in the IV log`)

    fireEvent.click(screen.getByRole('button', { name: 'Sugar' }))
    const roundForm = await screen.findByRole('form', { name: 'Sugar round' })
    const formButtons = within(roundForm).getAllByRole('button')
    expect(formButtons.length).toBeGreaterThan(15)
    for (const b of formButtons) check(b, `${b.textContent} on the sugar round`)
    check(within(roundForm).getByText('Another medicine…'), 'Another medicine… on the sugar round')
    const block = (await screen.findByText('From the health summary: diabetes and regular medicines')).closest('details')!
    check(block.querySelector('summary')!, 'the health summary’s fold')
    check(within(block).getByRole('button', { name: 'Not this one' }), 'Not this one')
    const sugarLog = await screen.findByRole('table')
    sugarLog.parentElement!.classList.add('as-cards')
    check(within(sugarLog).getByRole('button', { name: 'Remove' }), 'Remove in the sugar log')
    expect(short).toEqual([])
  })

  it('gives the TPR part’s “try again” for the earlier days, and a day’s Add to intake, 44 px or more', async () => {
    const mar = bdMar('2026-11-29 09:00')
    const notAdded = { dose_id: 70, order_id: 1, title: 'IVF Sample NS 500 ml', why: 'not_added' as const, at: '2026-11-29 08:40', volume_ml: 500 }
    const day: TprDay = { date: '2026-11-29', from: '2026-11-29 08:00', to: '2026-11-29 09:00', whole: false, rows: [], totals: { iv: 0, oral_rt: 0, other_in: 0, intake: 0, output: 0, others: 0, out: 0, balance: 0 }, not_counted: [notAdded] }
    const rounds: Rounds = { day_starts: '08:00', columns: [], days: [day], pain: [], open: true, now: '2026-11-29 09:00', count: 0 }
    const chart = { ...bedside(mar), rounds }
    // The earlier days cannot be read: the part says so, with "try again".
    get.mockImplementation((url: string, config?: { params?: { to?: string } }) => {
      if (url.endsWith('/chart/rounds')) return config?.params?.to ? Promise.reject({ response: undefined }) : Promise.resolve({ data: rounds })
      return Promise.resolve({ data: url.endsWith('/chart/mar') ? chart.mar : chart })
    })
    render(
      <MemoryRouter initialEntries={['/ipd/5?tab=charts&part=vitals']}>
        <IpdCharts admissionId={5} userId={9} canChart canOrder={false} canTelephone usualPart="medicines" caseDoctor={{ id: 2, name: 'Dr Sample Rao' }} />
        <AskHost />
      </MemoryRouter>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Show the days before 29 Nov' }))
    expect(phoneMinHeight(await screen.findByRole('button', { name: 'try again' }))).toBeGreaterThanOrEqual(44)
    const adds = screen.getAllByRole('button', { name: 'Add to intake…' })
    expect(adds.length).toBeGreaterThan(0)
    for (const add of adds) expect(phoneMinHeight(add)).toBeGreaterThanOrEqual(44)
  })
})
