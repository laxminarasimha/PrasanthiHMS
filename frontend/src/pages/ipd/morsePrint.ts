import { dateTime, oldestFirst } from './nursingPrint'
import type { MorseItemKey, MorseOccasion, MorseScale, MorseScore } from './nursingTypes'

/*
 * The fall-risk scores of a stay laid out for paper: the booklet's Morse scale once, as the server defines it (each
 * risk factor, its answers and their points, and the bands), then a row for each assessment with each answer and the
 * points it scored as stored, the total and the risk as the server worked them out. Nothing is scored again here, and
 * nothing but what was recorded prints: no "due" and no "not assessed".
 */

/** What made a score due, as the server filled it in, in words for the Date & time cell; nothing for "other". */
export const OCCASION_WORDS: Record<MorseOccasion, string> = {
  admission: 'on admission',
  daily: 'daily',
  moved: 'after a bed move',
  fall: 'after a fall',
  operation: 'after an operation',
  reopened: 'case reopened',
  other: '',
}

export type MorsePrintRow = {
  key: string
  /** The score's day ("YYYY-MM-DD"), the group it prints in. */
  day: string
  /** "29 Nov 15:30". */
  when: string
  /** "after a bed move", or null. */
  occasion: string | null
  /** Each risk factor in the scale's order: the answer as the booklet words it, and the points it scored. */
  cells: { key: MorseItemKey; answer: string; points: string }[]
  total: string
  /** "High Risk": printed in bold as a word, never as a colour. */
  band: string
  high: boolean
  /** The nurse, by full name. */
  by: string
  remarks: string | null
}

export type MorsePrint = {
  /** The scale, once: "1. History of Falls" and "Yes (25) / No (0)". */
  legend: { key: MorseItemKey; factor: string; scale: string }[]
  /** "High Risk: 45 + · Moderate Risk: 25–44 · Low Risk: 0–24", highest first as on the booklet. */
  bands: string
  /** The risk factors as the log's columns head them. */
  columns: { key: MorseItemKey; label: string }[]
  rows: MorsePrintRow[]
}

const range = (band: MorseScale['bands'][number]) => (band.to === null ? `${band.from} +` : `${band.from}–${band.to}`)

/** The scores laid out for paper, oldest first. `scores` are already kept to the days to print. */
export function morsePrint(scale: MorseScale, scores: MorseScore[]): MorsePrint {
  const bands = [...scale.bands].sort((x, y) => y.from - x.from)
  return {
    legend: scale.items.map((item, i) => ({ key: item.key, factor: `${i + 1}. ${item.label}`, scale: item.answers.map((answer) => `${answer.label} (${answer.points})`).join(' / ') })),
    bands: bands.map((band) => `${band.label}: ${range(band)}`).join(' · '),
    columns: scale.items.map((item) => ({ key: item.key, label: item.label })),
    rows: oldestFirst(scores, (s) => s.scored_at, (s) => s.id).map((score) => {
      const words = score.occasion ? OCCASION_WORDS[score.occasion] : ''
      return {
        key: `m${score.id}`,
        day: score.scored_at.slice(0, 10),
        when: dateTime(score.scored_at),
        occasion: words || null,
        cells: scale.items.map((item) => {
          const given = score.items.find((entry) => entry.key === item.key)
          if (!given) return { key: item.key, answer: '', points: '' }
          return { key: item.key, answer: item.answers.find((answer) => answer.key === given.answer)?.label ?? given.answer, points: String(given.points) }
        }),
        total: String(score.total),
        band: scale.bands.find((band) => band.key === score.band)?.label ?? score.band,
        high: score.band === 'high',
        by: score.by?.name ?? 'Not known',
        remarks: score.remarks && score.remarks.trim() ? score.remarks.trim() : null,
      }
    }),
  }
}
