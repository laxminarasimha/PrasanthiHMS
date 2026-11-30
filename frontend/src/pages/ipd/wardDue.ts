import { clock } from '../../format'
import { addDays, roundClock, serverMs, shortDate, whenAt, whenSlot } from './chartClock'
import type { Ward, WardBed, WardItem, WardUntimed } from './marTypes'
import type { WardHandover, WardHandoverNote, WardNursing, WardVitals } from './nursingTypes'

/**
 * The Ward view's cards, worded as To do words its lines ("Medicines due now or overdue" and the four nursing lines),
 * so the two always say the same. What is due comes from the server; between its answers a line only moves forward by
 * the server's clock: a due dose is overdue from its late mark, vitals are late an hour after they fall due, and any
 * line leaves the card once it is no longer chased.
 *
 * One rank serves the card's line order, where a tap on it goes, and To do's "pressing first": urgent before not
 * urgent; within each, STAT, medicines (a stopped order's running bottle among them), vitals, handover, fall risk. Four
 * lines are shown, of every kind together, then "and N more". Nursing facts that are not late are short pills.
 */

/** The Ward view's choices (the "Show" strip): only the beds with something of that kind, each card opening its place. */
export type WardShow = 'medicines' | 'vitals' | 'fall_risk' | 'handover'
export const WARD_SHOWS: readonly WardShow[] = ['medicines', 'vitals', 'fall_risk', 'handover']

export type WardLineKind = 'stat' | 'stat_late' | 'stat_held' | 'stopped' | 'overdue' | 'unended' | 'due' | 'vitals' | 'handover_write' | 'handover_take' | 'fall_risk'

export type WardLine = {
  kind: WardLineKind
  text: string
  /** Pressing: a STAT not yet recorded, a time overdue, a bottle to take down or check, a nursing line past its urgent time. */
  urgent: boolean
  /** Who ordered a STAT: the doctor, or the doctor a telephone order came from. */
  by: string | null
  /** The medicine's order; 0 for a nursing line. */
  orderId: number
  /** Where the card opens when this line leads it. */
  to: string
  /** What the card's title says it opens. */
  title: string
}

/** A short pill on the card: an existing kind only, so every badge keeps its shape. */
export type WardPill = { kind: 'off' | 'status-ongoing' | 'ok'; text: string }

export type BedNow = {
  /** Every line listed, in rank order (a chosen kind first). */
  lines: WardLine[]
  /** The first four lines; the rest are "and N more". */
  shown: WardLine[]
  more: number
  /** The medicines' pills. */
  counts: { stat: number; overdue: number; due: number }
  /** The nursing facts' pills: High fall risk, vitals due soon, the handover given or taken. */
  pills: WardPill[]
  /** Something listed presses, or something could not be worked out. */
  urgent: boolean
  /** Medicines with no set times, never due themselves: shown so they are not forgotten (a bottle of one, by when it started). */
  untimed: string[]
  /** "The medicines could not be worked out…", "The nursing checks could not be worked out…": never "Nothing due now" beside them. */
  checks: string[]
  /** "Nothing due now · next at 6 PM", when nothing at all is listed. */
  quiet: string | null
  /** Days since admission, part of a day counting as a day. */
  day: number
  /** The choices of the strip this bed is listed under. */
  shows: WardShow[]
  /** Where a tap on the card goes, and what its title says. */
  to: string
  title: string
}

/** Who reads the Ward view: their own notes are never theirs to take, and one who took a handover's note is not asked to write it. */
export type WardViewer = {
  userId?: number
  /** The shift handovers ("YYYY-MM-DD HH:mm") of which this person took any note. */
  took?: readonly string[]
}

export const MEDICINES_CHECK = 'The medicines could not be worked out: open the chart and check by hand.'
export const NURSING_CHECK = 'The nursing checks could not be worked out: open the chart and check by hand.'

const SHOWN = 4
const HOUR = 3600000
/** The rank of a line: its group (STAT, medicines, vitals, handover, fall risk), then its place within the group. */
const RANK: Record<WardLineKind, [number, number]> = {
  stat: [0, 0],
  stat_late: [0, 1],
  stat_held: [0, 2],
  stopped: [1, 0],
  overdue: [1, 1],
  unended: [1, 2],
  due: [1, 3],
  vitals: [2, 0],
  handover_write: [3, 0],
  handover_take: [3, 1],
  fall_risk: [4, 0],
}
const SHOW_OF: Record<WardLineKind, WardShow> = {
  stat: 'medicines',
  stat_late: 'medicines',
  stat_held: 'medicines',
  stopped: 'medicines',
  overdue: 'medicines',
  unended: 'medicines',
  due: 'medicines',
  vitals: 'vitals',
  handover_write: 'handover',
  handover_take: 'handover',
  fall_risk: 'fall_risk',
}

/** An item at this moment: gone once no longer chased, overdue from its late mark. Never moved back. */
export function itemAt(item: WardItem, nowMs: number): WardItem['state'] | null {
  if (nowMs >= serverMs(item.chase_until)) return null
  if (item.state === 'due' && nowMs >= serverMs(item.late_from)) return 'overdue'
  return item.state
}

// ---- Times in words, as the server's lines say them ----

/** "at 9:45 AM"; "yesterday at 11:40 PM"; "on 27 Nov at 9:45 AM". */
export function saidAt(stamp: string, today: string): string {
  const date = stamp.slice(0, 10)
  if (date === today) return `at ${clock(stamp)}`
  return `${date === addDays(today, -1) ? 'yesterday' : `on ${shortDate(date)}`} at ${clock(stamp)}`
}

/** A time on the chart as To do says it: "8 PM", "12 noon"; "yesterday 11 PM" or "27 Nov 10 PM" when it is not today. */
export function chartTimeAt(stamp: string, today: string): string {
  const date = stamp.slice(0, 10)
  const time = roundClock(stamp.slice(11, 16))
  if (date === today) return time
  return `${date === addDays(today, -1) ? 'yesterday' : shortDate(date)} ${time}`
}

/** A shift handover by its time: "the 8 PM handover"; "yesterday’s 8 PM handover"; "the 27 Nov 8 PM handover". */
export function handoverName(stamp: string, today: string): string {
  const date = stamp.slice(0, 10)
  const time = roundClock(stamp.slice(11, 16))
  if (date === today) return `the ${time} handover`
  return date === addDays(today, -1) ? `yesterday’s ${time} handover` : `the ${shortDate(date)} ${time} handover`
}

/** "a", "a and b", "a, b and c". */
export const listed = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`)

/** A round's readings as the lines name them. */
const READING_WORDS: Record<string, string> = { bp: 'BP', pulse: 'pulse', resp_rate: 'RR', temperature_f: 'temperature', spo2: 'SpO₂' }
const reading = (key: string) => READING_WORDS[key] ?? key
/** The readings a round needs to restart the hours: temperature, pulse and breathing rate. */
const ROUND_NEEDS = ['temperature_f', 'pulse', 'resp_rate']
const capital = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`

/**
 * The vitals line, word for word as To do's row: "Vitals not recorded since 6:10 AM · last by Sample Nurse A";
 * "Temperature not recorded since 6:10 AM (10:00 AM round: BP, pulse, RR, SpO₂)"; "Temperature, pulse and RR not taken
 * together since 6:10 AM (1:40 PM round: RR)"; "Vitals not recorded since admission at 9:00 AM"; "Vitals not recorded
 * since the case was reopened at 9:00 AM".
 */
export function vitalsWords(v: WardVitals, admittedAt: string | null, today: string): string {
  const since = v.last_at
    ? whenAt(v.last_at, today)
    : v.reopened_at
      ? `the case was reopened ${saidAt(v.reopened_at, today)}`
      : `admission${admittedAt ? ` ${saidAt(admittedAt, today)}` : ''}`
  const partial = v.latest_partial
  if (partial) {
    const round = ` (${whenAt(partial.at, today)} round: ${partial.readings.map(reading).join(', ')})`
    if (v.missing.length > 0) return `${capital(listed(v.missing.map(reading)))} not recorded since ${since}${round}`
    if (v.apart) return `${capital(listed(ROUND_NEEDS.map(reading)))} not taken together since ${since}${round}`
  }
  return `Vitals not recorded since ${since}${v.by ? ` · last by ${v.by}` : ''}`
}

/** A handover note to take, word for word as To do's row. */
export function takeWords(n: WardHandoverNote, today: string): string {
  const given = `given by ${n.given_by?.name ?? 'someone'}`
  if (n.changed && n.taken_at) return `Changed after you took it ${saidAt(n.taken_at, today)}: read it again`
  if (n.kind === 'other') return `Handover ${saidAt(n.for, today)} · ${given}`
  if (n.kind === 'move') return `Handover for a bed move ${saidAt(n.for, today)} · ${given}`
  return `For ${handoverName(n.for, today)} · ${given} ${saidAt(n.given_at, today)}`
}

/** " (given 9:45 AM under another order, check first)", " (course ended 3 Dec, ask the doctor)", " (the 9:00 AM bottle is still recorded as running: check it)". */
function suffixes(item: WardItem, today: string): string {
  let more = ''
  if (item.other_order_dose) more += ` (given ${whenAt(item.other_order_dose.at, today)} under another order, check first)`
  if (item.course_ended_on) more += ` (course ended ${shortDate(item.course_ended_on)}, ask the doctor)`
  if (item.open_bottle) {
    const at = item.open_bottle.at
    more += ` (${at.slice(0, 10) === today ? `the ${clock(at)} bottle` : `the bottle started ${whenAt(at, today)}`} is still recorded as running: check it)`
  }
  return more
}

/** A medicine with no set times: a bottle of it running by when it started, otherwise "Times not set". */
function untimedWords(u: WardUntimed, today: string): string {
  if (u.running_since) return `Running since ${whenAt(u.running_since, today)}: ${u.title}`
  return `Times not set: ${u.title}${u.frequency ? ` (${u.frequency})` : ''}${u.last_given_at ? ` · last given ${whenAt(u.last_given_at, today)}` : ''}${u.about_next ? ` · next about ${whenAt(u.about_next, today)}` : ''}`
}

/** "10:10 AM", "2:10 AM tomorrow": the next time of something, by the server's day. */
function nextAt(stamp: string, today: string): string {
  const date = stamp.slice(0, 10)
  if (date === today) return clock(stamp)
  return date === addDays(today, 1) ? `${clock(stamp)} tomorrow` : whenAt(stamp, today)
}

// ---- Where a card goes ----

type Place = { to: string; title: string }
const placeFor = (bed: WardBed) => {
  const id = bed.admission_id
  const of = ` of ${bed.ipd_no}`
  return {
    medicines: { to: `/ipd/${id}?tab=charts&part=medicines`, title: `Open the medicine chart${of}` },
    vitals: { to: `/ipd/${id}?tab=charts&part=vitals`, title: `Open the TPR and I/O chart${of}` },
    fall_risk: { to: `/ipd/${id}?tab=charts&part=morse&assess=1`, title: `Assess the fall risk${of}` },
    write: { to: `/ipd/${id}?tab=notes&write=handover`, title: `Write the handover note${of}` },
    notes: { to: `/ipd/${id}?tab=notes`, title: `Open the notes${of}` },
    take: (note: number): Place => ({ to: `/ipd/${id}?tab=notes&note=${note}`, title: `Read the handover note to take${of}` }),
  }
}

/** The nursing lines of one bed at this moment, each with where it opens; and its pills and its quiet word. */
function nursingNow(bed: WardBed, n: WardNursing, nowMs: number, today: string, viewer: WardViewer) {
  const places = placeFor(bed)
  const lines: WardLine[] = []
  const pills: WardPill[] = []
  let vitalsNext: string | null = null
  let vitalsSoon = false
  const at = (stamp: string | null | undefined) => (stamp ? serverMs(stamp) : NaN)
  const line = (kind: WardLineKind, text: string, urgent: boolean, place: Place) => lines.push({ kind, text, urgent, by: null, orderId: 0, to: place.to, title: place.title })

  if (n.fall_risk.band === 'high') pills.push({ kind: 'off', text: 'High fall risk' })

  if (!n.failed.vitals) {
    const v = n.vitals
    // Before the hour of its time: said on the quiet line; around its time: a pill; an hour after it: a line, which
    // presses from twice the hours (To do's row the same).
    if (nowMs >= at(v.late_from)) line('vitals', vitalsWords(v, bed.admitted_at, today), nowMs >= at(v.urgent_from), places.vitals)
    else if (nowMs >= at(v.due_at) - HOUR) {
      vitalsSoon = true
      pills.push({ kind: 'status-ongoing', text: `Vitals ${clock(v.due_at)}` })
    } else vitalsNext = v.due_at
  }

  if (!n.failed.handover) {
    const h: WardHandover | null = n.handover
    if (h && h.written.length === 0 && nowMs >= at(h.opens_at) && nowMs < at(h.write_until) && (viewer.took ?? []).indexOf(h.for) === -1) {
      line('handover_write', `Handover note to write · For ${handoverName(h.for, today)}`, nowMs >= at(h.urgent_from), places.write)
    }
    if (h && h.written.length > 0) {
      const done = h.written.every((note) => note.taken_at !== null && !note.changed)
      pills.push({ kind: done ? 'ok' : 'status-ongoing', text: `Handover ${roundClock(h.for.slice(11, 16))} ${done ? 'taken' : 'given'}` })
    }
    for (const note of n.to_take) {
      // The server sends only the notes this person may take; their rows start at the handover's time.
      if (viewer.userId !== undefined && note.given_by?.id === viewer.userId) continue
      if (nowMs < at(note.for) || nowMs >= at(note.until)) continue
      line('handover_take', `Handover note to take · ${takeWords(note, today)}`, nowMs >= at(note.urgent_from), places.take(note.id))
    }
  }

  if (!n.failed.fall_risk) {
    const f = n.fall_risk
    if (f.due_from && f.why && nowMs >= at(f.due_from)) line('fall_risk', `Fall risk to assess · ${f.why}`, Boolean(f.urgent_from) && nowMs >= at(f.urgent_from), places.fall_risk)
  }

  // A fact that could not be worked out is checked by hand where it is recorded: the first of them in the rank's order.
  const failed: { kind: WardLineKind; place: Place } | null = n.failed.vitals
    ? { kind: 'vitals', place: places.vitals }
    : n.failed.handover
      ? { kind: 'handover_write', place: places.notes }
      : n.failed.fall_risk
        ? { kind: 'fall_risk', place: places.fall_risk }
        : null
  return { lines, pills, vitalsNext, vitalsSoon, failed }
}

/** One bed at this moment: its lines in rank order (the chosen kind first), its pills, and where a tap on it goes. */
export function bedNow(bed: WardBed, nowMs: number, today: string, viewer: WardViewer = {}, show: WardShow | '' = ''): BedNow {
  const places = placeFor(bed)
  const medicine = places.medicines
  const lines: WardLine[] = []
  const add = (kind: WardLineKind, text: string, urgent: boolean, by: string | null, orderId: number) => lines.push({ kind, text, urgent, by, orderId, to: medicine.to, title: medicine.title })
  if (!bed.failed) {
    for (const item of bed.stat) {
      const state = itemAt(item, nowMs)
      if (state === null) continue
      const name = item.title + suffixes(item, today)
      if (state === 'not_given') add('stat_held', `STAT not given${item.remarks ? ` (${item.remarks})` : ''}: ${name}`, false, item.ordered_by, item.order_id)
      else if (state === 'overdue') add('stat_late', `STAT not recorded since ${whenAt(item.at, today)}: ${item.title}, check whether it was given${suffixes(item, today)}`, true, item.ordered_by, item.order_id)
      else add('stat', `STAT: ${name}`, true, item.ordered_by, item.order_id)
    }
    // A bottle still running on an order the doctor stopped: taken down and recorded Finished, then it goes.
    for (const b of bed.bottles_stopped ?? []) {
      add('stopped', `Stopped ${saidAt(b.stopped_at, today)}${b.stopped_by ? ` by ${b.stopped_by}` : ''} while running (since ${whenAt(b.started_at, today)}): ${b.title}, take it down, then record Finished`, true, null, b.order_id)
    }
    for (const item of [...bed.overdue, ...bed.due]) {
      const state = itemAt(item, nowMs)
      if (state === null || state === 'not_given') continue
      const name = item.title + suffixes(item, today)
      if (state === 'overdue') add('overdue', `Overdue since ${whenSlot(item.late_from, today)}, nothing recorded: ${name}`, true, null, item.order_id)
      else add('due', `Due ${whenSlot(item.at, today)}: ${name}`, false, null, item.order_id)
    }
  }
  const untimed: string[] = []
  for (const u of bed.failed ? [] : bed.untimed) {
    // A bottle with no set times recorded as running for a day is asked about, as an overdue time is.
    if (u.running_since && u.check_from && nowMs >= serverMs(u.check_from)) {
      const hours = Math.floor((nowMs - serverMs(u.running_since)) / HOUR)
      add('unended', `No end recorded since ${whenAt(u.running_since, today)} (${hours} h): ${u.title}, check it`, true, null, u.order_id)
    } else untimed.push(untimedWords(u, today))
  }

  const nursing = bed.nursing ? nursingNow(bed, bed.nursing, nowMs, today, viewer) : null
  if (nursing) lines.push(...nursing.lines)
  const order = (kind: WardLineKind, urgent: boolean) => [show && SHOW_OF[kind] === show ? 0 : 1, urgent ? 0 : 1, RANK[kind][0], RANK[kind][1]]
  const before = (x: number[], y: number[]) => {
    for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k] - y[k]
    return 0
  }
  const ranked = lines
    .map((l, i) => ({ l, i, key: order(l.kind, l.urgent) }))
    // Stable: the server's own order within each kind is kept.
    .sort((x, y) => before(x.key, y.key) || x.i - y.i)
    .map((x) => x.l)

  const checks = [...(bed.failed ? [MEDICINES_CHECK] : []), ...(nursing?.failed ? [NURSING_CHECK] : [])]
  const pills = nursing?.pills ?? []
  const failedShow = (s: WardShow) => (s === 'medicines' ? bed.failed : Boolean(bed.nursing?.failed[s]))
  const shows = WARD_SHOWS.filter((s) => ranked.some((l) => SHOW_OF[l.kind] === s) || failedShow(s))
  const quiet =
    ranked.length > 0 || untimed.length > 0 || checks.length > 0
      ? null
      : `${nursing?.vitalsSoon ? 'Nothing else due now' : 'Nothing due now'}${bed.next ? ` · next at ${whenSlot(bed.next, today)}` : ''}${nursing?.vitalsNext ? ` · vitals next ${nextAt(nursing.vitalsNext, today)}` : ''}`

  // Where the card goes: the chosen kind's place; otherwise the most pressing of its lines and its checks by hand (a
  // check presses); the medicine chart when nothing is listed.
  const leads: { key: number[]; place: Place }[] = ranked.map((l) => ({ key: order(l.kind, l.urgent), place: { to: l.to, title: l.title } }))
  if (bed.failed) leads.push({ key: order('stat', true), place: medicine })
  if (nursing?.failed) leads.push({ key: order(nursing.failed.kind, true), place: nursing.failed.place })
  let place: Place = leads.reduce<{ key: number[]; place: Place } | null>((best, lead) => (best === null || before(lead.key, best.key) < 0 ? lead : best), null)?.place ?? medicine
  const first = ranked[0]
  if (show === 'medicines') place = medicine
  else if (show === 'vitals') place = places.vitals
  else if (show === 'fall_risk') place = places.fall_risk
  else if (show === 'handover') place = first && SHOW_OF[first.kind] === 'handover' ? { to: first.to, title: first.title } : places.notes

  const admitted = serverMs(bed.admitted_at)
  return {
    lines: ranked,
    shown: ranked.slice(0, SHOWN),
    more: Math.max(0, ranked.length - SHOWN),
    counts: {
      stat: ranked.filter((l) => l.kind === 'stat' || l.kind === 'stat_late' || l.kind === 'stat_held').length,
      overdue: ranked.filter((l) => l.kind === 'overdue').length,
      due: ranked.filter((l) => l.kind === 'due').length,
    },
    pills,
    urgent: ranked.some((l) => l.urgent) || checks.length > 0,
    untimed,
    checks,
    quiet,
    day: Number.isNaN(admitted) ? 1 : Math.max(1, Math.ceil((nowMs - admitted) / 86400000)),
    shows,
    to: place.to,
    title: place.title,
  }
}

/**
 * The shift handovers of which this person took any note, from every bed's handover now: they are not asked to write
 * those. Only a stand-in for the server's own list (`took`, which also counts a patient gone home since).
 */
export function tookFor(ward: Ward, userId: number | undefined): string[] {
  if (userId === undefined) return []
  const took: string[] = []
  for (const bed of ward.beds) {
    const h = bed.nursing?.handover
    if (h && h.written.some((n) => n.taken_by?.id === userId) && took.indexOf(h.for) === -1) took.push(h.for)
  }
  return took
}

/** The handover whose line is open now, over these beds: "Handover 8 PM: 6 of 10 written, 4 taken". Null outside every window. */
export function handoverCount(beds: WardBed[]): { for: string; asked: number; written: number; taken: number } | null {
  let count: { for: string; asked: number; written: number; taken: number } | null = null
  for (const bed of beds) {
    const h = bed.nursing && !bed.nursing.failed.handover ? bed.nursing.handover : null
    if (!h) continue
    count = count ?? { for: h.for, asked: 0, written: 0, taken: 0 }
    count.asked += 1
    if (h.written.length > 0) count.written += 1
    if (h.written.length > 0 && h.written.every((n) => n.taken_at !== null && !n.changed)) count.taken += 1
  }
  return count
}

/** "6 of 10 written, 4 taken". */
export const handoverWords = (c: { asked: number; written: number; taken: number }) => `${c.written} of ${c.asked} written, ${c.taken} taken`

/** The beds by ward, in the server's order (ward, then bed number); stays with no bed come last, together. */
export function wardGroups(ward: Ward): { name: string; beds: WardBed[] }[] {
  return groupsOf(ward.beds)
}

/** These beds by ward, in the order given. */
export function groupsOf(beds: WardBed[]): { name: string; beds: WardBed[] }[] {
  const groups: { name: string; beds: WardBed[] }[] = []
  for (const bed of beds) {
    const name = bed.bed ? bed.bed.ward : 'No bed yet'
    const last = groups[groups.length - 1]
    if (last && last.name === name) last.beds.push(bed)
    else groups.push({ name, beds: [bed] })
  }
  return groups
}
