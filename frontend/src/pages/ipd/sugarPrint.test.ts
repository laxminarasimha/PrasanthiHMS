import { describe, expect, it } from 'vitest'
import type { DmBlock, SugarInsulin, SugarRow } from './nursingTypes'
import { diabeticPrint, dmPrint, DRUG_LINES, sugarPrint } from './sugarPrint'

// ---- Made-up answers, in the shapes the server sends (GET …/chart/sugar) ----

const nurseA = { id: 8, name: 'Sample Nurse A' }
const nurseB = { id: 9, name: 'Sample Nurse B' }
let lastId = 300
const insulin = (at: string, over: Partial<SugarInsulin> = {}): SugarInsulin => ({ dose_id: ++lastId, order_id: 4, title: 'Inj Sample Actrapid', group: 'insulin', dose_given: '6 units', dose: null, route: 'SC', status: 'given', remarks: null, given_by: nurseB, at, removable: false, ...over })
const reading = (at: string, over: Partial<SugarRow> = {}): SugarRow => ({ at, vital_id: ++lastId, grbs: 180, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: nurseA, insulin: [], removable: true, ...over })

describe('the diabetic chart on paper', () => {
  it('prints a reading with the insulin linked to it in one row, the reading’s recorder and the giver both named', () => {
    const [row] = sugarPrint([reading('2026-11-29 06:00', { grbs: 286, urine_sugar: '++', urine_ketones: 'Nil', insulin: [insulin('2026-11-29 06:10')] })])
    expect(row).toMatchObject({ date: '29 Nov', time: '06:00', urineSugar: '++', urineKetones: 'Nil', grbs: '286', grbsMark: false, insulin: 'Inj Sample Actrapid', insulinNote: null, dose: '6 units', omitted: false, sign: 'GRBS: Sample Nurse A · SC · Sample Nurse B' })
  })

  it('names the reading’s recorder alone on a reading with no insulin, and prints a dose given apart from any reading as its own row', () => {
    // Never paired by a nearby time: a dose given from the medicine chart 10 minutes after a reading stays its own row.
    const rows = sugarPrint([reading('2026-11-29 06:00', { grbs: 140 }), reading('2026-11-29 06:10', { vital_id: null, grbs: null, by: nurseB, insulin: [insulin('2026-11-29 06:10', { dose_given: null, dose: '10 units' })] })])
    expect(rows.map((r) => [r.time, r.grbs, r.insulin, r.dose, r.sign])).toEqual([
      ['06:00', '140', '', '', 'Sample Nurse A'],
      ['06:10', '', 'Inj Sample Actrapid', '10 units', 'SC · Sample Nurse B'],
    ])
  })

  it('prints a meter’s HI or LO as the meter showed it, and a urine check alone', () => {
    const rows = sugarPrint([reading('2026-11-29 03:00', { grbs: null, grbs_mark: 'HI' }), reading('2026-11-29 07:00', { grbs: null, urine_ketones: '+' })])
    expect(rows.map((r) => [r.grbs, r.grbsMark, r.urineKetones])).toEqual([
      ['HI', true, ''],
      ['', false, '+'],
    ])
  })

  it('prints two doses on one reading as two rows, the reading on the first, each dose with its own time', () => {
    const rows = sugarPrint([reading('2026-11-29 22:00', { grbs: 320, insulin: [insulin('2026-11-29 22:20', { title: 'Inj Sample Glargine', dose_given: '10 units' }), insulin('2026-11-29 22:05')] })])
    expect(rows.map((r) => [r.time, r.grbs, r.insulin, r.doseAt, r.sign])).toEqual([
      ['22:00', '320', 'Inj Sample Actrapid', 'at 22:05', 'GRBS: Sample Nurse A · SC · Sample Nurse B'],
      ['22:20', '', 'Inj Sample Glargine', null, 'SC · Sample Nurse B'],
    ])
    // A dose recorded with its reading, at the same minute, says no time of its own; one given after midnight names its day.
    expect(sugarPrint([reading('2026-11-29 06:00', { insulin: [insulin('2026-11-29 06:00')] })])[0].doseAt).toBeNull()
    expect(sugarPrint([reading('2026-11-29 23:50', { insulin: [insulin('2026-11-30 00:10')] })])[0].doseAt).toBe('at 30 Nov 00:10')
  })

  it('rings a dose not given with its reason, and says when an older order was not marked insulin', () => {
    const rows = sugarPrint([
      reading('2026-11-29 14:00', { grbs: 110, insulin: [insulin('2026-11-29 14:05', { status: 'held', dose_given: null, remarks: 'Not needed (sugar in range)', group: 'not_marked', title: 'Inj Sample Older Order' })] }),
      reading('2026-11-29 18:00', { grbs: 130, insulin: [insulin('2026-11-29 18:05', { status: 'refused', dose_given: null, remarks: null })] }),
    ])
    expect(rows.map((r) => [r.insulin, r.insulinNote, r.dose, r.omitted, r.doseNote])).toEqual([
      ['Inj Sample Older Order', 'dose decided at each time, not marked insulin', 'Not given', true, 'Not needed (sugar in range)'],
      ['Inj Sample Actrapid', null, 'Refused', true, null],
    ])
  })

  it('says a medicine recorded under "Another medicine…" is not marked insulin, never that its dose is decided at each time', () => {
    const rows = sugarPrint([
      reading('2026-11-29 06:10', { insulin: [insulin('2026-11-29 06:10', { group: 'other', title: 'Inj Sample premix', dose_given: null, dose: '18 units' })] }),
      reading('2026-11-29 06:20', { insulin: [insulin('2026-11-29 06:20', { group: 'other', title: 'Tab Sample-glipizide 5 mg', dose_given: null, dose: '5 mg', route: 'Oral' })] }),
    ])
    expect(rows.map((r) => [r.insulin, r.insulinNote, r.dose])).toEqual([
      ['Inj Sample premix', 'not marked insulin', '18 units'],
      ['Tab Sample-glipizide 5 mg', 'not marked insulin', '5 mg'],
    ])
  })

  it('says an insulin infusion was running at a reading, at its rate as set, never in units', () => {
    const [row] = sugarPrint([reading('2026-11-30 02:00', { grbs: 210, notes: 'Sample drowsy', drips: [{ dose_id: 9, title: 'Inj Sample Actrapid infusion', rate: '5 ml/hr', since: '2026-11-29 22:00', by: nurseA }] })])
    expect(row.lines).toEqual(['Insulin infusion running · 5 ml/hr since 29 Nov 10:00 PM, Sample Nurse A', 'Sample drowsy'])
  })

  it('marks a reading entered late', () => {
    expect(sugarPrint([reading('2026-11-29 06:00', { late: true, entered_at: '2026-11-29 08:30' })])[0].marks).toEqual(['entered 08:30'])
  })

  it('prints "DM since" and the drugs from the health summary, said to be from there, as written', () => {
    const dm: DmBlock = {
      since: { item_id: 3, title: 'Type 2 diabetes', since: '2018', changed_at: '2025-03-12 10:00', changed_by: 'Dr Sample Rao' },
      home: [{ title: 'Tab Sample Metformin 500 mg', detail: '1-0-1 after food', since: '2019', changed_at: null, changed_by: null }],
    }
    expect(dmPrint(dm)).toEqual({
      hidden: false,
      since: 'Type 2 diabetes, since 2018',
      sinceFrom: 'From the health summary, last changed 12 Mar 2025 by Dr Sample Rao',
      drugs: [{ key: 'h0', name: 'Tab Sample Metformin 500 mg', since: 'since 2019', detail: '1-0-1 after food', changed: null }],
    })
  })

  it('leaves the booklet’s lines to write on when there is no diabetes chosen or no regular medicine, and when this login may not read the health summary', () => {
    expect(dmPrint({ since: null, home: [] })).toEqual({ hidden: false, since: null, sinceFrom: null, drugs: [] })
    expect(DRUG_LINES).toBe(5)
    // dm null: this login may not read the health summary, so nothing of it is printed.
    expect(dmPrint(null)).toEqual({ hidden: true, since: null, sinceFrom: null, drugs: [] })
  })

  it('groups the log a day at a time, oldest first, whatever order it came in', () => {
    const sheet = diabeticPrint(null, [reading('2026-11-30 06:00'), reading('2026-11-29 22:00'), reading('2026-11-29 06:00')])
    expect(sheet.days.map((d) => [d.date, d.rows.map((r) => r.time)])).toEqual([
      ['2026-11-29', ['06:00', '22:00']],
      ['2026-11-30', ['06:00']],
    ])
  })
})
