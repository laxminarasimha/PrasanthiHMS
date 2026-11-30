import { addDays, serverMs, serverStamp } from './chartClock'
import type { ChartVital } from './marGrid'
import { IO_COLUMNS, type FlaccItem, type IoColumn, type PainScale, type RoundBody, type RoundDraft, type RoundDraftLine, type RoundFluid, type RoundTimeValue } from './nursingTypes'
import { FLACC, flaccTotal, painWords } from './painScales'

/**
 * A round at the bedside as it is typed, and what is sent for it (POST …/chart/round, or a nursing note's round):
 * pure, so the form and its tests read the same rules. Nothing here fills in a figure, a kind beyond the column's
 * usual one, a time or a scale beyond the one offered first: the nurse types what was measured, and an empty box is
 * sent as nothing. A typed 0 is never taken: Nil is its own chip, on an output only.
 */

/** The readings in the booklet's order, two to a row on a phone: BP, pulse and breathing rate, temperature and SpO₂. */
export const READING_PAIRS: { key: ReadingKey; label: string; unit: string; decimal?: boolean }[][] = [
  [
    { key: 'bp_systolic', label: 'BP systolic', unit: 'mmHg' },
    { key: 'bp_diastolic', label: 'BP diastolic', unit: 'mmHg' },
  ],
  [
    { key: 'pulse', label: 'Pulse', unit: '/min' },
    { key: 'resp_rate', label: 'Breathing rate', unit: '/min' },
  ],
  [
    { key: 'temperature_f', label: 'Temperature', unit: '°F', decimal: true },
    { key: 'spo2', label: 'SpO₂', unit: '%' },
  ],
]
export type ReadingKey = 'temperature_f' | 'pulse' | 'bp_systolic' | 'bp_diastolic' | 'resp_rate' | 'spo2'
const READING_KEYS: ReadingKey[] = ['bp_systolic', 'bp_diastolic', 'pulse', 'resp_rate', 'temperature_f', 'spo2']

/**
 * Each column of the round's intake and output: which way it goes, its kinds (in the chart's own words, which the
 * server checks), the one shown chosen (Others has none: its kinds are a mixed lot), and whether Nil may be tapped.
 */
export const IO_FORM: Record<IoColumn, { direction: 'in' | 'out'; label: string; kinds: { value: string; label: string }[]; usual: string; nil: boolean; another: string }> = {
  iv: { direction: 'in', label: 'IV', kinds: [{ value: 'IV fluid', label: 'IV fluid' }, { value: 'Blood', label: 'Blood' }], usual: 'IV fluid', nil: false, another: '+ another IV entry' },
  oral_rt: { direction: 'in', label: 'Oral / RT', kinds: [{ value: 'Oral', label: 'Oral' }, { value: 'Tube feed', label: 'Tube feed (RT)' }], usual: 'Oral', nil: false, another: '+ another oral or tube feed' },
  output: { direction: 'out', label: 'Urine', kinds: [{ value: 'Urine', label: 'Urine' }], usual: 'Urine', nil: true, another: '+ another urine entry' },
  others: {
    direction: 'out',
    label: 'Other output',
    another: '+ another output (a second drain)',
    kinds: [
      { value: 'Drain', label: 'Drain' },
      { value: 'Vomit', label: 'Vomit' },
      { value: 'Stool', label: 'Stool' },
      { value: 'Ryles tube', label: 'Ryle’s tube' },
      { value: 'Other', label: 'Other' },
    ],
    usual: '',
    nil: true,
  },
}

/** The most intake and output entries one round takes (the server's own limit). */
export const MOST_FLUIDS = 10

/** A new line of a column: no amount, the column's usual kind chosen. */
export const blankLine = (column: IoColumn): RoundDraftLine => ({ amount_ml: '', kind: IO_FORM[column].usual })

/** An empty round: no figure, each column one line with its usual kind, and the pain scale offered first already chosen. */
export function blankRound(painScale: PainScale | null = null): RoundDraft {
  return {
    temperature_f: '',
    pulse: '',
    bp_systolic: '',
    bp_diastolic: '',
    resp_rate: '',
    spo2: '',
    io: { iv: [blankLine('iv')], oral_rt: [blankLine('oral_rt')], output: [blankLine('output')], others: [blankLine('others')] },
    pain_scale: painScale ?? '',
    pain_score: '',
    pain_detail: {},
  }
}

/** The scale offered first: the one last used on this stay (an adult scored by FLACC stays on FLACC), else the age's. */
export function offeredScale(vitals: Pick<ChartVital, 'pain_scale'>[], forAge: PainScale | null | undefined): PainScale | null {
  const last = vitals.find((v) => v.pain_scale === 'nrs' || v.pain_scale === 'flacc')
  return last?.pain_scale ?? forAge ?? null
}

/** A box's figure: a finite number, or null for an empty box (one that is not a number is refused by roundProblems first). */
const numberOf = (typed: string): number | null => {
  const text = typed.trim()
  if (text === '') return null
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

/** Whether a line says anything: an amount typed, or Nil tapped. */
const said = (line: RoundDraftLine) => line.nil === true || line.amount_ml.trim() !== ''

/**
 * The lines that are sent, in the order they are sent (the columns in the booklet's order, each column's lines in
 * turn): the server's refusals come back as fluids.N.*, and the form finds line N here.
 */
export function fluidPlaces(d: RoundDraft): { column: IoColumn; line: number }[] {
  const places: { column: IoColumn; line: number }[] = []
  for (const column of IO_COLUMNS) {
    const lines = d.io[column] ?? []
    lines.forEach((line, index) => {
      if (said(line)) places.push({ column, line: index })
    })
  }
  return places
}

/** What the round sends besides its time and note. */
export function roundBody(d: RoundDraft): Omit<RoundBody, 'recorded_at' | 'notes'> {
  const body: Omit<RoundBody, 'recorded_at' | 'notes'> = {}
  for (const key of READING_KEYS) {
    const n = numberOf(d[key])
    if (n !== null) body[key] = n
  }
  if (d.pain_scale === 'nrs' && numberOf(d.pain_score) !== null) {
    body.pain_scale = 'nrs'
    body.pain_score = numberOf(d.pain_score)
  } else if (d.pain_scale === 'flacc' && FLACC.some(({ key }) => d.pain_detail[key] !== undefined)) {
    body.pain_scale = 'flacc'
    body.pain_detail = { face: d.pain_detail.face ?? 0, legs: d.pain_detail.legs ?? 0, activity: d.pain_detail.activity ?? 0, cry: d.pain_detail.cry ?? 0, consolability: d.pain_detail.consolability ?? 0 }
  }
  const fluids: RoundFluid[] = fluidPlaces(d).map(({ column, line }) => {
    const typed = (d.io[column] ?? [])[line]
    return { direction: IO_FORM[column].direction, kind: typed.kind, amount_ml: typed.nil ? 0 : (numberOf(typed.amount_ml) ?? 0) }
  })
  if (fluids.length > 0) body.fluids = fluids
  return body
}

/** A round with at least one reading or a pain score: what a nursing note's figures need (its intake and output stay on the chart). */
export function hasReading(d: RoundDraft): boolean {
  return READING_KEYS.some((key) => d[key].trim() !== '') || (d.pain_scale === 'nrs' && d.pain_score.trim() !== '') || (d.pain_scale === 'flacc' && FLACC.some(({ key }) => d.pain_detail[key] !== undefined))
}

/** Nothing typed or tapped yet (a scale chosen, or an empty extra line, is not typing). */
export function isBlank(d: RoundDraft): boolean {
  return !hasReading(d) && fluidPlaces(d).length === 0
}

/** The time sent: none for Now (the server stamps it at save), else the time given, "YYYY-MM-DD HH:mm". */
export const timeOf = (t: RoundTimeValue): string | undefined => (t.now ? undefined : t.at)

/** "Taken at another time…" with no time given. */
export const timeProblem = (t: RoundTimeValue): string | null => (!t.now && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(t.at) ? 'Enter the time it was taken.' : null)

/**
 * What the form refuses before anything is sent, keyed as the server keys its own (under a prefix for a note's
 * round): a figure that is not a number, half a blood pressure, a typed 0 (Nil is its own chip), an amount with no
 * kind, more entries than a round takes, and FLACC with some of its five items unchosen.
 */
export function roundProblems(d: RoundDraft, show: { io: boolean; pain: boolean }, prefix: '' | 'round.' = ''): Record<string, string> {
  const problems: Record<string, string> = {}
  for (const key of READING_KEYS) {
    const typed = d[key].trim()
    if (typed !== '' && numberOf(typed) === null) problems[`${prefix}${key}`] = 'Enter a number.'
  }
  if ((d.bp_systolic.trim() === '') !== (d.bp_diastolic.trim() === '')) problems[`${prefix}${d.bp_systolic.trim() === '' ? 'bp_systolic' : 'bp_diastolic'}`] = 'Enter both blood pressure values.'
  if (show.pain && d.pain_scale === 'flacc') {
    const chosen = FLACC.filter(({ key }) => d.pain_detail[key] !== undefined)
    if (chosen.length > 0 && chosen.length < FLACC.length) {
      for (const { key, label } of FLACC) if (d.pain_detail[key] === undefined) problems[`${prefix}pain_detail.${key}`] = `Choose 0, 1 or 2 for ${label}.`
    }
  }
  if (show.io) {
    const places = fluidPlaces(d)
    if (places.length > MOST_FLUIDS) problems[`${prefix}fluids`] = `One round takes at most ${MOST_FLUIDS} intake and output entries: record the rest as another round.`
    places.forEach(({ column, line }, i) => {
      const typed = (d.io[column] ?? [])[line]
      const form = IO_FORM[column]
      if (!typed.nil) {
        const text = typed.amount_ml.trim()
        const n = Number(text)
        if (!/^\d+$/.test(text)) problems[`${prefix}fluids.${i}.amount_ml`] = 'Enter the amount in whole millilitres.'
        else if (n === 0) problems[`${prefix}fluids.${i}.amount_ml`] = form.nil ? 'Tap Nil if nothing came out; leave it empty if it was not measured.' : 'Leave it empty if it was not measured.'
        else if (n > 10000) problems[`${prefix}fluids.${i}.amount_ml`] = 'Enter the amount in millilitres, up to 10,000.'
      }
      if (!typed.kind) problems[`${prefix}fluids.${i}.kind`] = 'Choose what it was.'
    })
  }
  return problems
}

/** The server's refusal of a line (fluids.N.amount_ml), found on the form's line it came from. */
export function lineError(errors: Record<string, string>, d: RoundDraft, column: IoColumn, line: number, field: 'amount_ml' | 'kind', prefix: '' | 'round.' = ''): string | undefined {
  const at = fluidPlaces(d).findIndex((p) => p.column === column && p.line === line)
  return at === -1 ? undefined : errors[`${prefix}fluids.${at}.${field}`]
}

/** What will be saved, said in one line under Record: "BP, P, R, T, SpO₂ · pain 3 · in 700 ml · out 350 ml". */
export function roundSummary(d: RoundDraft): string {
  const typed = (key: ReadingKey) => d[key].trim() !== ''
  const readings = [typed('bp_systolic') && typed('bp_diastolic') ? 'BP' : null, typed('pulse') ? 'P' : null, typed('resp_rate') ? 'R' : null, typed('temperature_f') ? 'T' : null, typed('spo2') ? 'SpO₂' : null].filter(Boolean).join(', ')
  let pain: string | null = null
  if (d.pain_scale === 'nrs' && d.pain_score.trim() !== '') pain = `pain ${d.pain_score.trim()}`
  else if (d.pain_scale === 'flacc') {
    const total = flaccTotal(d.pain_detail)
    if (total !== null) pain = `pain ${painWords('flacc', total)}`
  }
  let inMl = 0
  let outMl = 0
  let outNil = false
  let ins = 0
  let outs = 0
  for (const { column, line } of fluidPlaces(d)) {
    const typedLine = (d.io[column] ?? [])[line]
    const n = typedLine.nil ? 0 : Number(typedLine.amount_ml.trim()) || 0
    if (IO_FORM[column].direction === 'in') {
      inMl += n
      ins += 1
    } else {
      outMl += n
      outs += 1
      if (typedLine.nil) outNil = true
    }
  }
  const parts = [readings || null, pain, ins > 0 ? `in ${inMl} ml` : null, outs > 0 ? (outMl === 0 && outNil ? 'out nil' : `out ${outMl} ml`) : null].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : 'Nothing entered yet'
}

/**
 * The readings that count as the vitals recorded, restarting the hours until the next are due (the owner, 30 Nov):
 * temperature, pulse and breathing rate in one round. The server's AdmissionVital::ROUND_NEEDS is the rule the
 * reminders read; this is only what the form says about it.
 */
const VITALS_NEED: { key: ReadingKey; name: string }[] = [
  { key: 'temperature_f', name: 'temperature' },
  { key: 'pulse', name: 'pulse' },
  { key: 'resp_rate', name: 'breathing rate' },
]

/**
 * Said under Record when a round holds some readings but not temperature, pulse and breathing rate together: a BP or
 * SpO₂ spot check does not count as the vitals recorded, so To do still asks for them, and the nurse knows why rather
 * than taking her round for lost. Null with none of the readings typed, or with all three.
 */
export function spotCheckWords(d: RoundDraft): string | null {
  const typed = (key: ReadingKey) => d[key].trim() !== ''
  if (!READING_KEYS.some(typed)) return null
  const missing = VITALS_NEED.filter(({ key }) => !typed(key)).map(({ name }) => name)
  if (missing.length === 0) return null
  const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`
  return `Vitals count as recorded only with temperature, pulse and breathing rate together: ${list} not entered.`
}

/**
 * In the first hour of a fluid day, its start ("YYYY-MM-DD 08:00"): the round form offers it as a chip, "8:00 AM
 * (closes the day ending now)", for the 8 AM emptying recorded a little late. Never chosen for the nurse. By the
 * server's clock (`nowMs`, the device's carried by the offset); null at any other time.
 */
export function closesDayAt(nowMs: number, dayStarts: string): string | null {
  if (!Number.isFinite(nowMs) || !/^\d{2}:\d{2}$/.test(dayStarts)) return null
  const now = serverStamp(nowMs)
  const start = `${now.slice(0, 10)} ${dayStarts}`
  const since = nowMs - serverMs(start)
  return since > 0 && since < 60 * 60 * 1000 ? start : null
}

/**
 * The date of the fluid day before the one running now, by the server's clock: what the TPR part's look reads from
 * (the last two fluid days). A day is (start, next start], so at exactly 8:00 the day ending then is still today's.
 */
export function lookFrom(nowMs: number, dayStarts: string): string {
  const now = serverStamp(nowMs)
  const date = now.slice(0, 10)
  const current = now.slice(11, 16) > dayStarts ? date : addDays(date, -1)
  return addDays(current, -1)
}

/** A FLACC item's points as the form keeps them, from a chip's value. */
export const flaccPoints = (value: string): 0 | 1 | 2 | undefined => (value === '0' ? 0 : value === '1' ? 1 : value === '2' ? 2 : undefined)

/** The FLACC items still to choose, by name. */
export const flaccMissing = (detail: RoundDraft['pain_detail']): FlaccItem[] => FLACC.filter(({ key }) => detail[key] === undefined).map(({ key }) => key)
