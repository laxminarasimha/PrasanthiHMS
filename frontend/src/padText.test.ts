import { describe, expect, it } from 'vitest'
import { addSaying, complaintNames, formatComplaint, formatComplaints, formatHeaded, parseComplaint, parseComplaints, parseHeaded, promptFor } from './padText'

describe('the pad’s tables kept as text', () => {
  it('writes a complaint as one line that reads well, and reads it back the same', () => {
    const c = { name: 'Cough', frequency: 'At night', severity: 'Moderate', duration: '5 days', since: '2026-11-27' }
    const line = formatComplaint(c)
    expect(line).toBe('Cough × 5 days · Frequency: At night · Severity: Moderate · Since: 27 Nov 2026')
    expect(parseComplaint(line)).toEqual(c)
    expect(formatComplaint({ ...c, frequency: '', severity: '', since: '' })).toBe('Cough × 5 days')
  })

  it('reads complaints written before the table without losing a word', () => {
    expect(parseComplaint('Giddiness on getting up, for one week')).toEqual({ name: 'Giddiness on getting up, for one week', frequency: '', severity: '', duration: '', since: '' })
    expect(parseComplaint('Fever × 3 days')).toMatchObject({ name: 'Fever', duration: '3 days' })
    expect(parseComplaint('Pain · left side · Severity: Severe')).toMatchObject({ name: 'Pain · left side', severity: 'Severe' })
    for (const text of ['Fever × 3 days\nCough', 'Pain · left side', 'Headache · Since: last Diwali']) expect(formatComplaints(parseComplaints(text))).toBe(text)
  })

  it('keeps what is being typed, its last space too, and drops empty rows at the foot only', () => {
    expect(formatComplaints(parseComplaints('Loose '))).toBe('Loose ')
    expect(formatComplaints([...parseComplaints('Fever'), parseComplaint('')])).toBe('Fever')
    expect(complaintNames('Fever × 3 days\n\nCough ')).toEqual(['Fever', 'Cough'])
  })

  it('reads a text a heading at a time and keeps every other line', () => {
    const text = 'Cough: dry, worse at night\nKnown diabetic for ten years\nPast surgeries: Appendicectomy 2009\ncvs: S1 S2 heard'
    const { known, rest } = parseHeaded(text, ['Cough', 'Past surgeries', 'CVS'])
    expect(known).toEqual({ Cough: 'dry, worse at night', 'Past surgeries': 'Appendicectomy 2009', CVS: 'S1 S2 heard' })
    expect(rest).toBe('Known diabetic for ten years')
    expect(formatHeaded(['Cough', 'Past surgeries', 'CVS'], { ...known, Cough: 'dry ' }, rest)).toBe('Cough: dry \nPast surgeries: Appendicectomy 2009\nCVS: S1 S2 heard\nKnown diabetic for ten years')
    expect(formatHeaded(['Cough'], { Cough: '  ' }, '')).toBe('')
  })

  it('offers what to ask about a complaint, and adds an answer once', () => {
    expect(promptFor('Cough with phlegm').ask).toMatch(/Dry or productive/)
    expect(promptFor('Pain abdomen').say).toContain('relieved by food')
    // A particular pain has its own questions; a pain not in the list has the questions of any pain.
    expect(promptFor('Chest pain').ask).toMatch(/arm, jaw or back/)
    expect(promptFor('Headache').say).toContain('with dislike of light')
    expect(promptFor('Pain in the heel').ask).toMatch(/^Where\? What kind\?/)
    expect(promptFor('Palpitations').ask).toMatch(/Regular or irregular/)
    expect(promptFor('Vertigo').say).toContain('spinning')
    expect(promptFor('Hiccups').ask).toMatch(/How did it start/)
    expect(addSaying('', 'dry')).toBe('dry')
    expect(addSaying('dry', 'worse at night')).toBe('dry, worse at night')
    expect(addSaying('dry, worse at night', 'Dry')).toBe('dry, worse at night')
  })
})
