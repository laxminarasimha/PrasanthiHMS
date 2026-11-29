import { describe, expect, it } from 'vitest'
import { bedName, careOf, careOfWho } from './format'
import { ATTENDANT_RELATIONS, CARE_OF_RELATIONS, MARITAL_STATUSES, particularsPayload, toParticulars } from './patientDetails'

describe('the C/O line on the case sheet', () => {
  it('names the father for S/o and D/o, the husband for W/o, and just "care of" otherwise', () => {
    expect(careOfWho('S/o')).toBe('Father')
    expect(careOfWho('D/o')).toBe('Father')
    expect(careOfWho('W/o')).toBe('Husband')
    expect(careOfWho('C/o')).toBe('Care of')
    expect(careOfWho(null)).toBe('Care of')
  })

  it('reads as the relation and the name, and a name with no relation as C/o', () => {
    expect(careOf({ care_of: 'Sample Ramaiah', care_of_relation: 'S/o' })).toEqual({ name: 'Sample Ramaiah', who: 'Father', line: 'S/o Sample Ramaiah', fatherOrHusband: true })
    expect(careOf({ care_of: 'Sample Rao', care_of_relation: 'W/o' })?.line).toBe('W/o Sample Rao')
    expect(careOf({ care_of: 'Sample Friend', care_of_relation: null })).toEqual({ name: 'Sample Friend', who: 'Care of', line: 'C/o Sample Friend', fatherOrHusband: false })
    expect(careOf({ care_of: '  ', care_of_relation: 'S/o' })).toBeNull()
  })
})

describe('a bed as read out', () => {
  it('names the room only where there is one', () => {
    expect(bedName({ ward: 'General Ward', room: '12', bed_no: '3' })).toBe('General Ward · Room 12 · Bed 3')
    expect(bedName({ ward: 'General Ward', room: null, bed_no: '3' })).toBe('General Ward · Bed 3')
    expect(bedName({ ward: 'General Ward', room: ' ', bed_no: '3' })).toBe('General Ward · Bed 3')
    expect(bedName({ ward: 'General Ward', room: '12', bed_no: '3' }, false)).toBe('Room 12 · Bed 3')
    expect(bedName(null)).toBe('')
  })
})

describe('the particulars lists', () => {
  it('match the server’s lists', () => {
    expect(CARE_OF_RELATIONS).toEqual(['S/o', 'W/o', 'D/o', 'C/o'])
    expect(MARITAL_STATUSES).toEqual(['Single', 'Married', 'Divorced', 'Widowed'])
    expect(ATTENDANT_RELATIONS).toEqual(['Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Grandparent', 'Other'])
  })

  it('turn a blank box into nothing recorded, and nothing recorded into a blank box', () => {
    const form = toParticulars({ care_of: 'Sample Ramaiah', care_of_relation: 'S/o', religion: null })
    expect(form.religion).toBe('')
    expect(form.care_of).toBe('Sample Ramaiah')
    const sent = particularsPayload({ ...form, mother_name: '  ', nationality: ' Indian ' })
    expect(sent.mother_name).toBeNull()
    expect(sent.nationality).toBe('Indian')
    expect(sent.care_of_relation).toBe('S/o')
  })
})
