import { describe, expect, it } from 'vitest'
import {
  answerLabel,
  answersLine,
  askBeforeNo,
  bandLabel,
  bandPill,
  blankDraft,
  chipsOf,
  missingErrors,
  occasionWords,
  readable,
  riskOf,
  scoreBody,
  touched,
  unanswered,
} from './morseForm'
import type { MorseScale, MorseScore, Scores } from './nursingTypes'

/** The booklet's scale, as the server sends it. Made-up scores throughout. */
const SCALE: MorseScale = {
  items: [
    { key: 'falls', label: 'History of Falls', answers: [{ key: 'yes', label: 'Yes', points: 25 }, { key: 'no', label: 'No', points: 0 }] },
    { key: 'secondary', label: 'Secondary Diagnosis', answers: [{ key: 'yes', label: 'Yes', points: 15 }, { key: 'no', label: 'No', points: 0 }] },
    {
      key: 'aid',
      label: 'Ambulatory Aid',
      answers: [
        { key: 'furniture', label: 'Furniture', points: 30 },
        { key: 'crutches', label: 'Crutches/Cane/Walker', points: 15 },
        { key: 'none', label: 'None / Bedrest / Wheel Chair', points: 0 },
      ],
    },
    { key: 'iv', label: 'IV / Heparin Lock', answers: [{ key: 'yes', label: 'Yes', points: 20 }, { key: 'no', label: 'No', points: 0 }] },
    {
      key: 'gait',
      label: 'Gait / Transferring',
      answers: [
        { key: 'impaired', label: 'Impaired', points: 20 },
        { key: 'weak', label: 'Weak', points: 10 },
        { key: 'normal', label: 'Normal / Bedrest / Immobile', points: 0 },
      ],
    },
    { key: 'mental', label: 'Mental Status', answers: [{ key: 'forgets', label: 'Forgets Limitations', points: 15 }, { key: 'oriented', label: 'Oriented to Own Ability', points: 0 }] },
  ],
  bands: [
    { key: 'low', from: 0, to: 24, label: 'Low Risk' },
    { key: 'moderate', from: 25, to: 44, label: 'Moderate Risk' },
    { key: 'high', from: 45, to: null, label: 'High Risk' },
  ],
}
const SIX = { falls: 'no', secondary: 'yes', aid: 'crutches', iv: 'yes', gait: 'weak', mental: 'oriented' }
const score = (over: Partial<MorseScore> = {}): MorseScore => ({
  id: 5,
  scored_at: '2026-11-29 08:10',
  items: [
    { key: 'falls', answer: 'no', points: 0 },
    { key: 'secondary', answer: 'yes', points: 15 },
    { key: 'aid', answer: 'crutches', points: 15 },
    { key: 'iv', answer: 'yes', points: 20 },
    { key: 'gait', answer: 'weak', points: 10 },
    { key: 'mental', answer: 'oriented', points: 0 },
  ],
  total: 60,
  band: 'high',
  occasion: 'admission',
  remarks: null,
  by: { id: 3, name: 'Sample Nurse A' },
  removable: false,
  ...over,
})
const scores = (over: Partial<Scores> = {}): Scores => ({ scale: SCALE, scores: [], hints: {}, confirm_no: {}, due: null, open: true, now: '2026-11-29 09:30', ...over })

describe('the fall-risk window as it is filled in', () => {
  it('starts with nothing chosen, and counts as typed once anything is chosen or written', () => {
    expect(blankDraft()).toEqual({ answers: {}, remarks: '' })
    expect(touched(blankDraft())).toBe(false)
    expect(touched({ answers: { aid: 'none' }, remarks: '' })).toBe(true)
    expect(touched({ answers: {}, remarks: '  ' })).toBe(false)
    expect(touched({ answers: {}, remarks: 'Sample remark' })).toBe(true)
  })

  it('says which items are still to answer, in the scale’s order and in the server’s own words and keys', () => {
    const draft = { answers: { aid: 'none', falls: 'yes' }, remarks: '' }
    expect(unanswered(SCALE, draft)).toEqual(['secondary', 'iv', 'gait', 'mental'])
    expect(missingErrors(SCALE, draft)).toEqual({
      'answers.secondary': 'Answer Secondary Diagnosis.',
      'answers.iv': 'Answer IV / Heparin Lock.',
      'answers.gait': 'Answer Gait / Transferring.',
      'answers.mental': 'Answer Mental Status.',
    })
  })

  it('sends nothing while one item is unanswered, then all six as chosen, never a total, a band or an occasion', () => {
    expect(scoreBody(SCALE, { answers: { ...SIX, mental: '' }, remarks: '' })).toBeNull()
    expect(scoreBody(SCALE, { answers: SIX, remarks: '  Sample remark  ' })).toEqual({ answers: SIX, remarks: 'Sample remark' })
    const body = scoreBody(SCALE, { answers: SIX, remarks: ' ' })
    expect(body).toEqual({ answers: SIX, remarks: null })
    expect(Object.keys(body ?? {})).toEqual(['answers', 'remarks'])
  })
})

describe('the scale and the scores in words', () => {
  it('offers each answer with its points, as the booklet prints them', () => {
    expect(chipsOf(SCALE, 'aid')).toEqual([
      { value: 'furniture', label: 'Furniture · 30' },
      { value: 'crutches', label: 'Crutches/Cane/Walker · 15' },
      { value: 'none', label: 'None / Bedrest / Wheel Chair · 0' },
    ])
    expect(chipsOf(SCALE, 'falls').map((c) => c.label)).toEqual(['Yes · 25', 'No · 0'])
  })

  it('names the bands as the booklet does, each with a badge kind every badge already has', () => {
    expect([bandLabel(SCALE, 'low'), bandLabel(SCALE, 'moderate'), bandLabel(SCALE, 'high')]).toEqual(['Low Risk', 'Moderate Risk', 'High Risk'])
    expect([bandPill('low'), bandPill('moderate'), bandPill('high')]).toEqual(['ok', 'warn', 'off'])
  })

  it('reads a score’s answers item by item with the points stored, an answer the scale no longer has as stored', () => {
    expect(answersLine(SCALE, score())).toBe(
      'History of Falls: No 0 · Secondary Diagnosis: Yes 15 · Ambulatory Aid: Crutches/Cane/Walker 15 · IV / Heparin Lock: Yes 20 · Gait / Transferring: Weak 10 · Mental Status: Oriented to Own Ability 0',
    )
    expect(answerLabel(SCALE, 'aid', 'stick')).toBe('stick')
  })

  it('says what made a score due, filled in by the server', () => {
    expect(['admission', 'daily', 'moved', 'fall', 'operation', 'reopened', 'other'].map((o) => occasionWords(o as MorseScore['occasion']))).toEqual([
      'At admission',
      'Daily',
      'After a bed move',
      'After a fall',
      'After an operation',
      'Case reopened',
      'Between the due times',
    ])
    expect(occasionWords(null)).toBe('')
  })
})

describe('what the window asks, and what the header is told', () => {
  it('asks before a No only where something recorded bears on it, and only for No', () => {
    const asking = scores({ confirm_no: { falls: 'A fall was recorded at 2:40 AM on 29 Nov. Answer No?' } })
    expect(askBeforeNo(asking, 'falls', 'no')).toBe('A fall was recorded at 2:40 AM on 29 Nov. Answer No?')
    expect(askBeforeNo(asking, 'falls', 'yes')).toBeNull()
    expect(askBeforeNo(asking, 'iv', 'no')).toBeNull()
    expect(askBeforeNo(scores({ confirm_no: undefined }), 'falls', 'no')).toBeNull()
  })

  it('tells the header the latest score, and nothing (never low) when there is none', () => {
    expect(riskOf(scores({ scores: [score({ scored_at: '2026-11-29 09:00' }), score({ id: 4, total: 15, band: 'low' })] }))).toEqual({ band: 'high', total: 60, scored_at: '2026-11-29 09:00' })
    expect(riskOf(scores())).toBeNull()
  })

  it('takes only an answer it can read', () => {
    expect(readable(scores())).toBe(true)
    expect([readable(null), readable({}), readable({ scores: [] }), readable('<html>')]).toEqual([false, false, false, false])
  })
})
