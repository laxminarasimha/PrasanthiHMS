import { afterEach, describe, expect, it } from 'vitest'
import { complaintsWith, promptFor, setHospitalComplaints, systemOf } from './complaintList'

afterEach(() => setHospitalComplaints(null))

describe('the hospital’s changes to the pad’s complaint list', () => {
  it('adds complaints, rewords the questions of one, moves one to another system and takes one off', () => {
    const before = complaintsWith()
    expect(before.some((c) => c.name === 'Fever')).toBe(true)
    const feverAsk = promptFor('Fever').ask

    setHospitalComplaints({
      complaints: [
        { name: 'Heel pain', system: 'Bones and joints', ask: 'Morning or evening?', say: ['first steps'] },
        { name: 'Fever', system: 'Infections', ask: 'How many days?', say: [] },
      ],
      hidden: [before[1].name],
    })
    const list = complaintsWith()
    expect(list.length).toBe(before.length)
    expect(list.some((c) => c.name === before[1].name)).toBe(false)
    expect(systemOf('heel pain')).toBe('Bones and joints')
    expect(systemOf('Fever')).toBe('Infections')
    // The question is the hospital's; the answers left empty stay the built-in ones.
    expect(promptFor('Fever').ask).toBe('How many days?')
    expect(promptFor('Fever').say).toContain('high grade')
    expect(promptFor('Heel pain')).toEqual({ ask: 'Morning or evening?', say: ['first steps'] })

    // A doctor's own way still comes first, and falls back to the hospital's where it says nothing.
    const own = [{ name: 'Fever', system: '', ask: null, say: ['with chills'] }]
    expect(promptFor('Fever', own)).toEqual({ ask: 'How many days?', say: ['with chills'] })
    // A doctor's own complaint of the same name as one of the hospital's is not listed twice.
    expect(complaintsWith([{ name: 'Heel Pain', system: '', ask: null, say: [] }]).filter((c) => c.name.toLowerCase() === 'heel pain')).toHaveLength(1)

    setHospitalComplaints(undefined)
    expect(promptFor('Fever').ask).toBe(feverAsk)
    expect(complaintsWith()).toEqual(before)
  })
})
