import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ObservationGraphs, type Reading } from './ObservationGraphs'

const reading = (at: string, over: Partial<Reading> = {}): Reading => ({
  recorded_at: at,
  temperature_f: 98.6,
  pulse: 82,
  bp_systolic: 120,
  bp_diastolic: 80,
  resp_rate: 18,
  spo2: 98,
  blood_sugar: null,
  ...over,
})

describe('the observation graphs', () => {
  it('names the day of a meter’s HI or LO whenever the graphs span more than one day, so it is never read as today’s', () => {
    render(<ObservationGraphs readings={[reading('2026-11-29 10:00', { blood_sugar: 180 }), reading('2026-11-29 22:05', { blood_sugar_mark: 'HI' }), reading('2026-11-30 06:10', { blood_sugar: 286 })]} />)
    expect(screen.getByText('HI at 29 Nov, 10:05 PM, not drawn')).toBeTruthy()
  })

  it('says only the time when every reading is of one day', () => {
    render(<ObservationGraphs readings={[reading('2026-11-30 02:00', { blood_sugar: 180 }), reading('2026-11-30 03:00', { blood_sugar_mark: 'LO' }), reading('2026-11-30 06:10', { blood_sugar: 90 })]} />)
    expect(screen.getByText('LO at 3 AM, not drawn')).toBeTruthy()
  })
})
