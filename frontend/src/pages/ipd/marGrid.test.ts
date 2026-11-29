import { describe, expect, it } from 'vitest'
import { clockOffset, serverMs, serverStamp } from './chartClock'
import { actionsFor, asking, cellShown, coveredLabel, dayBox, fromYesterday, lastGivenLine, otherOrderLine, rowsOf, stateAt, stayDays, timeBox, unconfirmed, mayConfirm, asNeededLine } from './marGrid'
import type { Mar, MarCell, MarDose, MarOrder, MarRow } from './marTypes'

// Every time here is the server's own clock, as strings: nothing depends on the time zone of the machine running the tests.
const ms = serverMs
const minus = (stamp: string, minutes: number) => serverStamp(ms(stamp) - minutes * 60000)
const plus = (stamp: string, minutes: number) => serverStamp(ms(stamp) + minutes * 60000)

/** A cell as the server sends it: due from an hour before, overdue an hour after, reached from three hours before, chased until `until`. */
const cell = (at: string, until: string | null, over: Partial<MarCell> = {}): MarCell => ({
  slot: at.slice(11, 16),
  at,
  due_from: minus(at, 60),
  late_from: plus(at, 60),
  reach_from: minus(at, 180),
  window_to: until ?? plus(at, 600),
  chase_until: until,
  state: 'upcoming',
  doses: [],
  covered_by: null,
  other_order_dose: null,
  ...over,
})

const dose = (over: Partial<MarDose> = {}): MarDose => ({
  id: 1,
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

const order = (over: Partial<MarOrder> = {}): MarOrder => ({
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

const row = (orderId: number, cells: Record<string, MarCell>, over: Partial<MarRow> = {}): MarRow => ({ order_id: orderId, cells, stat: null, prn: [], other: [], ...over })

const chart = (over: Partial<Mar>): Mar => ({
  now: '2026-11-29 08:00',
  from: '2026-11-28',
  to: '2026-11-29',
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
  orders: [],
  days: [],
  words: [],
  doctors: [],
  ...over,
})

describe('a cell moves only forward by the clock, at the times the server gave', () => {
  const ten = cell('2026-11-29 10:00', '2026-11-29 21:00')

  it('goes from upcoming to due, to overdue, to missed', () => {
    expect(stateAt(ten, ms('2026-11-29 08:59'))).toBe('upcoming')
    expect(stateAt(ten, ms('2026-11-29 09:00'))).toBe('due')
    expect(stateAt(ten, ms('2026-11-29 11:00'))).toBe('overdue')
    expect(stateAt(ten, ms('2026-11-29 21:00'))).toBe('missed')
  })

  it('never moves back, even when this device runs behind the server', () => {
    expect(stateAt({ ...ten, state: 'overdue' }, ms('2026-11-29 08:00'))).toBe('overdue')
    expect(stateAt({ ...ten, state: 'due' }, ms('2026-11-29 08:00'))).toBe('due')
  })

  it('never leaves a recorded, covered, missed or stopped cell, and never moves a cell the server gave no chase time', () => {
    for (const state of ['done', 'not_given', 'covered', 'missed', 'stopped'] as const) expect(stateAt({ ...ten, state }, ms('2026-11-30 12:00'))).toBe(state)
    expect(stateAt({ ...ten, chase_until: null }, ms('2026-11-29 12:00'))).toBe('upcoming')
  })

  it('reads odd times as no move at all, never as an error', () => {
    expect(stateAt({ ...ten, due_from: 'x', late_from: '', chase_until: 'soon' }, ms('2026-11-29 12:00'))).toBe('upcoming')
  })

  it('asks for exactly one QID dose at every minute from 8:55 to 9:05 AM', () => {
    // QID at 6, 10, 2 and 6, as the server answered at 8:50: the 6 AM dose overdue and chased until the 10 AM one falls due.
    const qid = {
      '06:00': cell('2026-11-29 06:00', '2026-11-29 09:00', { state: 'overdue' }),
      '10:00': cell('2026-11-29 10:00', '2026-11-29 13:00'),
      '14:00': cell('2026-11-29 14:00', '2026-11-29 17:00'),
      '18:00': cell('2026-11-29 18:00', '2026-11-30 05:00'),
    }
    for (let minute = 0; minute <= 10; minute++) {
      const now = ms(plus('2026-11-29 08:55', minute))
      const askingNow = Object.values(qid).filter((c) => asking(stateAt(c, now)))
      expect(askingNow.length).toBe(1)
      expect(askingNow[0].slot).toBe(minute < 5 ? '06:00' : '10:00')
    }
  })
})

describe('what a tap on a cell offers', () => {
  const bd = order()
  const ten = cell('2026-11-29 10:00', '2026-11-29 21:00')
  const tenPm = cell('2026-11-29 22:00', '2026-11-30 09:00')

  it('offers nothing before a cell is within reach of its time', () => {
    expect(actionsFor(tenPm, bd, ms('2026-11-29 18:59'))).toEqual({ prompt: null, actions: [], enter: null })
  })

  it('asks "Given early?" before a cell is due, with nothing on Enter', () => {
    expect(actionsFor(tenPm, bd, ms('2026-11-29 20:30'))).toEqual({ prompt: 'Not due until 9 PM. Given early?', actions: ['give_early', 'not_given', 'give_at'], enter: null })
  })

  it('offers Given now first on a due cell, and Enter gives it', () => {
    expect(actionsFor(ten, bd, ms('2026-11-29 09:30'))).toEqual({ prompt: null, actions: ['give_now', 'not_given', 'give_at'], enter: 'give_now' })
  })

  it('asks to check first on an overdue cell, with the time it was given first and nothing on Enter', () => {
    expect(actionsFor(ten, bd, ms('2026-11-29 11:30'))).toEqual({ prompt: 'Nothing recorded since 9 AM. Check whether it was given before giving it.', actions: ['give_at', 'give_now', 'not_given'], enter: null })
  })

  it('says who wrote a STAT not recorded after its late mark, and who took it by telephone', () => {
    const stat = order({ id: 4, timing: 'stat', ticks: [], frequency: 'STAT', started_at: '2026-11-29 10:00', orderer: { id: 9, name: 'Sample Nurse' }, telephone: { doctor: { id: 2, name: 'Dr Sample Rao' }, confirmed_at: null, confirmer: null } })
    const statCell = cell('2026-11-29 10:00', '2026-11-30 10:00', { slot: 'STAT', due_from: '2026-11-29 10:00', late_from: '2026-11-29 10:30', state: 'due' })
    expect(actionsFor(statCell, stat, ms('2026-11-29 10:20')).enter).toBe('give_now')
    expect(actionsFor(statCell, stat, ms('2026-11-29 10:31'))).toEqual({
      prompt: 'STAT ordered 10:00 AM by Dr Sample Rao (T.O. taken by Sample Nurse), not recorded. Check whether it was given before giving it.',
      actions: ['give_at', 'give_now', 'not_given'],
      enter: null,
    })
  })

  it('never offers Given now on a missed cell, nor once its window is over', () => {
    const missed = actionsFor(ten, bd, ms('2026-11-29 21:00'))
    expect(missed).toEqual({ prompt: null, actions: ['give_at', 'not_given'], enter: null })
    expect(actionsFor({ ...ten, state: 'overdue', window_to: '2026-11-29 10:30', chase_until: null }, bd, ms('2026-11-29 11:30')).actions).toEqual(['give_at', 'not_given'])
  })

  it('offers a time the medicine was stopped before only the time a dose was given, up to the stop, and shows it as Stopped', () => {
    const stopped = order({ stopped_at: '2026-11-29 09:40', stopper: { id: 2, name: 'Dr Sample Rao' } })
    const kept = cell('2026-11-29 10:00', null, { state: 'stopped', window_to: '2026-11-29 09:40' })
    expect(actionsFor(kept, stopped, ms('2026-11-29 10:30'))).toEqual({ prompt: 'Stopped at 9:40 AM, before this dose. Record a dose only if it was given before then.', actions: ['give_at'], enter: null })
    // Read on another day, the day of the stop is said.
    expect(actionsFor(kept, stopped, ms('2026-11-30 08:00')).prompt).toBe('Stopped yesterday 9:40 AM, before this dose. Record a dose only if it was given before then.')
    expect(timeBox(kept, ms('2026-11-29 10:30'))).toEqual({ min: '2026-11-29T07:00', max: '2026-11-29T09:40' })
    expect(cellShown(kept, ms('2026-11-29 10:30'))).toMatchObject({ state: 'stopped', word: 'Stopped', by: '', className: 'mar-cell mar-stopped' })
    expect(asking(stateAt(kept, ms('2026-11-29 10:30')))).toBe(false)
  })

  it('says a covered cell is not asked, and offers only a dose recorded anyway', () => {
    const covered = { ...ten, state: 'covered' as const, chase_until: null, covered_by: { dose_id: 3, at: '2026-11-29 08:30', slot: '10:00', slot_on: '2026-11-28' } }
    expect(coveredLabel(covered)).toBe('Covered by the 8:30 AM dose (28 Nov 10 AM dose)')
    expect(actionsFor(covered, bd, ms('2026-11-29 09:30'))).toEqual({ prompt: 'Covered by the 8:30 AM dose (28 Nov 10 AM dose). Not asked.', actions: ['record_anyway'], enter: null })
  })

  it('shows a recorded cell with Remove only where the server allows it, and another dose as the second choice', () => {
    const done = { ...ten, state: 'done' as const, chase_until: null, doses: [dose()] }
    expect(actionsFor(done, bd, ms('2026-11-29 10:30'))).toEqual({ prompt: null, actions: ['record_another'], enter: null })
    expect(actionsFor({ ...done, doses: [dose({ removable: true })] }, bd, ms('2026-11-29 10:30')).actions).toEqual(['remove', 'record_another'])
    expect(cellShown(done, ms('2026-11-29 10:30'))).toMatchObject({ state: 'done', word: 'Given', by: 'SN 10:05 AM' })
  })

  it('keeps the time box within the cell: not before its reach, not after now or its window', () => {
    expect(timeBox(ten, ms('2026-11-29 11:30'))).toEqual({ min: '2026-11-29T07:00', max: '2026-11-29T11:30' })
    expect(timeBox(ten, ms('2026-11-30 08:00'))).toEqual({ min: '2026-11-29T07:00', max: '2026-11-29T21:00' })
  })

  it('keeps an as-needed box within its day, not after now, and not after the order was stopped', () => {
    expect(dayBox('2026-11-29', ms('2026-11-29 12:10'))).toEqual({ min: '2026-11-29T00:00', max: '2026-11-29T12:10' })
    expect(dayBox('2026-11-28', ms('2026-11-29 12:10'))).toEqual({ min: '2026-11-28T00:00', max: '2026-11-28T23:59' })
    expect(dayBox('2026-11-29', ms('2026-11-29 12:10'), undefined, '2026-11-29 12:00')).toEqual({ min: '2026-11-29T00:00', max: '2026-11-29T12:00' })
    expect(dayBox('2026-11-28', ms('2026-11-29 12:10'), undefined, '2026-11-29 12:00').max).toBe('2026-11-28T23:59')
    expect(dayBox('2026-11-29', ms('2026-11-29 12:10'), undefined, 'not a time').max).toBe('2026-11-29T12:10')
  })

  it('warns of the same medicine given under another order, naming a STAT', () => {
    const stat = order({ id: 4, title: 'Inj Ceftriaxone 1g', timing: 'stat' })
    const asked = { ...ten, other_order_dose: { at: '2026-11-29 09:45', order_id: 4, title: 'Inj Ceftriaxone 1g' } }
    expect(otherOrderLine(asked, [bd, stat])).toBe('Given 9:45 AM under Inj Ceftriaxone 1g (STAT): check before giving.')
    expect(otherOrderLine(ten, [bd, stat])).toBeNull()
  })
})

describe('when the medicine was last given', () => {
  it('says when, by whom, how long ago and for which dose, over the whole stay', () => {
    const qid = order({ last_given: { dose_id: 5, at: '2026-11-29 08:55', by: 'Sample Nurse', slot: '06:00', slot_on: '2026-11-29', order_id: 1, other_title: null } })
    expect(lastGivenLine(qid, [qid], ms('2026-11-29 10:05'))).toBe('Last given 8:55 AM by Sample Nurse · 1 h 10 min ago (6 AM dose)')
    const yesterday = order({ last_given: { dose_id: 6, at: '2026-11-29 00:30', by: null, slot: '22:00', slot_on: '2026-11-28', order_id: 1, other_title: null } })
    expect(lastGivenLine(yesterday, [yesterday], ms('2026-11-29 09:00'))).toBe('Last given 12:30 AM · 8 h 30 min ago (28 Nov 10 PM dose)')
    expect(lastGivenLine(order(), [], ms('2026-11-29 09:00'))).toBe('No dose recorded yet')
  })

  it('names another order of the same medicine', () => {
    const stat = order({ id: 4, title: 'Inj Sample 1 g', timing: 'stat' })
    const bd = order({ last_given: { dose_id: 7, at: '2026-11-29 09:45', by: 'Sample Nurse', slot: 'STAT', slot_on: '2026-11-29', order_id: 4, other_title: 'Inj Sample 1 g' } })
    expect(lastGivenLine(bd, [bd, stat], ms('2026-11-29 10:00'))).toBe('Last given 9:45 AM by Sample Nurse · 15 min ago under Inj Sample 1 g (STAT) (STAT dose)')
  })

  it('counts the doses of the last day for a medicine given when needed', () => {
    const sos = order({ timing: 'prn', given_24h: 2, last_given: { dose_id: 8, at: '2026-11-29 14:00', by: 'Sr. Sample', slot: 'PRN', slot_on: '2026-11-29', order_id: 1, other_title: null } })
    expect(asNeededLine(sos, ms('2026-11-29 16:00'))).toBe('Last given 2:00 PM by Sr. Sample · 2 doses in the last 24 h')
  })
})

describe('today’s page holds what is still asked from yesterday', () => {
  it('carries an overdue 10 PM dose past midnight', () => {
    const bd = order()
    const mar = chart({
      now: '2026-11-28 23:50',
      orders: [bd],
      days: [
        { date: '2026-11-28', rows: [row(1, { '10:00': cell('2026-11-28 10:00', null, { state: 'done', doses: [dose({ given_at: '2026-11-28 10:05', slot_on: '2026-11-28' })] }), '22:00': cell('2026-11-28 22:00', '2026-11-29 09:00', { state: 'overdue' }) })] },
        { date: '2026-11-29', rows: [row(1, { '10:00': cell('2026-11-29 10:00', '2026-11-29 21:00'), '22:00': cell('2026-11-29 22:00', '2026-11-30 09:00') })] },
      ],
    })
    const band = fromYesterday(mar, ms('2026-11-29 00:30'))
    expect(band.map((c) => [c.label, c.day, c.state])).toEqual([['Yesterday 10 PM', '2026-11-28', 'overdue']])
    expect(fromYesterday(mar, ms('2026-11-29 09:00'))).toEqual([])
  })

  it('carries a once-a-day dose not recorded yesterday until today’s falls due', () => {
    const od = order({ frequency: 'OD', ticks: ['10:00'] })
    const mar = chart({
      orders: [od],
      days: [
        { date: '2026-11-28', rows: [row(1, { '10:00': cell('2026-11-28 10:00', '2026-11-29 09:00', { state: 'overdue' }) })] },
        { date: '2026-11-29', rows: [row(1, { '10:00': cell('2026-11-29 10:00', '2026-11-30 09:00') })] },
      ],
    })
    expect(fromYesterday(mar, ms('2026-11-29 08:50')).map((c) => c.label)).toEqual(['Yesterday 10 AM'])
    expect(fromYesterday(mar, ms('2026-11-29 09:00'))).toEqual([])
    // Today's dose is then the one asked for.
    expect(stateAt(rowsOf(mar, '2026-11-29')[0].row.cells['10:00'], ms('2026-11-29 09:00'))).toBe('due')
  })

  it('carries a STAT written at 11:30 PM into the morning, held or not recorded, for its 24 hours', () => {
    const stat = order({ id: 3, title: 'Inj Stat Sample', timing: 'stat', ticks: [], started_at: '2026-11-28 23:30' })
    const statCell = (over: Partial<MarCell>) => cell('2026-11-28 23:30', '2026-11-29 23:30', { slot: 'STAT', due_from: '2026-11-28 23:30', late_from: '2026-11-29 00:00', reach_from: '2026-11-28 20:30', window_to: '2026-11-29 23:30', ...over })
    const marWith = (c: MarCell) => chart({ orders: [stat], days: [{ date: '2026-11-28', rows: [row(3, {}, { stat: c })] }, { date: '2026-11-29', rows: [] }] })
    expect(fromYesterday(marWith(statCell({ state: 'overdue' })), ms('2026-11-29 08:00')).map((c) => c.label)).toEqual(['Yesterday 11:30 PM STAT'])
    const held = marWith(statCell({ state: 'not_given', doses: [dose({ status: 'held', remarks: 'Not available on the ward', slot: 'STAT' })] }))
    expect(fromYesterday(held, ms('2026-11-29 08:00')).map((c) => c.state)).toEqual(['not_given'])
    expect(fromYesterday(held, ms('2026-11-29 23:30'))).toEqual([])
  })

  it('never carries a 10 PM the medicine was stopped before', () => {
    const stopped = order({ stopped_at: '2026-11-28 21:30' })
    const mar = chart({ now: '2026-11-29 00:30', orders: [stopped], days: [{ date: '2026-11-28', rows: [row(1, { '22:00': cell('2026-11-28 22:00', null, { state: 'stopped', window_to: '2026-11-28 21:30' }) })] }, { date: '2026-11-29', rows: [] }] })
    expect(fromYesterday(mar, ms('2026-11-29 00:30'))).toEqual([])
  })

  it('holds nothing for a closed case', () => {
    const mar = chart({ open: false, orders: [order()], days: [{ date: '2026-11-28', rows: [row(1, { '22:00': cell('2026-11-28 22:00', null, { state: 'missed' }) })] }] })
    expect(fromYesterday(mar, ms('2026-11-29 00:30'))).toEqual([])
  })
})

describe('the days and orders of the chart', () => {
  it('lists every day of the stay, newest first', () => {
    expect(stayDays(chart({ stay: { from: '2026-11-27', to: '2026-11-29' } }))).toEqual(['2026-11-29', '2026-11-28', '2026-11-27'])
  })

  it('shows each day’s rows in the server’s order of the medicines', () => {
    const stat = order({ id: 3, timing: 'stat' })
    const bd = order({ id: 1 })
    const mar = chart({ orders: [stat, bd], days: [{ date: '2026-11-29', rows: [row(1, {}), row(3, {}), row(99, {})] }] })
    expect(rowsOf(mar, '2026-11-29').map((r) => r.order.id)).toEqual([3, 1])
    expect(rowsOf(mar, '2026-11-20')).toEqual([])
  })

  it('lets only the named doctor confirm a telephone order, and only while they may approve', () => {
    const to = order({ telephone: { doctor: { id: 2, name: 'Dr Sample Rao' }, confirmed_at: null, confirmer: null } })
    const mar = chart({ orders: [to, order({ id: 5 })] })
    expect(unconfirmed(mar).map((o) => o.id)).toEqual([1])
    expect(mayConfirm(to, 2, true)).toBe(true)
    expect(mayConfirm(to, 2, false)).toBe(false)
    expect(mayConfirm(to, 3, true)).toBe(false)
    expect(mayConfirm({ ...to, telephone: { ...to.telephone!, confirmed_at: '2026-11-29 11:00' } }, 2, true)).toBe(false)
  })
})

describe('the server’s clock on this device', () => {
  it('is the server’s now carried forward from when its answer arrived', () => {
    const arrived = 1_000_000
    const offset = clockOffset('2026-11-29 10:00', arrived)
    expect(serverStamp(arrived + offset + 5 * 60000)).toBe('2026-11-29 10:05')
    expect(clockOffset('not a time', arrived)).toBe(0)
  })
})
