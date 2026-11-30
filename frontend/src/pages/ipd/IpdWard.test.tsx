import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARRIVED } from '../../notices'
import { Ipd } from './Ipd'
import type { Ward, WardBed } from './marTypes'

const get = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))

afterEach(() => {
  cleanup()
  get.mockReset()
  localStorage.clear()
})

const nurse = { id: 7, name: 'Sample Nurse', role: 'nurse', can_ipd: true, can_chart_ipd: true, can_consult: true, can_front_desk: true }
const desk = { id: 2, name: 'Sample Desk', role: 'frontdesk', can_ipd: true, can_chart_ipd: false, can_front_desk: true }
const doctor = { id: 3, name: 'Dr Sample Rao', role: 'doctor', can_ipd: true, can_chart_ipd: true, can_consult: true, can_approve_ipd: true }

const bed = (over: Partial<WardBed> = {}): WardBed => ({
  admission_id: 31,
  ipd_no: 'IPD-0031',
  admitted_at: '2026-11-28 18:00',
  bed: { ward: 'General Ward', room: null, bed_no: '3' },
  patient: { id: 5, title: null, name: 'Sample Patient', age_label: '56y', gender: 'female', allergies: 'Penicillin' },
  doctor: { id: 3, name: 'Dr Sample Rao' },
  stat: [],
  overdue: [],
  due: [
    {
      order_id: 1,
      title: 'Inj Sample 1 g',
      dose: '1 g',
      route: 'IV',
      slot: '10:00',
      day: '2026-11-29',
      at: '2026-11-29 10:00',
      due_from: '2026-11-29 09:00',
      late_from: '2026-11-29 11:00',
      chase_until: '2026-11-29 21:00',
      state: 'due',
      dose_each_time: false,
      remarks: null,
      last_given_at: null,
      other_order_dose: null,
      course_ended_on: null,
      ordered_by: 'Dr Sample Rao',
    },
  ],
  untimed: [],
  next: null,
  to_confirm: 0,
  failed: false,
  ...over,
})
const ward = (beds: WardBed[]): Ward => ({ now: '2026-11-29 09:30', columns: ['06:00', '10:00', '14:00', '18:00', '22:00'], beds })

/** The server: the ward for the Ward view (or a refusal), an empty list for everything else. */
const answers = (wardAnswer: Ward | 'refused' = ward([bed()])) =>
  get.mockImplementation((url: string) => (url !== '/ipd/ward' ? Promise.resolve({ data: [] }) : wardAnswer === 'refused' ? Promise.reject({ response: { status: 403 } }) : Promise.resolve({ data: wardAnswer })))

function Where() {
  const at = useLocation()
  return <p data-testid="where">{at.pathname + at.search}</p>
}
const openIpd = (who: Record<string, unknown>, address = '/ipd') => {
  user = who
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route path="/ipd" element={<Ipd />} />
        <Route path="/ipd/:id" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}
const asked = (url: string) => get.mock.calls.filter(([u]) => u === url).length
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe('the Ward view of the IPD page', () => {
  it('opens for a nurse, asks only for the ward, and never for the cases, the beds or the money', async () => {
    answers()
    openIpd(nurse)
    expect(await screen.findByText('Due 10 AM: Inj Sample 1 g')).toBeTruthy()
    await pause(300)
    expect(asked('/ipd/ward')).toBe(1)
    expect(asked('/ipd/admissions')).toBe(0)
    expect(asked('/ipd/beds')).toBe(0)
    expect(asked('/ipd/advised')).toBe(0)
    expect(screen.queryByText('Due from admitted patients')).toBeNull()
    expect(screen.getByText('Allergies: Penicillin')).toBeTruthy()
    expect(screen.getByText('Due 1')).toBeTruthy()
  })

  it('shows the list as soon as a search is typed, and asks for the cases then', async () => {
    answers()
    openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    fireEvent.change(screen.getByPlaceholderText(/Patient, mobile, ID or IPD no/), { target: { value: 'Sample' } })
    await waitFor(() => expect(get).toHaveBeenCalledWith('/ipd/admissions', expect.objectContaining({ params: { status: 'admitted', q: 'Sample' } })))
    expect(screen.queryByText('Due 10 AM: Inj Sample 1 g')).toBeNull()
  })

  it('opens a bed’s medicine chart from its card', async () => {
    answers()
    openIpd(nurse)
    fireEvent.click(await screen.findByRole('button', { name: /Sample Patient/ }))
    expect(screen.getByTestId('where').textContent).toBe('/ipd/31?tab=charts&part=medicines')
  })

  it('remembers the view each login chose, and opens at the ward for a doctor only when asked', async () => {
    answers()
    const first = openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    fireEvent.click(screen.getByRole('button', { name: 'Beds' }))
    expect(localStorage.getItem('ipd_view:7')).toBe('beds')
    first.unmount()

    get.mockClear()
    openIpd(doctor)
    await pause(50)
    expect(screen.getByRole('button', { name: 'Ward' })).toBeTruthy()
    expect(asked('/ipd/ward')).toBe(0)
    cleanup()

    openIpd(doctor, '/ipd?view=ward')
    expect(await screen.findByText('Due 10 AM: Inj Sample 1 g')).toBeTruthy()
  })

  it('offers no Ward view to the front desk, which never asks for it', async () => {
    answers()
    openIpd(desk, '/ipd?view=ward')
    await waitFor(() => expect(asked('/ipd/admissions')).toBe(1))
    expect(screen.queryByRole('button', { name: 'Ward' })).toBeNull()
    expect(asked('/ipd/ward')).toBe(0)
  })

  it('reads the ward again when a STAT is written, and stops asking once refused', async () => {
    answers()
    openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await waitFor(() => expect(asked('/ipd/ward')).toBe(2), { timeout: 1500 })

    answers('refused')
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'admitted' }))
    expect(await screen.findByText('The Ward view is for those who write the bedside chart.', undefined, { timeout: 1500 })).toBeTruthy()
    const before = asked('/ipd/ward')
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await pause(700)
    expect(asked('/ipd/ward')).toBe(before)
  })

  it('says when nothing is due, and when a bed’s medicines could not be worked out', async () => {
    answers(ward([bed({ due: [], next: '2026-11-29 14:00' }), bed({ admission_id: 32, patient: { id: 6, title: null, name: 'Other Sample', age_label: '40y', gender: 'male', allergies: null }, due: [], failed: true })]))
    openIpd(nurse)
    expect(await screen.findByText('Nothing due now · next at 2 PM')).toBeTruthy()
    expect(screen.getByText('The medicines could not be worked out: open the chart and check by hand.')).toBeTruthy()
  })
})
