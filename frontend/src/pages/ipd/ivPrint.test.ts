import { describe, expect, it } from 'vitest'
import { ivPrint } from './ivPrint'
import type { InfusionRow } from './nursingTypes'

// ---- Made-up answers, in the shapes the server sends (GET …/chart/iv) ----

const nurseA = { id: 8, name: 'Sample Nurse A' }
const nurseB = { id: 9, name: 'Sample Nurse B' }
let lastId = 200
const bottle = (started_at: string, over: Partial<InfusionRow> = {}): InfusionRow => ({
  dose_id: ++lastId,
  order_id: 4,
  title: 'Sample NS 500 ml',
  dose: null,
  route: 'IV',
  instructions: null,
  side: 'fluid',
  started_at,
  started_by: nurseA,
  rate: null,
  rates: [],
  ended_at: null,
  ended_by: null,
  volume_ml: null,
  intake_id: null,
  remarks: null,
  removable: false,
  end_removable: false,
  intake_addable: false,
  ...over,
})

describe('the IV fluid infusion chart on paper', () => {
  it('prints IV fluids and IV medications as two tables, a row a bottle or a run, oldest first, a group a start day', () => {
    const plan = ivPrint(
      [
        bottle('2026-11-29 21:00', { order_id: 5, title: 'Sample RL 500 ml', ended_at: '2026-11-30 01:40', ended_by: nurseB }),
        bottle('2026-11-29 09:05', { dose: '500 ml', instructions: 'Sample KCl 20 mEq added', rate: '100 ml/hr', ended_at: '2026-11-29 14:10', ended_by: nurseB, volume_ml: 500, intake_id: 71 }),
        bottle('2026-11-29 10:00', { side: 'drug', order_id: 6, title: 'Inj Sample Metronidazole', dose: '500 mg', ended_at: '2026-11-29 10:30', ended_by: nurseA }),
        bottle('2026-11-30 08:00', { side: 'drug', order_id: 6, title: 'Inj Sample Metronidazole', dose: '500 mg', ended_at: '2026-11-30 08:40', ended_by: nurseB, volume_ml: 100 }),
      ],
      true,
    )
    expect(plan.fluids.map((d) => [d.date, d.rows.map((r) => r.start)])).toEqual([['2026-11-29', ['29 Nov 09:05', '29 Nov 21:00']]])
    expect(plan.fluids[0].rows[0]).toMatchObject({ fluid: 'Sample NS 500 ml · 500 ml', details: ['Sample KCl 20 mEq added'], rates: ['100 ml/hr from 9:05 AM'], startedBy: 'Sample Nurse A', end: '14:10 · Sample Nurse B', volume: '500 ml', addedToIntake: true })
    // An end on another day than the start names its day.
    expect(plan.fluids[0].rows[1]).toMatchObject({ end: '30 Nov 01:40 · Sample Nurse B', volume: '', addedToIntake: false, rates: [] })
    expect(plan.drugs.map((d) => [d.date, d.rows.map((r) => `${r.date} ${r.span} ${r.who}`)])).toEqual([
      ['2026-11-29', ['29 Nov 10:00 – 10:30 Sample Nurse A']],
      ['2026-11-30', ['30 Nov 08:00 – 08:40 Sample Nurse A / Sample Nurse B']],
    ])
    // A medicine run in that was added to the intake says its volume, never added up here.
    expect(plan.drugs[1].rows[0].details).toEqual(['100 ml'])
  })

  it('prints every rate as it was set and changed, and who changed it, never working anything out from one', () => {
    const plan = ivPrint(
      [
        bottle('2026-11-29 09:00', {
          rate: '100 ml/hr',
          rates: [
            { id: 2, at: '2026-11-30 01:00', rate: '40 ml/hr', by: nurseA, removable: false },
            { id: 1, at: '2026-11-29 11:00', rate: '60 ml/hr', by: nurseB, removable: false },
          ],
        }),
        bottle('2026-11-29 10:00', { order_id: 7, rate: null, rates: [{ id: 3, at: '2026-11-29 12:00', rate: '20 drops/min', by: null, removable: false }] }),
      ],
      true,
    )
    expect(plan.fluids[0].rows.map((r) => r.rates)).toEqual([['100 ml/hr from 9:00 AM', '60 ml/hr from 11:00 AM, Sample Nurse B', '40 ml/hr from 30 Nov 1:00 AM, Sample Nurse A'], ['20 drops/min from 12:00 PM']])
  })

  it('says a bottle with no end runs while the case is open, unless a later bottle of it started, and never runs once it is closed', () => {
    const forgotten = bottle('2026-11-29 09:00')
    const later = bottle('2026-11-29 14:10')
    const other = bottle('2026-11-29 10:00', { order_id: 9, title: 'Sample DNS 500 ml' })
    const drug = bottle('2026-11-29 11:00', { side: 'drug', order_id: 6, title: 'Inj Sample Paracetamol infusion' })
    const open = ivPrint([forgotten, later, other, drug], true)
    expect(open.fluids[0].rows.map((r) => r.end)).toEqual(['No end recorded · a later bottle started 2:10 PM', 'Running', 'Running'])
    expect(open.drugs[0].rows[0].span).toBe('11:00 – running')

    const closed = ivPrint([forgotten, later, other, drug], false)
    expect(closed.fluids[0].rows.map((r) => r.end)).toEqual(['End not recorded', 'End not recorded', 'End not recorded'])
    expect(closed.drugs[0].rows[0]).toMatchObject({ span: '11:00 – end not recorded', who: 'Sample Nurse A' })
  })

  it('says when the order was stopped while its bottle ran, and the remark the start was given', () => {
    const stop = { at: '2026-11-29 15:10', by: { id: 2, name: 'Dr Sample Rao' } }
    const plan = ivPrint([bottle('2026-11-29 09:00', { remarks: 'Sample left arm', order_stopped: stop })], true)
    expect(plan.fluids[0].rows[0].details).toEqual(['Remark: Sample left arm', 'Order stopped 3:10 PM by Dr Sample Rao'])
    // Taken down after the stop, it still ran when the order was stopped; one finished before the stop did not.
    const after = ivPrint([bottle('2026-11-29 09:00', { order_stopped: stop, ended_at: '2026-11-29 16:00', ended_by: nurseB }), bottle('2026-11-29 06:00', { order_stopped: stop, ended_at: '2026-11-29 14:10', ended_by: nurseB })], false)
    expect(after.fluids[0].rows.map((r) => [r.start, r.details])).toEqual([
      ['29 Nov 06:00', []],
      ['29 Nov 09:00', ['Order stopped 3:10 PM by Dr Sample Rao']],
    ])
  })

  it('prints an insulin drip’s rate in ml/hr as it was set, never turned into units', () => {
    const plan = ivPrint([bottle('2026-11-29 22:00', { side: 'drug', insulin: true, order_id: 8, title: 'Inj Sample Actrapid 50 units in 50 ml NS', rate: '5 ml/hr', rates: [{ id: 4, at: '2026-11-29 23:00', rate: '3 ml/hr', by: nurseB, removable: false }] })], true)
    expect(plan.drugs[0].rows[0]).toMatchObject({ medicine: 'Inj Sample Actrapid 50 units in 50 ml NS', rates: ['5 ml/hr from 10:00 PM', '3 ml/hr from 11:00 PM, Sample Nurse B'] })
    expect(JSON.stringify(plan)).not.toMatch(/units\/hr|units per/)
  })
})
