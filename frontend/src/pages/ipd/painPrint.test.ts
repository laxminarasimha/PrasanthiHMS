import { describe, expect, it } from 'vitest'
import { initialsMap } from './marPrint'
import type { PainRow } from './nursingTypes'
import { painPrint } from './painPrint'

// ---- Made-up answers, in the shapes the server sends (GET …/chart/rounds, its `pain`) ----

const nurse = { id: 8, name: 'Sample Nurse' }
const doctor = { id: 2, name: 'Dr Sample Rao' }
const score = (vital_id: number, at: string, over: Partial<PainRow> = {}): PainRow => ({ vital_id, at, scale: 'nrs', detail: null, score: 3, by: nurse, removable: false, ...over })

describe('the pain scores on paper', () => {
  it('prints each 0-10 score with the booklet’s word for it, oldest first, with its day and time and the initials of who recorded it', () => {
    const plan = painPrint([score(2, '2026-11-29 14:00', { score: 6, by: doctor }), score(1, '2026-11-29 10:00', { score: 1 })])
    expect(plan.nrs).toEqual([
      { key: 'p1', day: '2026-11-29', when: '29 Nov 10:00', by: 'SN', score: '1', word: '' },
      { key: 'p2', day: '2026-11-29', when: '29 Nov 14:00', by: 'SR', score: '6', word: 'Moderate' },
    ])
    expect(plan.flacc).toEqual([])
    expect(plan.key).toEqual([
      { initials: 'SN', name: 'Sample Nurse' },
      { initials: 'SR', name: 'Dr Sample Rao' },
    ])
  })

  it('prints a FLACC score item by item with the total the server worked out, never adding it up again', () => {
    // The server's total is printed as it came, even were it not the sum of the items sent.
    const plan = painPrint([score(3, '2026-11-29 10:00', { scale: 'flacc', detail: { face: 2, legs: 1, activity: 1, cry: 2, consolability: 1 }, score: 7 })])
    expect(plan.flacc).toEqual([{ key: 'p3', day: '2026-11-29', when: '29 Nov 10:00', by: 'SN', items: { face: '2', legs: '1', activity: '1', cry: '2', consolability: '1' }, total: '7' }])
    expect(plan.nrs).toEqual([])
  })

  it('prints a score saved before the scales were recorded with the numbers, saying the scale was not recorded', () => {
    // An older FLACC total also runs 0-10 and cannot be told apart, so it is never given the 0-10 word.
    const plan = painPrint([score(4, '2026-11-25 10:00', { scale: null, score: 6 })])
    expect(plan.nrs).toEqual([{ key: 'p4', day: '2026-11-25', when: '25 Nov 10:00', by: 'SN', score: '6', word: 'Scale not recorded' }])
  })

  it('prints both logs when both scales were used, and the case sheet’s initials', () => {
    const labels = initialsMap([{ id: 3, name: 'Sample Nithya' }, nurse])
    const plan = painPrint([score(5, '2026-11-29 10:00', { scale: 'flacc', detail: { face: 0, legs: 0, activity: 0, cry: 0, consolability: 0 }, score: 0 }), score(6, '2026-11-29 11:00', { score: 0 })], labels)
    expect([plan.flacc.length, plan.nrs.length]).toEqual([1, 1])
    expect(plan.nrs[0]).toMatchObject({ by: 'SN2', word: 'No Pain' })
    expect(plan.key).toEqual([{ initials: 'SN2', name: 'Sample Nurse' }])
  })
})
