import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import { leaveThen, setUnsaved } from '../../unsaved'
import { IpdMarTimes } from './IpdMarTimes'
import type { MedicineTimes } from './marTypes'

const get = vi.fn()
const put = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), put: (...args: unknown[]) => put(...args), post: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 2, name: 'Dr Sample Rao', role: 'doctor', can_approve_ipd: true } }) }))

afterEach(() => {
  cleanup()
  get.mockReset()
  put.mockReset()
  setUnsaved(null)
})

/** The hospital's chart times as the server answers them: the owner's defaults, in force. */
const TIMES: MedicineTimes = {
  od: ['10:00'],
  bd: ['10:00', '22:00'],
  tds: ['06:00', '14:00', '22:00'],
  qid: ['06:00', '10:00', '14:00', '18:00'],
  morning: '10:00',
  afternoon: '14:00',
  night: '22:00',
  columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
  due_before_minutes: 60,
  late_after_minutes: 60,
  stat_late_after_minutes: 30,
  follows: { od: ['24 hourly'], bd: ['12 hourly'], tds: ['8 hourly'], qid: ['1-1-1-1'], morning: ['1-0-0'], afternoon: ['0-1-0'], night: ['HS'] },
  from: null,
  before: null,
  older_running: 3,
}

describe('the medicine chart times in IPD setup', () => {
  it('asks before times ticked and not saved are lost by leaving, and not once they are put back', async () => {
    get.mockResolvedValue({ data: TIMES })
    render(
      <>
        <IpdMarTimes />
        <AskHost />
      </>,
    )
    const bd = within(await screen.findByRole('group', { name: 'Twice a day (BD): 2 times' }))
    const gone = vi.fn()

    fireEvent.click(bd.getByRole('button', { name: '10 PM' }))
    leaveThen(gone)
    expect(await screen.findByText('Leave without saving them?')).toBeTruthy()
    expect(screen.getByText('The medicine chart times are not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving them?')).toBeNull())
    expect(gone).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Undo changes' }))
    leaveThen(gone)
    expect(gone).toHaveBeenCalledTimes(1)
  })
})
