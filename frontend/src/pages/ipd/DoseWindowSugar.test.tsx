import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

/** As the chart host sends a write: the chart it answered with, or the server's words. */
const send = async (request: () => Promise<{ data: BedsideChart }>): Promise<Sent> => {
  try {
    return { ok: true, chart: (await request()).data }
  } catch {
    return { ok: false, errors: { _: 'Not saved' }, status: 422 }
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

/** This morning's 10 AM dose, due at 9:30 AM. */
const dueNow = (order: MarOrder = glargine()) => marOf('2026-11-29 09:30', order, { '2026-11-29': { '10:00': cell('2026-11-29 10:00', { state: 'due' }) } })
const TEN: DoseTarget = { kind: 'cell', orderId: 1, day: '2026-11-29', slot: '10:00' }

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
