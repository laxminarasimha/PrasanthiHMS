import { describe, expect, it } from 'vitest'
import type { ChartOrder, ChartVital } from './marGrid'
import type { SugarInsulin, SugarRow } from './nursingTypes'
import {
  BLANK_SUGAR,
  draftLine,
  dripLine,
  enteredLine,
  fromSummary,
  GROUP_WORDS,
  hasSugarReading,
  insulinLine,
  latestSugar,
  mayBeNotNeeded,
  NOT_NEEDED,
  offeredInsulin,
  readingLine,
  reasonFrom,
  sugarBody,
  sugarDays,
  sugarOut,
  sugarProblems,
  sugarStarted,
} from './sugarRows'

// Made-up staff, patients and medicines; every time is the server's own, as a string.
const A = { id: 9, name: 'Sample Nurse A' }

const order = (over: Partial<ChartOrder> = {}): ChartOrder => ({
  id: 1,
  kind: 'medicine',
  title: 'Inj Sample insulin',
  dose: null,
  route: 'SC',
  frequency: 'TDS',
  instructions: null,
  started_at: '2026-11-28 09:00',
  stopped_at: null,
  orderer: { id: 2, name: 'Dr Sample Rao' },
  stopper: null,
  doses: [],
  ...over,
})
const vital = (over: Partial<ChartVital>): ChartVital => ({
  id: 1,
  recorded_at: '2026-11-29 06:00',
  temperature_f: null,
  pulse: null,
  bp_systolic: null,
  bp_diastolic: null,
  resp_rate: null,
  spo2: null,
  blood_sugar: null,
  pain_score: null,
  notes: null,
  recorder: A,
  recorded_by: 9,
  created_at: '2026-11-29T00:30:00Z',
  ...over,
})
const insulin = (over: Partial<SugarInsulin> = {}): SugarInsulin => ({
  dose_id: 5,
  order_id: 1,
  title: 'Inj Sample insulin',
  group: 'insulin',
  dose_given: '6 units',
  dose: null,
  route: 'SC',
  status: 'given',
  remarks: null,
  given_by: A,
  at: '2026-11-29 06:10',
  removable: false,
  ...over,
})
const sugarRow = (over: Partial<SugarRow> = {}): SugarRow => ({ at: '2026-11-29 06:10', vital_id: 1, grbs: 286, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: A, insulin: [], removable: false, ...over })

describe('the sugar round as it is typed', () => {
  it('is a reading once a number, the meter’s word or a strip is in; a note alone is not', () => {
    expect(hasSugarReading(BLANK_SUGAR)).toBe(false)
    expect(hasSugarReading({ ...BLANK_SUGAR, notes: 'Sample: patient asleep' })).toBe(false)
    expect([hasSugarReading({ ...BLANK_SUGAR, grbs: '286' }), hasSugarReading({ ...BLANK_SUGAR, mark: 'HI' }), hasSugarReading({ ...BLANK_SUGAR, urineKetones: 'Trace' })]).toEqual([true, true, true])
    // Leaving would lose a note or a time too.
    expect(sugarStarted({ ...BLANK_SUGAR, notes: 'Sample' })).toBe(true)
    expect(sugarStarted({ ...BLANK_SUGAR, at: '2026-11-29 06:00' })).toBe(true)
    expect(sugarStarted(BLANK_SUGAR)).toBe(false)
  })

  it('says before sending what the server would: nothing, a number and the meter’s word together, a number out of range', () => {
    expect(sugarProblems(BLANK_SUGAR)).toEqual({ blood_sugar: 'Enter the sugar reading (or HI or LO), or a urine check.' })
    expect(sugarProblems({ ...BLANK_SUGAR, grbs: '600', mark: 'HI' })).toEqual({ blood_sugar_mark: 'Enter the number, or HI or LO as the meter shows it: not both.' })
    expect(sugarProblems({ ...BLANK_SUGAR, grbs: '5' })).toEqual({ blood_sugar: 'Enter the sugar in mg/dL, from 10 to 1,500, or tap HI or LO.' })
    expect(sugarProblems({ ...BLANK_SUGAR, grbs: '286.5' })).toHaveProperty('blood_sugar')
    expect(sugarProblems({ ...BLANK_SUGAR, grbs: '286' })).toEqual({})
    expect(sugarProblems({ ...BLANK_SUGAR, urineSugar: '++' })).toEqual({})
  })

  it('is sent as the server takes it: the time left out for Now, blank strips left out (not tested), never "Nil" for them', () => {
    expect(sugarBody({ ...BLANK_SUGAR, grbs: ' 286 ' })).toEqual({ blood_sugar: 286 })
    expect(sugarBody({ ...BLANK_SUGAR, mark: 'LO', notes: ' Sample: rechecked ', at: '2026-11-29 05:50' })).toEqual({ blood_sugar_mark: 'LO', notes: 'Sample: rechecked', recorded_at: '2026-11-29 05:50' })
    expect(sugarBody({ ...BLANK_SUGAR, urineSugar: 'Nil', urineKetones: '+' })).toEqual({ urine_sugar: 'Nil', urine_ketones: '+' })
  })

  it('reads a reading in words, the meter’s word as it shows', () => {
    expect(readingLine({ grbs: 286, urine_sugar: '++', urine_ketones: 'Trace' })).toBe('GRBS 286 mg/dL · urine sugar ++ · ketones Trace')
    expect(readingLine({ grbs: null, grbs_mark: 'HI' })).toBe('GRBS HI')
    expect(draftLine({ ...BLANK_SUGAR, grbs: '286' })).toBe('GRBS 286 mg/dL')
    expect(draftLine({ ...BLANK_SUGAR, mark: 'LO', urineKetones: '++' })).toBe('GRBS LO · ketones ++')
    expect(draftLine(BLANK_SUGAR)).toBe('')
  })

  it('offers the reading as an as-needed insulin’s reason, to tap, never filled in', () => {
    expect(reasonFrom({ ...BLANK_SUGAR, grbs: '286' })).toBe('GRBS 286 mg/dL')
    expect(reasonFrom({ ...BLANK_SUGAR, mark: 'HI' })).toBe('GRBS HI')
    expect(reasonFrom({ ...BLANK_SUGAR, urineSugar: '+++' })).toBeNull()
  })
})

describe('the latest sugar and the red marks', () => {
  it('takes the newest of a number and a meter’s HI or LO, wherever sugar shows (A13)', () => {
    const vitals = [vital({ id: 3, recorded_at: '2026-11-29 03:00', blood_sugar: null, blood_sugar_mark: 'HI' }), vital({ id: 2, recorded_at: '2026-11-28 22:00', blood_sugar: 180 }), vital({ id: 4, recorded_at: '2026-11-29 04:00', pulse: 84 })]
    expect(latestSugar(vitals)).toEqual({ at: '2026-11-29 03:00', grbs: null, mark: 'HI' })
    expect(latestSugar([vital({ id: 2, recorded_at: '2026-11-28 22:00', blood_sugar: 180 })])).toEqual({ at: '2026-11-28 22:00', grbs: 180, mark: null })
    expect(latestSugar([vital({ pulse: 84 })])).toBeNull()
    // The same minute: the later entry.
    expect(latestSugar([vital({ id: 5, blood_sugar: 90 }), vital({ id: 6, blood_sugar: 95 })])?.grbs).toBe(95)
  })

  it('shows red below 70, above 250, and a meter’s HI or LO always', () => {
    expect([sugarOut(69), sugarOut(70), sugarOut(250), sugarOut(251), sugarOut(null), sugarOut(null, 'LO'), sugarOut(120, 'HI')]).toEqual([true, false, false, true, false, true, true])
  })
})

describe('the orders a sugar round offers (owner answer 6, A14, A15)', () => {
  const orders = [
    order({ id: 1, title: 'Inj Sample glargine', dose: '10 units', insulin: true }),
    order({ id: 2, title: 'Inj Sample older scale', dose_each_time: true, insulin: null }),
    order({ id: 3, title: 'Inj Sample heparin', dose_each_time: true, insulin: false }),
    order({ id: 4, title: 'Inj Sample insulin drip', infusion: 'drug', insulin: true }),
    order({ id: 5, title: 'Inj Sample actrapid', dose_each_time: true, insulin: true, stopped_at: '2026-11-29 05:00' }),
    order({ id: 6, title: 'Tab Sample metformin', dose: '500 mg', route: 'Oral' }),
    order({ id: 7, title: 'Inj Sample aspart', dose_each_time: true, insulin: true }),
    order({ id: 8, kind: 'instruction', title: 'Sample: check sugar before meals' }),
  ]

  it('lists the orders marked insulin first, then older ones decided at each time "not marked insulin", then every other medicine', () => {
    expect(offeredInsulin(orders).map((o) => [o.id, o.group])).toEqual([
      [7, 'insulin'],
      [1, 'insulin'],
      [2, 'not_marked'],
      [3, 'other'],
      [6, 'other'],
    ])
    expect(GROUP_WORDS).toEqual({ insulin: 'Insulin', not_marked: 'Dose decided at each time (not marked insulin)', other: 'Another medicine…' })
  })

  it('never offers a drip (it is started on the IV chart), a stopped order, or an instruction', () => {
    const ids = offeredInsulin(orders).map((o) => o.id)
    expect([ids.indexOf(4), ids.indexOf(5), ids.indexOf(8)]).toEqual([-1, -1, -1])
  })

  it('offers "Not needed (sugar in range)" only for an insulin whose dose is decided at each time, or one given as needed: never for a fixed dose (T22)', () => {
    expect(NOT_NEEDED).toBe('Not needed (sugar in range)')
    expect(mayBeNotNeeded({ dose_each_time: true, timing: 'times', insulin: true })).toBe(true)
    // An older order decided at each time, the insulin mark left empty, keeps it (the owner's answer 6).
    expect(mayBeNotNeeded({ dose_each_time: true, timing: 'times', insulin: null })).toBe(true)
    expect(mayBeNotNeeded({ dose_each_time: true, timing: 'times' })).toBe(true)
    // Heparin by APTT: decided at each time, and marked not insulin by the doctor.
    expect(mayBeNotNeeded({ dose_each_time: true, timing: 'times', insulin: false })).toBe(false)
    // As needed: only one marked insulin.
    expect(mayBeNotNeeded({ dose_each_time: false, timing: 'prn', insulin: true })).toBe(true)
    expect(mayBeNotNeeded({ dose_each_time: false, timing: 'prn', insulin: false })).toBe(false)
    expect(mayBeNotNeeded({ dose_each_time: false, timing: 'prn', insulin: null })).toBe(false)
    expect(mayBeNotNeeded({ dose_each_time: false, timing: 'times', insulin: true })).toBe(false)
    expect(mayBeNotNeeded({ dose_each_time: false, timing: 'stat', insulin: true })).toBe(false)
    // With no medicine chart, from the order itself; a STAT written "as needed" is still a STAT.
    expect(mayBeNotNeeded(null, { dose_each_time: true, prn: null, stat: null, insulin: null })).toBe(true)
    expect(mayBeNotNeeded(null, { dose_each_time: true, prn: null, stat: null, insulin: false })).toBe(false)
    expect(mayBeNotNeeded(null, { dose_each_time: false, prn: true, stat: null, insulin: true })).toBe(true)
    expect(mayBeNotNeeded(null, { dose_each_time: false, prn: true, stat: null, insulin: null })).toBe(false)
    expect(mayBeNotNeeded(null, { dose_each_time: false, prn: true, stat: true, insulin: true })).toBe(false)
    expect(mayBeNotNeeded(null, null)).toBe(false)
  })
})

describe('the diabetic log', () => {
  it('reads an insulin as given, with its amount, route and who; or not given with why', () => {
    expect(insulinLine(insulin(), '2026-11-29')).toBe('Inj Sample insulin · 6 units · SC · Sample Nurse A 6:10 AM')
    expect(insulinLine(insulin({ dose_given: null, dose: '10 units', remarks: 'GRBS 286 mg/dL' }), '2026-11-29')).toBe('Inj Sample insulin · 10 units · SC · GRBS 286 mg/dL · Sample Nurse A 6:10 AM')
    expect(insulinLine(insulin({ status: 'held', remarks: NOT_NEEDED, dose_given: null }), '2026-11-29')).toBe('Inj Sample insulin · Not given: Not needed (sugar in range) · Sample Nurse A 6:10 AM')
    expect(insulinLine(insulin({ status: 'refused', remarks: 'Patient refused', given_by: null, at: '2026-11-28 22:00' }), '2026-11-29')).toBe('Inj Sample insulin · Refused: Patient refused · yesterday 10:00 PM')
  })

  it('reads a drip running at a reading from the bottle, its rate never turned into units (A14)', () => {
    expect(dripLine({ dose_id: 8, title: 'Inj Sample insulin drip', rate: '5 ml/hr', since: '2026-11-28 22:00', by: A }, '2026-11-29')).toBe('Insulin infusion running · 5 ml/hr since yesterday 10:00 PM, Sample Nurse A')
    expect(dripLine({ dose_id: 8, title: 'Inj Sample insulin drip', rate: null, since: '2026-11-29 01:00', by: null }, '2026-11-29')).toBe('Insulin infusion running since 1:00 AM')
  })

  it('lays the log out by day, newest first, and marks a reading entered more than an hour after its time', () => {
    const rows = [sugarRow({ at: '2026-11-28 22:00', vital_id: 1 }), sugarRow({ at: '2026-11-29 06:10', vital_id: 2 }), sugarRow({ at: '2026-11-29 11:00', vital_id: 3 })]
    expect(sugarDays(rows).map((d) => [d.date, d.rows.map((r) => r.vital_id)])).toEqual([
      ['2026-11-29', [3, 2]],
      ['2026-11-28', [1]],
    ])
    expect(enteredLine(sugarRow({ late: true, entered_at: '2026-11-29 10:40' }))).toBe('entered 10:40 AM')
    expect(enteredLine(sugarRow({ at: '2026-11-28 22:00', late: true, entered_at: '2026-11-29 00:30' }))).toBe('entered 29 Nov 12:30 AM')
    expect(enteredLine(sugarRow({ late: false, entered_at: '2026-11-29 06:11' }))).toBeNull()
  })

  it('labels the health summary’s words with where they come from and when they were last changed', () => {
    expect(fromSummary('2025-03-12 10:00', 'Dr Sample')).toBe('From the health summary, last changed 12 Mar 2025 by Dr Sample')
    expect(fromSummary(null, null)).toBe('From the health summary')
  })
})
