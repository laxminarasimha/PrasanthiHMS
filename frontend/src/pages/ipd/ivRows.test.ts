import { describe, expect, it } from 'vitest'
import { serverMs, serverStamp } from './chartClock'
import {
  bottleFrom,
  endLine,
  infusionLine,
  infusionOrders,
  isInfusion,
  laterStartLine,
  logDays,
  logTime,
  notBefore,
  openBottles,
  ordersFromSheet,
  plainVolume,
  rateEntryLine,
  rateNow,
  rateOf,
  ratesLine,
  runningLine,
  startCells,
  startChoiceLabel,
  stillRunningWords,
  stoppedLine,
  takeBackQuestion,
  typedWhileRunning,
} from './ivRows'
import type { ChartDose, ChartFluid, ChartOrder } from './marGrid'
import type { Mar, MarCell, MarDose } from './marTypes'
import type { InfusionRow } from './nursingTypes'

// Made-up staff, patients and fluids; every time is the server's own, as a string.
const plus = (stamp: string, minutes: number) => serverStamp(serverMs(stamp) + minutes * 60000)
const ms = serverMs
const A = { id: 9, name: 'Sample Nurse A' }
const B = { id: 4, name: 'Sample Nurse B' }

const chartDose = (over: Partial<ChartDose> = {}): ChartDose => ({ id: 70, given_at: '2026-11-29 06:05', status: 'given', remarks: null, giver: A, given_by: 9, created_at: '2026-11-29T00:35:00.000000Z', rate: '100 ml/hr', ended_at: null, ...over })
const chartOrder = (over: Partial<ChartOrder> = {}): ChartOrder => ({
  id: 1,
  kind: 'medicine',
  title: 'IVF Sample NS 500 ml',
  dose: '500 ml',
  route: 'IV',
  frequency: 'TDS',
  instructions: null,
  started_at: '2026-11-28 09:00',
  stopped_at: null,
  orderer: { id: 2, name: 'Dr Sample Rao' },
  stopper: null,
  doses: [],
  infusion: 'fluid',
  ...over,
})
/** A TDS cell as the server sends it: due from an hour before, overdue an hour after, reached from three hours before. */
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
const marOf = (cells: Record<string, MarCell>, more: Partial<Mar> = {}): Mar => ({
  now: '2026-11-29 11:00',
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns: ['06:00', '14:00', '22:00'],
  orders: [],
  days: [{ date: '2026-11-29', rows: [{ order_id: 1, cells, stat: null, prn: [], other: [] }] }],
  words: [],
  doctors: [],
  ...more,
})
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
  removable: false,
  end_removable: false,
  intake_addable: false,
  ...over,
})

describe('a rate, as the nurse sets it', () => {
  it('is a number and its unit, never worked out, and a typed 0 or nonsense is none', () => {
    expect(rateOf('100', 'ml/hr')).toBe('100 ml/hr')
    expect(rateOf(' 20 ', 'drops/min')).toBe('20 drops/min')
    expect(rateOf('2.5', 'ml/hr')).toBe('2.5 ml/hr')
    expect([rateOf('0', 'ml/hr'), rateOf('', 'ml/hr'), rateOf('100', ''), rateOf('fast', 'ml/hr'), rateOf('12345', 'ml/hr'), rateOf('1.234', 'ml/hr')]).toEqual([null, null, null, null, null, null])
  })

  it('is now the latest change, or the rate it was started at', () => {
    expect(rateNow({ rate: '100 ml/hr', rates: [] })).toBe('100 ml/hr')
    expect(rateNow({ rate: '100 ml/hr', rates: [{ rate: '60 ml/hr' }, { rate: '40 ml/hr' }] })).toBe('40 ml/hr')
    expect(rateNow({ rate: null })).toBeNull()
  })

  it('keeps an end or a later change from going before the last change, or before the start when there is none (B3)', () => {
    expect(notBefore({ given_at: '2026-11-29 06:05', rates: [] })).toBe('2026-11-29 06:05')
    expect(notBefore({ given_at: '2026-11-29 06:05' })).toBe('2026-11-29 06:05')
    expect(notBefore({ given_at: '2026-11-29 06:05', rates: [{ rate: '60 ml/hr', at: '2026-11-29 09:00' }, { rate: '40 ml/hr', at: '2026-11-29 11:00' }] })).toBe('2026-11-29 11:00')
    expect(notBefore({ given_at: '2026-11-28 22:05', rates: [{ rate: '60 ml/hr', changed_at: '2026-11-29 01:00' }] })).toBe('2026-11-29 01:00')
  })

  it('reads every rate a bottle ran at in the log, and a change on its own for its removal', () => {
    expect(ratesLine(row(), '2026-11-29')).toBe('100 ml/hr from 6:05 AM')
    expect(ratesLine(row({ rates: [{ id: 3, at: '2026-11-29 11:00', rate: '60 ml/hr', by: B, removable: true }] }), '2026-11-29')).toBe('100 ml/hr from 6:05 AM · 60 ml/hr from 11:00 AM (Sample Nurse B)')
    expect(ratesLine(row({ rate: null }), '2026-11-29')).toBe('Rate not written')
    expect(rateEntryLine({ rate: '60 ml/hr', at: '2026-11-28 23:00' }, '2026-11-29')).toBe('60 ml/hr from yesterday 11:00 PM')
  })
})

describe('a running bottle in words', () => {
  it('says since when, at what rate and who started it; once changed, its rate now and how it started', () => {
    expect(runningLine({ given_at: '2026-11-29 06:05', giver: A, rate: '100 ml/hr' }, '2026-11-29')).toBe('Running since 6:05 AM · 100 ml/hr · Sample Nurse A')
    expect(runningLine({ given_at: '2026-11-29 06:05', giver: null, rate: null }, '2026-11-29')).toBe('Running since 6:05 AM')
    const changed = { given_at: '2026-11-29 06:05', giver: A, rate: '100 ml/hr', rates: [{ rate: '60 ml/hr', changed_at: '2026-11-29 11:00' }] }
    expect(runningLine(changed, '2026-11-29')).toBe('Running · 60 ml/hr since 11:00 AM · started 6:05 AM at 100 ml/hr · Sample Nurse A')
    expect(runningLine({ given_at: '2026-11-28 22:05', rate: '80 ml/hr', rates: [{ rate: '60 ml/hr', at: '2026-11-29 01:00' }] }, '2026-11-29')).toBe('Running · 60 ml/hr since 1:00 AM · started yesterday 10:05 PM at 80 ml/hr')
  })

  it('says a stopped order, and an older bottle left open when a later one was started', () => {
    expect(stoppedLine({ stopped_at: '2026-11-29 15:10', stopper: { id: 2, name: 'Dr Sample Rao' } }, '2026-11-29')).toBe('Order stopped 3:10 PM by Dr Sample Rao')
    expect(stoppedLine({ stopped_at: null, stopper: null }, '2026-11-29')).toBeNull()
    const order = chartOrder({ doses: [chartDose(), chartDose({ id: 71, given_at: '2026-11-29 14:10' })] })
    expect(laterStartLine(order, { id: 70, given_at: '2026-11-29 06:05' }, '2026-11-29')).toBe('No end recorded · a later bottle started 2:10 PM')
    expect(laterStartLine(order, { id: 71, given_at: '2026-11-29 14:10' }, '2026-11-29')).toBeNull()
  })

  it('tells the medicine chart, once an order is stopped, that its bottle still runs until Finished (A4)', () => {
    expect(stillRunningWords([{ given_at: '2026-11-29 09:00' }], '2026-11-29')).toBe('A bottle of this is still running since 9:00 AM; it shows on the Ward view and To do until it is recorded as finished.')
    expect(stillRunningWords([{ given_at: '2026-11-28 22:00' }, { given_at: '2026-11-29 09:00' }], '2026-11-29')).toBe(
      '2 bottles of this are still running (since yesterday 10:00 PM and 9:00 AM); they show on the Ward view and To do until each is recorded as finished.',
    )
    expect(stillRunningWords([], '2026-11-29')).toBeNull()
  })
})

describe('which orders and bottles are on the IV chart', () => {
  it('takes only orders the doctor marked as given as an infusion, never read from the name or route', () => {
    const orders = [chartOrder(), chartOrder({ id: 2, infusion: 'drug', title: 'Inj Sample paracetamol infusion' }), chartOrder({ id: 3, infusion: null, title: 'IVF Sample RL 500 ml' }), chartOrder({ id: 4, kind: 'instruction', infusion: 'fluid' })]
    expect(infusionOrders(orders).map((o) => o.id)).toEqual([1, 2])
    expect([isInfusion({ infusion: 'fluid' }), isInfusion({ kind: 'medicine', infusion: 'drug' }), isInfusion({ infusion: null }), isInfusion({ kind: 'instruction', infusion: 'fluid' })]).toEqual([true, true, false, false])
  })

  it('lists the bottles of an order still recorded as running, oldest first, and none of a plain medicine', () => {
    const order = chartOrder({ doses: [chartDose({ id: 72, given_at: '2026-11-29 14:10' }), chartDose({ id: 71, given_at: '2026-11-29 06:05', ended_at: '2026-11-29 10:30' }), chartDose({ id: 70, given_at: '2026-11-28 22:05' }), chartDose({ id: 73, status: 'held' })] })
    expect(openBottles(order).map((d) => d.id)).toEqual([70, 72])
    // A medicine's doses have no end either, but they are not bottles.
    expect(openBottles({ ...order, infusion: null })).toEqual([])
    // A server a release behind sends no end at all: nothing reads as running.
    expect(openBottles(chartOrder({ doses: [{ ...chartDose(), ended_at: undefined }] }))).toEqual([])
  })
})

describe('the running list as the IV sheet last read it (W5)', () => {
  const DR = { id: 2, name: 'Dr Sample Rao' }
  const orders = [chartOrder({ doses: [chartDose()] }), chartOrder({ id: 2, title: 'IVF Sample RL 500 ml', frequency: 'continuous', doses: [chartDose({ id: 75 })] }), chartOrder({ id: 3, infusion: null, title: 'Inj Sample 1 g' })]

  it('takes each infusion order’s bottles from the sheet’s rows, its words from the chart; an order with no row has none', () => {
    const rows = [row({ ended_at: '2026-11-29 10:30', ended_by: B, volume_ml: 300, intake_id: 12 }), row({ dose_id: 71, started_at: '2026-11-29 10:35', started_by: B, rate: '80 ml/hr', rates: [{ id: 4, at: '2026-11-29 10:50', rate: '60 ml/hr', by: B, removable: true }] })]
    const listed = ordersFromSheet(orders, rows)
    expect(listed.map((o) => [o.id, o.frequency, openBottles(o).map((d) => d.id)])).toEqual([
      [1, 'TDS', [71]],
      [2, 'continuous', []],
    ])
    const [running] = openBottles(listed[0])
    expect(runningLine(running, '2026-11-29')).toBe('Running · 60 ml/hr since 10:50 AM · started 10:35 AM at 80 ml/hr · Sample Nurse B')
    expect(laterStartLine(listed[0], { id: 70, given_at: '2026-11-29 06:05' }, '2026-11-29')).toBe('No end recorded · a later bottle started 10:35 AM')
  })

  it('takes a stop from the sheet when the chart has not heard of it, and never undoes the chart’s own', () => {
    const stopped = ordersFromSheet(orders, [row({ order_stopped: { at: '2026-11-29 10:40', by: DR } })])
    expect(stoppedLine(stopped[0], '2026-11-29')).toBe('Order stopped 10:40 AM by Dr Sample Rao')
    const chartStop = [chartOrder({ stopped_at: '2026-11-29 09:00', stopper: DR, doses: [chartDose()] })]
    expect(stoppedLine(ordersFromSheet(chartStop, [row()])[0], '2026-11-29')).toBe('Order stopped 9:00 AM by Dr Sample Rao')
  })

  it('adds an order the chart does not hold yet from its rows, once one of them runs', () => {
    const fresh = row({ dose_id: 90, order_id: 9, title: 'Inj Sample insulin drip', dose: '50 units in 50 ml', side: 'drug', insulin: true, started_at: '2026-11-29 10:45', rate: '5 ml/hr' })
    const listed = ordersFromSheet(orders, [row(), fresh])
    expect(listed.map((o) => o.id)).toEqual([1, 2, 9])
    expect(listed[2]).toMatchObject({ kind: 'medicine', title: 'Inj Sample insulin drip', dose: '50 units in 50 ml', infusion: 'drug', insulin: true, stopped_at: null })
    expect(openBottles(listed[2]).map((d) => d.id)).toEqual([90])
    expect(ordersFromSheet(orders, [row(), { ...fresh, ended_at: '2026-11-29 10:55' }]).map((o) => o.id)).toEqual([1, 2])
  })
})

describe('a start of a timed bottle, or an insulin at a sugar round, that two times can take (A5)', () => {
  it('finds the times a start may go in now, within their reach and window, never one stopped before', () => {
    const mar = marOf({ '06:00': cell('2026-11-29 06:00', { state: 'overdue' }), '14:00': cell('2026-11-29 14:00'), '22:00': cell('2026-11-29 22:00') })
    expect(startCells(mar, 1, ms('2026-11-29 11:00')).map((c) => c.slot)).toEqual(['06:00', '14:00'])
    expect(startCells(mar, 1, ms('2026-11-29 08:00')).map((c) => c.slot)).toEqual(['06:00'])
    expect(startCells(mar, 2, ms('2026-11-29 11:00'))).toEqual([])
    expect(startCells(null, 1, ms('2026-11-29 11:00'))).toEqual([])
    const stopped = marOf({ '06:00': cell('2026-11-29 06:00', { state: 'overdue' }), '14:00': cell('2026-11-29 14:00', { state: 'stopped', chase_until: null }) })
    expect(startCells(stopped, 1, ms('2026-11-29 11:00')).map((c) => c.slot)).toEqual(['06:00'])
  })

  it('names each of the two in words, neither chosen: early, a replacement, overdue, held off', () => {
    const today = '2026-11-29'
    const at = ms('2026-11-29 11:00')
    const two = { day: today, slot: '14:00', cell: cell('2026-11-29 14:00') }
    expect(startChoiceLabel(two, at, today)).toBe('The 2 PM bottle, started early (2 PM is then done)')
    expect(startChoiceLabel(two, at, today, 'dose')).toBe('The 2 PM dose, given early (2 PM is then done)')
    const six = (over: Partial<MarCell>) => ({ day: today, slot: '06:00', cell: cell('2026-11-29 06:00', over) })
    const given: MarDose = { id: 5, given_at: '2026-11-29 06:05', status: 'given', remarks: null, dose_given: null, slot: '06:00', slot_on: today, placed: false, giver: A, given_by: 9, created_at: '2026-11-29 06:05', removable: false }
    expect(startChoiceLabel(six({ state: 'done', chase_until: null, doses: [given] }), at, today)).toBe('Another bottle for the 6 AM time (a replacement, or a second line)')
    expect(startChoiceLabel(six({ state: 'done', chase_until: null, doses: [given] }), at, today, 'dose')).toBe('Another dose for the 6 AM time (a second dose)')
    expect(startChoiceLabel(six({ state: 'overdue' }), at, today)).toBe('The 6 AM bottle (overdue)')
    expect(startChoiceLabel(six({ state: 'covered', chase_until: null, running: true }), at, today)).toBe('The 6 AM bottle (not asked: a bottle was running)')
    expect(startChoiceLabel(six({ state: 'covered', chase_until: null }), at, today, 'dose')).toBe('The 6 AM dose (not asked: covered by a nearby dose)')
    expect(startChoiceLabel({ day: '2026-11-28', slot: '22:00', cell: cell('2026-11-28 22:00', { state: 'overdue', chase_until: null }) }, at, today)).toBe('The 10 PM bottle of 28 Nov (overdue)')
    expect(startChoiceLabel({ day: '2026-11-28', slot: '22:00', cell: cell('2026-11-28 22:00', { state: 'due' }) }, ms('2026-11-28 21:30'), '2026-11-28')).toBe('The 10 PM bottle')
  })
})

describe('Finished, and the intake', () => {
  it('offers the order’s own volume only when it is plainly one, never worked out', () => {
    expect([plainVolume('500 ml'), plainVolume(' 1000ML '), plainVolume('350 ml')]).toEqual([500, 1000, 350])
    expect([plainVolume('1 g in 100 ml'), plainVolume('50 units in 50 ml'), plainVolume('0 ml'), plainVolume(null), plainVolume('20000 ml')]).toEqual([null, null, null, null, null])
  })

  it('lists a hand-typed IV or blood intake recorded while the bottle ran, which may be this bottle (A8), never one from a bottle', () => {
    const fluid = (over: Partial<ChartFluid>): ChartFluid => ({ id: 1, recorded_at: '2026-11-29 08:00', direction: 'in', kind: 'IV fluid', amount_ml: 500, notes: null, recorder: A, recorded_by: 9, created_at: '2026-11-29T02:30:00Z', ...over })
    const fluids = [
      fluid({ id: 1, recorded_at: '2026-11-29 14:05' }),
      fluid({ id: 2, recorded_at: '2026-11-29 09:00', kind: 'Blood', amount_ml: 350, recorder: B }),
      fluid({ id: 3, recorded_at: '2026-11-29 08:30', kind: 'Oral', amount_ml: 200 }),
      fluid({ id: 4, recorded_at: '2026-11-29 05:00' }),
      fluid({ id: 5, recorded_at: '2026-11-29 10:00', direction: 'out', kind: 'Urine' }),
      fluid({ id: 6, recorded_at: '2026-11-29 11:00', admission_dose_id: 60 }),
    ]
    expect(typedWhileRunning(fluids, '2026-11-29 06:05', null, '2026-11-29')).toEqual([
      'Blood 350 ml typed at 9:00 AM by Sample Nurse B: if that was this bottle, do not add it',
      'IV fluid 500 ml typed at 2:05 PM by Sample Nurse A: if that was this bottle, do not add it',
    ])
    expect(typedWhileRunning(fluids, '2026-11-29 06:05', '2026-11-29 12:00', '2026-11-29')).toEqual(['Blood 350 ml typed at 9:00 AM by Sample Nurse B: if that was this bottle, do not add it'])
    expect(typedWhileRunning([], '2026-11-29 06:05', null, '2026-11-29')).toEqual([])
  })

  it('says a bottle’s end, its volume and whether it is on the intake; a closed case’s bottle with no end is "End not recorded"', () => {
    expect(endLine(row(), '2026-11-29', true)).toBe('Running')
    expect(endLine(row(), '2026-11-29', false)).toBe('End not recorded')
    expect(endLine(row({ ended_at: '2026-11-29 10:30', ended_by: B, volume_ml: 300, intake_id: 12 }), '2026-11-29', true)).toBe('Ended 10:30 AM by Sample Nurse B · 300 ml (added to intake)')
    expect(endLine(row({ ended_at: '2026-11-29 10:30', ended_by: B, volume_ml: 300 }), '2026-11-29', true)).toBe('Ended 10:30 AM by Sample Nurse B · 300 ml (not on the intake)')
    expect(endLine(row({ ended_at: '2026-11-28 23:50', ended_by: null }), '2026-11-29', true)).toBe('Ended yesterday 11:50 PM · volume not recorded')
  })
})

describe('the IV log', () => {
  it('lays the bottles out by the day each was started, newest day first, oldest first within it', () => {
    const rows = [row({ dose_id: 3, started_at: '2026-11-29 06:05' }), row({ dose_id: 1, started_at: '2026-11-28 22:05' }), row({ dose_id: 2, started_at: '2026-11-29 01:00' })]
    expect(logDays(rows).map((d) => [d.date, d.rows.map((r) => r.dose_id)])).toEqual([
      ['2026-11-29', [2, 3]],
      ['2026-11-28', [1]],
    ])
    expect(logDays([])).toEqual([])
  })

  it('names an order as its line reads, and a time with its day when not today', () => {
    expect(infusionLine({ title: 'IVF Sample NS 500 ml', dose: '500 ml', route: 'IV' })).toBe('IVF Sample NS 500 ml · 500 ml · IV')
    expect(infusionLine({ title: 'Inj Sample', dose: null, route: null })).toBe('Inj Sample')
    expect(logTime('2026-11-29 06:05', '2026-11-29')).toBe('6:05 AM')
    expect(logTime('2026-11-28 22:05', '2026-11-29')).toBe('28 Nov 10:05 PM')
  })
})

describe('a bottle as the window shows it', () => {
  const order = chartOrder({ doses: [chartDose({ intake: { id: 12, admission_dose_id: 70 }, ended_at: '2026-11-29 10:30', ender: B, volume_ml: 300, rates: [{ id: 3, admission_dose_id: 70, changed_at: '2026-11-29 09:00', rate: '60 ml/hr', changed_by: 4, changer: B }] })] })

  it('takes the medicine chart’s entry, which says what this login may do with it', () => {
    const entry: MarDose = { id: 70, given_at: '2026-11-29 06:05', status: 'given', remarks: null, dose_given: null, slot: '06:00', slot_on: '2026-11-29', placed: false, giver: A, given_by: 9, created_at: '2026-11-29 06:05', removable: false, rate: '100 ml/hr', rates: [{ id: 3, at: '2026-11-29 09:00', rate: '60 ml/hr', by: B, removable: true }], ended_at: null, ender: null, volume_ml: null, intake_id: null, end_removable: false, intake_addable: false }
    const mar = marOf({ '06:00': cell('2026-11-29 06:00', { state: 'done', doses: [entry] }) })
    const bottle = bottleFrom([order], mar, 70)
    expect(bottle).toMatchObject({ id: 70, orderId: 1, ended_at: null, rates: [{ id: 3, rate: '60 ml/hr', removable: true }] })
  })

  it('takes the bottle as the chart has it when the chart’s two days do not hold it, and what may be done from the IV sheet’s row only while the two agree', () => {
    // The row says what the chart says (ended at 10:30, its 300 ml on the intake): its permissions stand.
    const agreeing = bottleFrom([order], null, 70, [row({ ended_at: '2026-11-29 10:30', volume_ml: 300, intake_id: 12, end_removable: true, intake_addable: false })])
    expect(agreeing).toMatchObject({ id: 70, orderId: 1, ended_at: '2026-11-29 10:30', volume_ml: 300, intake_id: 12, end_removable: true, intake_addable: false })
    // An older row, before the volume was added: never "Add to intake" on a volume the chart has added, nor its take-back.
    const older = bottleFrom([order], null, 70, [row({ ended_at: '2026-11-29 10:30', volume_ml: 300, end_removable: true, intake_addable: true })])
    expect(older).toMatchObject({ id: 70, ended_at: '2026-11-29 10:30', intake_id: 12, end_removable: false, intake_addable: false })
    // An older row that has the bottle ended, where the chart has the end taken back: the chart's running bottle.
    const runningAgain = chartOrder({ doses: [chartDose()] })
    expect(bottleFrom([runningAgain], null, 70, [row({ ended_at: '2026-11-29 10:30', volume_ml: 300, end_removable: true, intake_addable: true })])).toMatchObject({ ended_at: null, end_removable: false, intake_addable: false })
    // An order the chart does not hold yet: the row as it is.
    expect(bottleFrom([], null, 70, [row({ ended_at: '2026-11-29 10:30', volume_ml: 300, end_removable: true, intake_addable: true })])).toMatchObject({ ended_at: '2026-11-29 10:30', end_removable: true, intake_addable: true })
  })

  it('takes the IV sheet’s row first when its look is newer than the chart, as the IV part’s list then shows it (W5)', () => {
    const entry: MarDose = { id: 70, given_at: '2026-11-29 06:05', status: 'given', remarks: null, dose_given: null, slot: '06:00', slot_on: '2026-11-29', placed: false, giver: A, given_by: 9, created_at: '2026-11-29 06:05', removable: false, rate: '100 ml/hr', rates: [], ended_at: null, ender: null, volume_ml: null, intake_id: null, end_removable: false, intake_addable: false }
    const mar = marOf({ '06:00': cell('2026-11-29 06:00', { state: 'done', doses: [entry] }) })
    const looked = [row({ rates: [{ id: 4, at: '2026-11-29 10:30', rate: '60 ml/hr', by: B, removable: false }] })]
    expect(bottleFrom([order], mar, 70, looked)?.rates).toEqual([])
    expect(bottleFrom([order], mar, 70, looked, true, true)).toMatchObject({ id: 70, orderId: 1, given_at: '2026-11-29 06:05', rate: '100 ml/hr', rates: [{ id: 4, at: '2026-11-29 10:30', rate: '60 ml/hr', by: B, removable: false }] })
    // A bottle the sheet does not hold: as before.
    expect(bottleFrom([order], mar, 70, [], true, true)?.given_at).toBe('2026-11-29 06:05')
  })

  it('says when taking the end back takes its intake entry too, from the chart’s entry or the sheet’s row, and asks it so (R2)', () => {
    const entry: MarDose = { id: 70, given_at: '2026-11-29 06:05', status: 'given', remarks: null, dose_given: null, slot: '06:00', slot_on: '2026-11-29', placed: false, giver: A, given_by: 9, created_at: '2026-11-29 06:05', removable: false, rate: '100 ml/hr', rates: [], ended_at: '2026-11-29 10:30', ender: A, volume_ml: 1500, intake_id: 12, end_removable: true, end_takes_intake: true, intake_addable: false }
    expect(bottleFrom([order], marOf({ '06:00': cell('2026-11-29 06:00', { state: 'done', doses: [entry] }) }), 70)?.end_takes_intake).toBe(true)
    expect(bottleFrom([order], null, 70, [row({ ended_at: '2026-11-29 10:30', volume_ml: 1500, intake_id: 12, end_removable: true, end_takes_intake: true })])?.end_takes_intake).toBe(true)
    expect(bottleFrom([order], null, 70, [row({ ended_at: '2026-11-29 10:30', end_removable: true })])?.end_takes_intake).toBe(false)
    expect(bottleFrom([order], null, 70)?.end_takes_intake).toBe(false)

    expect(takeBackQuestion({ volume_ml: 500 })).toEqual({ title: 'Take back this end?', body: 'The bottle reads as running again, and the volume written with its end goes with it. Only if it was recorded by mistake.', yes: 'Take back the end' })
    expect(takeBackQuestion({ volume_ml: 1500, end_takes_intake: true })).toEqual({
      title: 'Its 1,500 ml is on the intake: take that off too?',
      body: 'The end is taken back, and its entry comes off the TPR and I/O chart with it. The bottle reads as running again. Only if they were recorded by mistake.',
      yes: 'Take back the end and the intake',
    })
    expect(takeBackQuestion({ volume_ml: null, end_takes_intake: true }).title).toBe('Its volume is on the intake: take that off too?')
  })

  it('else reads the chart’s own list, offering nothing it cannot tell: no end taken back, the intake only while the stay is open', () => {
    expect(bottleFrom([order], null, 70)).toMatchObject({ id: 70, orderId: 1, rate: '100 ml/hr', ended_at: '2026-11-29 10:30', ender: B, volume_ml: 300, intake_id: 12, end_removable: false, intake_addable: false })
    expect(bottleFrom([order], null, 70)?.rates).toEqual([{ id: 3, at: '2026-11-29 09:00', rate: '60 ml/hr', by: B, removable: false }])
    const notAdded = chartOrder({ doses: [chartDose({ ended_at: '2026-11-29 10:30' })] })
    expect(bottleFrom([notAdded], null, 70)?.intake_addable).toBe(true)
    expect(bottleFrom([notAdded], null, 70, [], false)?.intake_addable).toBe(false)
    expect(bottleFrom([notAdded], null, 99)).toBeNull()
  })
})
