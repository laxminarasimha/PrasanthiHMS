import { describe, expect, it } from 'vitest'
import { serverMs } from './chartClock'
import type { Ward, WardBed, WardItem } from './marTypes'
import type { WardHandoverNote, WardNursing } from './nursingTypes'
import { bedNow, chartTimeAt, handoverCount, handoverName, handoverWords, itemAt, MEDICINES_CHECK, NURSING_CHECK, saidAt, tookFor, wardGroups } from './wardDue'

const ms = serverMs
const TODAY = '2026-11-29'

const item = (over: Partial<WardItem> = {}): WardItem => ({
  order_id: 1,
  title: 'Tab Sample 500 mg',
  dose: '500 mg',
  route: 'Oral',
  slot: '14:00',
  day: TODAY,
  at: '2026-11-29 14:00',
  due_from: '2026-11-29 13:00',
  late_from: '2026-11-29 15:00',
  chase_until: '2026-11-29 21:00',
  state: 'due',
  dose_each_time: false,
  remarks: null,
  last_given_at: null,
  other_order_dose: null,
  course_ended_on: null,
  ordered_by: 'Dr Sample Rao',
  ...over,
})

const bed = (over: Partial<WardBed> = {}): WardBed => ({
  admission_id: 7,
  ipd_no: 'IPD-0007',
  admitted_at: '2026-11-27 18:00',
  bed: { ward: 'General Ward', room: null, bed_no: '3' },
  patient: { id: 5, title: null, name: 'Sample Patient', age_label: '56y', gender: 'female', allergies: null },
  doctor: { id: 2, name: 'Dr Sample Rao' },
  stat: [],
  overdue: [],
  due: [],
  untimed: [],
  next: null,
  to_confirm: 0,
  failed: false,
  ...over,
})

describe('an item on the Ward view moves only forward by the clock', () => {
  it('is due, then overdue from its late mark, then gone once it is no longer chased', () => {
    const due = item()
    expect(itemAt(due, ms('2026-11-29 14:59'))).toBe('due')
    expect(itemAt(due, ms('2026-11-29 15:00'))).toBe('overdue')
    expect(itemAt(due, ms('2026-11-29 21:00'))).toBeNull()
    // Never moved back, and a held STAT stays held until its 24 hours are over.
    expect(itemAt(item({ state: 'overdue' }), ms('2026-11-29 13:30'))).toBe('overdue')
    expect(itemAt(item({ state: 'not_given', chase_until: '2026-11-30 10:00' }), ms('2026-11-30 09:59'))).toBe('not_given')
    expect(itemAt(item({ state: 'not_given', chase_until: '2026-11-30 10:00' }), ms('2026-11-30 10:00'))).toBeNull()
  })
})

describe('a bed’s card says what is asked, in the words of the To do line', () => {
  it('puts a STAT first, then what is overdue, then what is due, and counts each', () => {
    const now = bedNow(
      bed({
        stat: [item({ order_id: 3, title: 'Inj Stat Sample', slot: 'STAT', at: '2026-11-29 10:00', due_from: '2026-11-29 10:00', late_from: '2026-11-29 10:30', chase_until: '2026-11-30 10:00' })],
        overdue: [item({ order_id: 2, title: 'Tab Overdue Sample', at: '2026-11-29 06:00', late_from: '2026-11-29 07:00', state: 'overdue', chase_until: '2026-11-29 13:00' })],
        due: [item()],
      }),
      ms('2026-11-29 13:30'),
      TODAY,
    )
    expect(now.lines.map((l) => l.text)).toEqual(['STAT not recorded since 10:00 AM: Inj Stat Sample, check whether it was given', 'Due 2 PM: Tab Sample 500 mg'])
    // The 6 AM dose stopped being chased at 1 PM, when the next one fell due.
    expect(now.counts).toEqual({ stat: 1, overdue: 0, due: 1 })
    expect(now.urgent).toBe(true)
    expect(now.lines[0].by).toBe('Dr Sample Rao')
  })

  it('words a STAT before its late mark, a STAT held, an overdue dose from yesterday, and a due one', () => {
    const now = bedNow(
      bed({
        stat: [
          item({ order_id: 3, title: 'Inj New Stat', slot: 'STAT', at: '2026-11-29 09:50', due_from: '2026-11-29 09:50', late_from: '2026-11-29 10:20', chase_until: '2026-11-30 09:50' }),
          item({ order_id: 4, title: 'Inj Held Stat', slot: 'STAT', state: 'not_given', remarks: 'Not available on the ward', at: '2026-11-29 08:00', late_from: '2026-11-29 08:30', chase_until: '2026-11-30 08:00' }),
        ],
        overdue: [item({ order_id: 5, title: 'Inj Night Sample', day: '2026-11-28', slot: '22:00', at: '2026-11-28 22:00', late_from: '2026-11-28 23:00', state: 'overdue', chase_until: '2026-11-29 13:00' })],
        due: [item({ order_id: 6, title: 'Tab Later', at: '2026-11-29 10:00', due_from: '2026-11-29 09:00', late_from: '2026-11-29 11:00' })],
      }),
      ms('2026-11-29 10:00'),
      TODAY,
    )
    // One rank for every line: what presses first (a STAT, then the medicines), then the rest in the same order.
    expect(now.lines.map((l) => [l.text, l.urgent])).toEqual([
      ['STAT: Inj New Stat', true],
      ['Overdue since yesterday 11 PM, nothing recorded: Inj Night Sample', true],
      ['STAT not given (Not available on the ward): Inj Held Stat', false],
      ['Due 10 AM: Tab Later', false],
    ])
    expect(now.counts).toEqual({ stat: 2, overdue: 1, due: 1 })
  })

  it('adds the same medicine under another order and a course that has ended, and never an amount decided at each time', () => {
    const now = bedNow(
      bed({
        due: [
          item({ other_order_dose: { at: '2026-11-29 09:45', order_id: 9, title: 'Inj Sample STAT' }, course_ended_on: '2026-11-28' }),
          item({ order_id: 8, title: 'Inj Insulin Sample', dose: null, dose_each_time: true, at: '2026-11-29 14:00' }),
        ],
      }),
      ms('2026-11-29 13:30'),
      TODAY,
    )
    expect(now.lines.map((l) => l.text)).toEqual([
      'Due 2 PM: Tab Sample 500 mg (given 9:45 AM under another order, check first) (course ended 28 Nov, ask the doctor)',
      'Due 2 PM: Inj Insulin Sample',
    ])
  })

  it('shows four lines, then how many more', () => {
    const due = [1, 2, 3, 4, 5, 6].map((n) => item({ order_id: n, title: `Tab Sample ${n}` }))
    const now = bedNow(bed({ due }), ms('2026-11-29 13:30'), TODAY)
    expect(now.shown.length).toBe(4)
    expect(now.more).toBe(2)
  })

  it('says nothing is due and when the next dose is, or lists medicines with no set times in its place', () => {
    expect(bedNow(bed({ next: '2026-11-29 18:00' }), ms('2026-11-29 13:30'), TODAY).quiet).toBe('Nothing due now · next at 6 PM')
    expect(bedNow(bed({ next: '2026-11-30 06:00' }), ms('2026-11-29 23:30'), TODAY).quiet).toBe('Nothing due now · next at 6 AM tomorrow')
    const untimed = bedNow(bed({ untimed: [{ order_id: 4, title: 'Inj Paracetamol', frequency: '6 hourly', last_given_at: '2026-11-29 10:05', about_next: '2026-11-29 16:05' }] }), ms('2026-11-29 13:30'), TODAY)
    expect(untimed.untimed).toEqual(['Times not set: Inj Paracetamol (6 hourly) · last given 10:05 AM · next about 4:05 PM'])
    expect(untimed.quiet).toBeNull()
  })

  it('lists nothing for a bed whose medicines could not be worked out, says so, and presses', () => {
    const now = bedNow(bed({ failed: true, due: [item()] }), ms('2026-11-29 13:30'), TODAY)
    expect(now.lines).toEqual([])
    expect(now.quiet).toBeNull()
    expect(now.checks).toEqual([MEDICINES_CHECK])
    expect([now.urgent, now.shows, now.to]).toEqual([true, ['medicines'], '/ipd/7?tab=charts&part=medicines'])
  })

  it('counts the days of the stay, part of a day as a day', () => {
    expect(bedNow(bed(), ms('2026-11-29 13:30'), TODAY).day).toBe(2)
    expect(bedNow(bed({ admitted_at: '2026-11-29 13:00' }), ms('2026-11-29 13:30'), TODAY).day).toBe(1)
  })
})

describe('the beds, by ward', () => {
  it('keeps the server’s order and puts the stays with no bed together, last', () => {
    const ward: Ward = {
      now: '2026-11-29 13:30',
      columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
      beds: [
        bed({ admission_id: 1, bed: { ward: 'General Ward', room: null, bed_no: '2' } }),
        bed({ admission_id: 2, bed: { ward: 'General Ward', room: null, bed_no: '10' } }),
        bed({ admission_id: 3, bed: { ward: 'ICU', room: null, bed_no: '1' } }),
        bed({ admission_id: 4, bed: null }),
      ],
    }
    expect(wardGroups(ward).map((g) => [g.name, g.beds.map((b) => b.admission_id)])).toEqual([
      ['General Ward', [1, 2]],
      ['ICU', [3]],
      ['No bed yet', [4]],
    ])
  })
})

// ---- The nursing checks on a card (WardNursing, the reader To do uses too) ----

/** Vitals and fall risk far off, nothing failed: each test sets what it is about. */
const nursing = (over: Partial<WardNursing> = {}): WardNursing => ({
  vitals: { last_at: '2026-11-29 12:00', by: 'Sample Nurse A', due_at: '2026-11-30 16:00', late_from: '2026-11-30 17:00', urgent_from: '2026-11-30 20:00', missing: [], latest_partial: null },
  fall_risk: { band: 'moderate', total: 30, scored_at: '2026-11-29 08:10', by: 'Sample Nurse B', due_from: '2026-11-30 08:10', urgent_from: '2026-11-30 20:00', occasion: 'daily', why: 'Due again: last scored at 8:10 AM (daily)' },
  handover: null,
  to_take: [],
  failed: { vitals: false, fall_risk: false, handover: false },
  ...over,
})
const vitalsAt = (last: string | null, due: string, late: string, urgent: string, more: Partial<WardNursing['vitals']> = {}): WardNursing['vitals'] => ({
  last_at: last,
  by: last ? 'Sample Nurse A' : null,
  due_at: due,
  late_from: late,
  urgent_from: urgent,
  missing: [],
  latest_partial: null,
  ...more,
})
const EIGHT_PM = { for: '2026-11-29 20:00', opens_at: '2026-11-29 19:00', write_until: '2026-11-29 22:00', urgent_from: '2026-11-29 20:00', until: '2026-11-30 07:00' }
const note = (over: Partial<WardHandoverNote> = {}): WardHandoverNote => ({
  id: 41,
  kind: 'shift',
  for: '2026-11-29 20:00',
  given_by: { id: 3, name: 'Sample Nurse A' },
  given_at: '2026-11-29 19:10',
  taken_by: null,
  taken_at: null,
  changed: false,
  take_from: '2026-11-29 19:30',
  urgent_from: '2026-11-29 20:30',
  until: '2026-11-30 07:00',
  ...over,
})
const texts = (now: { lines: { text: string; urgent: boolean }[] }) => now.lines.map((l) => [l.text, l.urgent])
const ME = { userId: 9 }

describe('the vitals on a card, as To do has them', () => {
  const b = bed({ next: '2026-11-29 14:00', nursing: nursing({ vitals: vitalsAt('2026-11-29 06:10', '2026-11-29 10:10', '2026-11-29 11:10', '2026-11-29 14:10') }) })

  it('are said on the quiet line before the hour of their time, then a pill until an hour after it', () => {
    let now = bedNow(b, ms('2026-11-29 09:09'), TODAY, ME)
    expect([now.lines, now.pills, now.quiet]).toEqual([[], [], 'Nothing due now · next at 2 PM · vitals next 10:10 AM'])
    now = bedNow(b, ms('2026-11-29 09:10'), TODAY, ME)
    expect([now.lines, now.pills, now.quiet]).toEqual([[], [{ kind: 'status-ongoing', text: 'Vitals 10:10 AM' }], 'Nothing else due now · next at 2 PM'])
    expect(bedNow(b, ms('2026-11-29 11:09'), TODAY, ME).pills).toEqual([{ kind: 'status-ongoing', text: 'Vitals 10:10 AM' }])
    // The quiet line's next time on another day.
    const night = bed({ nursing: nursing({ vitals: vitalsAt('2026-11-29 22:30', '2026-11-30 02:30', '2026-11-30 03:30', '2026-11-30 06:30') }) })
    expect(bedNow(night, ms('2026-11-29 23:00'), TODAY, ME).quiet).toBe('Nothing due now · vitals next 2:30 AM tomorrow')
  })

  it('are a line an hour after their time, pressing from twice the hours, the card then opening the round', () => {
    let now = bedNow(b, ms('2026-11-29 11:10'), TODAY, ME)
    expect(texts(now)).toEqual([['Vitals not recorded since 6:10 AM · last by Sample Nurse A', false]])
    expect([now.pills, now.quiet, now.urgent, now.shows]).toEqual([[], null, false, ['vitals']])
    expect([now.to, now.title]).toEqual(['/ipd/7?tab=charts&part=vitals', 'Open the TPR and I/O chart of IPD-0007'])
    expect(bedNow(b, ms('2026-11-29 14:09'), TODAY, ME).urgent).toBe(false)
    now = bedNow(b, ms('2026-11-29 14:10'), TODAY, ME)
    expect([texts(now), now.urgent]).toEqual([[['Vitals not recorded since 6:10 AM · last by Sample Nurse A', true]], true])
  })

  it('say what the last round lacked of temperature, pulse and breathing rate, or that there was none since admission', () => {
    const partly = (missing: string[], at: string, readings: string[], apart = false) =>
      bed({ nursing: nursing({ vitals: vitalsAt('2026-11-29 06:10', '2026-11-29 10:10', '2026-11-29 11:10', '2026-11-29 14:10', { missing, apart, latest_partial: { at, readings } }) }) })
    expect(bedNow(partly(['temperature_f'], '2026-11-29 10:00', ['bp', 'pulse', 'resp_rate', 'spo2']), ms('2026-11-29 11:10'), TODAY).lines[0].text).toBe('Temperature not recorded since 6:10 AM (10:00 AM round: BP, pulse, RR, SpO₂)')
    expect(bedNow(partly(['temperature_f', 'pulse', 'resp_rate'], '2026-11-29 11:20', ['bp']), ms('2026-11-29 11:30'), TODAY).lines[0].text).toBe('Temperature, pulse and RR not recorded since 6:10 AM (11:20 AM round: BP)')
    // What an earlier round since charted is not missing; each of the three charted, never together, is said so.
    expect(bedNow(partly(['resp_rate'], '2026-11-29 11:00', ['bp']), ms('2026-11-29 13:30'), TODAY).lines[0].text).toBe('RR not recorded since 6:10 AM (11:00 AM round: BP)')
    expect(bedNow(partly([], '2026-11-29 13:40', ['resp_rate'], true), ms('2026-11-29 13:40'), TODAY).lines[0].text).toBe('Temperature, pulse and RR not taken together since 6:10 AM (1:40 PM round: RR)')
    const none = bed({ nursing: nursing({ vitals: vitalsAt(null, '2026-11-27 22:00', '2026-11-27 23:00', '2026-11-28 02:00') }) })
    expect(bedNow(none, ms('2026-11-29 11:30'), TODAY).lines[0].text).toBe('Vitals not recorded since admission on 27 Nov at 6:00 PM')
    // A case reopened with no round since: said as the reopening, never as a round charted then.
    const reopened = bed({ nursing: nursing({ vitals: vitalsAt(null, '2026-11-29 13:00', '2026-11-29 14:00', '2026-11-29 17:00', { reopened_at: '2026-11-29 09:00' }) }) })
    expect(bedNow(reopened, ms('2026-11-29 14:00'), TODAY).lines[0].text).toBe('Vitals not recorded since the case was reopened at 9:00 AM')
    expect(bedNow(reopened, ms('2026-11-30 08:00'), '2026-11-30').lines[0].text).toBe('Vitals not recorded since the case was reopened yesterday at 9:00 AM')
  })
})

describe('the fall risk on a card', () => {
  const moved = nursing({
    fall_risk: { band: 'high', total: 50, scored_at: '2026-11-28 09:00', by: 'Sample Nurse B', due_from: '2026-11-29 15:10', urgent_from: '2026-11-29 20:00', occasion: 'moved', why: 'Due again: moved to ICU · Bed 2 at 3:10 PM' },
  })

  it('is listed from when it falls due with its reason, pressing from its urgent time, and opens the score’s window', () => {
    expect(bedNow(bed({ nursing: moved }), ms('2026-11-29 15:09'), TODAY).lines).toEqual([])
    let now = bedNow(bed({ nursing: moved }), ms('2026-11-29 15:10'), TODAY)
    expect(texts(now)).toEqual([['Fall risk to assess · Due again: moved to ICU · Bed 2 at 3:10 PM', false]])
    expect([now.to, now.title, now.shows]).toEqual(['/ipd/7?tab=charts&part=morse&assess=1', 'Assess the fall risk of IPD-0007', ['fall_risk']])
    now = bedNow(bed({ nursing: moved }), ms('2026-11-29 20:00'), TODAY)
    expect([now.lines[0].urgent, now.urgent]).toEqual([true, true])
  })

  it('shows High as a pill whatever is due, and nothing for no score', () => {
    expect(bedNow(bed({ nursing: moved }), ms('2026-11-29 09:00'), TODAY).pills).toEqual([{ kind: 'off', text: 'High fall risk' }])
    const unscored = nursing({ fall_risk: { band: null, total: null, scored_at: null, by: null, due_from: '2026-11-29 11:00', urgent_from: '2026-11-29 20:00', occasion: 'admission', why: 'Not assessed since admission at 9:00 AM' } })
    const now = bedNow(bed({ nursing: unscored }), ms('2026-11-29 11:00'), TODAY)
    expect(now.pills).toEqual([])
    expect(texts(now)).toEqual([['Fall risk to assess · Not assessed since admission at 9:00 AM', false]])
  })
})

describe('the handover on a card', () => {
  it('asks for the note from its line’s opening, pressing from the handover’s time, until it is written or the line closes', () => {
    const b = bed({ nursing: nursing({ handover: { ...EIGHT_PM, written: [] } }) })
    expect(bedNow(b, ms('2026-11-29 18:59'), TODAY, ME).lines).toEqual([])
    let now = bedNow(b, ms('2026-11-29 19:00'), TODAY, ME)
    expect(texts(now)).toEqual([['Handover note to write · For the 8 PM handover', false]])
    expect([now.to, now.title, now.shows]).toEqual(['/ipd/7?tab=notes&write=handover', 'Write the handover note of IPD-0007', ['handover']])
    now = bedNow(b, ms('2026-11-29 20:00'), TODAY, ME)
    expect(now.urgent).toBe(true)
    expect(bedNow(b, ms('2026-11-29 22:00'), TODAY, ME).lines).toEqual([])
    // One who took a note for this handover is the nurse coming on duty: not asked to write it.
    expect(bedNow(b, ms('2026-11-29 20:10'), TODAY, { userId: 9, took: ['2026-11-29 20:00'] }).lines).toEqual([])
  })

  it('shows a given handover as a pill, taken once every note is taken and none changed since', () => {
    const given = note({ id: 51 })
    const pill = (written: WardHandoverNote[]) => bedNow(bed({ nursing: nursing({ handover: { ...EIGHT_PM, written } }) }), ms('2026-11-29 20:10'), TODAY, ME)
    expect([pill([given]).pills, pill([given]).lines]).toEqual([[{ kind: 'status-ongoing', text: 'Handover 8 PM given' }], []])
    const taken = note({ id: 51, taken_by: { id: 8, name: 'Sample Nurse C' }, taken_at: '2026-11-29 20:05' })
    expect(pill([taken]).pills).toEqual([{ kind: 'ok', text: 'Handover 8 PM taken' }])
    expect(pill([taken, given]).pills).toEqual([{ kind: 'status-ongoing', text: 'Handover 8 PM given' }])
    expect(pill([{ ...taken, changed: true }]).pills).toEqual([{ kind: 'status-ongoing', text: 'Handover 8 PM given' }])
  })

  it('lists a note to take from the handover’s time, pressing half an hour after, until the next line opens', () => {
    const b = bed({ nursing: nursing({ to_take: [note()] }) })
    expect(bedNow(b, ms('2026-11-29 19:59'), TODAY, ME).lines).toEqual([])
    let now = bedNow(b, ms('2026-11-29 20:00'), TODAY, ME)
    expect(texts(now)).toEqual([['Handover note to take · For the 8 PM handover · given by Sample Nurse A at 7:10 PM', false]])
    expect([now.to, now.title]).toEqual(['/ipd/7?tab=notes&note=41', 'Read the handover note to take of IPD-0007'])
    expect(bedNow(b, ms('2026-11-29 20:30'), TODAY, ME).urgent).toBe(true)
    now = bedNow(b, ms('2026-11-30 06:59'), '2026-11-30', ME)
    expect(now.lines[0].text).toBe('Handover note to take · For yesterday’s 8 PM handover · given by Sample Nurse A yesterday at 7:10 PM')
    expect(bedNow(b, ms('2026-11-30 07:00'), '2026-11-30', ME).lines).toEqual([])
    // Never the reader's own note.
    expect(bedNow(b, ms('2026-11-29 20:10'), TODAY, { userId: 3 }).lines).toEqual([])
  })

  it('words a handover at another time, one for a bed move, and one changed after it was taken, as To do does', () => {
    const at = (n: WardHandoverNote) => bedNow(bed({ nursing: nursing({ to_take: [n] }) }), ms('2026-11-29 15:20'), TODAY, ME).lines[0].text
    const off = { for: '2026-11-29 15:10', given_at: '2026-11-29 15:10', take_from: '2026-11-29 15:10', urgent_from: '2026-11-29 15:40', until: '2026-11-29 19:00' }
    expect(at(note({ ...off, kind: 'other' }))).toBe('Handover note to take · Handover at 3:10 PM · given by Sample Nurse A')
    expect(at(note({ ...off, kind: 'move' }))).toBe('Handover note to take · Handover for a bed move at 3:10 PM · given by Sample Nurse A')
    expect(at(note({ ...off, taken_by: { id: 9, name: 'Sample Nurse B' }, taken_at: '2026-11-29 15:15', changed: true }))).toBe('Handover note to take · Changed after you took it at 3:15 PM: read it again')
  })
})

describe('a nursing check that could not be worked out', () => {
  it('is said and presses, never "Nothing due now", and the card opens where it is checked by hand', () => {
    const failed = (which: Partial<WardNursing['failed']>) =>
      bedNow(bed({ next: '2026-11-29 18:00', nursing: nursing({ failed: { vitals: false, fall_risk: false, handover: false, ...which } }) }), ms('2026-11-29 13:30'), TODAY, ME)
    let now = failed({ fall_risk: true })
    expect([now.checks, now.urgent, now.quiet, now.shows, now.to]).toEqual([[NURSING_CHECK], true, null, ['fall_risk'], '/ipd/7?tab=charts&part=morse&assess=1'])
    now = failed({ fall_risk: true, vitals: true })
    expect([now.checks, now.shows, now.to]).toEqual([[NURSING_CHECK], ['vitals', 'fall_risk'], '/ipd/7?tab=charts&part=vitals'])
    now = failed({ handover: true })
    expect([now.shows, now.to, now.title]).toEqual([['handover'], '/ipd/7?tab=notes', 'Open the notes of IPD-0007'])
  })
})

describe('one rank and one budget for every line of a card', () => {
  const busy = bed({
    stat: [item({ order_id: 4, title: 'Inj Held Stat', slot: 'STAT', state: 'not_given', remarks: 'Not available', at: '2026-11-29 19:00', late_from: '2026-11-29 19:30', chase_until: '2026-11-30 19:00' })],
    overdue: [item({ order_id: 5, title: 'Tab Overdue', at: '2026-11-29 18:00', due_from: '2026-11-29 17:00', late_from: '2026-11-29 19:00', state: 'overdue', chase_until: '2026-11-30 00:00' })],
    due: [item({ order_id: 6, title: 'Tab Later', at: '2026-11-29 21:00', due_from: '2026-11-29 20:00', late_from: '2026-11-29 22:00', chase_until: '2026-11-30 03:00' })],
    nursing: nursing({
      vitals: vitalsAt('2026-11-29 13:00', '2026-11-29 17:00', '2026-11-29 18:00', '2026-11-29 21:00'),
      fall_risk: { band: 'low', total: 15, scored_at: '2026-11-28 18:00', by: null, due_from: '2026-11-29 18:00', urgent_from: '2026-11-29 20:00', occasion: 'daily', why: 'Due again: last scored yesterday at 6:00 PM (daily)' },
      handover: { ...EIGHT_PM, written: [] },
    }),
  })

  it('puts what presses first (STAT, medicines, vitals, handover, fall risk), then the rest, four lines then how many more', () => {
    const now = bedNow(busy, ms('2026-11-29 20:10'), TODAY, ME)
    expect(now.lines.map((l) => l.kind)).toEqual(['overdue', 'handover_write', 'fall_risk', 'stat_held', 'due', 'vitals'])
    expect([now.shown.length, now.more]).toEqual([4, 2])
    // The card opens the most pressing line's place: the medicine overdue.
    expect(now.to).toBe('/ipd/7?tab=charts&part=medicines')
    expect(now.shows).toEqual(['medicines', 'vitals', 'fall_risk', 'handover'])
  })

  it('puts the chosen kind first, and opens its place', () => {
    const chosen = (show: 'medicines' | 'vitals' | 'fall_risk' | 'handover') => bedNow(busy, ms('2026-11-29 20:10'), TODAY, ME, show)
    expect([chosen('vitals').lines[0].kind, chosen('vitals').to]).toEqual(['vitals', '/ipd/7?tab=charts&part=vitals'])
    expect([chosen('fall_risk').lines[0].kind, chosen('fall_risk').to]).toEqual(['fall_risk', '/ipd/7?tab=charts&part=morse&assess=1'])
    expect([chosen('handover').lines[0].kind, chosen('handover').to]).toEqual(['handover_write', '/ipd/7?tab=notes&write=handover'])
    expect(chosen('medicines').lines.slice(0, 3).map((l) => l.kind)).toEqual(['overdue', 'stat_held', 'due'])
    expect(chosen('medicines').to).toBe('/ipd/7?tab=charts&part=medicines')
  })

  it('opens the medicine chart when nothing is listed', () => {
    const now = bedNow(bed({ nursing: nursing() }), ms('2026-11-29 13:30'), TODAY, ME)
    expect([now.lines, now.to, now.title]).toEqual([[], '/ipd/7?tab=charts&part=medicines', 'Open the medicine chart of IPD-0007'])
  })
})

describe('the bottles the IV chart reports (fields present only when there is something to say)', () => {
  const bottles = bed({
    due: [item({ title: 'Sample saline 500 ml', open_bottle: { dose_id: 4, at: '2026-11-29 06:05' } })],
    untimed: [
      { order_id: 11, title: 'Sample RL 500 ml', frequency: null, last_given_at: '2026-11-29 10:30', about_next: null, running_since: '2026-11-29 10:30', check_from: '2026-11-30 10:30' },
      { order_id: 12, title: 'Sample DNS 500 ml', frequency: null, last_given_at: '2026-11-28 10:30', about_next: null, running_since: '2026-11-28 10:30', check_from: '2026-11-29 10:30' },
      { order_id: 13, title: 'Inj Sample Paracetamol', frequency: '6 hourly', last_given_at: null, about_next: null },
    ],
    bottles_stopped: [{ dose_id: 9, order_id: 3, title: 'Sample KCl drip', started_at: '2026-11-29 09:00', rate: null, stopped_at: '2026-11-29 13:10', stopped_by: 'Dr Sample Rao' }],
  })

  it('asks to take down a stopped order’s bottle and to check one with no end for a day, as To do does, pressing', () => {
    const now = bedNow(bottles, ms('2026-11-29 14:30'), TODAY)
    expect(texts(now)).toEqual([
      ['Stopped at 1:10 PM by Dr Sample Rao while running (since 9:00 AM): Sample KCl drip, take it down, then record Finished', true],
      ['No end recorded since yesterday 10:30 AM (28 h): Sample DNS 500 ml, check it', true],
      ['Due 2 PM: Sample saline 500 ml (the 6:05 AM bottle is still recorded as running: check it)', false],
    ])
    expect(now.untimed).toEqual(['Running since 10:30 AM: Sample RL 500 ml', 'Times not set: Inj Sample Paracetamol (6 hourly)'])
    // The hours move on with the clock (by 3:30 PM the 2 PM bottle is overdue, and ranks before it).
    const unended = (at: string) => bedNow(bottles, ms(at), TODAY).lines.find((l) => l.kind === 'unended')?.text
    expect(unended('2026-11-29 14:59')).toBe('No end recorded since yesterday 10:30 AM (28 h): Sample DNS 500 ml, check it')
    expect(unended('2026-11-29 15:30')).toBe('No end recorded since yesterday 10:30 AM (29 h): Sample DNS 500 ml, check it')
    expect(bedNow(bottles, ms('2026-11-29 15:30'), TODAY).lines.map((l) => l.kind)).toEqual(['stopped', 'overdue', 'unended'])
    expect(bedNow(bed({ due: [item({ open_bottle: { dose_id: 4, at: '2026-11-28 21:00' } })] }), ms('2026-11-29 13:30'), TODAY).lines[0].text).toBe(
      'Due 2 PM: Tab Sample 500 mg (the bottle started yesterday 9:00 PM is still recorded as running: check it)',
    )
  })
})

describe('the handover across the ward', () => {
  const ward = (beds: WardBed[]): Ward => ({ now: '2026-11-29 20:10', columns: [], beds })
  const withHandover = (id: number, written: WardHandoverNote[]) => bed({ admission_id: id, nursing: nursing({ handover: { ...EIGHT_PM, written } }) })
  const taken = note({ id: 1, taken_by: { id: 9, name: 'Sample Nurse B' }, taken_at: '2026-11-29 20:05' })

  it('knows who took a note of it, and counts the beds written and taken', () => {
    const beds = [withHandover(1, [taken]), withHandover(2, []), withHandover(3, [note({ id: 3 })]), bed({ admission_id: 4 })]
    expect([tookFor(ward(beds), 9), tookFor(ward(beds), 5), tookFor(ward(beds), undefined)]).toEqual([['2026-11-29 20:00'], [], []])
    const count = handoverCount(beds)
    expect(count).toEqual({ for: '2026-11-29 20:00', asked: 3, written: 2, taken: 1 })
    expect(handoverWords(count!)).toBe('2 of 3 written, 1 taken')
    expect(handoverCount([bed(), bed({ nursing: nursing() })])).toBeNull()
  })
})

describe('times as the server’s lines say them', () => {
  it('words a moment, a chart time and a handover the same way', () => {
    expect([saidAt('2026-11-29 09:45', TODAY), saidAt('2026-11-28 23:40', TODAY), saidAt('2026-11-27 09:45', TODAY)]).toEqual(['at 9:45 AM', 'yesterday at 11:40 PM', 'on 27 Nov at 9:45 AM'])
    expect([chartTimeAt('2026-11-29 20:00', TODAY), chartTimeAt('2026-11-29 12:00', TODAY), chartTimeAt('2026-11-28 23:00', TODAY), chartTimeAt('2026-11-27 22:00', TODAY)]).toEqual([
      '8 PM',
      '12 noon',
      'yesterday 11 PM',
      '27 Nov 10 PM',
    ])
    expect([handoverName('2026-11-29 20:00', TODAY), handoverName('2026-11-28 20:00', TODAY), handoverName('2026-11-27 08:00', TODAY)]).toEqual(['the 8 PM handover', 'yesterday’s 8 PM handover', 'the 27 Nov 8 AM handover'])
  })
})
