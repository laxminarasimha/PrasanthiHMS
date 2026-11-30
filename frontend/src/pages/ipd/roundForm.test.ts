import { describe, expect, it } from 'vitest'
import { serverMs } from './chartClock'
import type { RoundDraft } from './nursingTypes'
import { blankLine, blankRound, closesDayAt, fluidPlaces, hasReading, isBlank, lineError, lookFrom, offeredScale, roundBody, roundProblems, roundSummary, spotCheckWords, timeOf, timeProblem } from './roundForm'

/** A round as typed: an empty one with these boxes filled in. */
const typed = (over: Partial<RoundDraft> = {}): RoundDraft => ({ ...blankRound('nrs'), ...over })

describe('an empty round', () => {
  it('has every box empty, each column one line with its usual kind chosen, Others none, and the scale offered', () => {
    const d = blankRound('flacc')
    expect([d.pulse, d.bp_systolic, d.temperature_f, d.pain_score, d.pain_scale]).toEqual(['', '', '', '', 'flacc'])
    expect(d.io).toEqual({ iv: [{ amount_ml: '', kind: 'IV fluid' }], oral_rt: [{ amount_ml: '', kind: 'Oral' }], output: [{ amount_ml: '', kind: 'Urine' }], others: [{ amount_ml: '', kind: '' }] })
    expect(blankRound().pain_scale).toBe('')
    expect([isBlank(d), hasReading(d), roundBody(d)]).toEqual([true, false, {}])
    expect(roundSummary(d)).toBe('Nothing entered yet')
  })

  it('offers the scale last used on the stay first, else the one for the age', () => {
    expect(offeredScale([{ pain_scale: null }, { pain_scale: 'flacc' }, { pain_scale: 'nrs' }], 'nrs')).toBe('flacc')
    expect(offeredScale([{ pain_scale: null }], 'nrs')).toBe('nrs')
    expect(offeredScale([], null)).toBeNull()
  })
})

describe('what a round sends', () => {
  it('sends only what was typed, as numbers, with the kinds chosen, in the booklet’s order of columns', () => {
    const d = typed({
      bp_systolic: '120',
      bp_diastolic: '80',
      pulse: ' 84 ',
      temperature_f: '99.1',
      pain_score: '6',
      io: { iv: [{ amount_ml: '500', kind: 'IV fluid' }], oral_rt: [{ amount_ml: '200', kind: 'Oral' }], output: [{ amount_ml: '350', kind: 'Urine' }], others: [{ amount_ml: '', kind: '' }] },
    })
    expect(roundBody(d)).toEqual({
      bp_systolic: 120,
      bp_diastolic: 80,
      pulse: 84,
      temperature_f: 99.1,
      pain_scale: 'nrs',
      pain_score: 6,
      fluids: [
        { direction: 'in', kind: 'IV fluid', amount_ml: 500 },
        { direction: 'in', kind: 'Oral', amount_ml: 200 },
        { direction: 'out', kind: 'Urine', amount_ml: 350 },
      ],
    })
    expect(roundSummary(d)).toBe('BP, P, T · pain 6 · in 700 ml · out 350 ml')
    expect(roundProblems(d, { io: true, pain: true })).toEqual({})
  })

  it('sends two drains and the urine of one round, Nil as 0, and finds each refusal on the line it came from', () => {
    const d = typed({
      io: {
        iv: [blankLine('iv')],
        oral_rt: [blankLine('oral_rt')],
        output: [{ amount_ml: '', kind: 'Urine', nil: true }],
        others: [
          { amount_ml: '60', kind: 'Drain' },
          { amount_ml: '40', kind: 'Drain' },
          { amount_ml: '', kind: '' },
        ],
      },
    })
    expect(roundBody(d).fluids).toEqual([
      { direction: 'out', kind: 'Urine', amount_ml: 0 },
      { direction: 'out', kind: 'Drain', amount_ml: 60 },
      { direction: 'out', kind: 'Drain', amount_ml: 40 },
    ])
    expect(fluidPlaces(d)).toEqual([
      { column: 'output', line: 0 },
      { column: 'others', line: 0 },
      { column: 'others', line: 1 },
    ])
    const server = { 'fluids.2.amount_ml': 'Enter the amount in millilitres, up to 10,000.' }
    expect([lineError(server, d, 'others', 1, 'amount_ml'), lineError(server, d, 'others', 0, 'amount_ml'), lineError(server, d, 'others', 2, 'amount_ml')]).toEqual(['Enter the amount in millilitres, up to 10,000.', undefined, undefined])
    expect(roundSummary(d)).toBe('out 100 ml')
    expect(roundSummary(typed({ io: { output: [{ amount_ml: '', kind: 'Urine', nil: true }] } }))).toBe('out nil')
  })

  it('sends FLACC as its five items, never a total, and a nursing note’s round with no intake or output', () => {
    const d = typed({ pain_scale: 'flacc', pain_score: '9', pain_detail: { face: 2, legs: 1, activity: 0, cry: 1, consolability: 1 } })
    expect(roundBody(d)).toEqual({ pain_scale: 'flacc', pain_detail: { face: 2, legs: 1, activity: 0, cry: 1, consolability: 1 } })
    expect(roundSummary(d)).toBe('pain FLACC 5')
    // No pain at all unless a score or an item was chosen: the scale offered is not an answer.
    expect(roundBody(typed({ pain_scale: 'flacc' }))).toEqual({})
    expect([hasReading(typed({ resp_rate: '18' })), hasReading(typed({ io: { output: [{ amount_ml: '200', kind: 'Urine' }] } }))]).toEqual([true, false])
  })

  it('leaves the time to the server for Now, and sends the time given otherwise', () => {
    expect(timeOf({ now: true })).toBeUndefined()
    expect(timeOf({ now: false, at: '2026-11-30 08:00' })).toBe('2026-11-30 08:00')
    expect([timeProblem({ now: true }), timeProblem({ now: false, at: '2026-11-30 07:40' }), timeProblem({ now: false, at: '' })]).toEqual([null, null, 'Enter the time it was taken.'])
  })
})

describe('what the form refuses before sending', () => {
  it('refuses a typed 0 (Nil is its own chip), an amount with no kind, half a blood pressure and too many entries', () => {
    const d = typed({
      bp_systolic: '120',
      io: { iv: [{ amount_ml: '0', kind: 'IV fluid' }], oral_rt: [blankLine('oral_rt')], output: [{ amount_ml: '0', kind: 'Urine' }], others: [{ amount_ml: '50', kind: '' }] },
    })
    expect(roundProblems(d, { io: true, pain: true })).toEqual({
      bp_diastolic: 'Enter both blood pressure values.',
      'fluids.0.amount_ml': 'Leave it empty if it was not measured.',
      'fluids.1.amount_ml': 'Tap Nil if nothing came out; leave it empty if it was not measured.',
      'fluids.2.kind': 'Choose what it was.',
    })
    const many = typed({ io: { others: Array.from({ length: 11 }, () => ({ amount_ml: '20', kind: 'Drain' })) } })
    expect(roundProblems(many, { io: true, pain: true }).fluids).toBe('One round takes at most 10 intake and output entries: record the rest as another round.')
    expect(roundProblems(typed({ io: { iv: [{ amount_ml: '12.5', kind: 'IV fluid' }] } }), { io: true, pain: true })).toEqual({ 'fluids.0.amount_ml': 'Enter the amount in whole millilitres.' })
  })

  it('asks for all five FLACC items once one is chosen, under the prefix of a nursing note’s round', () => {
    const d = typed({ pain_scale: 'flacc', pain_detail: { face: 1, legs: 0 } })
    expect(roundProblems(d, { io: false, pain: true }, 'round.')).toEqual({
      'round.pain_detail.activity': 'Choose 0, 1 or 2 for Activity.',
      'round.pain_detail.cry': 'Choose 0, 1 or 2 for Cry.',
      'round.pain_detail.consolability': 'Choose 0, 1 or 2 for Consolability.',
    })
    // Intake and output are not the note's: they are not looked at.
    expect(roundProblems(typed({ io: { iv: [{ amount_ml: '0', kind: 'IV fluid' }] } }), { io: false, pain: true }, 'round.')).toEqual({})
  })
})

describe('what the form says of a round that is not the vitals recorded', () => {
  it('says a spot check does not count, naming what is missing; nothing for temperature, pulse and breathing rate together, or no readings', () => {
    expect(spotCheckWords(typed({ bp_systolic: '150', bp_diastolic: '90', spo2: '97' }))).toBe('Vitals count as recorded only with temperature, pulse and breathing rate together: temperature, pulse and breathing rate not entered.')
    // The owner's example: a 10:00 round with BP, pulse, breathing rate and SpO₂, but no thermometer.
    expect(spotCheckWords(typed({ bp_systolic: '120', bp_diastolic: '80', pulse: '84', resp_rate: '18', spo2: '98' }))).toBe('Vitals count as recorded only with temperature, pulse and breathing rate together: temperature not entered.')
    expect(spotCheckWords(typed({ temperature_f: '98.6', pulse: '84' }))).toBe('Vitals count as recorded only with temperature, pulse and breathing rate together: breathing rate not entered.')
    expect(spotCheckWords(typed({ temperature_f: '98.6', pulse: '84', resp_rate: '18' }))).toBeNull()
    expect(spotCheckWords(typed({ pain_score: '4', io: { output: [{ amount_ml: '300', kind: 'Urine' }] } }))).toBeNull()
  })
})

describe('the times of a fluid day, by the server’s clock', () => {
  const at = (stamp: string) => serverMs(stamp)
  it('offers 8:00 AM in the first hour of a fluid day only, never at 8:00 itself', () => {
    expect(closesDayAt(at('2026-11-30 08:20'), '08:00')).toBe('2026-11-30 08:00')
    expect(closesDayAt(at('2026-11-30 08:59'), '08:00')).toBe('2026-11-30 08:00')
    expect(closesDayAt(at('2026-11-30 08:00'), '08:00')).toBeNull()
    expect(closesDayAt(at('2026-11-30 09:00'), '08:00')).toBeNull()
    expect(closesDayAt(at('2026-11-30 07:50'), '08:00')).toBeNull()
  })

  it('reads the rounds from the fluid day before the one running now', () => {
    expect(lookFrom(at('2026-11-30 10:00'), '08:00')).toBe('2026-11-29')
    // At exactly 8:00 the day ending then is still the one running.
    expect(lookFrom(at('2026-11-30 08:00'), '08:00')).toBe('2026-11-28')
    expect(lookFrom(at('2026-11-30 07:00'), '08:00')).toBe('2026-11-28')
    expect(lookFrom(at('2026-12-01 08:01'), '08:00')).toBe('2026-11-30')
  })
})
