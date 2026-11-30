import { describe, expect, it } from 'vitest'
import type { Bed } from '../../types'
import { edgeScroll } from './bedDrag'
import { dropKind, movedWords, moveQuestion, overWords, swapQuestion, type Carried } from './bedMoves'

// Made-up wards and patients.
const bed = (id: number, ward: string, bedNo: string, rate: number, who: { id: number; name: string } | null = null, over: Partial<Bed> = {}): Bed => ({
  id,
  ward,
  bed_no: bedNo,
  daily_charge: rate,
  is_active: true,
  current_admission: who ? { id: who.id, ipd_no: `IP000${who.id}`, admitted_at: '2026-11-28 10:00', patient: { id: who.id + 100, name: who.name, uhid: 'PH0001' } } : null,
  ...over,
})
const ravi = { id: 11, name: 'Sample Ravi' }
const sita = { id: 12, name: 'Sample Sita' }
const general1 = bed(1, 'General Ward', '1', 800, ravi)
const general2 = bed(2, 'General Ward', '2', 800)
const icu = bed(3, 'ICU', '1', 3000, sita)
const carried = (over: Partial<Carried> = {}): Carried => ({ caseId: 11, ipdNo: 'IP00011', name: 'Sample Ravi', bed: general1, dayCare: false, ...over })

describe('where a carried patient may be let go', () => {
  it('moves into a free bed, swaps with a patient, and does nothing over their own bed', () => {
    expect(dropKind(carried(), general2)).toBe('move')
    expect(dropKind(carried(), icu)).toBe('swap')
    expect(dropKind(carried(), general1)).toBeNull()
  })

  it('never puts anyone into a bed switched off in Setup', () => {
    expect(dropKind(carried(), bed(4, 'General Ward', '3', 800, null, { is_active: false }))).toBeNull()
    // Not even in exchange for the patient still lying in it.
    expect(dropKind(carried(), bed(5, 'ICU', '2', 3000, sita, { is_active: false }))).toBeNull()
  })

  it('gives a patient waiting for a bed a free one, but has no bed to swap with', () => {
    const waiting = carried({ bed: null })
    expect(dropKind(waiting, general2)).toBe('move')
    expect(dropKind(waiting, icu)).toBeNull()
  })

  it('does nothing over a bed the board already shows the same patient in (lists read a moment apart)', () => {
    expect(dropKind(carried({ bed: general2 }), general1)).toBeNull()
  })
})

describe('what is asked before a bed changes', () => {
  it('names the patient, both beds, and the new rate when it differs', () => {
    const q = moveQuestion(carried(), bed(6, 'ICU', '2', 3000))
    expect(q.title).toBe('Move Sample Ravi to ICU · Bed 2?')
    expect(q.sub).toBe('IP00011 · now in General Ward · Bed 1')
    expect(q.body).toBe('General Ward · Bed 1 becomes free.\nThe new bed is ₹3,000 a day instead of ₹800.')
    expect(q.yes).toBe('Move to Bed 2')
    // The same rate is not mentioned.
    expect(moveQuestion(carried(), general2).body).toBe('General Ward · Bed 1 becomes free.')
  })

  it('charges a day-care stay at the day-care rate where the bed has one', () => {
    const day = moveQuestion(carried({ dayCare: true, bed: bed(1, 'General Ward', '1', 2000, ravi, { day_care_charge: 800 }) }), bed(7, 'General Ward', '4', 2000, null, { day_care_charge: 500 }))
    expect(day.body).toContain('The new bed is ₹500 a day (day care) instead of ₹800.')
  })

  it('gives a first bed its rate', () => {
    const q = moveQuestion(carried({ bed: null }), general2)
    expect(q.sub).toBe('IP00011 · no bed assigned yet')
    expect(q.body).toBe('The new bed is ₹800 a day.')
  })

  it('says where each of the two patients goes in a swap', () => {
    const q = swapQuestion({ ...carried(), bed: general1 }, icu)
    expect(q.title).toBe('Swap the beds of Sample Ravi and Sample Sita?')
    expect(q.sub).toBe('IP00011 · IP00012')
    expect(q.body).toBe(
      'Sample Ravi moves to ICU · Bed 1.\nSample Sita moves to General Ward · Bed 1.\nSample Ravi’s new bed is ₹3,000 a day instead of ₹800.\nSample Sita’s new bed is ₹800 a day instead of ₹3,000.',
    )
    expect(q.yes).toBe('Swap beds')
  })

  it('gives each patient in a swap their own rate, a day-care stay at the day-care rate', () => {
    const ward = bed(1, 'General Ward', '1', 2000, ravi, { day_care_charge: 800 })
    const icuDay = bed(3, 'ICU', '1', 3000, sita, { day_care_charge: 1500 })
    // Ravi is the day-care stay: the ICU's day-care rate is his; Sita pays the ward's full rate.
    expect(swapQuestion({ ...carried({ dayCare: true }), bed: ward }, icuDay).body).toContain('Sample Ravi’s new bed is ₹1,500 a day (day care) instead of ₹800.\nSample Sita’s new bed is ₹2,000 a day instead of ₹3,000.')
    // Sita is the day-care stay instead.
    expect(swapQuestion({ ...carried(), bed: ward }, icuDay, true).body).toContain('Sample Ravi’s new bed is ₹3,000 a day instead of ₹2,000.\nSample Sita’s new bed is ₹800 a day (day care) instead of ₹1,500.')
    // Same daily rate, different day-care rates: only the day-care stay's rate changes, and only that is said.
    const twin = bed(2, 'General Ward', '2', 2000, sita, { day_care_charge: 500 })
    const body = swapQuestion({ ...carried({ dayCare: true }), bed: ward }, twin).body
    expect(body).toContain('Sample Ravi’s new bed is ₹500 a day (day care) instead of ₹800.')
    expect(body).not.toContain('Sample Sita’s new bed')
  })

  it('says what happened, and what letting go here would do', () => {
    expect(movedWords('move', carried(), general2)).toBe('Sample Ravi is now in General Ward · Bed 2.')
    expect(movedWords('swap', carried(), icu)).toBe('Sample Ravi and Sample Sita have swapped beds.')
    expect(overWords('move', general2)).toBe('Move to General Ward · Bed 2')
    expect(overWords('swap', icu)).toBe('Swap with Sample Sita')
    expect(overWords(null, null)).toBe('Drop on a free bed, or on a patient to swap')
    // A patient with no bed has none to give in a swap.
    expect(overWords(null, null, false)).toBe('Drop on a free bed')
  })
})

describe('the page scrolling by itself while a patient is carried', () => {
  const band = { top: 60, bottom: 800 }
  it('scrolls up near the top bar, down near the foot, faster the nearer, and not in between', () => {
    expect(edgeScroll(400, band)).toBe(0)
    expect(edgeScroll(110, band)).toBeLessThan(0)
    expect(edgeScroll(70, band)).toBeLessThan(edgeScroll(110, band))
    expect(edgeScroll(790, band)).toBeGreaterThan(0)
    expect(edgeScroll(0, band)).toBe(-18)
    expect(edgeScroll(2000, band)).toBe(18)
  })
})
