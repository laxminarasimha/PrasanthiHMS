/**
 * Words for the printed prescription: what "1-0-1" means in plain words for the patient, and the lines of a part of
 * the pad (a complaint, a line of history, a finding) set out as a heading and what is said of it.
 */

const SLOTS: Record<number, string[]> = { 3: ['Morning', 'Afternoon', 'Night'], 4: ['Morning', 'Afternoon', 'Evening', 'Night'] }

/** "1-0-1" → "Morning · Night"; "2-0-1" → "Morning 2 · Night 1"; anything not written that way → ''. */
export function frequencyInWords(frequency: string | null | undefined): string {
  const parts = (frequency ?? '').trim().split('-').map((part) => part.trim())
  const names = SLOTS[parts.length]
  if (!names || !parts.every((part) => /^(\d+(\.\d+)?|½|¼|1\/2|1\/4)$/.test(part))) return ''
  const given = parts.map((part, i) => ({ part, name: names[i] })).filter(({ part }) => !/^0+(\.0+)?$/.test(part))
  if (given.length === 0) return ''
  const same = given.every(({ part }) => part === '1')
  return given.map(({ part, name }) => (same ? name : `${name} ${part}`)).join(' · ')
}

/** A line written as "Heading: what is said" (the pad's history and findings), split; a plain line has no heading. */
export function headedLine(line: string): { heading: string; text: string } {
  const at = line.indexOf(':')
  // A heading is a few words, not a sentence that happens to hold a colon.
  if (at < 1 || at > 40 || !line.slice(at + 1).trim()) return { heading: '', text: line.trim() }
  return { heading: line.slice(0, at).trim(), text: line.slice(at + 1).trim() }
}

export const linesOf = (text: string | null | undefined) => (text ?? '').split('\n').map((line) => line.trim()).filter(Boolean)

/** Body mass index from the weight and the height, to one decimal; '' when either is missing. */
export function bmiOf(weightKg: number | string | null | undefined, heightCm: number | string | null | undefined): string {
  const w = Number(weightKg)
  const h = Number(heightCm) / 100
  return w > 0 && h > 0 ? (w / (h * h)).toFixed(1) : ''
}

/** "in 7 days", "in 2 weeks", "in 1 month": how far a coming day is from another, for the next visit. */
export function fromThen(day: string, from: string): string {
  const n = Math.round((Date.parse(`${day.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86400000)
  if (n <= 0) return ''
  if (n % 30 === 0 && n >= 30) return `after ${n / 30} ${n === 30 ? 'month' : 'months'}`
  if (n % 7 === 0) return `after ${n / 7} ${n === 7 ? 'week' : 'weeks'}`
  return `after ${n} ${n === 1 ? 'day' : 'days'}`
}

/** A prescription only a little longer than its page is drawn that much smaller; a longer one runs on to a second page. */
const SMALLEST = 0.8

/** How much smaller the sheet is drawn on paper to stay on one page: 1 when it fits, or when it is far too long to. */
export function onePageScale(height: number, room: number): number {
  if (!(height > 0) || !(room > 0)) return 1
  const spare = room * 0.98
  if (height <= spare) return 1
  const scale = Math.floor((spare / height) * 100) / 100
  return scale >= SMALLEST ? scale : 1
}
