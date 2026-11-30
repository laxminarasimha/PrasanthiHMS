import { describe, expect, it } from 'vitest'
import { initialsMap } from './marPrint'
import { notCountedWords } from './nursingPrint'
import type { TprDay, TprFluid, TprRow } from './nursingTypes'
import { TPR_HEADS, tprPrint, type TprOptions } from './tprPrint'

// ---- Made-up answers, in the shapes the server sends (GET …/chart/rounds) ----

const nurse = { id: 8, name: 'Sample Nurse' }
const nandini = { id: 12, name: 'Sample Nandini' }
let lastId = 100
const fluid = (direction: 'in' | 'out', kind: string, amount_ml: number, column: TprFluid['column'], over: Partial<TprFluid> = {}): TprFluid => ({ id: ++lastId, direction, kind, column, amount_ml, notes: null, dose_id: null, ...over })
const row = (at: string, over: Partial<TprRow> = {}): TprRow => ({
  at,
  vital_id: ++lastId,
  bp: null,
  pulse: null,
  resp_rate: null,
  temperature_f: null,
  spo2: null,
  io: {},
  other_in: 0,
  fluids: [],
  pain: null,
  notes: null,
  by: [nurse],
  late: false,
  entered_at: at,
  after_discharge: false,
  removable: false,
  ...over,
})
const totals = { iv: 0, oral_rt: 0, other_in: 0, intake: 0, output: 0, others: 0, out: 0, balance: 0 }
const day = (from: string, to: string, rows: TprRow[], over: Partial<TprDay> = {}): TprDay => ({ date: from.slice(0, 10), from, to, whole: true, rows, totals, not_counted: [], ...over })
const options = (over: Partial<TprOptions> = {}): TprOptions => ({ open: false, dayStarts: '08:00', lastFrom: null, dischargedAt: null, ...over })

describe('the TPR and intake / output chart on paper', () => {
  it('prints a row per round in the booklet’s 11 columns, each with its day, time and initials, and a total ending each fluid day', () => {
    const rounds = [
      row('2026-11-29 10:00', { bp: '120/80', pulse: 88, resp_rate: 18, temperature_f: 99.1, spo2: 98, io: { iv: 500, oral_rt: 200 }, fluids: [fluid('in', 'IV fluid', 500, 'iv'), fluid('in', 'Oral', 200, 'oral_rt')] }),
      row('2026-11-29 14:00', { io: { output: 350 }, fluids: [fluid('out', 'Urine', 350, 'output')], notes: 'Sample comfortable' }),
    ]
    const plan = tprPrint([day('2026-11-29 08:00', '2026-11-30 08:00', rounds, { totals: { iv: 1500, oral_rt: 600, other_in: 0, intake: 2100, output: 1200, others: 250, out: 1450, balance: 650 } })], options())
    const [printed] = plan.days
    expect(printed.line).toBe('29 Nov 2026 · 8:00 AM to 8:00 AM 30 Nov')
    expect(printed.rows[0]).toMatchObject({ when: '29 Nov 10:00', by: 'SN', marks: [], bp: '120/80', pulse: '88', resp: '18', temp: '99.1', spo2: '98' })
    // The round's own intake: as the nurse adds it in the booklet's ninth column, nothing more.
    expect([printed.rows[0].iv, printed.rows[0].oral_rt, printed.rows[0].intake, printed.rows[0].output, printed.rows[0].others]).toEqual([
      { value: '500', parts: null },
      { value: '200', parts: null },
      { value: '700', parts: null },
      { value: '', parts: null },
      { value: '', parts: null },
    ])
    expect(printed.rows[1]).toMatchObject({ when: '29 Nov 14:00', output: { value: '350', parts: null }, intake: { value: '', parts: null }, note: 'Sample comfortable' })
    // The day's total is the server's: in, out and the balance in words, and each column's sum under its heading.
    expect(printed.total).toEqual({ words: '24-hour total · in 2,100 · out 1,450 · balance +650 ml', iv: '1,500', oral_rt: '600', intake: { value: '2,100', parts: null }, output: '1,200', others: '250' })
    expect(plan.key).toEqual([{ initials: 'SN', name: 'Sample Nurse' }])
  })

  it('heads each column with what it holds, the booklet’s own words small under the three that hold something else', () => {
    expect(TPR_HEADS.map((head) => [head.head, head.unit ?? ''].join(' ').trim())).toEqual(['Date & Time', 'BP mmHg', 'PR /min', 'RR /min', 'Temp °F', 'SpO₂ %', 'IV ml', 'Oral / RT ml', 'Total in ml', 'Urine ml', 'Other output ml'])
    expect(TPR_HEADS.filter((head) => head.booklet).map((head) => `${head.head}: ${head.booklet}`)).toEqual(['Total in: Total (IV+Oral/RT)', 'Urine: Output', 'Other output: Total / Others'])
  })

  it('prints two entries in one cell as their sum, with what made it up under it, and Nil for an output of none', () => {
    const plan = tprPrint(
      [
        day('2026-11-29 08:00', '2026-11-30 08:00', [
          row('2026-11-29 12:00', {
            io: { output: 0, others: 250, iv: 300 },
            fluids: [fluid('out', 'Urine', 0, 'output'), fluid('out', 'Drain', 150, 'others'), fluid('out', 'Vomit', 100, 'others'), fluid('in', 'Blood', 300, 'iv')],
          }),
        ]),
      ],
      options(),
    )
    const printed = plan.days[0].rows[0]
    expect(printed.output).toEqual({ value: 'Nil', parts: null })
    expect(printed.others).toEqual({ value: '250', parts: '150 Drain + 100 Vomit' })
    // An entry of a kind the column does not hold first says what it was: blood in the IV column.
    expect(printed.iv).toEqual({ value: '300', parts: '300 Blood' })
  })

  it('counts "Other" intake in the round’s total in and names it, and names an older kind of output beside Other output', () => {
    const plan = tprPrint(
      [
        day(
          '2026-11-29 08:00',
          '2026-11-30 08:00',
          [
            row('2026-11-29 12:00', {
              io: { oral_rt: 200, others: 100 },
              other_in: 50,
              fluids: [fluid('in', 'Oral', 200, 'oral_rt'), fluid('in', 'Other', 50, null), fluid('out', 'Drain', 100, 'others'), fluid('out', 'Bile', 80, null)],
            }),
          ],
          { totals: { ...totals, oral_rt: 200, other_in: 50, intake: 250, others: 100, out: 180, balance: 70 } },
        ),
      ],
      options(),
    )
    const printed = plan.days[0].rows[0]
    expect(printed.intake).toEqual({ value: '250', parts: 'incl. 50 Other' })
    expect(printed.others).toEqual({ value: '100', parts: '100 Drain; 80 Bile, in no column' })
    expect(plan.days[0].total.intake).toEqual({ value: '250', parts: 'incl. 50 other' })
    expect(plan.days[0].total.words).toBe('24-hour total · in 250 · out 180 · balance +70 ml')
  })

  it('prints an entry written without a round as its own row, and a finished bottle’s intake as from a bottle', () => {
    const plan = tprPrint(
      [day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-29 16:10', { vital_id: null, io: { iv: 500 }, fluids: [fluid('in', 'IV fluid', 500, 'iv', { dose_id: 33, notes: 'Sample saline' })] }), row('2026-11-29 14:00', { pulse: 90 })])],
      options(),
    )
    // Oldest first, whatever order they came in.
    expect(plan.days[0].rows.map((r) => r.when)).toEqual(['29 Nov 14:00', '29 Nov 16:10'])
    expect(plan.days[0].rows[1]).toMatchObject({ pulse: '', iv: { value: '500', parts: '500 from a bottle' }, note: 'IV fluid: Sample saline' })
  })

  it('prints an entry’s own note once, whether or not the server folded it into the round’s note', () => {
    const drain = fluid('out', 'Drain', 150, 'others', { notes: 'Sample serous' })
    const folded = row('2026-11-29 10:00', { pulse: 84, notes: 'Sample comfortable · Sample serous', io: { others: 150 }, fluids: [drain] })
    const apart = row('2026-11-29 14:00', { pulse: 86, notes: 'Sample comfortable', io: { others: 150 }, fluids: [{ ...drain, id: ++lastId }] })
    const plan = tprPrint([day('2026-11-29 08:00', '2026-11-30 08:00', [folded, apart])], options())
    expect(plan.days[0].rows.map((r) => r.note)).toEqual(['Sample comfortable · Sample serous', 'Sample comfortable · Drain: Sample serous'])
  })

  it('prints a reading taken at exactly 8:00 AM as the last row of the day ending then, above its 24-hour line', () => {
    // The server files it in the day that ends at 8:00 (the night nurse's emptying of the bag, as on paper).
    const ending = day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-30 08:00', { io: { output: 600 }, fluids: [fluid('out', 'Urine', 600, 'output')] }), row('2026-11-30 06:00', { pulse: 80 })])
    const next = day('2026-11-30 08:00', '2026-12-01 08:00', [row('2026-11-30 08:05', { pulse: 82 })])
    const plan = tprPrint([next, ending], options())
    expect(plan.days.map((d) => d.rows.map((r) => r.when))).toEqual([['30 Nov 06:00', '30 Nov 08:00'], ['30 Nov 08:05']])
    expect(plan.days.map((d) => d.line)).toEqual(['29 Nov 2026 · 8:00 AM to 8:00 AM 30 Nov', '30 Nov 2026 · 8:00 AM to 8:00 AM 1 Dec'])
  })

  it('names a part day by its hours: the first after an admission, the day of the discharge, and an open case’s day so far', () => {
    const first = day('2026-11-29 02:00', '2026-11-29 08:00', [row('2026-11-29 03:00', { pulse: 96 })], { whole: false })
    const last = day('2026-11-30 08:00', '2026-11-30 11:30', [row('2026-11-30 10:00', { pulse: 80 })], { whole: false })
    const closed = tprPrint([first, last], options({ dischargedAt: '2026-11-30 11:30', lastFrom: '2026-11-30 08:00' }))
    expect(closed.days.map((d) => d.line)).toEqual(['29 Nov 2026 · 2:00 AM to 8:00 AM', '30 Nov 2026 · 8:00 AM to 11:30 AM, the discharge'])
    expect(closed.days.map((d) => d.total.words.split(' · ')[0])).toEqual(['Total, 29 Nov 2:00 AM to 8:00 AM', 'Total, 30 Nov 8:00 AM to 11:30 AM'])

    // Still admitted: the last day is said to be so far, to its last entry, whatever the time it is printed.
    const today = day('2026-11-30 08:00', '2026-11-30 09:40', [row('2026-11-30 09:40', { pulse: 80 })], { whole: false })
    const open = tprPrint([first, today], options({ open: true, lastFrom: '2026-11-30 08:00' }))
    expect(open.days.map((d) => d.line)).toEqual(['29 Nov 2026 · 2:00 AM to 8:00 AM', '30 Nov 2026 · 8:00 AM, so far to 9:40 AM'])
    expect(open.days[1].total.words).toBe('Total so far, to 9:40 AM · in 0 · out 0 · balance 0 ml')
    // Days printed before the stay's last are never "so far", nor is a first day that ran its course.
    expect(tprPrint([first], options({ open: true, lastFrom: '2026-11-29 02:00' })).days[0].line).toBe('29 Nov 2026 · 2:00 AM to 8:00 AM')
    // Nor is the stay's last day once it has run its full 24 hours: no entry yet in the day after it.
    const yesterday = day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-30 07:30', { pulse: 80 })])
    const past = tprPrint([yesterday], options({ open: true, lastFrom: '2026-11-29 08:00' })).days[0]
    expect([past.line, past.total.words.split(' · ')[0]]).toEqual(['29 Nov 2026 · 8:00 AM to 8:00 AM 30 Nov', '24-hour total'])
  })

  it('marks an entry made late, on its own day or another, and one after the discharge time', () => {
    const plan = tprPrint(
      [day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-29 14:00', { late: true, entered_at: '2026-11-29 15:40' }), row('2026-11-29 22:00', { late: true, entered_at: '2026-11-30 10:40', after_discharge: true })])],
      options(),
    )
    expect(plan.days[0].rows.map((r) => r.marks)).toEqual([['entered 15:40'], ['entered 30 Nov 10:40', 'after the discharge time']])
  })

  it('says under each total what its intake leaves out: a bottle not added, one with no volume, one still running', () => {
    const notCounted = [
      { dose_id: 1, order_id: 4, title: 'Sample NS 500 ml', why: 'not_added' as const, at: '2026-11-29 14:10', volume_ml: 450 },
      { dose_id: 2, order_id: 5, title: 'Sample RL 500 ml', why: 'no_volume' as const, at: '2026-11-29 18:40', volume_ml: null },
      { dose_id: 3, order_id: 4, title: 'Sample NS 500 ml', why: 'running' as const, at: '2026-11-30 06:30', volume_ml: null },
    ]
    const plan = tprPrint([day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-29 10:00', { pulse: 80 })], { not_counted: notCounted })], options())
    expect(plan.days[0].notCounted).toEqual([
      'Sample NS 500 ml finished 2:10 PM, 450 ml, not added to intake',
      'Sample RL 500 ml finished 6:40 PM, volume not recorded',
      'Sample NS 500 ml running since 30 Nov 6:30 AM, counted when finished',
    ])
    expect(notCountedWords({ ...notCounted[0], volume_ml: null }, '2026-11-29')).toBe('Sample NS 500 ml finished 2:10 PM, not added to intake')
    // Printed after it finished, a bottle running at the day's end is never called running.
    expect(notCountedWords({ ...notCounted[2], ended_at: '2026-11-30 11:17', added: true }, '2026-11-29')).toBe('Sample NS 500 ml running since 30 Nov 6:30 AM, counted when it finished (30 Nov 11:17 AM)')
    expect(notCountedWords({ ...notCounted[2], ended_at: '2026-11-30 11:17', added: false }, '2026-11-29')).toBe('Sample NS 500 ml running since 30 Nov 6:30 AM, finished 30 Nov 11:17 AM, not added to intake')
  })

  it('names by the case sheet’s initials everyone who wrote part of a round, and keys only those on this sheet', () => {
    // On the medicine record Sample Nurse (8) is SN, so Sample Nandini (12) is SN2 on every sheet of this case sheet.
    const labels = initialsMap([{ id: 8, name: 'Sample Nurse' }, { id: 12, name: 'Sample Nandini' }])
    const plan = tprPrint([day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-29 10:00', { pulse: 80, by: [nandini, null] })])], options({ labels }))
    expect(plan.days[0].rows[0].by).toBe('SN2, ?')
    expect(plan.key).toEqual([
      { initials: '?', name: 'Not known' },
      { initials: 'SN2', name: 'Sample Nandini' },
    ])
    // Printed alone, the sheet tells apart only those on it.
    expect(tprPrint([day('2026-11-29 08:00', '2026-11-30 08:00', [row('2026-11-29 10:00', { pulse: 80, by: [nandini] })])], options()).days[0].rows[0].by).toBe('SN')
  })

  it('leaves out a day with no rows, and never reads the device’s clock', () => {
    const plan = tprPrint([day('2026-11-29 08:00', '2026-11-30 08:00', []), day('2026-11-30 08:00', '2026-12-01 08:00', [row('2026-11-30 09:00', { pulse: 80 })])], options())
    expect(plan.days.map((d) => d.key)).toEqual(['2026-11-30 08:00'])
  })
})
