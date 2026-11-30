import { describe, expect, it } from 'vitest'
import { morsePrint, OCCASION_WORDS } from './morsePrint'
import type { MorseScale, MorseScore } from './nursingTypes'

// ---- Made-up answers, in the shapes the server sends (GET …/chart/scores) ----

/** The scale as the server defines it (AdmissionScore::MORSE and BANDS), in the booklet's words. */
const scale: MorseScale = {
  items: [
    { key: 'falls', label: 'History of Falls', answers: [{ key: 'yes', label: 'Yes', points: 25 }, { key: 'no', label: 'No', points: 0 }] },
    { key: 'secondary', label: 'Secondary Diagnosis', answers: [{ key: 'yes', label: 'Yes', points: 15 }, { key: 'no', label: 'No', points: 0 }] },
    { key: 'aid', label: 'Ambulatory Aid', answers: [{ key: 'furniture', label: 'Furniture', points: 30 }, { key: 'crutches', label: 'Crutches/Cane/Walker', points: 15 }, { key: 'none', label: 'None / Bedrest / Wheel Chair', points: 0 }] },
    { key: 'iv', label: 'IV / Heparin Lock', answers: [{ key: 'yes', label: 'Yes', points: 20 }, { key: 'no', label: 'No', points: 0 }] },
    { key: 'gait', label: 'Gait / Transferring', answers: [{ key: 'impaired', label: 'Impaired', points: 20 }, { key: 'weak', label: 'Weak', points: 10 }, { key: 'normal', label: 'Normal / Bedrest / Immobile', points: 0 }] },
    { key: 'mental', label: 'Mental Status', answers: [{ key: 'forgets', label: 'Forgets Limitations', points: 15 }, { key: 'oriented', label: 'Oriented to Own Ability', points: 0 }] },
  ],
  bands: [
    { key: 'low', from: 0, to: 24, label: 'Low Risk' },
    { key: 'moderate', from: 25, to: 44, label: 'Moderate Risk' },
    { key: 'high', from: 45, to: null, label: 'High Risk' },
  ],
}
const nurse = { id: 8, name: 'Sample Nurse' }
const items = (falls: string, aid: string, iv: string, points: [number, number, number]): MorseScore['items'] => [
  { key: 'falls', answer: falls, points: points[0] },
  { key: 'secondary', answer: 'no', points: 0 },
  { key: 'aid', answer: aid, points: points[1] },
  { key: 'iv', answer: iv, points: points[2] },
  { key: 'gait', answer: 'normal', points: 0 },
  { key: 'mental', answer: 'oriented', points: 0 },
]
const score = (id: number, scored_at: string, over: Partial<MorseScore> = {}): MorseScore => ({ id, scored_at, items: items('no', 'none', 'no', [0, 0, 0]), total: 0, band: 'low', occasion: 'daily', remarks: null, by: nurse, removable: false, ...over })

describe('the fall-risk scores on paper', () => {
  it('prints the scale once, as the server defines it, with the bands highest first as on the booklet', () => {
    const plan = morsePrint(scale, [])
    expect(plan.legend.map((item) => `${item.factor} | ${item.scale}`)).toEqual([
      '1. History of Falls | Yes (25) / No (0)',
      '2. Secondary Diagnosis | Yes (15) / No (0)',
      '3. Ambulatory Aid | Furniture (30) / Crutches/Cane/Walker (15) / None / Bedrest / Wheel Chair (0)',
      '4. IV / Heparin Lock | Yes (20) / No (0)',
      '5. Gait / Transferring | Impaired (20) / Weak (10) / Normal / Bedrest / Immobile (0)',
      '6. Mental Status | Forgets Limitations (15) / Oriented to Own Ability (0)',
    ])
    expect(plan.bands).toBe('High Risk: 45 + · Moderate Risk: 25–44 · Low Risk: 0–24')
    expect(plan.columns.map((c) => c.label)).toEqual(['History of Falls', 'Secondary Diagnosis', 'Ambulatory Aid', 'IV / Heparin Lock', 'Gait / Transferring', 'Mental Status'])
  })

  it('prints each assessment, oldest first, with each answer and the points it scored as stored, the total and the risk as sent', () => {
    // Stored as scored: the points print as they were kept, never scored again from today's scale.
    const high = score(2, '2026-11-29 15:30', { items: items('yes', 'crutches', 'yes', [25, 15, 20]), total: 60, band: 'high', occasion: 'moved', remarks: ' Sample bed rails up ' })
    const plan = morsePrint(scale, [high, score(1, '2026-11-28 09:00', { occasion: 'admission' })])
    expect(plan.rows.map((r) => [r.when, r.occasion, r.total, r.band, r.high, r.by])).toEqual([
      ['28 Nov 09:00', 'on admission', '0', 'Low Risk', false, 'Sample Nurse'],
      ['29 Nov 15:30', 'after a bed move', '60', 'High Risk', true, 'Sample Nurse'],
    ])
    expect(plan.rows[1].cells.map((cell) => `${cell.answer} ${cell.points}`)).toEqual(['Yes 25', 'No 0', 'Crutches/Cane/Walker 15', 'Yes 20', 'Normal / Bedrest / Immobile 0', 'Oriented to Own Ability 0'])
    expect(plan.rows[1].remarks).toBe('Sample bed rails up')
    expect(plan.rows[0].remarks).toBeNull()
  })

  it('says what made a score due as the server filled it in, nothing for "other", and the nurse it could not name', () => {
    expect(OCCASION_WORDS).toMatchObject({ daily: 'daily', fall: 'after a fall', operation: 'after an operation', reopened: 'case reopened', other: '' })
    const plan = morsePrint(scale, [score(3, '2026-11-29 09:00', { occasion: 'other', by: null }), score(4, '2026-11-29 10:00', { occasion: null })])
    expect(plan.rows.map((r) => [r.occasion, r.by])).toEqual([
      [null, 'Not known'],
      [null, 'Sample Nurse'],
    ])
  })

  it('prints an answer the scale no longer has as it was stored, and leaves an item not stored empty', () => {
    const odd = score(5, '2026-11-29 09:00', { items: [{ key: 'falls', answer: 'unsure', points: 0 }] })
    const cells = morsePrint(scale, [odd]).rows[0].cells
    expect(cells[0]).toEqual({ key: 'falls', answer: 'unsure', points: '0' })
    expect(cells[1]).toEqual({ key: 'secondary', answer: '', points: '' })
  })
})
