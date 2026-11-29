import { describe, expect, it } from 'vitest'
import type { AdmissionNote, AdmissionPapersState, LabOrder } from '../../types'
import { admissionSheets, chartBetween, chosenParts, dayOf, labBetween, marBetween, notesBetween, PART_ORDER, sheetTitle, sheetsFor, summaryTitle, withEveryPart, type BookletContents } from './bookletParts'
import type { Chart } from './IpdChartPrint'
import type { Mar, MarDose, MarOrder } from './marTypes'

const parts = (over: Partial<BookletContents['parts']> = {}): BookletContents['parts'] => ({
  admission: { ready: true, readable: true },
  notes: { ready: true, readable: true, count: 3 },
  lab: { ready: true, readable: true, orders: [11, 12] },
  chart: { ready: true, readable: true, count: 9 },
  summary: { ready: false, readable: true, approved: false },
  mar: { ready: true, readable: true, count: 2 },
  papers: { ready: true, readable: true, documents: [7], forms: [] },
  ...over,
})

describe('the parts of the case sheet chosen to print', () => {
  it('are every part with something in it that this login may read, in the booklet’s order, when none are named', () => {
    expect(chosenParts(null, parts())).toEqual(['admission', 'notes', 'lab', 'chart', 'mar', 'papers'])
    // The medication administration record follows the discharge summary, as on the booklet's last page.
    expect(PART_ORDER).toEqual(['admission', 'notes', 'lab', 'chart', 'summary', 'mar', 'papers'])
  })

  it('are those named in the address, still in the booklet’s order', () => {
    expect(chosenParts('lab,admission', parts())).toEqual(['admission', 'lab'])
  })

  it('leave out names they do not know, parts with nothing in them and parts this login may not read', () => {
    expect(chosenParts('notes,pharmacy,summary', parts())).toEqual(['notes'])
    expect(chosenParts(null, parts({ chart: { ready: true, readable: false, count: 0 } }))).not.toContain('chart')
    expect(chosenParts('chart', parts({ chart: { ready: true, readable: false, count: 0 } }))).toEqual([])
  })

  it('are none when the address names none', () => {
    expect(chosenParts('', parts())).toEqual([])
  })

  it('never take a part the server does not name yet, and reading the answer throws nothing', () => {
    // A server one release behind the page, while a new release is uploaded, sends no medicine record.
    const older: Partial<BookletContents['parts']> = parts()
    delete older.mar
    const answer = { parts: older, stay: { from: '2026-11-24', to: '2026-11-29' } } as BookletContents
    expect(chosenParts(null, answer.parts)).toEqual(['admission', 'notes', 'lab', 'chart', 'papers'])
    expect(chosenParts('mar,notes', answer.parts)).toEqual(['notes'])

    const filled = withEveryPart(answer)
    expect(filled.parts.mar).toEqual({ ready: false, readable: false, count: 0 })
    expect(chosenParts(null, filled.parts)).not.toContain('mar')
    // What the server did send is kept as it was.
    expect(filled.parts.notes).toEqual({ ready: true, readable: true, count: 3 })
    expect(filled.stay).toEqual(answer.stay)
  })
})

describe('the days asked for in the address', () => {
  const stay = { from: '2026-11-24', to: '2026-11-29' }

  it('are kept when they are dates inside the stay, and otherwise give way to the stay’s own end', () => {
    expect(dayOf('2026-11-25', stay, stay.from)).toBe('2026-11-25')
    expect(dayOf('2026-11-24', stay, stay.to)).toBe('2026-11-24')
    expect(dayOf('2026-11-23', stay, stay.from)).toBe('2026-11-24')
    expect(dayOf('2026-11-30', stay, stay.to)).toBe('2026-11-29')
    expect(dayOf('25-11-2026', stay, stay.from)).toBe('2026-11-24')
    expect(dayOf(null, stay, stay.to)).toBe('2026-11-29')
  })
})

describe('about how many A4 sheets a part takes', () => {
  it('counts the room the paper leaves for writing', () => {
    expect(sheetsFor(1000, { letterhead: false, top: 40, bottom: 20 })).toBe(1)
    expect(sheetsFor(1100, { letterhead: false, top: 40, bottom: 20 })).toBe(2)
    // Letterhead paper keeps 40 mm at the top and 20 at the foot of every sheet for its own print.
    expect(sheetsFor(1000, { letterhead: true, top: 40, bottom: 20 })).toBe(2)
  })

  it('is nothing for a part that is not there', () => {
    expect(sheetsFor(0, { letterhead: false, top: 40, bottom: 20 })).toBe(0)
  })
})

describe('keeping the case sheet to some days of the stay', () => {
  const note = (id: number, noted_at: string): AdmissionNote => ({ id, kind: 'nursing', noted_at, body: 'Sample note', details: null })

  it('keeps the notes of both end days and the days between', () => {
    const notes = [note(1, '2026-11-23 23:50'), note(2, '2026-11-24 00:05'), note(3, '2026-11-25 12:00'), note(4, '2026-11-26 08:00'), note(5, '2026-11-27 00:10')]
    expect(notesBetween(notes, '2026-11-24', '2026-11-26').map((n) => n.id)).toEqual([2, 3, 4])
  })

  it('keeps the lab orders made on those days', () => {
    const orders = [{ id: 11, ordered_at: '2026-11-24 08:00' }, { id: 12, ordered_at: '2026-11-28 09:00' }] as LabOrder[]
    expect(labBetween(orders, '2026-11-24', '2026-11-26').map((o) => o.id)).toEqual([11])
  })

  it('keeps an order that ran on any of those days, with only the doses given on them', () => {
    const who = { name: 'Sample Nurse' }
    const order = (id: number, started_at: string, stopped_at: string | null) => ({
      id,
      kind: 'medicine',
      title: `Sample medicine ${id}`,
      dose: null,
      route: null,
      frequency: 'OD',
      instructions: null,
      started_at,
      stopped_at,
      orderer: who,
      stopper: null,
      doses: [
        { id: id * 10 + 1, given_at: '2026-11-23 09:00', status: 'given' as const, remarks: null, giver: who },
        { id: id * 10 + 2, given_at: '2026-11-24 09:00', status: 'given' as const, remarks: null, giver: who },
        { id: id * 10 + 3, given_at: '2026-11-26 21:00', status: 'held' as const, remarks: 'Sample reason', giver: who },
        { id: id * 10 + 4, given_at: '2026-11-27 09:00', status: 'given' as const, remarks: null, giver: who },
      ],
    })
    const chart: Chart = {
      vitals: [
        { id: 1, recorded_at: '2026-11-27 06:00', temperature_f: 98.6, pulse: 80, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, pain_score: null, notes: null, recorder: who },
        { id: 2, recorded_at: '2026-11-26 22:00', temperature_f: 99, pulse: 84, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, pain_score: null, notes: null, recorder: who },
        { id: 3, recorded_at: '2026-11-24 06:00', temperature_f: 101, pulse: 96, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, pain_score: null, notes: null, recorder: who },
      ],
      orders: [order(1, '2026-11-22 10:00', null), order(2, '2026-11-22 10:00', '2026-11-23 18:00'), order(3, '2026-11-27 08:00', null), order(4, '2026-11-25 10:00', '2026-11-26 10:00')],
      fluids: [
        { id: 1, recorded_at: '2026-11-27 07:00', direction: 'out', kind: 'Urine', amount_ml: 300, notes: null, recorder: who },
        { id: 2, recorded_at: '2026-11-25 07:00', direction: 'in', kind: 'Oral', amount_ml: 500, notes: null, recorder: who },
      ],
      fluid_days: [
        { date: '2026-11-27', in: 0, out: 300, balance: -300 },
        { date: '2026-11-25', in: 500, out: 0, balance: 500 },
      ],
    }

    const kept = chartBetween(chart, '2026-11-24', '2026-11-26')
    expect(kept.vitals.map((v) => v.id)).toEqual([2, 3])
    // Running across the days (1) and started and stopped within them (4) are kept; stopped before (2) or started after (3) are not.
    expect(kept.orders.map((o) => o.id)).toEqual([1, 4])
    expect(kept.orders[0].doses.map((d) => d.given_at)).toEqual(['2026-11-24 09:00', '2026-11-26 21:00'])
    expect(kept.fluids.map((f) => f.id)).toEqual([2])
    expect(kept.fluid_days.map((d) => d.date)).toEqual(['2026-11-25'])
    // The chart as it came is left as it was.
    expect(chart.orders[0].doses).toHaveLength(4)
  })
})

describe('keeping the medicine record to some days of the stay', () => {
  const nurse = { id: 8, name: 'Sample Nurse' }
  const dose = (id: number, given_at: string, slot: string | null, slot_on: string | null): MarDose => ({ id, given_at, status: 'given', remarks: null, dose_given: null, slot, slot_on, placed: false, giver: nurse, given_by: nurse.id, created_at: given_at, removable: false })
  const order = (id: number, started_at: string, timing: MarOrder['timing']): MarOrder => ({
    id,
    title: `Sample medicine ${id}`,
    dose: null,
    route: null,
    frequency: timing === 'stat' ? 'STAT' : 'BD',
    instructions: null,
    started_at,
    stopped_at: null,
    timing,
    ticks: timing === 'times' ? ['10:00', '22:00'] : [],
    ticks_from: timing === 'times' ? 'word' : null,
    reason_needed: false,
    first_at: null,
    last_given: null,
    given_24h: 0,
    about_next: null,
    course_ended_on: null,
    planned_stop_on: null,
    dose_each_time: false,
    orderer: null,
    stopper: null,
    telephone: null,
  })
  const cell = (slot: string, day: string, doses: MarDose[]) => ({
    slot,
    at: `${day} ${slot}`,
    due_from: `${day} ${slot}`,
    late_from: `${day} ${slot}`,
    reach_from: `${day} ${slot}`,
    window_to: `${day} ${slot}`,
    chase_until: null,
    state: doses.length > 0 ? ('done' as const) : ('missed' as const),
    doses,
    covered_by: null,
    other_order_dose: null,
  })
  const row = (order_id: number, cells: Record<string, ReturnType<typeof cell>>, stat: ReturnType<typeof cell> | null = null) => ({ order_id, cells, stat, prn: [], other: [] })
  // A BD medicine from the 24th, whose 22:00 dose of the 25th was given at half past midnight, and a STAT on the 24th.
  const mar: Mar = {
    now: '2026-11-26 09:00',
    from: '2026-11-24',
    to: '2026-11-26',
    stay: { from: '2026-11-24', to: '2026-11-26' },
    open: true,
    columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
    orders: [order(1, '2026-11-24 09:30', 'times'), order(2, '2026-11-24 09:40', 'stat')],
    days: [
      { date: '2026-11-24', rows: [row(1, { '10:00': cell('10:00', '2026-11-24', [dose(11, '2026-11-24 10:05', '10:00', '2026-11-24')]), '22:00': cell('22:00', '2026-11-24', []) }), row(2, {}, cell('STAT', '2026-11-24', [dose(21, '2026-11-24 09:45', 'STAT', '2026-11-24')]))] },
      { date: '2026-11-25', rows: [row(1, { '10:00': cell('10:00', '2026-11-25', []), '22:00': cell('22:00', '2026-11-25', [dose(12, '2026-11-26 00:30', '22:00', '2026-11-25')]) })] },
      { date: '2026-11-26', rows: [row(1, { '10:00': cell('10:00', '2026-11-26', []), '22:00': cell('22:00', '2026-11-26', []) })] },
    ],
    words: [],
    doctors: [],
  }

  it('keeps each day by its own date, so a 22:00 dose given after midnight stays on its evening', () => {
    const kept = marBetween(mar, '2026-11-25', '2026-11-25')
    expect(kept.days.map((d) => d.date)).toEqual(['2026-11-25'])
    expect(kept.days[0].rows[0].cells['22:00'].doses.map((d) => d.given_at)).toEqual(['2026-11-26 00:30'])
    // The morning it was given on holds nothing of it.
    expect(marBetween(mar, '2026-11-26', '2026-11-26').days[0].rows[0].cells['22:00'].doses).toEqual([])
  })

  it('lists the medicines with a row on the days kept: a STAT only on its own day', () => {
    expect(marBetween(mar, '2026-11-24', '2026-11-26').orders.map((o) => o.id)).toEqual([1, 2])
    expect(marBetween(mar, '2026-11-25', '2026-11-26').orders.map((o) => o.id)).toEqual([1])
    expect(marBetween(mar, '2026-11-27', '2026-11-29')).toMatchObject({ days: [], orders: [] })
    // The record as it came is left as it was.
    expect(mar.days).toHaveLength(3)
    expect(mar.orders).toHaveLength(2)
  })
})

describe('the headings of the case sheet', () => {
  const papers = (over: Partial<AdmissionPapersState>): AdmissionPapersState => ({
    declaration: null,
    general: null,
    blank: {},
    cancelled: [],
    missing: [],
    printed_at: null,
    printed_by: null,
    signed_at: null,
    signed_by: null,
    changed_since_signing: [],
    wording: { declaration: { checked: true, te_ready: false }, general: { checked: true, te_ready: false } },
    ...over,
  })
  const general = { v: 1 as const, title: 'Sample consent heading', answers: null, intro: '', items: [], clauses: [], closing: '', staff: null, issued_at: null, wording_checked: true }

  it('say whether a discharge summary is approved yet', () => {
    expect(summaryTitle({ approved_at: '2026-11-28 11:00' })).toBe('Discharge summary')
    expect(summaryTitle({ approved_at: null })).toBe('Discharge summary (draft, not yet approved)')
  })

  it('give the general consent the hospital’s own heading, as issued or as it would be issued now', () => {
    expect(sheetTitle('cover', { papers: null })).toBe('Admission booklet')
    expect(sheetTitle('record', { papers: null })).toBe('Patient information record')
    expect(sheetTitle('general', { papers: papers({ blank: { general } }) })).toBe('Sample consent heading')
    expect(sheetTitle('general', { papers: null })).toBe('General consent')
  })

  it('leave the general consent out only for a login that cannot see the admission papers', () => {
    expect(admissionSheets({ papers: papers({ blank: { general } }) })).toEqual(['cover', 'record', 'general'])
    expect(admissionSheets({ papers: null })).toEqual(['cover', 'record'])
  })
})
