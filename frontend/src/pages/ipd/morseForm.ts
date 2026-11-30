import type { FallRisk, MorseBand, MorseItemKey, MorseOccasion, MorseScale, MorseScore, ScoreBody, Scores } from './nursingTypes'

/**
 * The fall-risk score's window (Morse) as it is filled in: one answer chosen for each of the six items, never one taken
 * for granted, and the remarks. Nothing is scored here: the server totals and bands what was answered, and files it
 * under what made it due. These helpers only say what is still to answer and word what the server sent.
 */

export type MorseDraft = { answers: Partial<Record<MorseItemKey, string>>; remarks: string }

export const blankDraft = (): MorseDraft => ({ answers: {}, remarks: '' })

/** Something chosen or typed: the window asks before it is closed. */
export const touched = (draft: MorseDraft): boolean => Object.keys(draft.answers).some((key) => Boolean(draft.answers[key as MorseItemKey])) || draft.remarks.trim() !== ''

/** The items not answered yet, in the scale's order. */
export const unanswered = (scale: MorseScale, draft: MorseDraft): MorseItemKey[] => scale.items.filter((item) => !draft.answers[item.key]).map((item) => item.key)

/** Each unanswered item's refusal, keyed as the server keys its own (answers.falls), so the window says it in one place. */
export function missingErrors(scale: MorseScale, draft: MorseDraft): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const item of scale.items) if (!draft.answers[item.key]) errors[`answers.${item.key}`] = `Answer ${item.label}.`
  return errors
}

/** What is sent: all six answers and the remarks, or null while one is unanswered (nothing unanswered is ever sent as No). */
export function scoreBody(scale: MorseScale, draft: MorseDraft): ScoreBody | null {
  if (unanswered(scale, draft).length > 0) return null
  const answers = {} as Record<MorseItemKey, string>
  for (const item of scale.items) answers[item.key] = draft.answers[item.key] as string
  const remarks = draft.remarks.trim()
  return { answers, remarks: remarks === '' ? null : remarks }
}

/** An item's answers as chips: each with its points, as the booklet prints them ("Yes · 25"). */
export const chipsOf = (scale: MorseScale, key: MorseItemKey): { value: string; label: string }[] =>
  (scale.items.find((item) => item.key === key)?.answers ?? []).map((answer) => ({ value: answer.key, label: `${answer.label} · ${answer.points}` }))

/** "High Risk", as the booklet's bands name them. */
export const bandLabel = (scale: MorseScale, band: MorseBand): string => scale.bands.find((b) => b.key === band)?.label ?? band

/** The pill a band is shown with: High red ("!"), Moderate amber, Low green. Only the kinds every badge already has. */
export const bandPill = (band: MorseBand): 'off' | 'warn' | 'ok' => (band === 'high' ? 'off' : band === 'moderate' ? 'warn' : 'ok')

/** One answer in words: "Crutches/Cane/Walker". An answer the scale no longer has is shown as it was stored. */
export const answerLabel = (scale: MorseScale, key: MorseItemKey, answer: string): string =>
  scale.items.find((item) => item.key === key)?.answers.find((a) => a.key === answer)?.label ?? answer

/** A score's answers in a line, item by item with its points: "History of Falls: Yes 25 · Secondary Diagnosis: No 0 …". */
export const answersLine = (scale: MorseScale, score: MorseScore): string =>
  score.items.map((i) => `${scale.items.find((item) => item.key === i.key)?.label ?? i.key}: ${answerLabel(scale, i.key, i.answer)} ${i.points}`).join(' · ')

/** What made a score due, as the list names it; filled in by the server, never asked. */
export const OCCASION_WORDS: Record<MorseOccasion, string> = {
  admission: 'At admission',
  daily: 'Daily',
  moved: 'After a bed move',
  fall: 'After a fall',
  operation: 'After an operation',
  reopened: 'Case reopened',
  other: 'Between the due times',
}

/** A score's occasion in words; nothing for a score that has none. */
export const occasionWords = (occasion: MorseOccasion | null): string => (occasion ? (OCCASION_WORDS[occasion] ?? '') : '')

/**
 * The question asked once before a No stands (the answer staying the nurse's): a No to History of Falls after a fall
 * recorded this stay, or to IV / Heparin Lock while a bottle of the stay is recorded running. Null for anything else.
 */
export const askBeforeNo = (scores: Scores, key: MorseItemKey, answer: string): string | null => (answer === 'no' ? (scores.confirm_no?.[key] ?? null) : null)

/** The case header's fall risk, from the stay's latest score: null when there is none, which is never read as low. */
export const riskOf = (scores: Scores): FallRisk | null => {
  const latest = scores.scores[0]
  return latest ? { band: latest.band, total: latest.total, scored_at: latest.scored_at } : null
}

/** An answer this screen can show: the scale and a list of scores. Anything else is not shown as "no scores". */
export const readable = (data: unknown): data is Scores => {
  const scores = data as Scores | null
  return Boolean(scores && Array.isArray(scores.scores) && scores.scale && Array.isArray(scores.scale.items))
}
