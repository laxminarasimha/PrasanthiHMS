import { describe, expect, it } from 'vitest'
import { serverMs } from './chartClock'
import type { ChartOrder, ChartVital } from './marGrid'
import type { FluidDay, Rounds, TprDay, TprFluid, TprRow } from './nursingTypes'
import { amountWords, balanceWords, bottleWords, cellWords, dayTiles, dayTitle, enteredWords, inOutWords, isOut, latestTiles, legendFor, marksFor, notCountedWords, readingParts, rowNotes, tileLabel, totalIn, totalLine, typedIvWhileBottleRan } from './roundView'

const vital = (over: Partial<ChartVital>): ChartVital => ({
  id: 1,
  recorded_at: '2026-11-30 06:00',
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
  created_at: '2026-11-30T00:30:00.000000Z',
  ...over,
})
const fluid = (over: Partial<TprFluid>): TprFluid => ({ id: 1, direction: 'in', kind: 'IV fluid', column: 'iv', amount_ml: 500, notes: null, dose_id: null, ...over })
const row = (over: Partial<TprRow>): TprRow => ({
  at: '2026-11-30 10:00',
  vital_id: 7,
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
  by: [{ id: 9, name: 'Sample Nurse A' }],
  late: false,
  entered_at: '2026-11-30 10:01',
  after_discharge: false,
  removable: true,
  ...over,
})
const totals = { iv: 1500, oral_rt: 600, other_in: 0, intake: 2100, output: 1200, others: 250, out: 1450, balance: 650 }

describe('the red marks', () => {
  it('mark fever, pulse, systolic BP, SpO₂ and sugar for an adult, and for a child under 12 only fever, SpO₂ and sugar', () => {
    const adult = marksFor(40)
    expect([isOut(adult, 'pulse', 130), isOut(adult, 'bp_systolic', 165), isOut(adult, 'temperature_f', 100.4), isOut(adult, 'spo2', 93), isOut(adult, 'blood_sugar', 260), isOut(adult, 'pulse', 84)]).toEqual([true, true, true, true, true, false])
    const child = marksFor(4)
    expect([isOut(child, 'pulse', 130), isOut(child, 'bp_systolic', 165), isOut(child, 'temperature_f', 101), isOut(child, 'spo2', 90), isOut(child, 'blood_sugar', 40)]).toEqual([false, false, true, true, true])
    // From the 12th year the adult limits; with no age known, the adult limits as before.
    expect([isOut(marksFor(12), 'pulse', 130), isOut(marksFor(null), 'pulse', 130), isOut(marksFor(undefined), 'pulse', 130)]).toEqual([true, true, true])
    expect(legendFor(4)).toContain('Pulse and blood pressure are not marked for children under 12')
    expect(legendFor(30)).toContain('pulse below 50 or above 110')
  })
})

describe('the latest of each reading', () => {
  it('takes each from the newest entry holding it, and a meter’s HI over an older number, in red', () => {
    const vitals = [vital({ id: 3, recorded_at: '2026-11-30 03:00', blood_sugar_mark: 'HI' }), vital({ id: 2, recorded_at: '2026-11-29 22:00', blood_sugar: 180, pulse: 88 }), vital({ id: 1, recorded_at: '2026-11-29 18:00', temperature_f: 99.1 })]
    const rows = [row({ at: '2026-11-30 06:00', pulse: 96, bp: '150/90', pain: { scale: 'nrs', score: 4 } })]
    const tiles = Object.fromEntries(latestTiles(vitals, rows, marksFor(40)).map((t) => [t.key, [t.value, t.unit, t.at, t.out]]))
    expect(tiles.sugar).toEqual(['HI', 'on the meter', '2026-11-30 03:00', true])
    expect(tiles.pulse).toEqual(['96', '/min', '2026-11-30 06:00', false])
    expect(tiles.bp).toEqual(['150/90', 'mmHg', '2026-11-30 06:00', false])
    expect(tiles.temperature_f).toEqual(['99.1', '°F', '2026-11-29 18:00', false])
    expect(tiles.pain).toEqual(['4', '/10', '2026-11-30 06:00', false])
    expect(tiles.spo2).toEqual([null, '%', null, false])
  })
})

describe('a fluid day in words', () => {
  const now = serverMs('2026-11-30 09:40')
  const day = (over: Partial<FluidDay>): FluidDay => ({ date: '2026-11-29', in: 0, out: 0, balance: 0, ...over })
  it('names the day running now "Since 8 AM", a whole day by its date, and a part day by its window', () => {
    expect(tileLabel(day({ date: '2026-11-30', from: '2026-11-30 08:00', to: '2026-11-30 09:30', whole: false }), now, '08:00', true)).toBe('Since 8 AM')
    expect(tileLabel(day({ date: '2026-11-29', from: '2026-11-29 08:00', to: '2026-11-30 07:30', whole: false }), serverMs('2026-11-30 07:40'), '08:00', true)).toBe('Since 8 AM yesterday')
    expect(tileLabel(day({ date: '2026-11-30', from: '2026-11-30 02:00', to: '2026-11-30 06:00', whole: false }), serverMs('2026-11-30 07:00'), '08:00', true)).toBe('Since admission, 2:00 AM')
    expect(tileLabel(day({ from: '2026-11-29 08:00', to: '2026-11-30 08:00', whole: true }), now, '08:00', false)).toBe('29 Nov · 8 AM to 8 AM')
    expect(tileLabel(day({ from: '2026-11-29 02:00', to: '2026-11-29 08:00', whole: false }), now, '08:00', false)).toBe('29 Nov, 2:00 AM to 8:00 AM')
    // From a server one release behind, with no window: its calendar day.
    expect(tileLabel(day({ date: '2026-11-30' }), now, '08:00', true)).toBe('Today')
  })

  it('heads a day of the table with its window, the one running so far, and the discharge day to the discharge', () => {
    expect(dayTitle({ from: '2026-11-29 08:00', to: '2026-11-30 08:00', whole: true }, '08:00', null)).toBe('29 Nov, 8:00 AM to 8:00 AM 30 Nov')
    expect(dayTitle({ from: '2026-11-29 02:00', to: '2026-11-29 08:00', whole: false }, '08:00', null)).toBe('29 Nov, from admission at 2:00 AM to 8:00 AM')
    expect(dayTitle({ from: '2026-11-30 08:00', to: '2026-11-30 09:40', whole: false }, '08:00', { open: true })).toBe('30 Nov, 8:00 AM, so far, to 9:40 AM')
    expect(dayTitle({ from: '2026-11-30 08:00', to: '2026-11-30 10:00', whole: false }, '08:00', { open: false })).toBe('30 Nov, 8:00 AM, to the discharge at 10:00 AM')
  })

  it('says the 24-hour line, and what the intake leaves out', () => {
    expect(totalLine({ totals, whole: true }, '24-hour total')).toBe('24-hour total · in 2,100 (IV 1,500 · oral / RT 600) · out 1,450 (urine 1,200 · other output 250) · balance +650 ml')
    expect(balanceWords(-200)).toBe('−200 ml')
    const left = { dose_id: 4, order_id: 2, title: 'Sample saline 500 ml' }
    expect(notCountedWords({ ...left, why: 'not_added', at: '2026-11-29 14:10', volume_ml: 500 }, '2026-11-29')).toBe('Sample saline 500 ml finished 2:10 PM (500 ml), not added to intake')
    expect(notCountedWords({ ...left, why: 'no_volume', at: '2026-11-29 18:40', volume_ml: null }, '2026-11-29')).toBe('Sample saline 500 ml finished 6:40 PM, volume not recorded')
    // A bottle still running at 8 AM, in the owner's words: it counts on the day it finishes.
    expect(notCountedWords({ ...left, why: 'running', at: '2026-11-30 06:30', volume_ml: null }, '2026-11-29')).toBe('Sample saline 500 ml, bottle running since 30 Nov 6:30 AM, counted when finished')
    // Read after it finished, the day never calls it running: when it finished, and where its volume went.
    expect(notCountedWords({ ...left, why: 'running', at: '2026-11-30 06:30', volume_ml: 500, ended_at: '2026-11-30 15:52', added: true }, '2026-11-29')).toBe('Sample saline 500 ml, bottle running since 30 Nov 6:30 AM, counted when it finished (30 Nov 3:52 PM)')
    expect(notCountedWords({ ...left, why: 'running', at: '2026-11-30 06:30', volume_ml: 500, ended_at: '2026-11-30 15:52', added: false }, '2026-11-29')).toBe('Sample saline 500 ml, bottle running since 30 Nov 6:30 AM, finished 30 Nov 3:52 PM, not added to intake')
    expect(notCountedWords({ ...left, why: 'running', at: '2026-11-30 06:30', volume_ml: null, ended_at: null, added: false }, '2026-11-29')).toBe('Sample saline 500 ml, bottle running since 30 Nov 6:30 AM, counted when finished')
  })

  it('keeps a tile for each day of intake and output, newest first, the days the rounds were read again for taken from them', () => {
    const line = (from: string, inMl: number): FluidDay => ({ date: from.slice(0, 10), in: inMl, out: 0, balance: inMl, from, to: from, whole: true, not_counted: [] })
    const tprDay = (from: string, rows: TprRow[], intake: number): TprDay => ({
      date: from.slice(0, 10),
      from,
      to: '2026-11-30 10:00',
      whole: false,
      rows,
      totals: { iv: 0, oral_rt: intake, other_in: 0, intake, output: 0, others: 0, out: 0, balance: intake },
      not_counted: [],
    })
    const chartDays = [line('2026-11-29 08:00', 300), line('2026-11-28 08:00', 900)]
    const rounds = (now: string, days: TprDay[]): Rounds => ({ day_starts: '08:00', columns: [], days, pain: [], open: true, now, count: days.length })
    const looked = rounds('2026-11-30 10:02', [
      tprDay('2026-11-29 08:00', [row({ fluids: [fluid({ kind: 'Oral', column: 'oral_rt', amount_ml: 500 })] })], 500),
      tprDay('2026-11-30 08:00', [row({ fluids: [fluid({ kind: 'Oral', column: 'oral_rt', amount_ml: 150 })] })], 150),
    ])
    // Another nurse's entries, brought in by the look after the chart was read: the tiles say the same as the table.
    expect(dayTiles(chartDays, looked, '2026-11-30 10:00').map((d) => [d.from, d.in])).toEqual([
      ['2026-11-30 08:00', 150],
      ['2026-11-29 08:00', 500],
      ['2026-11-28 08:00', 900],
    ])
    // Rounds older than the chart's own answer, or none: the chart's line a day as it is.
    expect(dayTiles(chartDays, looked, '2026-11-30 10:05')).toBe(chartDays)
    expect(dayTiles(chartDays, null, '2026-11-30 10:00')).toBe(chartDays)
    // A day of readings only (no intake or output) is no tile.
    const readingsOnly = rounds('2026-11-30 10:02', [tprDay('2026-11-30 08:00', [row({ pulse: 84 })], 0)])
    expect(dayTiles(chartDays, readingsOnly, '2026-11-30 10:00').map((d) => d.from)).toEqual(['2026-11-29 08:00', '2026-11-28 08:00'])
  })
})

describe('a round as its cells and as a card', () => {
  const round = row({
    bp: '170/100',
    pulse: 84,
    resp_rate: 18,
    temperature_f: 99.1,
    spo2: 98,
    pain: { scale: 'flacc', score: 3 },
    other_in: 100,
    fluids: [
      fluid({ id: 1 }),
      fluid({ id: 2, kind: 'Blood', amount_ml: 200 }),
      fluid({ id: 3, kind: 'Oral', column: 'oral_rt', amount_ml: 200 }),
      fluid({ id: 4, kind: 'Other', column: null, amount_ml: 100 }),
      fluid({ id: 5, direction: 'out', kind: 'Urine', column: 'output', amount_ml: 0 }),
      fluid({ id: 6, direction: 'out', kind: 'Ryles tube', column: 'others', amount_ml: 50 }),
    ],
  })
  it('says the readings with their marks, and each column’s entries', () => {
    expect(readingParts(round, marksFor(40))).toEqual([
      { text: 'BP 170/100', out: true },
      { text: 'P 84', out: false },
      { text: 'R 18', out: false },
      { text: 'T 99.1', out: false },
      { text: 'SpO₂ 98', out: false },
      { text: 'Pain FLACC 3', out: false },
    ])
    expect([cellWords(round, 'iv'), cellWords(round, 'oral_rt'), cellWords(round, 'output'), cellWords(round, 'others')]).toEqual(['500 + 200 blood', '200', 'Nil', '50 Ryle’s tube'])
    expect(totalIn(round)).toEqual({ ml: 1000, other: true })
    expect(amountWords(fluid({ kind: 'Tube feed', column: 'oral_rt', amount_ml: 150 }))).toBe('150 tube feed')
    expect(inOutWords(round)).toBe('In 1,000 (IV 500, blood 200, oral 200, other 100) · Out 50 (urine nil, Ryle’s tube 50)')
    expect(inOutWords(row({ fluids: [fluid({ direction: 'out', kind: 'Urine', column: 'output', amount_ml: 0 })] }))).toBe('Out nil (urine)')
  })

  it('marks a late entry with when it was entered, and its date when that was another day', () => {
    expect(enteredWords({ at: '2026-11-30 06:00', entered_at: '2026-11-30 10:40' })).toBe('entered 10:40 AM')
    expect(enteredWords({ at: '2026-11-29 22:00', entered_at: '2026-11-30 10:40' })).toBe('entered 30 Nov 10:40 AM')
  })

  it('names the bottle an intake came from, and warns of IV fluid typed by hand on a day a bottle ran', () => {
    const order = { id: 2, kind: 'medicine', title: 'Sample saline 500 ml', infusion: 'fluid', doses: [{ id: 4, given_at: '2026-11-29 09:00', ended_at: '2026-11-29 14:10', status: 'given' }] } as unknown as ChartOrder
    expect(bottleWords(row({ fluids: [fluid({ dose_id: 4 })] }), [order], '2026-11-29')).toBe('from the 9:00 AM bottle of Sample saline 500 ml')
    expect(bottleWords(row({ fluids: [fluid({})] }), [order], '2026-11-29')).toBeNull()
    // The intake a bottle adds carries its order's name as its note: said once, beside the bottle's own words.
    expect(rowNotes(row({ fluids: [fluid({ dose_id: 4 })], notes: 'Sample saline 500 ml' }), [order], '2026-11-29')).toBe('from the 9:00 AM bottle of Sample saline 500 ml')
    expect(rowNotes(row({ fluids: [fluid({ dose_id: 4 })], notes: 'Sample: site clean' }), [order], '2026-11-29')).toBe('from the 9:00 AM bottle of Sample saline 500 ml · Sample: site clean')
    expect(rowNotes(row({ fluids: [fluid({})], notes: 'Sample saline 500 ml' }), [order], '2026-11-29')).toBe('Sample saline 500 ml')
    const dayOf = (rows: TprRow[]): Pick<TprDay, 'from' | 'to' | 'rows'> => ({ from: '2026-11-29 08:00', to: '2026-11-30 08:00', rows })
    expect(typedIvWhileBottleRan(dayOf([row({ fluids: [fluid({})] })]), [order])).toBe(true)
    expect(typedIvWhileBottleRan(dayOf([row({ fluids: [fluid({ dose_id: 4 })] })]), [order])).toBe(false)
    expect(typedIvWhileBottleRan({ from: '2026-11-30 08:00', to: '2026-12-01 08:00', rows: [row({ fluids: [fluid({})] })] }, [order])).toBe(false)
  })
})
