import { describe, expect, it } from 'vitest'
import type { AdmissionNote } from '../../types'
import { nurseNotesPrint } from './nurseNotesPrint'

// ---- Made-up answers, in the shapes the server sends (GET …/notes) ----

const nurseA = { id: 8, name: 'Sample Nurse A' }
const nurseB = { id: 9, name: 'Sample Nurse B' }
const nurseC = { id: 10, name: 'Sample Nurse C' }
let lastId = 400
const note = (noted_at: string, over: Partial<AdmissionNote> = {}): AdmissionNote => ({ id: ++lastId, kind: 'nursing', noted_at, body: 'Sample note words', details: null, author: nurseA, created_by: nurseA.id, updated_by: null, ...over })
const rowsOf = (notes: AdmissionNote[]) => nurseNotesPrint(notes).flatMap((day) => day.rows)

describe('the nurse notes on paper', () => {
  it('names every note’s author, and leaves the handover columns empty on a note that is no handover', () => {
    const [row] = rowsOf([note('2026-11-29 14:00')])
    expect(row).toMatchObject({ when: '29 Nov 14:00', text: 'Sample note words', author: '— Sample Nurse A', changed: null, given: null, taken: null, figures: [], fell: null })
  })

  it('prints a handover given and taken, each by name and time, with the handover it was for', () => {
    const [row] = rowsOf([note('2026-11-29 19:45', { handover_for: '2026-11-29 20:00', handover_kind: 'shift', handover_at: '2026-11-29 19:50', taker: nurseB, taken_by: nurseB.id, taken_at: '2026-11-29 20:05' })])
    expect(row.given).toEqual({ who: 'Sample Nurse A, 7:50 PM', what: 'for the 8 PM handover' })
    expect(row.taken).toEqual({ who: 'Sample Nurse B, 8:05 PM', taken: true, note: null })
  })

  it('says "Not marked taken" for a handover nobody took, and when a taken note was changed after', () => {
    const rows = rowsOf([
      note('2026-11-29 07:40', { handover_for: '2026-11-29 08:00', handover_at: '2026-11-29 07:40' }),
      note('2026-11-29 19:40', { handover_for: '2026-11-29 20:00', handover_kind: 'shift', handover_at: '2026-11-29 19:40', taker: nurseB, taken_at: '2026-11-29 20:05', changed_after_taken: true, updated_by: nurseC.id, editor: nurseC, changed_at: '2026-11-29 21:10' }),
    ])
    expect(rows[0].taken).toEqual({ who: 'Not marked taken', taken: false, note: null })
    // An older server's note with no kind is a shift handover.
    expect(rows[0].given?.what).toBe('for the 8 AM handover')
    expect(rows[1].taken).toEqual({ who: 'Sample Nurse B, 8:05 PM', taken: true, note: 'Changed after it was taken' })
    expect(rows[1].changed).toBe('Changed by Sample Nurse C, 29 Nov 9:10 PM')
  })

  it('names a handover at another time by its time, and one for a bed move', () => {
    const rows = rowsOf([
      note('2026-11-29 15:10', { handover_for: '2026-11-29 15:10', handover_kind: 'other', handover_at: '2026-11-29 15:10' }),
      note('2026-11-29 19:30', { handover_for: '2026-11-29 19:30', handover_kind: 'move', handover_at: '2026-11-29 19:30' }),
      note('2026-11-29 19:45', { handover_for: '2026-11-29 19:45', handover_kind: 'move', handover_at: '2026-11-29 19:45', handover_move_to: 'ICU · Bed 2' }),
      note('2026-11-30 23:30', { handover_for: '2026-12-01 08:00', handover_kind: 'shift', handover_at: '2026-11-30 23:30' }),
    ])
    expect(rows.map((r) => r.given?.what)).toEqual(['handover at 3:10 PM', 'for a bed move', 'for the move to ICU · Bed 2', 'for the 8 AM handover of 1 Dec'])
  })

  it('prints an older note’s own boxes small above its words, never as chart readings', () => {
    const [row] = rowsOf([note('2026-11-25 20:00', { details: { bp: '120/80', pulse: '84', intake: '1500' } })])
    expect(row.figures).toEqual(['BP: 120/80 · Pulse (/min): 84 · Intake (ml): 1500'])
  })

  it('prints a newer note’s round as the chart has it, and the line a login that may not read the chart gets instead', () => {
    const rows = rowsOf([
      note('2026-11-29 10:00', { figures: { vital_id: 5, at: '2026-11-29 10:00', readable: true, bp: '120/80', pulse: 84, resp_rate: 18, temperature_f: 99.1, spo2: 98, pain: 3, pain_scale: 'nrs' } }),
      note('2026-11-29 22:30', { figures: { vital_id: 6, at: '2026-11-29 22:00', readable: true, pulse: 90, pain: 7, pain_scale: 'flacc' } }),
      note('2026-11-29 23:00', { body: null, figures: { vital_id: 7, at: '2026-11-28 23:00', readable: false } }),
    ])
    expect(rows.map((r) => r.figures)).toEqual([['On the chart at 10:00 · BP 120/80 · P 84 · R 18 · T 99.1 · SpO₂ 98 · Pain 3'], ['On the chart at 22:00 · P 90 · Pain FLACC 7'], ['Observations recorded on the chart']])
    // A note saved for its figures alone prints no words, but still its author.
    expect(rows[2]).toMatchObject({ text: null, author: '— Sample Nurse A' })
    // An older note's boxes, kept as it was edited, print beside any round it names: nothing is lost.
    expect(rowsOf([note('2026-11-29 11:00', { details: { bp: '110/70' }, figures: { vital_id: 8, at: '2026-11-29 11:00', readable: true, pulse: 76 } })])[0].figures).toEqual(['BP: 110/70', 'On the chart at 11:00 · P 76'])
  })

  it('says the patient fell, at the time of the fall', () => {
    const rows = rowsOf([note('2026-11-29 06:00', { fell_at: '2026-11-29 02:40' }), note('2026-11-29 06:30', { fell_at: '2026-11-28 23:50' })])
    expect(rows.map((r) => r.fell)).toEqual(['Patient fell at 2:40 AM', 'Patient fell at 28 Nov 11:50 PM'])
  })

  it('names an author and an editor the server could not, and keeps the notes a day at a time, oldest first', () => {
    const days = nurseNotesPrint([note('2026-11-30 06:00', { author: null }), note('2026-11-29 22:00', { updated_by: 3, editor: null }), note('2026-11-29 08:00')])
    expect(days.map((d) => [d.date, d.rows.map((r) => r.when)])).toEqual([
      ['2026-11-29', ['29 Nov 08:00', '29 Nov 22:00']],
      ['2026-11-30', ['30 Nov 06:00']],
    ])
    expect(days[0].rows[1].changed).toBe('Changed by a login no longer known')
    expect(days[1].rows[0].author).toBe('— Not known')
    // An answer that names no editor at all (sent before the notes said who changed them) is never given a made-up one.
    const older = { ...note('2026-11-29 22:00', { updated_by: 3 }) }
    delete older.editor
    expect(rowsOf([older])[0].changed).toBe('Changed after it was written')
  })
})
