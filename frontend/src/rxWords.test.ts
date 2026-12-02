import { describe, expect, it } from 'vitest'
import { bmiOf, frequencyInWords, fromThen, headedLine, onePageScale } from './rxWords'

describe('the words of the printed prescription', () => {
  it('says a frequency in plain words, and leaves alone what is not written as counts', () => {
    expect(frequencyInWords('1-0-1')).toBe('Morning · Night')
    expect(frequencyInWords('1-1-1')).toBe('Morning · Afternoon · Night')
    expect(frequencyInWords('0-0-1')).toBe('Night')
    expect(frequencyInWords('2-0-1')).toBe('Morning 2 · Night 1')
    expect(frequencyInWords('½-0-½')).toBe('Morning ½ · Night ½')
    expect(frequencyInWords('1-1-1-1')).toBe('Morning · Afternoon · Evening · Night')
    expect(frequencyInWords('SOS')).toBe('')
    expect(frequencyInWords('Once a week')).toBe('')
    expect(frequencyInWords('0-0-0')).toBe('')
    expect(frequencyInWords(null)).toBe('')
  })

  it('splits a headed line, and not a sentence that holds a colon far in', () => {
    expect(headedLine('CVS: S1 S2 heard')).toEqual({ heading: 'CVS', text: 'S1 S2 heard' })
    expect(headedLine('Hypertension for six years')).toEqual({ heading: '', text: 'Hypertension for six years' })
    expect(headedLine('Note:')).toEqual({ heading: '', text: 'Note:' })
    expect(headedLine('The patient says the pain started after a long journey by bus: since then daily').heading).toBe('')
  })

  it('works out the BMI and how far the next visit is', () => {
    expect(bmiOf(68, 162)).toBe('25.9')
    expect(bmiOf(null, 162)).toBe('')
    expect(fromThen('2026-12-10', '2026-12-03')).toBe('after 1 week')
    expect(fromThen('2026-12-08', '2026-12-03')).toBe('after 5 days')
    expect(fromThen('2027-01-02', '2026-12-03')).toBe('after 1 month')
    expect(fromThen('2026-12-03', '2026-12-03')).toBe('')
  })

  it('draws a prescription a little too long for its page smaller, and lets a much longer one run on', () => {
    expect(onePageScale(900, 1000)).toBe(1)
    expect(onePageScale(1100, 1000)).toBe(0.89)
    // Far too long to shrink and still be read: it takes a second page at its own size.
    expect(onePageScale(1400, 1000)).toBe(1)
    expect(onePageScale(0, 1000)).toBe(1)
  })
})
