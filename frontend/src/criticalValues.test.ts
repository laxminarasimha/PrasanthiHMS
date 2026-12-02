import { describe, expect, it } from 'vitest'
import { criticalFor, type CriticalLimit } from './criticalValues'

const limits: CriticalLimit[] = [
  { name: 'Haemoglobin', match: 'haemoglobin, hemoglobin', low: 5, high: 20, unit: 'g/dL' },
  { name: 'Total WBC count', match: 'wbc, leucocyte count', low: 2000, high: 50000, unit: 'cells/cu mm' },
  { name: 'Platelet count', match: 'platelet', low: 0.2, high: 10, unit: 'lakhs/cu mm' },
  { name: 'Potassium', match: 'potassium', low: 2.5, high: 6.5, unit: 'mmol/L' },
]

describe('a critical value, as the technician is warned of it', () => {
  it('is found by the reading’s name, and never for a urine reading, a ratio or words that are not a number', () => {
    expect(criticalFor('Serum Potassium (K+)', '6.9', limits)).toBe('above 6.5')
    expect(criticalFor('Serum Potassium (K+)', '2.1', limits)).toBe('below 2.5')
    expect(criticalFor('Serum Potassium (K+)', '4.4', limits)).toBe('')
    expect(criticalFor('Spot Urine Potassium', '90', limits)).toBe('')
    expect(criticalFor('Haemoglobin (Hb)', '4.6', limits)).toBe('below 5')
    expect(criticalFor('Glycosylated Haemoglobin - HbA1c', '4.6', limits)).toBe('')
    expect(criticalFor('Haemoglobin (Hb)', 'Nil', limits)).toBe('')
    expect(criticalFor('Haemoglobin (Hb)', '', limits)).toBe('')
    expect(criticalFor('Haemoglobin (Hb)', '4.6', undefined)).toBe('')
  })

  it('reads a count typed either way in the unit of its limit', () => {
    expect([criticalFor('Platelet Count', '2.4', limits), criticalFor('Platelets', '240,000', limits), criticalFor('Platelets Count', '0.15', limits), criticalFor('Platelets', '15000', limits)]).toEqual(['', '', 'below 0.2', 'below 0.2'])
    expect([criticalFor('Total WBC Count', '7,330', limits), criticalFor('WBCs', '7.3', limits), criticalFor('Total WBC Count', '62000', limits), criticalFor('WBCs', '1.2', limits)]).toEqual(['', '', 'above 50000', 'below 2000'])
  })
})
