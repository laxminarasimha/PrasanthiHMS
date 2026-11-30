import type { AdmissionNote } from '../../types'
import { addDays, roundClock, serverMs, serverStamp, shortDate, whenAt, whenSlot } from './chartClock'
import type { NoteFigures, PainScale } from './nursingTypes'
import { painWords } from './painScales'

/**
 * The words of a nursing handover and of what a note carries besides its text, as the notes' screen and the phone show
 * them: pure, so the screen and its tests read the same. Nothing here decides anything: the server says what a
 * handover is for, who may give or take it now (AdmissionNote.handover_actions) and when; these only say it, and move
 * the form's line on by the clock at the times the server gave.
 */

/**
 * What a handover given now is for, as the server said at its last read (GET …/notes?with=handover): in a window, the
 * shift's handover and until when a mark is still filed for it; outside every window, when the next window opens and
 * for which handover; a bed change since the window opened (the nurse is then asked which), and the windows in words.
 */
export type HandoverNow = {
  shift: { for: string; until: string } | null
  next: { opens_at: string; for: string } | null
  move: { at: string; to: string } | null
  windows: string
}

/** The notes' screen's read: the notes, the server's time, what a handover given now is for, and the pain scale offered first. */
export type NotesLook = { notes: AdmissionNote[]; now: string; handover: HandoverNow | null; pain_scale: PainScale | null }

/** The two answers a nurse chooses between after a bed move, worded by the server (a refusal on handover_kind carries them). */
export type HandoverChoices = { shift: string; move: string }

/** What the form says a handover given now will be. */
export type HandoverPreview =
  | { kind: 'shift'; words: string }
  | { kind: 'choose'; why: string; choices: HandoverChoices }
  | { kind: 'other'; words: string }

/** "For the 8 PM handover". */
export const forShift = (at: string) => `For the ${roundClock(at.slice(11, 16))} handover`

/**
 * What a handover given at `nowMs` (the server's clock) will be, from what the server said at its last read: the
 * shift's handover until a mark is no longer filed for it, a choice when the bed changed in the window, the next
 * shift's handover once its window has opened, and otherwise a handover of its own at that minute.
 */
export function handoverPreview(h: HandoverNow, nowMs: number): HandoverPreview {
  if (h.shift && nowMs < serverMs(h.shift.until)) {
    if (h.move) {
      return {
        kind: 'choose',
        why: `The patient moved to ${h.move.to} at ${roundClock(h.move.at.slice(11, 16))}. Is this note for the ${roundClock(h.shift.for.slice(11, 16))} handover, or for the move?`,
        choices: { shift: forShift(h.shift.for), move: `For the move to ${h.move.to}` },
      }
    }
    return { kind: 'shift', words: forShift(h.shift.for) }
  }
  if (h.next && nowMs >= serverMs(h.next.opens_at)) return { kind: 'shift', words: forShift(h.next.for) }
  const at = Number.isFinite(nowMs) ? roundClock(serverStamp(nowMs).slice(11, 16)) : 'this time'
  return { kind: 'other', words: `Handover at ${at}: one of its own, not a shift’s (those are given ${h.windows}).` }
}

/**
 * A handover's head on its card: "Handover for 8 PM", "Handover at 3:10 PM", "Handover for the move to ICU · Bed 2,
 * 7:40 PM" ("for a bed move" when the bed cannot be read).
 */
export function handoverHead(n: AdmissionNote, day: string): string | null {
  if (!n.handover_for) return null
  if (n.handover_kind === 'other') return `Handover at ${whenAt(n.handover_for, day)}`
  if (n.handover_kind === 'move') return `Handover for ${n.handover_move_to ? `the move to ${n.handover_move_to}` : 'a bed move'}, ${whenAt(n.handover_for, day)}`
  return `Handover for ${whenSlot(n.handover_for, day)}`
}

/** "you", or the person's name: on a card the signed-in nurse reads her own doings as hers. */
const who = (person: { id: number; name: string } | null | undefined, viewer: number | undefined, fallback = 'someone') =>
  person && viewer !== undefined && person.id === viewer ? 'you' : (person?.name ?? fallback)

/**
 * The handover line of a card: "Handover for 8 PM · given 7:45 PM by Sample Nurse A · not taken yet", or "… · taken
 * by Sample Nurse B at 8:05 PM". Null for a note that is no handover.
 */
export function handoverLine(n: AdmissionNote, viewer: number | undefined, day: string): string | null {
  const head = handoverHead(n, day)
  if (!head) return null
  const given = n.handover_at ? `given ${whenAt(n.handover_at, day)} by ${who(n.author, viewer)}` : `given by ${who(n.author, viewer)}`
  const taken = n.taken_at ? `taken by ${who(n.taker, viewer)} at ${whenAt(n.taken_at, day)}` : 'not taken yet'
  return `${head} · ${given} · ${taken}`
}

/** "Changed after it was taken, by Dr Sample at 9:10 PM": the taker's signature is under what the note said then. */
export function changedLine(n: AdmissionNote, day: string): string | null {
  if (!n.changed_after_taken) return null
  const parts = [n.editor?.name ? `by ${n.editor.name}` : null, n.changed_at ? `at ${whenAt(n.changed_at, day)}` : null].filter(Boolean)
  return parts.length > 0 ? `Changed after it was taken, ${parts.join(' ')}` : 'Changed after it was taken'
}

/** "Changed by Sample Nurse C at 9:10 PM", for a note someone changed (shown quietly; not with a changed handover's own line). */
export function editedLine(n: AdmissionNote, day: string): string | null {
  if (!n.updated_by || !n.editor?.name || n.changed_after_taken) return null
  return `Changed by ${n.editor.name}${n.changed_at ? ` at ${whenAt(n.changed_at, day)}` : ''}`
}

/** "Patient fell at 2:40 AM", with its day when it is not the note's ("Patient fell yesterday 11:30 PM"). */
export function fellLine(n: AdmissionNote, day: string): string | null {
  return n.fell_at ? `Patient fell ${n.fell_at.slice(0, 10) === day ? 'at ' : ''}${whenAt(n.fell_at, day)}` : null
}

/**
 * A note's figures as the chart has them: "On the chart at 10:00 AM · BP 120/80 · P 84 · RR 18 · T 99.1 °F · SpO₂ 98%
 * · pain 3 · Mild"; for a login that may not read the chart, only that they were charted.
 */
export function figuresLine(f: NoteFigures, day: string): string {
  if (!f.readable) return 'Observations recorded on the chart'
  const parts = [
    f.bp ? `BP ${f.bp}` : null,
    f.pulse != null ? `P ${f.pulse}` : null,
    f.resp_rate != null ? `RR ${f.resp_rate}` : null,
    f.temperature_f != null ? `T ${f.temperature_f} °F` : null,
    f.spo2 != null ? `SpO₂ ${f.spo2}%` : null,
    f.pain != null ? `pain ${painWords(f.pain_scale ?? null, f.pain)}` : null,
  ].filter(Boolean)
  return [`On the chart at ${whenAt(f.at, day)}`, ...parts].join(' · ')
}

/** The words on Taken: again, after a change, for the nurse who took it before. */
export const takenButton = (n: AdmissionNote, viewer: number | undefined) => (n.taken_at && n.taker?.id === viewer ? 'Taken again (read it again)' : 'Taken')

/** The day heading over a day's notes: "Today", "Yesterday · 29 Nov 2026", or the date, by the server's day. */
export function dayHeading(day: string, today: string): string {
  const date = `${shortDate(day)} ${day.slice(0, 4)}`
  if (day === today) return 'Today'
  return day === addDays(today, -1) ? `Yesterday · ${date}` : date
}
