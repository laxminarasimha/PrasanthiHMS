import { clock } from '../../format'
import { initialsOf, type Mar, type MarCell, type MarDay, type MarDose, type MarOrder, type MarWho } from './marTypes'

/*
 * The medication administration record laid out for paper, from the server's medicine chart and nothing else: the
 * medicines ordered, what goes in each box of the log, the numbered notes under it and the initials key. It shows only
 * what was recorded. It never works out what was due or suggests a dose: a box the chart had with nothing recorded in
 * it is left blank, as on the booklet's paper, whatever the time it is printed. A time the medicine was stopped before
 * (the server's `stopped`) had no dose, and prints "–" like any other.
 */

/** One entry as it prints: who recorded it, by initials, and when it was given. */
export type MarMark = {
  initials: string
  /** Not given (held or refused): printed circled, with the reason in its note. */
  omitted: boolean
  /** The amount given of a dose decided at each time, as it was written. */
  amount: string | null
  /** "09:40", or "30 Nov 00:30" when it was given on another day than the row's. */
  time: string
  /** A STAT dose, in the PRN / other column. */
  stat: boolean
  /** The number of its note under the log, when it has one. */
  note: number | null
}

/**
 * One box of the log: "–" when the chart had no dose then (or the medicine was stopped before it), else its entries,
 * or "see n" for a time not asked.
 */
export type MarBox = { none: boolean; marks: MarMark[]; see: number | null }

/** One medicine on one day of the log: its name, and under it the dose (and STAT for a STAT order). */
export type MarLogRow = { key: string; date: string; drug: string; dose: string; route: string; boxes: MarBox[]; other: MarBox }

/** One line of "Medicines ordered", as the booklet's own table has it. */
export type MarOrderLine = {
  id: number
  drug: string
  instructions: string | null
  /** A telephone order: from which doctor, who took it, and whether that doctor has confirmed it. */
  telephone: string | null
  dose: string
  route: string
  frequency: string
  start: string
  startBy: string
  stop: string
  /** The last day of a course the doctor planned, printed lighter: it never stopped anything by itself. */
  planned: string | null
}

export type MarPrint = {
  /** The chart's times, in order; the PRN / other column comes after them. */
  columns: string[]
  orders: MarOrderLine[]
  days: { date: string; rows: MarLogRow[] }[]
  notes: { n: number; text: string }[]
  /** Everyone who recorded an entry on the days printed. */
  key: { initials: string; name: string }[]
}

/**
 * Someone who recorded an entry, as an initials key knows them: by staff number (null when the entry names nobody),
 * and by name when the server sent one.
 */
export type Recorder = { id: number | null; name: string | null }

/** Who recorded an entry, from what the server sent: the person, or only their staff number. */
export const recorderOf = (who: MarWho | undefined, id: number | null = null): Recorder => (who ? { id: who.id, name: who.name } : { id, name: null })

/** The one key a recorder is known by, on every sheet of the case sheet. */
export const recorderKey = (r: Recorder) => (r.id === null ? 'none' : `u${r.id}`)

/**
 * The initials everyone who recorded on the sheets printed is known by, worked out once for the whole case sheet, so
 * one person reads the same on the medicine record, the TPR sheet and the pain sheet. Two people with the same
 * initials are told apart by staff number: the lower keeps them, the next is SN2, then SN3. Someone the server could
 * not name is "?".
 */
export function initialsMap(people: Recorder[]): Map<string, string> {
  const known = new Map<string, Recorder>()
  for (const person of people) {
    const key = recorderKey(person)
    const was = known.get(key)
    if (!was || (was.name === null && person.name !== null)) known.set(key, person)
  }
  const groups = new Map<string, string[]>()
  known.forEach((person, key) => {
    const initials = person.name === null ? '?' : initialsOf(person.name)
    groups.set(initials, [...(groups.get(initials) ?? []), key])
  })
  const labels = new Map<string, string>()
  groups.forEach((keys, initials) => {
    const ordered = [...keys].sort((x, y) => (known.get(x)?.id ?? Infinity) - (known.get(y)?.id ?? Infinity))
    ordered.forEach((key, i) => labels.set(key, i === 0 ? initials : `${initials}${i + 1}`))
  })
  return labels
}

/**
 * One sheet's initials key: the people on that sheet, by the labels of the whole case sheet (or of this sheet alone),
 * in the order of their initials.
 */
export function initialsKey(people: Recorder[], labels: Map<string, string>): { initials: string; name: string }[] {
  const named = new Map<string, Recorder>()
  for (const person of people) {
    const key = recorderKey(person)
    const was = named.get(key)
    if (!was || (was.name === null && person.name !== null)) named.set(key, person)
  }
  const own = initialsMap([...named.values()])
  return [...named.keys()]
    .map((key) => ({ initials: labels.get(key) ?? own.get(key) ?? '?', name: named.get(key)?.name ?? 'Not known' }))
    .sort((x, y) => x.initials.localeCompare(y.initials))
}

/** Everyone who recorded an entry on the medicine record's days. */
export function marRecorders(mar: Pick<Mar, 'days'>): Recorder[] {
  const people: Recorder[] = []
  for (const day of mar.days)
    for (const row of day.rows) {
      for (const slot of Object.keys(row.cells)) for (const d of row.cells[slot].doses) people.push(recorderOf(d.giver, d.given_by))
      if (row.stat) for (const d of row.stat.doses) people.push(recorderOf(d.giver, d.given_by))
      for (const d of [...row.prn, ...row.other]) people.push(recorderOf(d.giver, d.given_by))
    }
  return people
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-11-30" or "2026-11-30 00:30" → "30 Nov". */
export const dayLabel = (value: string) => `${Number(value.slice(8, 10))} ${MONTHS[Number(value.slice(5, 7)) - 1] ?? ''}`

/** "2026-11-30 00:30" → "00:30", the 24-hour time of the booklet's column heads. */
const hm = (at: string) => at.slice(11, 16)

/** When an entry was given, as it prints in its box: with its day only when that is not the row's day. */
const boxTime = (at: string, rowDate: string) => (at.slice(0, 10) === rowDate ? hm(at) : `${dayLabel(at)} ${hm(at)}`)

/** "24 Nov 10:05 AM": within one stay the day and the time are enough, and they fit the booklet's narrow columns. */
const shortAt = (value: string) => `${dayLabel(value)} ${clock(value)}`

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

const byGiven = (x: MarDose, y: MarDose) => x.given_at.localeCompare(y.given_at) || x.id - y.id

/** The note for an entry written without a chart time and filed in a box on reading. */
export const PLACED_NOTE = 'Recorded without a chart time: filed under the nearest one.'
/** The note for an entry kept apart from the chart's times (no set times, or none near). */
export const OTHER_NOTE = 'Not at a chart time.'

/** Where an entry sits: under a chart time, as a STAT's one dose, in the PRN lane, or apart from the chart's times. */
type Lane = 'box' | 'stat' | 'prn' | 'other'

/**
 * What the order's times are, as the booklet's Frequency column has them: the doctor's word, with the chart times when
 * they are the order's own. Times that follow the word are Setup's, and a change there moves them from its day on, so
 * the ones the server sends (today's) need not be those of the days printed: for such an order only the word prints,
 * and the log's columns show each day's times.
 */
function frequencyOf(o: MarOrder): string {
  const word = (o.frequency ?? '').trim()
  if (o.timing === 'times' && o.ticks_from === 'word' && word) return word
  if (o.timing === 'times') return [word, o.ticks.join(', ')].filter(Boolean).join(' · ')
  if (o.timing === 'stat') return word || 'STAT'
  if (o.timing === 'prn') return word || 'As needed'
  return [word, 'times not set'].filter(Boolean).join(' · ')
}

/** What an entry's note says of the entry itself: why it was not given, why an as-needed dose was given, or a remark. */
function saidOf(d: MarDose, o: MarOrder | undefined): string {
  const remarks = (d.remarks ?? '').trim()
  if (d.status === 'held') return remarks ? `Not given: ${remarks}` : 'Not given'
  if (d.status === 'refused') return remarks ? `Refused: ${remarks}` : 'Refused'
  if (!remarks) return ''
  return `${o?.reason_needed ? 'Reason' : 'Remark'}: ${remarks}`
}

/** How a STAT order's one dose went, from its STAT box on the days printed. */
function statOutcome(o: MarOrder, days: MarDay[]): string {
  let cell: MarCell | null = null
  for (const day of days) for (const row of day.rows) if (row.order_id === o.id && row.stat && !cell) cell = row.stat
  if (!cell) return 'Once'
  const doses = [...cell.doses].sort(byGiven)
  const given = doses.find((d) => d.status === 'given')
  if (given) return `Once, given ${shortAt(given.given_at)}`
  const refused = doses.find((d) => d.status === 'refused')
  if (refused) return `Once, refused ${shortAt(refused.given_at)}`
  const held = doses.find((d) => d.status === 'held')
  if (held) return `Once, not given ${shortAt(held.given_at)}`
  return 'Once, not recorded'
}

function orderLine(o: MarOrder, days: MarDay[]): MarOrderLine {
  const phone = o.telephone
  const telephone = phone
    ? `T.O. from ${phone.doctor?.name ?? 'a doctor'}, taken by ${o.orderer?.name ?? 'not known'} · ${phone.confirmed_at ? `confirmed by ${phone.confirmer?.name ?? 'the doctor'} ${shortAt(phone.confirmed_at)}` : 'not yet confirmed'}`
    : null
  const by = phone ? phone.doctor?.name : o.orderer?.name
  const stopped = o.stopped_at ? `${shortAt(o.stopped_at)} by ${o.stopper?.name ?? 'a doctor'}` : ''
  return {
    id: o.id,
    drug: o.title,
    instructions: o.instructions || null,
    telephone,
    dose: o.dose_each_time ? 'Decided at each time' : (o.dose ?? ''),
    route: o.route ?? '',
    frequency: frequencyOf(o),
    start: shortAt(o.started_at),
    startBy: by ? `by ${by}` : '',
    stop: o.timing === 'stat' ? [statOutcome(o, days), stopped ? `stopped ${stopped}` : ''].filter(Boolean).join('; ') : stopped,
    planned: !o.stopped_at && o.planned_stop_on ? `Planned: ${dayLabel(o.planned_stop_on)}` : null,
  }
}

/**
 * The medicine record laid out for paper. `mar` is already kept to the days to print. `labels` are the initials of
 * the whole case sheet (initialsMap), so one person reads the same on every sheet; left out, the record works out its
 * own, telling apart only those on it.
 */
export function marPrint(mar: Mar, labels?: Map<string, string>): MarPrint {
  const days = [...mar.days].sort((x, y) => x.date.localeCompare(y.date)).filter((day) => day.rows.length > 0)
  const orders = new Map<number, MarOrder>()
  for (const o of mar.orders) orders.set(o.id, o)

  // Every time a box was kept under, even one the chart's settings no longer have, so no entry is ever left out.
  const times = new Set(mar.columns)
  for (const day of days) for (const row of day.rows) for (const slot of Object.keys(row.cells)) times.add(slot)
  const columns = [...times].sort()

  // Initials, told apart when two people share them: the lower staff number keeps them, the next is SN2, then SN3.
  // Only those who recorded on the days printed are keyed, by the case sheet's own labels when it gave them.
  const people = marRecorders({ days })
  const own = initialsMap(people)
  const label = labels ? new Map([...own.keys()].map((who): [string, string] => [who, labels.get(who) ?? own.get(who) ?? '?'])) : own
  const key = initialsKey(people, label)
  const whoOf = (d: MarDose) => recorderKey(recorderOf(d.giver, d.given_by))

  // Notes are numbered as they are first met, reading the log day by day, row by row, left to right. Entries that need
  // the same words share one note.
  const notes: { n: number; text: string }[] = []
  const noteOf = (text: string) => {
    const found = notes.find((note) => note.text === text)
    if (found) return found.n
    notes.push({ n: notes.length + 1, text })
    return notes.length
  }

  const mark = (d: MarDose, rowDate: string, lane: Lane, o: MarOrder | undefined): MarMark => {
    const said = saidOf(d, o)
    // Filed in a box on reading: said once in the notes. A STAT's dose needs no such word: it is the STAT's one dose.
    const where = lane === 'other' ? OTHER_NOTE : lane === 'box' && d.placed ? PLACED_NOTE : ''
    const text = [where, said ? sentence(said) : ''].filter(Boolean).join(' ')
    return {
      initials: label.get(whoOf(d)) ?? '?',
      omitted: d.status !== 'given',
      amount: d.dose_given ? d.dose_given.trim() || null : null,
      time: boxTime(d.given_at, rowDate),
      // A STAT order's dose, or a dose of an older order whose word was STAT (no reason is asked for those).
      stat: lane === 'stat' || (lane === 'prn' && o !== undefined && o.timing === 'prn' && !o.reason_needed),
      note: text ? noteOf(text) : null,
    }
  }

  const covered = (cell: MarCell, rowDate: string) => {
    const by = cell.covered_by
    // Held off while a bottle of this order ran: said as a bottle, never as a dose given near the time.
    if (cell.running) {
      if (!by) return `${cell.slot} not asked: a bottle was still running.`
      return `${cell.slot} not asked: the bottle started ${by.at.slice(0, 10) === rowDate ? clock(by.at) : shortAt(by.at)} was still running.`
    }
    if (!by) return `${cell.slot} not asked: a dose was given close to it.`
    const when = by.at.slice(0, 10) === rowDate ? clock(by.at) : shortAt(by.at)
    const filed = by.slot && by.slot_on ? `filed under ${dayLabel(by.slot_on)} ${by.slot}` : 'not at a chart time'
    return `${cell.slot} not asked: the ${when} dose was given (${filed}).`
  }

  const box = (cell: MarCell | null | undefined, rowDate: string, lane: Lane, o: MarOrder | undefined): MarBox => {
    if (!cell) return { none: true, marks: [], see: null }
    if (cell.doses.length > 0) return { none: false, marks: [...cell.doses].sort(byGiven).map((d) => mark(d, rowDate, lane, o)), see: null }
    // Stopped before this time with nothing given: no dose was owed, so a dash as for a time with no dose, never a box to sign.
    if (cell.state === 'stopped') return { none: true, marks: [], see: null }
    // Never printed as initials: no entry is there, and the dose that made it unasked is in its own box.
    if (cell.state === 'covered') return { none: false, marks: [], see: noteOf(covered(cell, rowDate)) }
    return { none: false, marks: [], see: null }
  }

  const startOf = (orderId: number) => orders.get(orderId)?.started_at ?? '9999'
  const logDays = days.map((day) => ({
    date: day.date,
    rows: [...day.rows]
      .sort((x, y) => startOf(x.order_id).localeCompare(startOf(y.order_id)) || x.order_id - y.order_id)
      .map((row): MarLogRow => {
        const o = orders.get(row.order_id)
        const dose = o ? [o.dose_each_time ? 'dose decided at each time' : o.dose, o.timing === 'stat' ? 'STAT' : null].filter(Boolean).join(' · ') : ''
        const boxes = columns.map((slot) => box(row.cells[slot], day.date, 'box', o))
        // The PRN / other column: a STAT's dose, the as-needed doses and those kept apart from the chart's times, by time.
        const lanes: { d: MarDose; lane: Lane }[] = []
        if (row.stat) for (const d of row.stat.doses) lanes.push({ d, lane: 'stat' })
        for (const d of row.prn) lanes.push({ d, lane: 'prn' })
        for (const d of row.other) lanes.push({ d, lane: 'other' })
        lanes.sort((x, y) => byGiven(x.d, y.d))
        const other: MarBox = { none: false, marks: lanes.map(({ d, lane }) => mark(d, day.date, lane, o)), see: null }
        if (row.stat && row.stat.doses.length === 0 && row.stat.state === 'covered') other.see = noteOf(covered(row.stat, day.date))
        return {
          key: `${day.date}-${row.order_id}`,
          date: dayLabel(day.date),
          drug: o ? o.title : `Medicine order ${row.order_id}`,
          dose,
          route: o?.route ?? '',
          boxes,
          other,
        }
      }),
  }))

  return {
    columns,
    orders: [...mar.orders].sort((x, y) => x.started_at.localeCompare(y.started_at) || x.id - y.id).map((o) => orderLine(o, days)),
    days: logDays,
    notes,
    key,
  }
}
