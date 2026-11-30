import type { Flacc, FlaccItem, FlaccPoints, PainScale } from './nursingTypes'

/**
 * The booklet's pain assessment scales, in its own words, kept here once for the round form and the printed pain
 * sheet: FLACC ("Pain Scale: 0–5 Years") and the numeric rating ("Above 5 Years, 0–10"). Copied as the booklet prints
 * them, Face 2 included ("Frequent constant quivering chin, clenched jaw"), until the hospital says otherwise. Which
 * scale is offered for an age is the server's (the chart's pain_scale_for_age); either may be chosen for one score.
 */

/** Each FLACC item and its words for 0, 1 and 2, in the booklet's order. */
export const FLACC: { key: FlaccItem; label: string; words: [string, string, string] }[] = [
  { key: 'face', label: 'Face', words: ['No particular expression / smile', 'Occasional grimace / frown, withdrawn, disinterested', 'Frequent constant quivering chin, clenched jaw'] },
  { key: 'legs', label: 'Legs', words: ['Normal position or relaxed', 'Uneasy, restless, tense', 'Kicking, or legs drawn up'] },
  { key: 'activity', label: 'Activity', words: ['Lying quietly, normal position, moves easily', 'Squirming, shifting back and forth, tense', 'Arched, rigid or jerking'] },
  { key: 'cry', label: 'Cry', words: ['No cry (awake / asleep)', 'Moans or whimpers, occasional complaint', 'Crying steadily, screams, sobs, frequent complaints'] },
  { key: 'consolability', label: 'Consolability', words: ['Content, relaxed', 'Reassured by occasional touch / hugging / talking, distractible', 'Difficult to console or comfort'] },
]

/** The numeric rating's words, as the booklet prints them beside each score; 1 has none. */
export const NRS_WORDS: Record<number, string> = {
  0: 'No Pain',
  2: 'Just Noticeable',
  3: 'Mild',
  4: 'Uncomfortable',
  5: 'Annoying',
  6: 'Moderate',
  7: 'Strong',
  8: 'Severe',
  9: 'Horrible',
  10: 'Worst',
}

/** The scales by name, as the form and the print head them. */
export const SCALE_NAMES: Record<PainScale, string> = { nrs: 'Numeric rating, 0–10', flacc: 'FLACC, 0–5 years' }

/** The numeric rating's scores, 0 to 10. */
export const NRS_SCORES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

/**
 * The FLACC total of what has been chosen so far, for the form to show as it is tapped; null until all five are.
 * The server works out the total that is saved, from the five items, and never takes one sent.
 */
export function flaccTotal(detail: Partial<Flacc>): number | null {
  let total = 0
  for (const { key } of FLACC) {
    const points: FlaccPoints | undefined = detail[key]
    if (points !== 0 && points !== 1 && points !== 2) return null
    total += points
  }
  return total
}

/** A score in words, as the form and the sheet show it: "6 · Moderate", "1", "FLACC 7"; an older score with no scale said is its number. */
export function painWords(scale: PainScale | null | undefined, score: number): string {
  if (scale === 'flacc') return `FLACC ${score}`
  const word = NRS_WORDS[score]
  return word ? `${score} · ${word}` : String(score)
}
