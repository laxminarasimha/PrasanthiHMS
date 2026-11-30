import { describe, expect, it } from 'vitest'
import type { AdmissionNote } from '../../types'
import { serverMs } from './chartClock'
import { changedLine, dayHeading, editedLine, fellLine, figuresLine, forShift, handoverHead, handoverLine, handoverPreview, takenButton, type HandoverNow } from './handoverWords'

// Made-up nurses and notes. The server's clock: 30 Nov 2026.

const NURSE_A = { id: 9, name: 'Sample Nurse A' }
const NURSE_B = { id: 10, name: 'Sample Nurse B' }
const note = (over: Partial<AdmissionNote> = {}): AdmissionNote => ({
  id: 1,
  kind: 'nursing',
  noted_at: '2026-11-30 19:45',
  body: 'Sample handover: settled.',
  details: null,
  author: NURSE_A,
  created_by: NURSE_A.id,
  ...over,
})
const now = (stamp: string) => serverMs(stamp)
const window8pm: HandoverNow = { shift: { for: '2026-11-30 20:00', until: '2026-11-30 22:05' }, next: null, move: null, windows: '7 to 10 AM and 7 to 10 PM' }

describe('what a handover given now will be', () => {
  it('is the shift’s handover in its window, until a mark is no longer filed for it', () => {
    expect(forShift('2026-11-30 20:00')).toBe('For the 8 PM handover')
    expect(forShift('2026-12-01 08:00')).toBe('For the 8 AM handover')
    expect(handoverPreview(window8pm, now('2026-11-30 19:40'))).toEqual({ kind: 'shift', words: 'For the 8 PM handover' })
    expect(handoverPreview(window8pm, now('2026-11-30 22:04'))).toEqual({ kind: 'shift', words: 'For the 8 PM handover' })
    // Past the window and its grace, before the next read: a handover of its own, at the minute it is given.
    expect(handoverPreview(window8pm, now('2026-11-30 22:06'))).toEqual({ kind: 'other', words: 'Handover at 10:06 PM: one of its own, not a shift’s (those are given 7 to 10 AM and 7 to 10 PM).' })
  })

  it('asks which, after a bed move in the window, and chooses neither', () => {
    const moved = { ...window8pm, move: { at: '2026-11-30 19:35', to: 'ICU · Bed 2' } }
    expect(handoverPreview(moved, now('2026-11-30 19:40'))).toEqual({
      kind: 'choose',
      why: 'The patient moved to ICU · Bed 2 at 7:35 PM. Is this note for the 8 PM handover, or for the move?',
      choices: { shift: 'For the 8 PM handover', move: 'For the move to ICU · Bed 2' },
    })
  })

  it('outside every window is one of its own, until the next window opens', () => {
    const afternoon: HandoverNow = { shift: null, next: { opens_at: '2026-11-30 19:00', for: '2026-11-30 20:00' }, move: null, windows: '7 to 10 AM and 7 to 10 PM' }
    expect(handoverPreview(afternoon, now('2026-11-30 15:10'))).toMatchObject({ kind: 'other', words: expect.stringMatching(/^Handover at 3:10 PM: one of its own/) })
    expect(handoverPreview(afternoon, now('2026-11-30 19:00'))).toEqual({ kind: 'shift', words: 'For the 8 PM handover' })
    expect(handoverPreview(afternoon, NaN)).toMatchObject({ kind: 'other', words: expect.stringMatching(/^Handover at this time/) })
  })
})

describe('a handover on its card', () => {
  it('says what it is for, who gave it and when, and whether it is taken', () => {
    const given = note({ handover_for: '2026-11-30 20:00', handover_kind: 'shift', handover_at: '2026-11-30 19:46' })
    expect(handoverHead(note(), '2026-11-30')).toBeNull()
    expect(handoverLine(note(), 99, '2026-11-30')).toBeNull()
    expect(handoverLine(given, 99, '2026-11-30')).toBe('Handover for 8 PM · given 7:46 PM by Sample Nurse A · not taken yet')
    expect(handoverLine(given, NURSE_A.id, '2026-11-30')).toBe('Handover for 8 PM · given 7:46 PM by you · not taken yet')
    const taken = { ...given, taker: NURSE_B, taken_by: NURSE_B.id, taken_at: '2026-11-30 20:05' }
    expect(handoverLine(taken, 99, '2026-11-30')).toBe('Handover for 8 PM · given 7:46 PM by Sample Nurse A · taken by Sample Nurse B at 8:05 PM')
    expect(handoverLine(taken, NURSE_B.id, '2026-11-30')).toBe('Handover for 8 PM · given 7:46 PM by Sample Nurse A · taken by you at 8:05 PM')
    // Taken the next morning, on a card under the evening's day.
    expect(handoverLine({ ...taken, taken_at: '2026-12-01 06:55' }, 99, '2026-11-30')).toBe('Handover for 8 PM · given 7:46 PM by Sample Nurse A · taken by Sample Nurse B at 1 Dec 6:55 AM')
  })

  it('names a handover at another time and one for a bed move by their minute', () => {
    expect(handoverHead(note({ handover_for: '2026-11-30 15:10', handover_kind: 'other' }), '2026-11-30')).toBe('Handover at 3:10 PM')
    expect(handoverHead(note({ handover_for: '2026-11-30 19:40', handover_kind: 'move' }), '2026-11-30')).toBe('Handover for a bed move, 7:40 PM')
    // With the bed it was for, as the nurse chose it (answer 15).
    expect(handoverHead(note({ handover_for: '2026-11-30 19:40', handover_kind: 'move', handover_move_to: 'ICU · Bed 2' }), '2026-11-30')).toBe('Handover for the move to ICU · Bed 2, 7:40 PM')
    // A mark from before handovers had kinds is a shift's.
    expect(handoverHead(note({ handover_for: '2026-12-01 08:00', handover_kind: null }), '2026-11-30')).toBe('Handover for 8 AM tomorrow')
  })

  it('says a change after Taken with who and when, and a plain change quietly', () => {
    const changed = note({ handover_for: '2026-11-30 20:00', changed_after_taken: true, editor: { id: 4, name: 'Dr Sample' }, updated_by: 4, changed_at: '2026-11-30 21:10' })
    expect(changedLine(changed, '2026-11-30')).toBe('Changed after it was taken, by Dr Sample at 9:10 PM')
    expect(changedLine({ ...changed, editor: null, changed_at: null }, '2026-11-30')).toBe('Changed after it was taken')
    expect(changedLine(note(), '2026-11-30')).toBeNull()
    expect(editedLine(changed, '2026-11-30')).toBeNull()
    expect(editedLine({ ...changed, changed_after_taken: false }, '2026-11-30')).toBe('Changed by Dr Sample at 9:10 PM')
    expect(editedLine(note(), '2026-11-30')).toBeNull()
  })

  it('names the fall at its own time, with its day when it is not the note’s', () => {
    expect(fellLine(note(), '2026-11-30')).toBeNull()
    expect(fellLine(note({ fell_at: '2026-11-30 02:40' }), '2026-11-30')).toBe('Patient fell at 2:40 AM')
    expect(fellLine(note({ fell_at: '2026-11-29 23:30' }), '2026-11-30')).toBe('Patient fell yesterday 11:30 PM')
  })

  it('shows a note’s figures as the chart has them, and only that they were charted to one who may not read the chart', () => {
    expect(figuresLine({ vital_id: 3, at: '2026-11-30 10:00', readable: true, bp: '120/80', pulse: 84, resp_rate: 18, temperature_f: 99.1, spo2: 98, pain: 3, pain_scale: 'nrs' }, '2026-11-30')).toBe(
      'On the chart at 10:00 AM · BP 120/80 · P 84 · RR 18 · T 99.1 °F · SpO₂ 98% · pain 3 · Mild',
    )
    expect(figuresLine({ vital_id: 3, at: '2026-11-30 10:00', readable: true, pulse: 0, pain: 7, pain_scale: 'flacc' }, '2026-11-30')).toBe('On the chart at 10:00 AM · P 0 · pain FLACC 7')
    expect(figuresLine({ vital_id: 3, at: '2026-11-30 10:00', readable: false }, '2026-11-30')).toBe('Observations recorded on the chart')
  })

  it('words Taken again for the nurse who took it before a change', () => {
    const taken = note({ handover_for: '2026-11-30 20:00', taker: NURSE_B, taken_at: '2026-11-30 20:05' })
    expect(takenButton(note({ handover_for: '2026-11-30 20:00' }), NURSE_B.id)).toBe('Taken')
    expect(takenButton(taken, NURSE_B.id)).toBe('Taken again (read it again)')
    expect(takenButton(taken, 11)).toBe('Taken')
  })

  it('heads each day by the server’s day', () => {
    expect(dayHeading('2026-11-30', '2026-11-30')).toBe('Today')
    expect(dayHeading('2026-11-29', '2026-11-30')).toBe('Yesterday · 29 Nov 2026')
    expect(dayHeading('2026-11-27', '2026-11-30')).toBe('27 Nov 2026')
  })
})
