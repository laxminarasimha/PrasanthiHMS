import { serverMs, shortDate, whenAt, whenSlot } from './chartClock'
import type { Ward, WardBed, WardItem } from './marTypes'

/**
 * The Ward view's cards, worded as the "Medicines due now or overdue" line on To do words them, so the two always say
 * the same. What is due comes from the server; between its answers an item only moves forward by the server's clock:
 * a due dose is overdue from its late mark, and any item leaves the card once it is no longer chased.
 */

export type WardLine = {
  kind: 'stat' | 'stat_late' | 'stat_held' | 'overdue' | 'due'
  text: string
  /** Overdue, or a STAT not yet recorded. */
  urgent: boolean
  /** Who ordered a STAT: the doctor, or the doctor a telephone order came from. */
  by: string | null
  orderId: number
}

export type BedNow = {
  lines: WardLine[]
  /** The first four lines; the rest are "and N more". */
  shown: WardLine[]
  more: number
  counts: { stat: number; overdue: number; due: number }
  urgent: boolean
  /** Medicines with no set times: never due, shown so they are not forgotten. */
  untimed: string[]
  /** "Nothing due now · next at 6 PM", when nothing at all is listed. */
  quiet: string | null
  /** Days since admission, part of a day counting as a day. */
  day: number
}

const SHOWN = 4
const ORDER: WardLine['kind'][] = ['stat', 'stat_late', 'stat_held', 'overdue', 'due']

/** An item at this moment: gone once no longer chased, overdue from its late mark. Never moved back. */
export function itemAt(item: WardItem, nowMs: number): WardItem['state'] | null {
  if (nowMs >= serverMs(item.chase_until)) return null
  if (item.state === 'due' && nowMs >= serverMs(item.late_from)) return 'overdue'
  return item.state
}

/** " (given 9:45 AM under another order, check first)", " (course ended 3 Dec, ask the doctor)". */
function suffixes(item: WardItem, today: string): string {
  let more = ''
  if (item.other_order_dose) more += ` (given ${whenAt(item.other_order_dose.at, today)} under another order, check first)`
  if (item.course_ended_on) more += ` (course ended ${shortDate(item.course_ended_on)}, ask the doctor)`
  return more
}

/** One bed's medicines at this moment, in the order a nurse should look at them: STAT first, then overdue, then due. */
export function bedNow(bed: WardBed, nowMs: number, today: string): BedNow {
  const lines: WardLine[] = []
  if (!bed.failed) {
    for (const item of bed.stat) {
      const state = itemAt(item, nowMs)
      if (state === null) continue
      const name = item.title + suffixes(item, today)
      if (state === 'not_given') lines.push({ kind: 'stat_held', text: `STAT not given${item.remarks ? ` (${item.remarks})` : ''}: ${name}`, urgent: false, by: item.ordered_by, orderId: item.order_id })
      else if (state === 'overdue') lines.push({ kind: 'stat_late', text: `STAT not recorded since ${whenAt(item.at, today)}: ${item.title}, check whether it was given${suffixes(item, today)}`, urgent: true, by: item.ordered_by, orderId: item.order_id })
      else lines.push({ kind: 'stat', text: `STAT: ${name}`, urgent: true, by: item.ordered_by, orderId: item.order_id })
    }
    for (const item of [...bed.overdue, ...bed.due]) {
      const state = itemAt(item, nowMs)
      if (state === null || state === 'not_given') continue
      const name = item.title + suffixes(item, today)
      if (state === 'overdue') lines.push({ kind: 'overdue', text: `Overdue since ${whenSlot(item.late_from, today)}, nothing recorded: ${name}`, urgent: true, by: null, orderId: item.order_id })
      else lines.push({ kind: 'due', text: `Due ${whenSlot(item.at, today)}: ${name}`, urgent: false, by: null, orderId: item.order_id })
    }
  }
  // Stable by kind: the server's own order within each kind is kept.
  const sorted = ORDER.reduce<WardLine[]>((all, kind) => all.concat(lines.filter((l) => l.kind === kind)), [])
  const untimed = bed.failed
    ? []
    : bed.untimed.map(
        (u) =>
          `Times not set: ${u.title}${u.frequency ? ` (${u.frequency})` : ''}${u.last_given_at ? ` · last given ${whenAt(u.last_given_at, today)}` : ''}${u.about_next ? ` · next about ${whenAt(u.about_next, today)}` : ''}`,
      )
  const quiet = bed.failed || sorted.length > 0 || untimed.length > 0 ? null : `Nothing due now${bed.next ? ` · next at ${whenSlot(bed.next, today)}` : ''}`
  const admitted = serverMs(bed.admitted_at)
  return {
    lines: sorted,
    shown: sorted.slice(0, SHOWN),
    more: Math.max(0, sorted.length - SHOWN),
    counts: {
      stat: sorted.filter((l) => l.kind === 'stat' || l.kind === 'stat_late' || l.kind === 'stat_held').length,
      overdue: sorted.filter((l) => l.kind === 'overdue').length,
      due: sorted.filter((l) => l.kind === 'due').length,
    },
    urgent: sorted.some((l) => l.urgent),
    untimed,
    quiet,
    day: Number.isNaN(admitted) ? 1 : Math.max(1, Math.ceil((nowMs - admitted) / 86400000)),
  }
}

/** The beds by ward, in the server's order (ward, then bed number); stays with no bed come last, together. */
export function wardGroups(ward: Ward): { name: string; beds: WardBed[] }[] {
  const groups: { name: string; beds: WardBed[] }[] = []
  for (const bed of ward.beds) {
    const name = bed.bed ? bed.bed.ward : 'No bed yet'
    const last = groups[groups.length - 1]
    if (last && last.name === name) last.beds.push(bed)
    else groups.push({ name, beds: [bed] })
  }
  return groups
}
