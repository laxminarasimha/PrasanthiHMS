import { initialsKey, initialsMap, recorderKey, recorderOf, type Recorder } from './marPrint'
import { dateTime, oldestFirst } from './nursingPrint'
import type { FlaccItem, PainRow } from './nursingTypes'
import { FLACC, NRS_WORDS } from './painScales'

/*
 * The pain scores of a stay laid out for paper, as the booklet's pain page has its two scales: a log for each scale
 * used, under that scale's own words. Each score is printed on the scale it was recorded on, never worked out again
 * from the patient's age today, and a FLACC total is the server's. A score saved before the scales were recorded has
 * no scale: it prints with the numbers, said so, since an older FLACC total cannot be told from a 0-10 score.
 */

/** `day`: the score's day ("YYYY-MM-DD"), the group it prints in. */
export type FlaccPrintRow = { key: string; day: string; when: string; by: string; items: Record<FlaccItem, string>; total: string }
export type NrsPrintRow = { key: string; day: string; when: string; by: string; score: string; word: string }
export type PainPrint = {
  flacc: FlaccPrintRow[]
  nrs: NrsPrintRow[]
  /** Who the initials are: those who recorded a score on the days printed. */
  key: { initials: string; name: string }[]
}

/** Everyone who recorded a pain score on the days printed. */
export const painRecorders = (rows: PainRow[]): Recorder[] => rows.map((row) => recorderOf(row.by))

/** The scores laid out for paper, oldest first. `rows` are already kept to the days to print. `labels`: the case sheet's initials. */
export function painPrint(rows: PainRow[], labels?: Map<string, string>): PainPrint {
  const people = painRecorders(rows)
  const label = labels ?? initialsMap(people)
  const by = (row: PainRow) => label.get(recorderKey(recorderOf(row.by))) ?? '?'
  const ordered = oldestFirst(rows, (row) => row.at, (row) => row.vital_id)
  const flacc: FlaccPrintRow[] = []
  const nrs: NrsPrintRow[] = []
  for (const row of ordered) {
    if (row.scale === 'flacc') {
      const items = {} as Record<FlaccItem, string>
      for (const { key } of FLACC) items[key] = row.detail ? String(row.detail[key]) : ''
      flacc.push({ key: `p${row.vital_id}`, day: row.at.slice(0, 10), when: dateTime(row.at), by: by(row), items, total: String(row.score) })
    } else {
      nrs.push({ key: `p${row.vital_id}`, day: row.at.slice(0, 10), when: dateTime(row.at), by: by(row), score: String(row.score), word: row.scale === 'nrs' ? (NRS_WORDS[row.score] ?? '') : 'Scale not recorded' })
    }
  }
  return { flacc, nrs, key: initialsKey(people, label) }
}
