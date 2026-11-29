import { describe, expect, it } from 'vitest'
import { serverMs } from './chartClock'
import type { Ward, WardBed, WardItem } from './marTypes'
import { bedNow, itemAt, wardGroups } from './wardDue'

const ms = serverMs
const TODAY = '2026-11-29'

const item = (over: Partial<WardItem> = {}): WardItem => ({
  order_id: 1,
  title: 'Tab Sample 500 mg',
  dose: '500 mg',
  route: 'Oral',
  slot: '14:00',
  day: TODAY,
  at: '2026-11-29 14:00',
  due_from: '2026-11-29 13:00',
  late_from: '2026-11-29 15:00',
  chase_until: '2026-11-29 21:00',
  state: 'due',
  dose_each_time: false,
  remarks: null,
  last_given_at: null,
  other_order_dose: null,
  course_ended_on: null,
  ordered_by: 'Dr Sample Rao',
  ...over,
})

const bed = (over: Partial<WardBed> = {}): WardBed => ({
  admission_id: 7,
  ipd_no: 'IPD-0007',
  admitted_at: '2026-11-27 18:00',
  bed: { ward: 'General Ward', room: null, bed_no: '3' },
  patient: { id: 5, title: null, name: 'Sample Patient', age_label: '56y', gender: 'female', allergies: null },
  doctor: { id: 2, name: 'Dr Sample Rao' },
  stat: [],
  overdue: [],
  due: [],
  untimed: [],
  next: null,
  to_confirm: 0,
  failed: false,
  ...over,
})

describe('an item on the Ward view moves only forward by the clock', () => {
  it('is due, then overdue from its late mark, then gone once it is no longer chased', () => {
    const due = item()
    expect(itemAt(due, ms('2026-11-29 14:59'))).toBe('due')
    expect(itemAt(due, ms('2026-11-29 15:00'))).toBe('overdue')
    expect(itemAt(due, ms('2026-11-29 21:00'))).toBeNull()
    // Never moved back, and a held STAT stays held until its 24 hours are over.
    expect(itemAt(item({ state: 'overdue' }), ms('2026-11-29 13:30'))).toBe('overdue')
    expect(itemAt(item({ state: 'not_given', chase_until: '2026-11-30 10:00' }), ms('2026-11-30 09:59'))).toBe('not_given')
    expect(itemAt(item({ state: 'not_given', chase_until: '2026-11-30 10:00' }), ms('2026-11-30 10:00'))).toBeNull()
  })
})

describe('a bed’s card says what is asked, in the words of the To do line', () => {
  it('puts a STAT first, then what is overdue, then what is due, and counts each', () => {
    const now = bedNow(
      bed({
        stat: [item({ order_id: 3, title: 'Inj Stat Sample', slot: 'STAT', at: '2026-11-29 10:00', due_from: '2026-11-29 10:00', late_from: '2026-11-29 10:30', chase_until: '2026-11-30 10:00' })],
        overdue: [item({ order_id: 2, title: 'Tab Overdue Sample', at: '2026-11-29 06:00', late_from: '2026-11-29 07:00', state: 'overdue', chase_until: '2026-11-29 13:00' })],
        due: [item()],
      }),
      ms('2026-11-29 13:30'),
      TODAY,
    )
    expect(now.lines.map((l) => l.text)).toEqual(['STAT not recorded since 10:00 AM: Inj Stat Sample, check whether it was given', 'Due 2 PM: Tab Sample 500 mg'])
    // The 6 AM dose stopped being chased at 1 PM, when the next one fell due.
    expect(now.counts).toEqual({ stat: 1, overdue: 0, due: 1 })
    expect(now.urgent).toBe(true)
    expect(now.lines[0].by).toBe('Dr Sample Rao')
  })

  it('words a STAT before its late mark, a STAT held, an overdue dose from yesterday, and a due one', () => {
    const now = bedNow(
      bed({
        stat: [
          item({ order_id: 3, title: 'Inj New Stat', slot: 'STAT', at: '2026-11-29 09:50', due_from: '2026-11-29 09:50', late_from: '2026-11-29 10:20', chase_until: '2026-11-30 09:50' }),
          item({ order_id: 4, title: 'Inj Held Stat', slot: 'STAT', state: 'not_given', remarks: 'Not available on the ward', at: '2026-11-29 08:00', late_from: '2026-11-29 08:30', chase_until: '2026-11-30 08:00' }),
        ],
        overdue: [item({ order_id: 5, title: 'Inj Night Sample', day: '2026-11-28', slot: '22:00', at: '2026-11-28 22:00', late_from: '2026-11-28 23:00', state: 'overdue', chase_until: '2026-11-29 13:00' })],
        due: [item({ order_id: 6, title: 'Tab Later', at: '2026-11-29 10:00', due_from: '2026-11-29 09:00', late_from: '2026-11-29 11:00' })],
      }),
      ms('2026-11-29 10:00'),
      TODAY,
    )
    expect(now.lines.map((l) => [l.text, l.urgent])).toEqual([
      ['STAT: Inj New Stat', true],
      ['STAT not given (Not available on the ward): Inj Held Stat', false],
      ['Overdue since yesterday 11 PM, nothing recorded: Inj Night Sample', true],
      ['Due 10 AM: Tab Later', false],
    ])
    expect(now.counts).toEqual({ stat: 2, overdue: 1, due: 1 })
  })

  it('adds the same medicine under another order and a course that has ended, and never an amount decided at each time', () => {
    const now = bedNow(
      bed({
        due: [
          item({ other_order_dose: { at: '2026-11-29 09:45', order_id: 9, title: 'Inj Sample STAT' }, course_ended_on: '2026-11-28' }),
          item({ order_id: 8, title: 'Inj Insulin Sample', dose: null, dose_each_time: true, at: '2026-11-29 14:00' }),
        ],
      }),
      ms('2026-11-29 13:30'),
      TODAY,
    )
    expect(now.lines.map((l) => l.text)).toEqual([
      'Due 2 PM: Tab Sample 500 mg (given 9:45 AM under another order, check first) (course ended 28 Nov, ask the doctor)',
      'Due 2 PM: Inj Insulin Sample',
    ])
  })

  it('shows four lines, then how many more', () => {
    const due = [1, 2, 3, 4, 5, 6].map((n) => item({ order_id: n, title: `Tab Sample ${n}` }))
    const now = bedNow(bed({ due }), ms('2026-11-29 13:30'), TODAY)
    expect(now.shown.length).toBe(4)
    expect(now.more).toBe(2)
  })

  it('says nothing is due and when the next dose is, or lists medicines with no set times in its place', () => {
    expect(bedNow(bed({ next: '2026-11-29 18:00' }), ms('2026-11-29 13:30'), TODAY).quiet).toBe('Nothing due now · next at 6 PM')
    expect(bedNow(bed({ next: '2026-11-30 06:00' }), ms('2026-11-29 23:30'), TODAY).quiet).toBe('Nothing due now · next at 6 AM tomorrow')
    const untimed = bedNow(bed({ untimed: [{ order_id: 4, title: 'Inj Paracetamol', frequency: '6 hourly', last_given_at: '2026-11-29 10:05', about_next: '2026-11-29 16:05' }] }), ms('2026-11-29 13:30'), TODAY)
    expect(untimed.untimed).toEqual(['Times not set: Inj Paracetamol (6 hourly) · last given 10:05 AM · next about 4:05 PM'])
    expect(untimed.quiet).toBeNull()
  })

  it('lists nothing for a bed whose medicines could not be worked out', () => {
    const now = bedNow(bed({ failed: true, due: [item()] }), ms('2026-11-29 13:30'), TODAY)
    expect(now.lines).toEqual([])
    expect(now.quiet).toBeNull()
  })

  it('counts the days of the stay, part of a day as a day', () => {
    expect(bedNow(bed(), ms('2026-11-29 13:30'), TODAY).day).toBe(2)
    expect(bedNow(bed({ admitted_at: '2026-11-29 13:00' }), ms('2026-11-29 13:30'), TODAY).day).toBe(1)
  })
})

describe('the beds, by ward', () => {
  it('keeps the server’s order and puts the stays with no bed together, last', () => {
    const ward: Ward = {
      now: '2026-11-29 13:30',
      columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
      beds: [
        bed({ admission_id: 1, bed: { ward: 'General Ward', room: null, bed_no: '2' } }),
        bed({ admission_id: 2, bed: { ward: 'General Ward', room: null, bed_no: '10' } }),
        bed({ admission_id: 3, bed: { ward: 'ICU', room: null, bed_no: '1' } }),
        bed({ admission_id: 4, bed: null }),
      ],
    }
    expect(wardGroups(ward).map((g) => [g.name, g.beds.map((b) => b.admission_id)])).toEqual([
      ['General Ward', [1, 2]],
      ['ICU', [3]],
      ['No bed yet', [4]],
    ])
  })
})
