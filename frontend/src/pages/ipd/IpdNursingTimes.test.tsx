import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { leaveThen, setUnsaved } from '../../unsaved'
import { IpdNursingTimes } from './IpdNursingTimes'
import type { NursingTimes } from './nursingTypes'

const get = vi.fn()
const put = vi.fn()
vi.mock('../../api', async () => {
  const real = await vi.importActual<typeof import('../../api')>('../../api')
  return { api: { get: (...args: unknown[]) => get(...args), put: (...args: unknown[]) => put(...args), post: vi.fn(), delete: vi.fn() }, fieldErrors: real.fieldErrors }
})
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))

const doctor = { id: 2, name: 'Dr Sample Rao', role: 'doctor', can_approve_ipd: true }
const nurse = { id: 7, name: 'Sample Nurse', role: 'nurse', can_approve_ipd: false }

/** The owner's answers of 30 Nov, as the server sends them before any change. */
const USUAL: NursingTimes = {
  handover_times: ['08:00', '20:00'],
  handover_opens_minutes: 60,
  handover_write_minutes: 120,
  handover_take_urgent_minutes: 30,
  vitals_hours: 4,
  fall_risk_hours: 24,
  fall_risk_first_hours: 2,
  fluid_day_starts: '08:00',
}

afterEach(() => {
  cleanup()
  get.mockReset()
  put.mockReset()
  setUnsaved(null)
})

const openCard = async (who: Record<string, unknown>) => {
  user = who
  get.mockResolvedValue({ data: USUAL })
  render(
    <>
      <IpdNursingTimes />
      <AskHost />
    </>,
  )
  await screen.findByRole('heading', { name: 'Nursing times' })
  return within(screen.getByRole('group', { name: 'Handover times' }))
}

describe('the nursing times in IPD setup', () => {
  it('shows the handovers and the reminders as the owner answered, and the fluid day fixed', async () => {
    const times = await openCard(doctor)
    expect(get).toHaveBeenCalledWith('/ipd/nursing-times')
    expect([times.getByLabelText('Handover time 1'), times.getByLabelText('Handover time 2')].map((input) => (input as HTMLInputElement).value)).toEqual(['08:00', '20:00'])
    expect((screen.getByLabelText('Vitals every (hours)') as HTMLInputElement).value).toBe('4')
    expect((screen.getByLabelText('First fall-risk score within (hours of admission)') as HTMLInputElement).value).toBe('2')
    expect(screen.getByText(/The fluid day runs from 8 AM to 8 AM: it is fixed in this release\./)).toBeTruthy()
    expect(screen.getByText(/Its reminder opens 60 minutes before each time and stays until 120 minutes after it/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save nursing times' }).hasAttribute('disabled')).toBe(true)
  })

  it('is read only for those who do not change the medicine times', async () => {
    const times = await openCard(nurse)
    expect((times.getByLabelText('Handover time 1') as HTMLInputElement).disabled).toBe(true)
    expect((screen.getByLabelText('Vitals every (hours)') as HTMLInputElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: 'Save nursing times' })).toBeNull()
    expect(times.queryByRole('button', { name: '+ Add a handover time' })).toBeNull()
    expect(screen.getByText('Only a doctor or the admin can change the nursing times.')).toBeTruthy()
  })

  it('sends the times and the numbers as typed, and shows what the server kept', async () => {
    const times = await openCard(doctor)
    put.mockResolvedValue({ data: { ...USUAL, handover_times: ['08:00', '14:00', '20:00'], vitals_hours: 6 } })
    fireEvent.click(times.getByRole('button', { name: '+ Add a handover time' }))
    fireEvent.change(times.getByLabelText('Handover time 3'), { target: { value: '14:00' } })
    fireEvent.change(screen.getByLabelText('Vitals every (hours)'), { target: { value: '6' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save nursing times' }))
    await screen.findByText('Saved. The new times apply now; a handover note already marked keeps the handover it was marked for.')
    expect(put).toHaveBeenCalledWith('/ipd/nursing-times', {
      handover_times: ['08:00', '20:00', '14:00'],
      handover_opens_minutes: 60,
      handover_write_minutes: 120,
      handover_take_urgent_minutes: 30,
      vitals_hours: 6,
      fall_risk_hours: 24,
      fall_risk_first_hours: 2,
    })
    // Kept as the server keeps them: sorted.
    expect([1, 2, 3].map((n) => (times.getByLabelText(`Handover time ${n}`) as HTMLInputElement).value)).toEqual(['08:00', '14:00', '20:00'])
    expect(screen.getByRole('button', { name: 'Save nursing times' }).hasAttribute('disabled')).toBe(true)
  })

  it('shows a refusal under the box it is about', async () => {
    const times = await openCard(doctor)
    put.mockRejectedValue({ response: { status: 422, data: { errors: { handover_times: ['The handovers at 8 AM and 10 AM are too close: their reminders would overlap. Keep them at least 3 hours apart.'] } } } })
    fireEvent.click(times.getByRole('button', { name: '+ Add a handover time' }))
    fireEvent.change(times.getByLabelText('Handover time 3'), { target: { value: '10:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save nursing times' }))
    expect(await screen.findByText('The handovers at 8 AM and 10 AM are too close: their reminders would overlap. Keep them at least 3 hours apart.')).toBeTruthy()
    put.mockRejectedValue({ response: { status: 422, data: { errors: { vitals_hours: ['The hours between vitals: from 1 to 24.'] } } } })
    fireEvent.change(screen.getByLabelText('Vitals every (hours)'), { target: { value: '25' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save nursing times' }))
    expect(await screen.findByText('The hours between vitals: from 1 to 24.')).toBeTruthy()
    expect(put.mock.calls[1][1]).toMatchObject({ vitals_hours: 25 })
  })

  it('asks before times typed and not saved are lost by leaving, and takes a time away', async () => {
    const times = await openCard(doctor)
    fireEvent.click(times.getAllByRole('button', { name: 'Remove' })[1])
    expect(times.queryByLabelText('Handover time 2')).toBeNull()
    const gone = vi.fn()
    leaveThen(gone)
    expect(await screen.findByText('Leave without saving them?')).toBeTruthy()
    expect(screen.getByText('The nursing times are not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving them?')).toBeNull())
    expect(gone).not.toHaveBeenCalled()
    // Put back as they were: nothing to lose, and no Remove on the last time left.
    fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }))
    leaveThen(gone)
    expect(gone).toHaveBeenCalledTimes(1)
    fireEvent.click(times.getAllByRole('button', { name: 'Remove' })[0])
    expect(times.queryAllByRole('button', { name: 'Remove' })).toEqual([])
  })
})
