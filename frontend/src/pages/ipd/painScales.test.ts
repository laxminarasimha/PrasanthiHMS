import { describe, expect, it } from 'vitest'
import type { NoteFigures, PainScale } from './nursingTypes'
import { FLACC, NRS_SCORES, NRS_WORDS, SCALE_NAMES, flaccTotal, painWords } from './painScales'

/** True only when the two types are one and the same. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

describe('the booklet’s pain scales', () => {
  it('has FLACC’s five items in the booklet’s order, each with its words for 0, 1 and 2', () => {
    expect(FLACC.map((item) => item.key)).toEqual(['face', 'legs', 'activity', 'cry', 'consolability'])
    expect(FLACC.map((item) => item.label)).toEqual(['Face', 'Legs', 'Activity', 'Cry', 'Consolability'])
    for (const item of FLACC) {
      expect(item.words).toHaveLength(3)
      for (const words of item.words) expect(words.trim()).not.toBe('')
    }
  })

  it('copies Face 2 as the booklet prints it, until the hospital says otherwise', () => {
    expect(FLACC[0].words[2]).toBe('Frequent constant quivering chin, clenched jaw')
    expect(FLACC[3].words).toEqual(['No cry (awake / asleep)', 'Moans or whimpers, occasional complaint', 'Crying steadily, screams, sobs, frequent complaints'])
  })

  it('has the numeric rating’s words beside each score but 1, as printed', () => {
    expect(NRS_SCORES).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(NRS_SCORES.map((score) => NRS_WORDS[score] ?? null)).toEqual(['No Pain', null, 'Just Noticeable', 'Mild', 'Uncomfortable', 'Annoying', 'Moderate', 'Strong', 'Severe', 'Horrible', 'Worst'])
    expect(SCALE_NAMES).toEqual({ nrs: 'Numeric rating, 0–10', flacc: 'FLACC, 0–5 years' })
  })

  it('shows a FLACC total only once all five are chosen, and never takes a missing item as 0', () => {
    expect(flaccTotal({})).toBeNull()
    expect(flaccTotal({ face: 2, legs: 1, activity: 0, cry: 2 })).toBeNull()
    expect(flaccTotal({ face: 2, legs: 1, activity: 0, cry: 2, consolability: 1 })).toBe(6)
    expect(flaccTotal({ face: 0, legs: 0, activity: 0, cry: 0, consolability: 0 })).toBe(0)
    expect(flaccTotal({ face: 2, legs: 2, activity: 2, cry: 2, consolability: 2 })).toBe(10)
  })

  it('says a score with its word', () => {
    expect(painWords('nrs', 6)).toBe('6 · Moderate')
    expect(painWords('nrs', 1)).toBe('1')
    expect(painWords('nrs', 0)).toBe('0 · No Pain')
    expect(painWords('flacc', 7)).toBe('FLACC 7')
    // An older score, whose scale was not said, is only its number with the booklet's word: never called FLACC.
    expect(painWords(null, 4)).toBe('4 · Uncomfortable')
  })

  it('reads a nursing note’s pain on the scale it was scored on, as a TPR row’s', () => {
    const figures: NoteFigures = { vital_id: 1, at: '2026-11-29 08:00', readable: true, pain: 7, pain_scale: 'flacc' }
    expect(painWords(figures.pain_scale, figures.pain ?? 0)).toBe('FLACC 7')
    // A note's figures from a server that does not send the scale: the number with the 0-10 words, as an older score.
    const older: NoteFigures = { vital_id: 2, at: '2026-11-29 08:00', readable: true, pain: 7 }
    expect(painWords(older.pain_scale, older.pain ?? 0)).toBe('7 · Strong')
    // The note's scale is the chart's, spelt out where types.ts cannot import it.
    const same: Same<NonNullable<NoteFigures['pain_scale']>, PainScale> = true
    expect(same).toBe(true)
  })
})
