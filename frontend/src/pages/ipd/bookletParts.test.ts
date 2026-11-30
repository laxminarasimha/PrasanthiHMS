import { describe, expect, it } from 'vitest'
import type { AdmissionNote, AdmissionPapersState, LabOrder } from '../../types'
import {
  admissionSheets,
  CHART_RULE_PARTS,
  chartBetween,
  chosenParts,
  dayOf,
  fluidDateOf,
  ivBetween,
  labBetween,
  marBetween,
  morseBetween,
  notesBetween,
  nursingBetween,
  painBetween,
  PART_LABEL,
  PART_ORDER,
  PART_WORDS,
  sheetTitle,
  sheetsFor,
  sheetsForGroups,
  sugarBetween,
  summaryTitle,
  tprBetween,
  withEveryPart,
  type BookletContents,
} from './bookletParts'
import type { Chart } from './IpdChartPrint'
import type { Mar, MarDose, MarOrder } from './marTypes'
import type { InfusionRow, MorseScore, PainRow, Rounds, SugarRow, TprDay } from './nursingTypes'

// The six nursing pages (case sheet stage 3) are in the fixture: the contents type names every part.
const parts = (over: Partial<BookletContents['parts']> = {}): BookletContents['parts'] => ({
  admission: { ready: true, readable: true },
  pain: { ready: true, readable: true, count: 4 },
  morse: { ready: false, readable: true, count: 0 },
  notes: { ready: true, readable: true, count: 3 },
  lab: { ready: true, readable: true, orders: [11, 12] },
  chart: { ready: true, readable: true, count: 9 },
  diabetic: { ready: true, readable: true, count: 6 },
  tpr: { ready: true, readable: true, count: 12 },
  iv: { ready: true, readable: true, count: 2 },
  nursing: { ready: true, readable: true, count: 1 },
  summary: { ready: false, readable: true, approved: false },
  mar: { ready: true, readable: true, count: 2 },
  papers: { ready: true, readable: true, documents: [7], forms: [] },
  ...over,
})

describe('the parts of the case sheet chosen to print', () => {
  it('are every part with something in it that this login may read, in the booklet’s order, when none are named', () => {
    expect(chosenParts(null, parts())).toEqual(['admission', 'pain', 'notes', 'lab', 'chart', 'diabetic', 'tpr', 'iv', 'nursing', 'mar', 'papers'])
    // The booklet's order: pain and Morse share the page after the admission pages, the nurse's own pages follow the
    // chart, and the medication administration record follows the discharge summary, as on the booklet's last page.
    expect(PART_ORDER).toEqual(['admission', 'pain', 'morse', 'notes', 'lab', 'chart', 'diabetic', 'tpr', 'iv', 'nursing', 'summary', 'mar', 'papers'])
  })

  it('name the six nursing pages as the booklet does, and keep their capitals inside a sentence', () => {
    expect([PART_LABEL.pain, PART_LABEL.morse, PART_LABEL.diabetic, PART_LABEL.tpr, PART_LABEL.iv, PART_LABEL.nursing]).toEqual(['Pain assessment', 'Fall risk (Morse)', 'Diabetic chart', 'TPR and intake / output', 'IV fluid infusion chart', 'Nurse notes and handover'])
    expect([PART_WORDS.tpr, PART_WORDS.iv, PART_WORDS.morse, PART_WORDS.nursing]).toEqual(['TPR and intake / output', 'IV fluid infusion chart', 'fall risk (Morse)', 'nurse notes and handover'])
    // The parts there were before keep the words they are said in.
    for (const key of ['notes', 'lab', 'chart', 'mar'] as const) expect(PART_WORDS[key]).toBe(PART_LABEL[key].toLowerCase())
    // The nurse notes are open to every login, as the notes are; the other five go by the chart's own rule.
    expect(CHART_RULE_PARTS).toEqual(['pain', 'morse', 'chart', 'diabetic', 'tpr', 'iv', 'mar'])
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
    expect(chosenParts(null, answer.parts)).toEqual(['admission', 'pain', 'notes', 'lab', 'chart', 'diabetic', 'tpr', 'iv', 'nursing', 'papers'])
    expect(chosenParts('mar,notes', answer.parts)).toEqual(['notes'])

    const filled = withEveryPart(answer)
    expect(filled.parts.mar).toEqual({ ready: false, readable: false, count: 0 })
    expect(chosenParts(null, filled.parts)).not.toContain('mar')
    // What the server did send is kept as it was.
    expect(filled.parts.notes).toEqual({ ready: true, readable: true, count: 3 })
    expect(filled.stay).toEqual(answer.stay)
  })

  it('never take a nursing page from a server that does not name the nursing pages yet', () => {
    const older: Partial<BookletContents['parts']> = parts()
    for (const key of ['pain', 'morse', 'diabetic', 'tpr', 'iv', 'nursing'] as const) delete older[key]
    const filled = withEveryPart({ parts: older, stay: { from: '2026-11-24', to: '2026-11-29' } } as BookletContents)
    for (const key of ['pain', 'morse', 'diabetic', 'tpr', 'iv', 'nursing'] as const) expect(filled.parts[key]).toEqual({ ready: false, readable: false, count: 0 })
    expect(chosenParts(null, filled.parts)).toEqual(['admission', 'notes', 'lab', 'chart', 'mar', 'papers'])
    expect(chosenParts('tpr,pain,iv', filled.parts)).toEqual([])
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

  // Plain paper leaves 277 mm, about 1,047 px, a page; letterhead (40 and 20 mm kept) about 896 px.
  const plain = { letterhead: false, top: 40, bottom: 20 }
  const letterhead = { letterhead: true, top: 40, bottom: 20 }

  it('counts a ruled log’s heading again on every page it runs on, and a day that does not fit moved whole to the next', () => {
    // Thirty days of 100 px under a 40 px heading, after 100 px of whose sheet it is: 3,140 px, three pages by height
    // alone; ten days a page with the heading at each top, so a fourth page for the last.
    const days = Array.from({ length: 30 }, () => 100)
    expect(sheetsFor(3140, plain)).toBe(3)
    expect(sheetsForGroups(100, [{ head: 40, groups: days }], plain)).toBe(4)
    // Two days of 600 px leave room on no page for both: each moves whole to a page of its own.
    expect(sheetsForGroups(0, [{ head: 40, groups: [600, 600] }], plain)).toBe(2)
    expect(sheetsForGroups(500, [{ head: 40, groups: [600, 600] }], plain)).toBe(3)
    // Letterhead paper holds fewer rows a page: 36 days take four plain pages, five on letterhead.
    const more = Array.from({ length: 36 }, () => 100)
    expect([sheetsForGroups(100, [{ head: 40, groups: more }], plain), sheetsForGroups(100, [{ head: 40, groups: more }], letterhead)]).toEqual([4, 5])
  })

  it('runs a day longer than a page on over the pages it needs, and counts several logs of one page in turn', () => {
    // 2,000 px of one day of hourly rounds: what is left of the first page, then the next under its heading.
    expect(sheetsForGroups(0, [{ head: 40, groups: [2000] }], plain)).toBe(2)
    expect(sheetsForGroups(0, [{ head: 40, groups: [3000] }], plain)).toBe(3)
    // The pain scores and the fall-risk log on one sheet: the second log starts where the first ends.
    expect(sheetsForGroups(200, [{ head: 40, groups: [300] }, { head: 40, groups: [300, 300] }], plain)).toBe(2)
    // A sheet whose logs hold no rows is counted by its height, as any other.
    expect(sheetsForGroups(300, [{ head: 40, groups: [] }], plain)).toBe(1)
    expect(sheetsForGroups(0, [], plain)).toBe(0)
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

describe('keeping the nursing pages to some days of the stay', () => {
  const nurse = { id: 8, name: 'Sample Nurse' }
  const totals = { iv: 0, oral_rt: 0, other_in: 0, intake: 0, output: 0, others: 0, out: 0, balance: 0 }
  const fluidDay = (date: string, from: string, to: string, whole = true): TprDay => ({
    date,
    from,
    to,
    whole,
    rows: [{ at: from, vital_id: 1, bp: null, pulse: 80, resp_rate: null, temperature_f: null, spo2: null, io: {}, other_in: 0, fluids: [], pain: null, notes: null, by: [nurse], late: false, entered_at: from, after_discharge: false, removable: false }],
    totals,
    not_counted: [],
  })
  const pain = (vital_id: number, at: string): PainRow => ({ vital_id, at, scale: 'nrs', detail: null, score: 3, by: nurse, removable: false })
  // An admission at 2:00 AM on the 24th: a short first fluid day dated the 24th, then a whole day of the same date.
  const rounds: Rounds = {
    day_starts: '08:00',
    columns: [],
    days: [
      fluidDay('2026-11-24', '2026-11-24 02:00', '2026-11-24 08:00', false),
      // Its rows: 8 AM on the 24th, and 3 AM on the 25th (still the 24th's fluid day).
      { ...fluidDay('2026-11-24', '2026-11-24 08:00', '2026-11-25 08:00'), rows: [fluidDay('2026-11-24', '2026-11-24 08:00', '').rows[0], { ...fluidDay('2026-11-24', '2026-11-25 03:00', '').rows[0], vital_id: 2 }] },
      fluidDay('2026-11-25', '2026-11-25 08:00', '2026-11-26 08:00'),
      fluidDay('2026-11-26', '2026-11-26 08:00', '2026-11-26 09:40', false),
    ],
    pain: [pain(1, '2026-11-24 10:00'), pain(2, '2026-11-25 07:30'), pain(3, '2026-11-26 09:00')],
    open: true,
    now: '2026-11-26 09:40',
    count: 4,
  }

  it('keeps every whole fluid day that runs into the days chosen, midnight to midnight, both days of one date, so no day’s total is ever cut', () => {
    const kept = tprBetween(rounds, '2026-11-24', '2026-11-25')
    expect(kept.days.map((day) => day.from)).toEqual(['2026-11-24 02:00', '2026-11-24 08:00', '2026-11-25 08:00'])
    // The rows from midnight to 8 AM of the 25th are on the day of the 24th, as on paper: printed from the 25th, that
    // day comes too, whole, as the server sent it. The short first day, over at 8 AM on the 24th, does not.
    const fromThe25th = tprBetween(rounds, '2026-11-25', '2026-11-25')
    expect(fromThe25th.days.map((day) => day.from)).toEqual(['2026-11-24 08:00', '2026-11-25 08:00'])
    expect(fromThe25th.days[0]).toBe(rounds.days[1])
    // A day that starts after the last day chosen is left out: the 25th's starts at 8 AM on the 25th.
    expect(tprBetween(rounds, '2026-11-24', '2026-11-24').days.map((day) => day.from)).toEqual(['2026-11-24 02:00', '2026-11-24 08:00'])
    // The 25th's day reaches into the 26th's early hours, but nothing was charted in it then: printed for the 26th, only
    // the 26th's own day comes, never a whole earlier day for empty early hours.
    expect(tprBetween(rounds, '2026-11-26', '2026-11-26').days.map((day) => day.from)).toEqual(['2026-11-26 08:00'])
    // Days asked back to front hold nothing, as on every other part.
    expect(tprBetween(rounds, '2026-11-26', '2026-11-25')).toMatchObject({ days: [], pain: [] })
    // The pain scores go by their own day, a 7:30 AM score on the day it was scored, whatever fluid days print.
    expect(kept.pain.map((row) => row.vital_id)).toEqual([1, 2])
    expect(fromThe25th.pain.map((row) => row.vital_id)).toEqual([2])
    expect(painBetween(rounds.pain, '2026-11-26', '2026-11-26').map((row) => row.vital_id)).toEqual([3])
    // The answer as it came is left as it was.
    expect(rounds.days).toHaveLength(4)
  })

  it('keeps the fall-risk scores, the diabetic chart’s rows and the nurse notes of those days', () => {
    const score = (id: number, scored_at: string): MorseScore => ({ id, scored_at, items: [], total: 0, band: 'low', occasion: 'daily', remarks: null, by: nurse, removable: false })
    expect(morseBetween([score(1, '2026-11-23 23:50'), score(2, '2026-11-24 09:00'), score(3, '2026-11-27 09:00')], '2026-11-24', '2026-11-26').map((s) => s.id)).toEqual([2])
    const reading = (vital_id: number, at: string): SugarRow => ({ at, vital_id, grbs: 140, grbs_mark: null, urine_sugar: null, urine_ketones: null, by: nurse, insulin: [], removable: false })
    expect(sugarBetween([reading(1, '2026-11-24 06:00'), reading(2, '2026-11-26 22:00'), reading(3, '2026-11-27 06:00')], '2026-11-24', '2026-11-26').map((r) => r.vital_id)).toEqual([1, 2])
    const note = (id: number, kind: AdmissionNote['kind'], noted_at: string): AdmissionNote => ({ id, kind, noted_at, body: 'Sample note', details: null })
    expect(nursingBetween([note(1, 'nursing', '2026-11-24 20:00'), note(2, 'clinical', '2026-11-24 10:00'), note(3, 'nursing', '2026-11-27 08:00')], '2026-11-24', '2026-11-26').map((n) => n.id)).toEqual([1])
  })

  it('keeps a bottle that ran on any of those days, and one still running from before them', () => {
    const bottle = (dose_id: number, started_at: string, ended_at: string | null): InfusionRow => ({
      dose_id,
      order_id: 4,
      title: 'Sample saline 500 ml',
      dose: null,
      route: 'IV',
      instructions: null,
      side: 'fluid',
      started_at,
      started_by: nurse,
      rate: null,
      rates: [],
      ended_at,
      ended_by: ended_at ? nurse : null,
      volume_ml: null,
      intake_id: null,
      remarks: null,
      removable: false,
      end_removable: false,
      intake_addable: false,
    })
    const rows = [bottle(1, '2026-11-23 20:00', '2026-11-24 02:00'), bottle(2, '2026-11-23 06:00', '2026-11-23 12:00'), bottle(3, '2026-11-22 09:00', null), bottle(4, '2026-11-27 09:00', null)]
    expect(ivBetween(rows, '2026-11-24', '2026-11-26').map((row) => row.dose_id)).toEqual([1, 3])
    // Days asked back to front hold nothing, a bottle still running included, as on every other part.
    expect(ivBetween(rows, '2026-11-26', '2026-11-24')).toEqual([])
  })

  it('keeps on the chart both fluid days of one date, and the entries those days add up, by the same rule', () => {
    const who = { name: 'Sample Nurse' }
    const entry = (id: number, recorded_at: string) => ({ id, recorded_at, direction: 'out' as const, kind: 'Urine', amount_ml: 100, notes: null, recorder: who })
    // An admission at 2:00 AM on the 24th: a short first day, then whole days of 8 AM to 8 AM, newest first as sent.
    const chart: Chart = {
      vitals: [],
      orders: [],
      fluids: [entry(6, '2026-11-25 08:01'), entry(5, '2026-11-25 08:00'), entry(4, '2026-11-25 03:00'), entry(3, '2026-11-24 08:01'), entry(2, '2026-11-24 08:00'), entry(1, '2026-11-24 02:00')],
      fluid_days: [
        { date: '2026-11-25', in: 0, out: 100, balance: -100, from: '2026-11-25 08:00', to: '2026-11-25 08:01', whole: false },
        { date: '2026-11-24', in: 0, out: 300, balance: -300, from: '2026-11-24 08:00', to: '2026-11-25 08:00', whole: true },
        { date: '2026-11-24', in: 0, out: 200, balance: -200, from: '2026-11-24 02:00', to: '2026-11-24 08:00', whole: false },
      ],
    }
    const first = chartBetween(chart, '2026-11-24', '2026-11-24')
    expect(first.fluid_days.map((day) => day.from)).toEqual(['2026-11-24 08:00', '2026-11-24 02:00'])
    // The admission's own minute starts the first day; 8:00 AM closes the day ending then; 3:00 AM on the 25th is still
    // the 24th's, as on paper. So the entries kept are exactly those the two totals kept add up.
    expect(first.fluids.map((f) => f.id)).toEqual([5, 4, 3, 2, 1])
    // Printed for the 25th alone, the 24th's whole day comes too, with its total, because something was charted in it on
    // the 25th (3:00 AM): that entry is never lost, and the entries printed are still those the totals add up.
    const second = chartBetween(chart, '2026-11-25', '2026-11-25')
    expect(second.fluids.map((f) => f.id)).toEqual([6, 5, 4, 3])
    expect(second.fluid_days.map((day) => day.from)).toEqual(['2026-11-25 08:00', '2026-11-24 08:00'])
    // With nothing charted in the 24th's day on the 25th (3:00 AM, and 8:00 AM, which closes it, both gone), it stays off.
    const quiet: Chart = { ...chart, fluids: chart.fluids.filter((f) => f.id !== 4 && f.id !== 5) }
    expect(chartBetween(quiet, '2026-11-25', '2026-11-25').fluid_days.map((day) => day.from)).toEqual(['2026-11-25 08:00'])
    expect(chartBetween(chart, '2026-11-26', '2026-11-25')).toMatchObject({ fluids: [], fluid_days: [], vitals: [], orders: [] })
    expect([fluidDateOf('2026-11-24 02:00', chart.fluid_days), fluidDateOf('2026-11-25 08:00', chart.fluid_days), fluidDateOf('2026-11-25 08:01', chart.fluid_days)]).toEqual(['2026-11-24', '2026-11-24', '2026-11-25'])
    expect(fluidDateOf('2026-11-25 08:00', [])).toBeNull()

    // A server that sends calendar days (no window) keeps the entries by their own date, as before.
    const calendar: Chart = { ...chart, fluid_days: [{ date: '2026-11-25', in: 0, out: 300, balance: -300 }] }
    expect(chartBetween(calendar, '2026-11-25', '2026-11-25').fluids.map((f) => f.id)).toEqual([6, 5, 4])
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
