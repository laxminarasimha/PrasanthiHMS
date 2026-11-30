import { describe, expect, it } from 'vitest'
import { dayLabel, initialsKey, initialsMap, marPrint, marRecorders, OTHER_NOTE, PLACED_NOTE, recorderKey, recorderOf } from './marPrint'
import type { Mar, MarCell, MarDay, MarDose, MarOrder, MarRow, MarState } from './marTypes'

// ---- Made-up answers, in the shapes the server sends ----

const nurse = { id: 8, name: 'Sample Nurse' }
const nandini = { id: 12, name: 'Sample Nandini' }
const doctor = { id: 2, name: 'Dr Sample Rao' }
const COLUMNS = ['06:00', '10:00', '14:00', '18:00', '22:00']

let lastId = 100
const dose = (given_at: string, over: Partial<MarDose> = {}): MarDose => ({
  id: ++lastId,
  given_at,
  status: 'given',
  remarks: null,
  dose_given: null,
  slot: null,
  slot_on: null,
  placed: false,
  giver: nurse,
  given_by: nurse.id,
  created_at: given_at,
  removable: false,
  ...over,
})
/** A box of the chart on a day, holding these entries. */
const cell = (day: string, slot: string, state: MarState, doses: MarDose[] = [], over: Partial<MarCell> = {}): MarCell => ({
  slot,
  at: `${day} ${slot}`,
  due_from: `${day} ${slot}`,
  late_from: `${day} ${slot}`,
  reach_from: `${day} ${slot}`,
  window_to: `${day} ${slot}`,
  chase_until: null,
  state,
  doses,
  covered_by: null,
  other_order_dose: null,
  ...over,
})
/** A dose recorded for a box: its chart time and day. */
const tick = (day: string, slot: string, given_at: string, over: Partial<MarDose> = {}) => dose(given_at, { slot, slot_on: day, ...over })
const order = (id: number, over: Partial<MarOrder> = {}): MarOrder => ({
  id,
  title: `Inj Sample ${id}`,
  dose: '1 g',
  route: 'IV',
  frequency: 'BD',
  instructions: null,
  started_at: '2026-11-27 09:30',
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
  orderer: doctor,
  stopper: null,
  telephone: null,
  ...over,
})
const row = (order_id: number, over: Partial<MarRow> = {}): MarRow => ({ order_id, cells: {}, stat: null, prn: [], other: [], ...over })
const day = (date: string, rows: MarRow[]): MarDay => ({ date, rows })
const record = (orders: MarOrder[], days: MarDay[], columns = COLUMNS): Mar => ({
  now: '2026-11-29 09:00',
  from: days[0].date,
  to: days[days.length - 1].date,
  stay: { from: '2026-11-27', to: '2026-11-29' },
  open: true,
  columns,
  orders,
  days,
  words: [],
  doctors: [],
})
/** The box of a column on the first row of a printed day. */
const boxAt = (plan: ReturnType<typeof marPrint>, dayIndex: number, slot: string, rowIndex = 0) => plan.days[dayIndex].rows[rowIndex].boxes[plan.columns.indexOf(slot)]

describe('the medication administration record on paper', () => {
  it('puts each entry in its box with the initials of who recorded it and the time it was given', () => {
    const plan = marPrint(record([order(1)], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 10:05')]), '22:00': cell('2026-11-28', '22:00', 'overdue') } })])]))
    expect(plan.columns).toEqual(COLUMNS)
    expect(plan.days[0].rows[0]).toMatchObject({ date: '28 Nov', drug: 'Inj Sample 1', dose: '1 g', route: 'IV' })
    expect(boxAt(plan, 0, '10:00')).toEqual({ none: false, see: null, marks: [{ initials: 'SN', omitted: false, amount: null, time: '10:05', stat: false, note: null }] })
    // A time the chart had with nothing recorded is left blank to write in, as on paper: never marked late on a record.
    expect(boxAt(plan, 0, '22:00')).toEqual({ none: false, marks: [], see: null })
    // A time with no dose of this medicine that day: a dash.
    expect(boxAt(plan, 0, '06:00')).toEqual({ none: true, marks: [], see: null })
    expect(plan.notes).toEqual([])
    expect(plan.key).toEqual([{ initials: 'SN', name: 'Sample Nurse' }])
  })

  it('prints the day with the time of a dose given on another day than its row: a 22:00 dose given after midnight', () => {
    const late = tick('2026-11-28', '22:00', '2026-11-29 00:30')
    const plan = marPrint(record([order(1)], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'missed'), '22:00': cell('2026-11-28', '22:00', 'done', [late]) } })])]))
    expect(boxAt(plan, 0, '22:00').marks.map((m) => m.time)).toEqual(['29 Nov 00:30'])
    expect(plan.days[0].rows[0].date).toBe('28 Nov')
  })

  it('rings a dose not given and numbers its reason under the log; entries with the same words share one note', () => {
    const plan = marPrint(
      record(
        [order(1)],
        [
          day('2026-11-27', [row(1, { cells: { '10:00': cell('2026-11-27', '10:00', 'not_given', [tick('2026-11-27', '10:00', '2026-11-27 10:10', { status: 'held', remarks: 'Nil by mouth' })]), '22:00': cell('2026-11-27', '22:00', 'not_given', [tick('2026-11-27', '22:00', '2026-11-27 22:05', { status: 'refused', remarks: 'Patient refused' })]) } })]),
          day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'not_given', [tick('2026-11-28', '10:00', '2026-11-28 09:50', { status: 'held', remarks: 'Nil by mouth' })]), '22:00': cell('2026-11-28', '22:00', 'done', [tick('2026-11-28', '22:00', '2026-11-28 22:00')]) } })]),
        ],
      ),
    )
    expect(boxAt(plan, 0, '10:00').marks[0]).toMatchObject({ initials: 'SN', omitted: true, note: 1, time: '10:10' })
    expect(boxAt(plan, 0, '22:00').marks[0]).toMatchObject({ omitted: true, note: 2 })
    expect(boxAt(plan, 1, '10:00').marks[0]).toMatchObject({ omitted: true, note: 1 })
    expect(boxAt(plan, 1, '22:00').marks[0]).toMatchObject({ omitted: false, note: null })
    expect(plan.notes).toEqual([
      { n: 1, text: 'Not given: Nil by mouth.' },
      { n: 2, text: 'Refused: Patient refused.' },
    ])
  })

  it('keeps a dose recorded in its box when the medicine was stopped within that time, and says who stopped it', () => {
    const stopped = order(1, { stopped_at: '2026-11-28 09:55', stopper: doctor })
    const plan = marPrint(record([stopped], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 09:50')]) } })])]))
    expect(boxAt(plan, 0, '10:00').marks.map((m) => `${m.initials} ${m.time}`)).toEqual(['SN 09:50'])
    // After the stop the chart had no 22:00 dose that day.
    expect(boxAt(plan, 0, '22:00').none).toBe(true)
    expect(plan.orders[0]).toMatchObject({ stop: '28 Nov 9:55 AM by Dr Sample Rao', planned: null })
  })

  it('prints a dash where the medicine was stopped before the time with nothing given, and still a box to sign where that dose was owed', () => {
    // Both BD at 10:00 and 22:00, written at 8:00. One stopped at 9:40, before its 10:00: the server keeps that 10:00,
    // holding nothing, as stopped. The other stopped at 10:20, after its 10:00, which was owed and not recorded.
    const switched = order(1, { started_at: '2026-11-28 08:00', stopped_at: '2026-11-28 09:40', stopper: doctor })
    const owed = order(2, { started_at: '2026-11-28 08:00', stopped_at: '2026-11-28 10:20', stopper: doctor })
    const plan = marPrint(
      record(
        [switched, owed],
        [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'stopped', [], { window_to: '2026-11-28 09:40' }) } }), row(2, { cells: { '10:00': cell('2026-11-28', '10:00', 'missed', [], { window_to: '2026-11-28 10:20' }) } })])],
      ),
    )
    expect(plan.days[0].rows.map((r) => r.drug)).toEqual(['Inj Sample 1', 'Inj Sample 2'])
    // A dash, exactly as at a time it had no dose: no box, and no note.
    expect(boxAt(plan, 0, '10:00', 0)).toEqual({ none: true, marks: [], see: null })
    expect(boxAt(plan, 0, '10:00', 0)).toEqual(boxAt(plan, 0, '22:00', 0))
    expect(boxAt(plan, 0, '10:00', 1)).toEqual({ none: false, marks: [], see: null })
    expect(plan.notes).toEqual([])
    // Once a dose given before the stop is written up in it, it prints in its box.
    const written = marPrint(record([switched], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 09:30')]) } })])]))
    expect(boxAt(written, 0, '10:00').marks.map((m) => `${m.initials} ${m.time}`)).toEqual(['SN 09:30'])
  })

  it('lists the doses of a 6-hourly order, which has no set times, in the PRN / other column under one note', () => {
    const sixHourly = order(1, { frequency: '6 hourly', timing: 'unset', ticks: [], ticks_from: null })
    const doses = [dose('2026-11-28 06:05'), dose('2026-11-28 00:10'), dose('2026-11-28 12:00', { giver: nandini, given_by: nandini.id }), dose('2026-11-28 18:10')]
    const plan = marPrint(record([sixHourly], [day('2026-11-28', [row(1, { other: doses })])]))
    const printed = plan.days[0].rows[0]
    expect(printed.boxes.every((box) => box.none)).toBe(true)
    expect(printed.other.marks.map((m) => `${m.initials} ${m.time} ${m.note}`)).toEqual(['SN 00:10 1', 'SN 06:05 1', 'SN2 12:00 1', 'SN 18:10 1'])
    expect(plan.notes).toEqual([{ n: 1, text: OTHER_NOTE }])
    expect(OTHER_NOTE).toBe('Not at a chart time.')
    expect(plan.orders[0].frequency).toBe('6 hourly · times not set')
  })

  it('prints an old dose written without a chart time under the time the server filed it in, and one it could not file apart', () => {
    // From before the medicine chart: BD given at the old rounds, 8 AM and 3:30 PM.
    const plan = marPrint(
      record(
        [order(1)],
        [
          day('2026-11-27', [
            row(1, {
              cells: { '10:00': cell('2026-11-27', '10:00', 'done', [dose('2026-11-27 08:05', { placed: true })]), '22:00': cell('2026-11-27', '22:00', 'missed') },
              other: [dose('2026-11-27 15:30', { remarks: 'Given after the scan' })],
            }),
          ]),
        ],
      ),
    )
    expect(boxAt(plan, 0, '10:00').marks[0]).toMatchObject({ initials: 'SN', time: '08:05', note: 1 })
    expect(plan.days[0].rows[0].other.marks[0]).toMatchObject({ time: '15:30', note: 2 })
    expect(plan.notes).toEqual([
      { n: 1, text: PLACED_NOTE },
      { n: 2, text: 'Not at a chart time. Remark: Given after the scan.' },
    ])
    expect(PLACED_NOTE).toBe('Recorded without a chart time: filed under the nearest one.')
  })

  it('prints a time not asked as “see n”, never as initials, with the dose that made it so', () => {
    // Yesterday's 10:00 dose was given at 8:30 this morning, so today's 10:00 was not asked.
    const late = tick('2026-11-28', '10:00', '2026-11-29 08:30')
    const od = order(1, { frequency: 'OD', ticks: ['10:00'] })
    const plan = marPrint(
      record(
        [od],
        [
          day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [late]) } })]),
          day('2026-11-29', [row(1, { cells: { '10:00': cell('2026-11-29', '10:00', 'covered', [], { covered_by: { dose_id: late.id, at: late.given_at, slot: '10:00', slot_on: '2026-11-28' } }) } })]),
        ],
      ),
    )
    expect(boxAt(plan, 0, '10:00').marks.map((m) => m.time)).toEqual(['29 Nov 08:30'])
    expect(boxAt(plan, 1, '10:00')).toEqual({ none: false, marks: [], see: 1 })
    expect(plan.notes).toEqual([{ n: 1, text: '10:00 not asked: the 8:30 AM dose was given (filed under 28 Nov 10:00).' }])
    // The dose is in the key once, from its own box.
    expect(plan.key).toEqual([{ initials: 'SN', name: 'Sample Nurse' }])
  })

  it('prints a STAT on its own day only, its dose marked STAT, and says in the orders how it went', () => {
    const stat = order(2, { title: 'Inj Sample Pantoprazole', dose: '40 mg', frequency: 'STAT', timing: 'stat', ticks: [], ticks_from: null, started_at: '2026-11-28 09:40' })
    const unrecorded = order(3, { title: 'Inj Sample Ondansetron', dose: '4 mg', frequency: 'STAT', timing: 'stat', ticks: [], ticks_from: null, started_at: '2026-11-28 21:00' })
    const plan = marPrint(
      record(
        [order(1), stat, unrecorded],
        [
          day('2026-11-28', [
            row(3, { stat: cell('2026-11-28', 'STAT', 'missed') }),
            row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 10:05')]), '22:00': cell('2026-11-28', '22:00', 'missed') } }),
            row(2, { stat: cell('2026-11-28', 'STAT', 'done', [tick('2026-11-28', 'STAT', '2026-11-28 09:45')]) }),
          ]),
          day('2026-11-29', [row(1, { cells: { '10:00': cell('2026-11-29', '10:00', 'upcoming'), '22:00': cell('2026-11-29', '22:00', 'upcoming') } })]),
        ],
      ),
    )
    // Rows go by when each medicine was started, whatever order the server sent them in.
    expect(plan.days[0].rows.map((r) => `${r.drug} / ${r.dose}`)).toEqual(['Inj Sample 1 / 1 g', 'Inj Sample Pantoprazole / 40 mg · STAT', 'Inj Sample Ondansetron / 4 mg · STAT'])
    expect(plan.days[1].rows.map((r) => r.drug)).toEqual(['Inj Sample 1'])
    const given = plan.days[0].rows[1]
    expect(given.boxes.every((box) => box.none)).toBe(true)
    expect(given.other.marks).toEqual([{ initials: 'SN', omitted: false, amount: null, time: '09:45', stat: true, note: null }])
    // Not recorded: blank, as on paper.
    expect(plan.days[0].rows[2].other).toEqual({ none: false, marks: [], see: null })
    expect(plan.orders.map((o) => [o.drug, o.frequency, o.stop])).toEqual([
      ['Inj Sample 1', 'BD', ''],
      ['Inj Sample Pantoprazole', 'STAT', 'Once, given 28 Nov 9:45 AM'],
      ['Inj Sample Ondansetron', 'STAT', 'Once, not recorded'],
    ])
  })

  it('prints only the doctor’s word for an order whose times follow it, since Setup can move them; an order’s own times print with it', () => {
    // BD followed Setup's 10:00 and 22:00 until a change there took hold on 27 Nov: 06:00 and 18:00. The server sends
    // the times in force on the day it is read, which were never those of 25 Nov.
    const byWord = order(1, { started_at: '2026-11-25 08:30', ticks: ['06:00', '18:00'], ticks_from: 'word' })
    const ownTimes = order(2, { title: 'Tab Sample Own Times', route: 'Oral', started_at: '2026-11-25 09:00', ticks: ['10:00', '22:00'], ticks_from: 'order' })
    const given = (date: string, slot: string, at: string) => cell(date, slot, 'done', [tick(date, slot, `${date} ${at}`)])
    const plan = marPrint(
      record(
        [byWord, ownTimes],
        [
          day('2026-11-25', [row(1, { cells: { '10:00': given('2026-11-25', '10:00', '10:05'), '22:00': given('2026-11-25', '22:00', '22:05') } }), row(2, { cells: { '10:00': given('2026-11-25', '10:00', '10:10'), '22:00': given('2026-11-25', '22:00', '22:10') } })]),
          day('2026-11-27', [row(1, { cells: { '06:00': given('2026-11-27', '06:00', '06:05'), '18:00': cell('2026-11-27', '18:00', 'missed') } }), row(2, { cells: { '10:00': given('2026-11-27', '10:00', '10:10'), '22:00': cell('2026-11-27', '22:00', 'missed') } })]),
        ],
      ),
    )
    expect(plan.orders.map((o) => [o.drug, o.frequency])).toEqual([
      ['Inj Sample 1', 'BD'],
      ['Tab Sample Own Times', 'BD · 10:00, 22:00'],
    ])
    // The log keeps each day's times: 10:00 and 22:00 before the change, 06:00 and 18:00 from it.
    expect(boxAt(plan, 0, '10:00').marks.map((m) => m.time)).toEqual(['10:05'])
    expect(boxAt(plan, 0, '06:00').none).toBe(true)
    expect(boxAt(plan, 1, '06:00').marks.map((m) => m.time)).toEqual(['06:05'])
    expect(boxAt(plan, 1, '10:00').none).toBe(true)
  })

  it('prints as-needed doses in the PRN / other column with their time and reason; an older order written STAT is marked STAT', () => {
    const sos = order(4, { title: 'Tab Sample Paracetamol', dose: '650 mg', route: 'Oral', frequency: 'SOS', timing: 'prn', ticks: [], ticks_from: 'word', reason_needed: true })
    const oldStat = order(5, { title: 'Inj Sample Older', frequency: 'Stat', timing: 'prn', ticks: [], ticks_from: 'word', reason_needed: false, started_at: '2026-11-28 08:00' })
    const plan = marPrint(
      record(
        [sos, oldStat],
        [
          day('2026-11-28', [
            row(4, { prn: [dose('2026-11-28 20:15', { slot: 'PRN', slot_on: '2026-11-28', remarks: 'Fever 101 F' }), dose('2026-11-28 14:00', { slot: 'PRN', slot_on: '2026-11-28', remarks: 'Headache' })] }),
            row(5, { prn: [dose('2026-11-28 08:10')] }),
          ]),
        ],
      ),
    )
    const [asNeeded, older] = plan.days[0].rows
    expect(asNeeded.other.marks.map((m) => `${m.time} ${m.stat} ${m.note}`)).toEqual(['14:00 false 1', '20:15 false 2'])
    expect(older.other.marks).toEqual([{ initials: 'SN', omitted: false, amount: null, time: '08:10', stat: true, note: null }])
    expect(plan.notes).toEqual([
      { n: 1, text: 'Reason: Headache.' },
      { n: 2, text: 'Reason: Fever 101 F.' },
    ])
    expect(plan.orders.map((o) => o.frequency)).toEqual(['SOS', 'Stat'])
  })

  it('prints the amount of a dose decided at each time as it was written, and never works one out', () => {
    const insulin = order(6, { title: 'Inj Sample Insulin', dose: null, route: 'SC', frequency: 'TDS', ticks: ['06:00', '14:00', '22:00'], dose_each_time: true })
    const plan = marPrint(record([insulin], [day('2026-11-28', [row(6, { cells: { '06:00': cell('2026-11-28', '06:00', 'done', [tick('2026-11-28', '06:00', '2026-11-28 06:10', { dose_given: '8 units' })]), '14:00': cell('2026-11-28', '14:00', 'missed'), '22:00': cell('2026-11-28', '22:00', 'upcoming') } })])]))
    expect(plan.days[0].rows[0]).toMatchObject({ drug: 'Inj Sample Insulin', dose: 'dose decided at each time' })
    expect(boxAt(plan, 0, '06:00').marks[0]).toMatchObject({ initials: 'SN', amount: '8 units', time: '06:10' })
    expect(boxAt(plan, 0, '14:00')).toEqual({ none: false, marks: [], see: null })
    expect(plan.orders[0]).toMatchObject({ dose: 'Decided at each time', frequency: 'TDS' })
  })

  it('names the doctor a telephone order came from and whether they have confirmed it, never the nurse as the one who ordered it', () => {
    const phoned = order(7, { orderer: nurse, telephone: { doctor, confirmed_at: null, confirmer: null } })
    const confirmed = order(8, { orderer: nandini, started_at: '2026-11-27 10:00', telephone: { doctor, confirmed_at: '2026-11-27 12:00', confirmer: doctor } })
    const plan = marPrint(record([phoned, confirmed], [day('2026-11-28', [row(7), row(8)])]))
    expect(plan.orders.map((o) => [o.telephone, o.startBy])).toEqual([
      ['T.O. from Dr Sample Rao, taken by Sample Nurse · not yet confirmed', 'by Dr Sample Rao'],
      ['T.O. from Dr Sample Rao, taken by Sample Nandini · confirmed by Dr Sample Rao 27 Nov 12:00 PM', 'by Dr Sample Rao'],
    ])
    expect(marPrint(record([order(1)], [day('2026-11-28', [row(1)])])).orders[0]).toMatchObject({ telephone: null, start: '27 Nov 9:30 AM', startBy: 'by Dr Sample Rao' })
  })

  it('prints a planned last day as planned, lighter, and only until the medicine is stopped', () => {
    const course = order(1, { planned_stop_on: '2026-11-30', instructions: 'After food' })
    const plan = marPrint(record([course], [day('2026-11-28', [row(1)])]))
    expect(plan.orders[0]).toMatchObject({ stop: '', planned: 'Planned: 30 Nov', instructions: 'After food' })
    const stoppedEarly = marPrint(record([{ ...course, stopped_at: '2026-11-28 18:00', stopper: doctor }], [day('2026-11-28', [row(1)])]))
    expect(stoppedEarly.orders[0]).toMatchObject({ stop: '28 Nov 6:00 PM by Dr Sample Rao', planned: null })
  })

  it('tells apart two people with the same initials by staff number, and keys only those who recorded on the days printed', () => {
    const plan = marPrint(
      record(
        [order(1)],
        [
          day('2026-11-28', [
            row(1, {
              cells: {
                '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 10:00', { giver: nandini, given_by: nandini.id }), tick('2026-11-28', '10:00', '2026-11-28 10:20', { giver: doctor, given_by: doctor.id })]),
                '22:00': cell('2026-11-28', '22:00', 'done', [tick('2026-11-28', '22:00', '2026-11-28 22:00'), tick('2026-11-28', '22:00', '2026-11-28 22:30', { giver: null, given_by: null })]),
              },
            }),
          ]),
        ],
      ),
    )
    // Two entries in one box both print, oldest first.
    expect(boxAt(plan, 0, '10:00').marks.map((m) => m.initials)).toEqual(['SN2', 'SR'])
    expect(boxAt(plan, 0, '22:00').marks.map((m) => m.initials)).toEqual(['SN', '?'])
    expect(plan.key).toEqual([
      { initials: '?', name: 'Not known' },
      { initials: 'SN', name: 'Sample Nurse' },
      { initials: 'SN2', name: 'Sample Nandini' },
      { initials: 'SR', name: 'Dr Sample Rao' },
    ])
  })

  it('keeps an entry under a time the chart’s settings no longer have, in its own column', () => {
    const plan = marPrint(record([order(1)], [day('2026-11-28', [row(1, { cells: { '12:00': cell('2026-11-28', '12:00', 'done', [tick('2026-11-28', '12:00', '2026-11-28 12:05')]) } })])]))
    expect(plan.columns).toEqual(['06:00', '10:00', '12:00', '14:00', '18:00', '22:00'])
    expect(boxAt(plan, 0, '12:00').marks.map((m) => m.time)).toEqual(['12:05'])
  })

  it('says a time held off while a bottle of its order ran was not asked because the bottle was still running, never that a dose was given', () => {
    // TDS 06/14/22 IV fluid: the 09:00 bottle, filed in the 06:00 time, still ran at 14:00 (case sheet stage 3).
    const fluid = order(9, { title: 'Sample NS 500 ml', dose: '500 ml', frequency: 'TDS', ticks: ['06:00', '14:00', '22:00'] })
    const start = tick('2026-11-28', '06:00', '2026-11-28 09:00')
    const plan = marPrint(
      record(
        [fluid],
        [
          day('2026-11-28', [
            row(9, {
              cells: {
                '06:00': cell('2026-11-28', '06:00', 'done', [start]),
                '14:00': cell('2026-11-28', '14:00', 'covered', [], { running: true, covered_by: { dose_id: start.id, at: start.given_at, slot: '06:00', slot_on: '2026-11-28' } }),
                '22:00': cell('2026-11-28', '22:00', 'missed'),
              },
            }),
          ]),
          day('2026-11-29', [row(9, { cells: { '06:00': cell('2026-11-29', '06:00', 'covered', [], { running: true, covered_by: { dose_id: start.id, at: start.given_at, slot: '06:00', slot_on: '2026-11-28' } }) } })]),
        ],
      ),
    )
    expect(boxAt(plan, 0, '06:00').marks.map((m) => `${m.initials} ${m.time}`)).toEqual(['SN 09:00'])
    expect(boxAt(plan, 0, '14:00')).toEqual({ none: false, marks: [], see: 1 })
    expect(boxAt(plan, 1, '06:00')).toEqual({ none: false, marks: [], see: 2 })
    expect(plan.notes).toEqual([
      { n: 1, text: '14:00 not asked: the bottle started 9:00 AM was still running.' },
      { n: 2, text: '06:00 not asked: the bottle started 28 Nov 9:00 AM was still running.' },
    ])
    // A time asked as usual, with nothing recorded, is left blank as before.
    expect(boxAt(plan, 0, '22:00')).toEqual({ none: false, marks: [], see: null })
    // A running time with no dose named still says it was a bottle.
    const unnamed = marPrint(record([fluid], [day('2026-11-28', [row(9, { cells: { '14:00': cell('2026-11-28', '14:00', 'covered', [], { running: true }) } })])]))
    expect(unnamed.notes).toEqual([{ n: 1, text: '14:00 not asked: a bottle was still running.' }])
  })

  it('takes the case sheet’s initials, so one person reads the same on every sheet, and keys only those on this record', () => {
    // On the TPR sheet both recorded, so Sample Nandini (12) is SN2 there; on the record only she gave a dose.
    const labels = initialsMap([recorderOf(nurse), recorderOf(nandini), { id: null, name: null }])
    const plan = marPrint(record([order(1)], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 10:00', { giver: nandini, given_by: nandini.id })]) } })])]), labels)
    expect(boxAt(plan, 0, '10:00').marks.map((m) => m.initials)).toEqual(['SN2'])
    expect(plan.key).toEqual([{ initials: 'SN2', name: 'Sample Nandini' }])
    // Alone, the record tells apart only those on it, as it always has.
    expect(marPrint(record([order(1)], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 10:00', { giver: nandini, given_by: nandini.id })]) } })])])).key).toEqual([{ initials: 'SN', name: 'Sample Nandini' }])
  })

  it('works out one set of initials for everyone on the sheets printed, by staff number, and names whom it knows only by number', () => {
    const labels = initialsMap([{ id: 12, name: null }, { id: 12, name: 'Sample Nandini' }, recorderOf(nurse), recorderOf(doctor), recorderOf(undefined, 30), { id: null, name: null }])
    expect([...labels.entries()].sort()).toEqual([
      ['none', '?2'],
      ['u12', 'SN2'],
      ['u2', 'SR'],
      ['u30', '?'],
      ['u8', 'SN'],
    ])
    expect(recorderKey(recorderOf(undefined, null))).toBe('none')
    expect(initialsKey([recorderOf(nandini), recorderOf(nurse), recorderOf(nandini)], labels)).toEqual([
      { initials: 'SN', name: 'Sample Nurse' },
      { initials: 'SN2', name: 'Sample Nandini' },
    ])
    // Everyone who recorded on the record's days: in each box, the STAT box and the PRN and other lanes.
    const stat = order(2, { timing: 'stat', ticks: [], ticks_from: null })
    const people = marRecorders(record([order(1), stat], [day('2026-11-28', [row(1, { cells: { '10:00': cell('2026-11-28', '10:00', 'done', [tick('2026-11-28', '10:00', '2026-11-28 10:00')]) }, prn: [dose('2026-11-28 12:00', { giver: doctor, given_by: doctor.id })] }), row(2, { stat: cell('2026-11-28', 'STAT', 'done', [tick('2026-11-28', 'STAT', '2026-11-28 09:00', { giver: null, given_by: 30 })]) })])]))
    expect(people).toEqual([
      { id: 8, name: 'Sample Nurse' },
      { id: 2, name: 'Dr Sample Rao' },
      { id: 30, name: null },
    ])
  })

  it('leaves out a day with no medicine on it, and writes days the short way', () => {
    const plan = marPrint(record([order(1)], [day('2026-11-28', [row(1)]), day('2026-11-27', [])]))
    expect(plan.days.map((d) => d.date)).toEqual(['2026-11-28'])
    expect(dayLabel('2026-12-03')).toBe('3 Dec')
    expect(dayLabel('2026-11-30 00:30')).toBe('30 Nov')
  })
})
