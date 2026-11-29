import { describe, expect, it } from 'vitest'
import { initialsOf } from './marTypes'

describe('initials on the medicine chart', () => {
  it('takes the first letters of the first and last words', () => {
    expect(initialsOf('Sample Nurse')).toBe('SN')
    expect(initialsOf('Anitha Kumari Rao')).toBe('AR')
    expect(initialsOf('K.V.S.R. Murthy')).toBe('KM')
  })

  it('leaves out a title such as Dr or Sr', () => {
    expect(initialsOf('Dr. Sample Doctor')).toBe('SD')
    expect(initialsOf('Dr Sample Doctor')).toBe('SD')
    expect(initialsOf('  sr. a. kumari ')).toBe('AK')
  })

  it('gives one letter for one name, and a question mark for none', () => {
    expect(initialsOf('Lakshmi')).toBe('L')
    expect(initialsOf('')).toBe('?')
    expect(initialsOf(null)).toBe('?')
    expect(initialsOf('Dr.')).toBe('?')
  })
})
