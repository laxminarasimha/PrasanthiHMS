import { describe, expect, it } from 'vitest'
import type { Chart, Vital } from './IpdChartPrint'
import { atWords, cappedOf, cappedWords, dateTime, enteredWords, fluidDayEnd, fluidDayWords, ml, nextDate, observationsKept, signedMl, softHyphens, startWords, urineWords, whoseLine, windowWords } from './nursingPrint'

describe('the words every nursing page writes the same way', () => {
  it('give every row its day and time, and a time in words its day only when it is not the row’s', () => {
    expect(dateTime('2026-11-29 14:00')).toBe('29 Nov 14:00')
    expect(atWords('2026-11-29 14:10', '2026-11-29')).toBe('2:10 PM')
    expect(atWords('2026-11-30 01:10', '2026-11-29 22:00')).toBe('30 Nov 1:10 AM')
    expect(atWords('2026-11-30 01:10')).toBe('30 Nov 1:10 AM')
    expect(enteredWords('2026-11-29 10:00', '2026-11-29 11:40')).toBe('entered 11:40')
    expect(enteredWords('2026-11-29 22:00', '2026-11-30 10:40')).toBe('entered 30 Nov 10:40')
  })

  it('give the booklet’s long words a place to break with a hyphen in a narrow cell, and leave every other word alone', () => {
    expect(softHyphens('Gait / Transferring')).toBe('Gait / Trans\u00ADferring')
    expect(softHyphens('Ambulatory Aid')).toBe('Ambu\u00ADlatory Aid')
    expect(softHyphens('Uncomfortable')).toBe('Uncom\u00ADfortable')
    expect(softHyphens('Oriented to Own Ability · Wheelchair-bound')).toBe('Oriented to Own Ability · Wheelchair-bound')
  })

  it('write millilitres and a balance as the booklet reads them', () => {
    expect([ml(0), ml(500), ml(2100), ml(14250)]).toEqual(['0', '500', '2,100', '14,250'])
    expect([signedMl(650), signedMl(-1300), signedMl(0)]).toEqual(['+650', '-1,300', '0'])
  })

  it('find the end of a fluid day by the calendar, across months, years and a leap day', () => {
    expect(fluidDayEnd('2026-11-29 08:00', '08:00')).toBe('2026-11-30 08:00')
    expect(fluidDayEnd('2026-11-29 02:00', '08:00')).toBe('2026-11-29 08:00')
    expect(fluidDayEnd('2026-11-30 14:15', '08:00')).toBe('2026-12-01 08:00')
    expect(fluidDayEnd('2026-12-31 09:00', '08:00')).toBe('2027-01-01 08:00')
    expect([nextDate('2028-02-28'), nextDate('2027-02-28'), nextDate('2100-02-28'), nextDate('2000-02-28')]).toEqual(['2028-02-29', '2027-03-01', '2100-03-01', '2000-02-29'])
    expect(windowWords('2026-11-29 08:00', '2026-11-30 08:00')).toBe('8:00 AM to 8:00 AM 30 Nov')
    expect(windowWords('2026-11-30 08:00', '2026-11-30 11:30')).toBe('8:00 AM to 11:30 AM')
    expect([startWords('08:00'), startWords('07:30')]).toEqual(['8 AM', '7:30 AM'])
  })

  it('head every printed page with the sheet, the patient and their numbers', () => {
    expect(whoseLine('Nurse notes', { ipd_no: 'IP00005', patient: { title: 'Mr', name: 'Sample Ravi Kumar', uhid: 'PH00012' } as never })).toBe('Nurse notes · Mr Sample Ravi Kumar · PH00012 · IP00005')
  })
})

describe('the chart’s own print beside the nursing pages', () => {
  const vital = (id: number, recorded_at: string, over: Partial<Vital> = {}): Vital => ({ id, recorded_at, temperature_f: null, pulse: null, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, pain_score: null, notes: null, recorder: null, ...over })

  it('names a fluid day by its window, so two of one date never read alike', () => {
    expect(fluidDayWords('2026-11-29 02:00', '2026-11-29 08:00')).toBe('29 Nov, 2:00 AM to 8:00 AM')
    expect(fluidDayWords('2026-11-29 08:00', '2026-11-30 08:00')).toBe('29 Nov, 8:00 AM to 8:00 AM 30 Nov')
    expect(fluidDayWords('2026-11-29 08:00')).toBe('29 Nov, from 8:00 AM')
  })

  it('keeps beside the TPR sheet only the sugar readings and pain scores whose own sheet does not print', () => {
    const vitals = [vital(1, '2026-11-29 06:00', { blood_sugar: 180 }), vital(2, '2026-11-29 07:00', { blood_sugar_mark: 'HI' }), vital(3, '2026-11-29 08:00', { pain_score: 4 }), vital(4, '2026-11-29 09:00', { pulse: 80 })]
    expect(observationsKept(vitals, 'all').map((v) => v.id)).toEqual([1, 2, 3, 4])
    expect(observationsKept(vitals, 'sugar_pain').map((v) => v.id)).toEqual([1, 2, 3])
    expect(observationsKept(vitals, 'sugar').map((v) => v.id)).toEqual([1, 2])
    expect(observationsKept(vitals, 'pain').map((v) => v.id)).toEqual([3])
    expect(observationsKept(vitals, 'none')).toEqual([])
  })

  it('leaves a round to the TPR sheet only when that sheet prints it, and keeps it with its note otherwise', () => {
    // 21: a round the TPR sheet does not hold (charted after its rounds were read); 22: one it holds.
    const night = vital(21, '2026-11-30 02:00', { temperature_f: 101.2, bp_systolic: 90, bp_diastolic: 60, notes: 'Sample rigors, doctor told' })
    const morning = vital(22, '2026-11-30 10:00', { temperature_f: 99, notes: 'Sample settled' })
    expect(observationsKept([night, morning], 'sugar_pain', new Set([22])).map((v) => v.id)).toEqual([21])
    expect(observationsKept([night, morning], 'none', new Set([22])).map((v) => v.id)).toEqual([21])
    expect(observationsKept([night, morning], 'sugar_pain', new Set([21, 22]))).toEqual([])
    // Not told what the sheet prints (the chart's own print): every round is left to it, as before.
    expect(observationsKept([night, morning], 'sugar_pain')).toEqual([])
  })

  it('counts a urine check as a reading of the diabetic chart, kept with the sugar readings and never lost', () => {
    const urine = vital(5, '2026-11-29 07:30', { urine_sugar: '++', urine_ketones: 'Nil', notes: 'Sample strip read' })
    const painNote = vital(6, '2026-11-29 08:30', { pain_score: 2, notes: 'Sample after a dressing' })
    expect([urineWords(urine), urineWords({ urine_sugar: null, urine_ketones: '+' }), urineWords({ urine_sugar: undefined, urine_ketones: undefined })]).toEqual(['Urine sugar ++ · ketones Nil', 'Urine ketones +', ''])
    // Beside the TPR sheet with the diabetic chart not printed, the urine check stays on the chart.
    expect(observationsKept([urine, painNote], 'sugar').map((v) => v.id)).toEqual([5, 6])
    // With the diabetic chart printed too, its note prints there, so it is not printed twice; a pain score's note has no
    // column on the pain page, so it stays.
    expect(observationsKept([urine, painNote], 'none').map((v) => v.id)).toEqual([6])
  })

  it('says what the chart’s latest readings leave out of the stay, by the server’s counts, and nothing when none is left out', () => {
    const chart = (vitals: number, fluids: number, counts?: Chart['counts']): Chart => ({
      vitals: Array.from({ length: vitals }, (_, i) => vital(i + 1, `2026-11-${String(29 - Math.floor(i / 10)).padStart(2, '0')} 10:00`)),
      orders: [],
      fluids: Array.from({ length: fluids }, (_, i) => ({ id: i + 1, recorded_at: '2026-11-28 10:00', direction: 'in' as const, kind: 'Oral', amount_ml: 100, notes: null, recorder: null })),
      fluid_days: [],
      counts,
    })
    expect(cappedOf(chart(30, 5, { vitals: 412, fluids: 5 }))).toEqual({ vitals: { shown: 30, of: 412 }, fluids: null })
    // A server one release behind sends no counts: nothing is said.
    expect(cappedOf(chart(30, 5))).toEqual({ vitals: null, fluids: null })
    // On days chosen after the oldest reading sent, nothing of them was left out; on or before it, some may have been.
    expect(cappedOf(chart(30, 5, { vitals: 412, fluids: 9 }), '2026-11-28').vitals).toBeNull()
    expect(cappedOf(chart(30, 5, { vitals: 412, fluids: 9 }), '2026-11-27')).toEqual({ vitals: { shown: 30, of: 412 }, fluids: { shown: 5, of: 9 } })
    // The 29th chosen, with the 28th's fluid day printed whole from 8 AM on the 28th for its early hours: the oldest entry
    // read is 10:00 on the 28th, so entries of that day may be missing, and the line says so.
    expect(cappedOf(chart(30, 5, { vitals: 412, fluids: 9 }), '2026-11-29', '2026-11-28 08:00').fluids).toEqual({ shown: 5, of: 9 })
    expect(cappedOf(chart(30, 5, { vitals: 412, fluids: 9 }), '2026-11-29').fluids).toBeNull()
    expect(cappedOf(chart(30, 5, { vitals: 412, fluids: 9 }), '2026-11-29', '2026-11-28 10:30').fluids).toBeNull()
    expect(cappedWords('observations', { shown: 300, of: 412 }, 'the case sheet’s TPR and intake / output chart prints')).toBe('The latest 300 of the stay’s 412 observations were read for this chart: the case sheet’s TPR and intake / output chart prints them all.')
  })
})
