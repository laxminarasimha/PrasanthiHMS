import { describe, expect, it } from 'vitest'
import { medicineKind } from './medicineKind'

describe('the form a medicine comes in', () => {
  it('is read from the pharmacy’s type first, then from the name', () => {
    expect(medicineKind('TAB', 'Sample 500')?.short).toBe('Tab')
    expect(medicineKind('Syrup', 'Sample Tablet look-alike')?.short).toBe('Syr')
    expect(medicineKind(null, 'Sample 5mg Tablet')?.short).toBe('Tab')
    expect(medicineKind(null, 'Syp. Sample')?.doses).toContain('5 ml')
    expect(medicineKind(null, 'Inj Sample 1g')?.short).toBe('Inj')
  })

  it('is not guessed from letters inside another word, and a type in the pharmacy’s own words is still shown', () => {
    expect(medicineKind(null, 'Sample Stable 10')).toBeNull()
    expect(medicineKind(null, 'Captopril Sample')).toBeNull()
    expect(medicineKind('Surgical', 'Sample Gauze')).toEqual({ short: 'Surgi.', doses: [] })
    expect(medicineKind('', '')).toBeNull()
  })
})
