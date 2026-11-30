import { clock } from '../../format'
import type { AdmissionNote } from '../../types'
import { dayLabel } from './marPrint'
import { atWords, byDay, dateTime, hm, oldestFirst } from './nursingPrint'
import { NOTE_DETAILS } from './noteWords'

/*
 * The nurse notes of a stay laid out for paper, in the booklet's four columns: when, the note, the handover given and
 * the handover taken. Names are typed by login (the owner, 30 Nov), so the given and taken columns say who and when,
 * and every note names its author, and who changed it last. A note that is no handover leaves both columns empty, as
 * on paper; a handover nobody marked taken says so.
 */

export type NurseNoteRow = {
  key: string
  /** "29 Nov 14:00". */
  when: string
  /** Small, above the words: an older note's own boxes, and the round a newer note charted, a line each. */
  figures: string[]
  /** "Patient fell at 2:40 AM". */
  fell: string | null
  text: string | null
  /** "— Sample Nurse A". */
  author: string
  /** "Changed by Sample Nurse C, 26 Nov 9:00 AM". */
  changed: string | null
  /** Who gave the handover and when, and which handover it was for; null for a note that is no handover. */
  given: { who: string; what: string } | null
  /** Who took it and when, or "Not marked taken"; null for a note that is no handover. */
  taken: { who: string; taken: boolean; note: string | null } | null
}

/** "8 PM", "7:30 AM": a handover named as the ward names it. */
const handoverClock = (at: string) => {
  const words = clock(at)
  return at.slice(14, 16) === '00' ? words.replace(':00', '') : words
}

/** What a handover was for, in the words of the owner's answer (30 Nov). */
function handoverWhat(note: AdmissionNote): string {
  const at = note.handover_for as string
  const day = at.slice(0, 10) === note.noted_at.slice(0, 10) ? '' : ` of ${dayLabel(at)}`
  if (note.handover_kind === 'other') return `handover at ${atWords(at, note.noted_at)}`
  if (note.handover_kind === 'move') return note.handover_move_to ? `for the move to ${note.handover_move_to}` : 'for a bed move'
  return `for the ${handoverClock(at)} handover${day}`
}

/**
 * The figures a note carries, a line each: its own boxes, as an older note was written (never read into the chart),
 * and the round a newer one charted, as the chart has it now, or the words for a login that may not read the chart.
 */
function figuresOf(note: AdmissionNote): string[] {
  const lines: string[] = []
  const boxes = NOTE_DETAILS.nursing.filter((d) => note.details?.[d.key])
  if (boxes.length > 0) lines.push(boxes.map((d) => `${d.label}: ${note.details?.[d.key]}`).join(' · '))
  const round = note.figures
  if (round && !round.readable) lines.push('Observations recorded on the chart')
  else if (round) {
    const read = [
      round.bp ? `BP ${round.bp}` : '',
      round.pulse !== null && round.pulse !== undefined ? `P ${round.pulse}` : '',
      round.resp_rate !== null && round.resp_rate !== undefined ? `R ${round.resp_rate}` : '',
      round.temperature_f !== null && round.temperature_f !== undefined ? `T ${round.temperature_f}` : '',
      round.spo2 !== null && round.spo2 !== undefined ? `SpO₂ ${round.spo2}` : '',
      round.pain !== null && round.pain !== undefined ? `Pain ${round.pain_scale === 'flacc' ? `FLACC ${round.pain}` : round.pain}` : '',
    ].filter(Boolean)
    const when = round.at.slice(0, 10) === note.noted_at.slice(0, 10) ? hm(round.at) : dateTime(round.at)
    lines.push([`On the chart at ${when}`, ...read].join(' · '))
  }
  return lines
}

/** The nursing notes laid out for paper, oldest first, a group a day. `notes` are already the nursing notes of the days to print. */
export function nurseNotesPrint(notes: AdmissionNote[]): { date: string; rows: NurseNoteRow[] }[] {
  const rows: { date: string; row: NurseNoteRow }[] = []
  for (const note of oldestFirst(notes, (n) => n.noted_at, (n) => n.id)) {
    const handover = Boolean(note.handover_for)
    const changedAt = note.changed_at ? `, ${atWords(note.changed_at)}` : ''
    // Who changed it, by name; a server that does not send the editor yet leaves the name out rather than guess it.
    const editor = note.editor === undefined ? 'Changed after it was written' : `Changed by ${note.editor?.name ?? 'a login no longer known'}`
    const row: NurseNoteRow = {
      key: `n${note.id}`,
      when: dateTime(note.noted_at),
      figures: figuresOf(note),
      fell: note.fell_at ? `Patient fell at ${atWords(note.fell_at, note.noted_at)}` : null,
      text: note.body && note.body.trim() ? note.body : null,
      author: `— ${note.author?.name ?? 'Not known'}`,
      changed: note.updated_by ? `${editor}${changedAt}` : null,
      given: handover ? { who: `${note.author?.name ?? 'Not known'}, ${atWords(note.handover_at ?? note.noted_at, note.noted_at)}`, what: handoverWhat(note) } : null,
      taken: handover
        ? {
            who: note.taken_at ? `${note.taker?.name ?? 'a login no longer known'}, ${atWords(note.taken_at, note.noted_at)}` : 'Not marked taken',
            taken: Boolean(note.taken_at),
            note: note.changed_after_taken ? 'Changed after it was taken' : null,
          }
        : null,
    }
    rows.push({ date: note.noted_at.slice(0, 10), row })
  }
  return byDay(rows, (entry) => entry.date).map((day) => ({ date: day.date, rows: day.rows.map((entry) => entry.row) }))
}
