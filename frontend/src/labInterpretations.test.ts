import { describe, expect, it } from 'vitest'
import { standardNote } from './labInterpretations'

describe('the standard note offered for a lab test', () => {
  it('is found by the names the lab uses for its sugar, HbA1c, thyroid and lipid tests', () => {
    for (const name of ['Fasting Blood Sugar - FBS', 'Fasting Blood Sugar (FBS)', 'FBS - Fasting Blood Sugar', 'Fasting Plasma Glucose']) expect(standardNote(name)).toContain('126 mg/dL or above: diabetes')
    for (const name of ['PPBS - Post Prandial Blood Sugar', 'PLBS']) expect(standardNote(name)).toContain('200 mg/dL or above: diabetes')
    for (const name of ['Random Blood Sugar - RBS', 'RBS Glucometer - Random Blood Sugar']) expect(standardNote(name)).toContain('random blood sugar of 200 mg/dL')
    expect(standardNote('Glycosylated Haemoglobin - HbA1c')).toContain('6.5 % or above: diabetes')
    for (const name of ['Thyroid Stimulating Hormone - TSH', 'Thyroid Stimulating Hormone (TSH)']) expect(standardNote(name)).toContain('0.4 – 4.0 µIU/mL')
    for (const name of ['Lipid Profile', 'Fasting Lipid Profile - FLP']) expect(standardNote(name)).toContain('LDL cholesterol below 100 mg/dL')
    expect(standardNote('Serum Uric Acid')).toContain('3.5 – 7.2 mg/dL')
    expect(standardNote('Vitamin D')).toContain('Below 20 ng/mL: deficiency')
    expect(standardNote('Vitamin B12')).toContain('Below 200 pg/mL: deficiency')
    expect(standardNote('CRP - C-Reactive Protein')).toContain('Below 6 mg/L')
  })

  it('gives both notes for a test that is two in one', () => {
    const both = standardNote('FBS + PPBS')
    expect(both).toContain('126 mg/dL or above: diabetes')
    expect(both).toContain('Two hours after a meal')
  })

  it('is not offered for another test whose name holds the same words', () => {
    for (const name of ['Fasting Urine Sugar - FUS', 'Random Urine Sugar', 'CSF Sugar/Protein', 'Pleural Fluid Sugar/Protein', 'Urine Uric Acid', '24 Hours Urine Uric Acid', 'Oral GTT - Glucose Tolerance Test', 'OGCT - 50g Glucose', 'Insulin Glucose Ratio', 'Continuous Glucose Monitoring - CGM', 'High Sensitive - CRP', 'CRP Latex', '1, 25 Dihydroxy Vitamin D Serum', 'Thyroid Profile', 'Anti Thyroid Antibodies', 'Para Thyroid Hormone - PTH', 'HDL Cholesterol', 'Total Cholesterol/HDL Ratio', 'Complete Blood Picture', 'Vitamin B6']) {
      expect([name, standardNote(name)]).toEqual([name, ''])
    }
  })
})
