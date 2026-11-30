import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PatientOverview } from '../types'
import { AskHost } from '../components/AskHost'
import { PatientDashboard } from './PatientDashboard'

const get = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: () => ({}),
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 2, role: 'frontdesk', can_front_desk: true, can_consult: false, can_ipd: false } }) }))

const doctor = { id: 4, name: 'Dr Sample Rao' }
const overview = {
  patient: {
    id: 1, uhid: 'PH000001', name: 'Sample Patient', gender: 'female', date_of_birth: '1970-05-01', dob_estimated: false, age: 56, age_label: '56y', mobile: '9000000001', mobile_alt: null,
    email: null, blood_group: null, preferred_language: null, address: null, city: null, pincode: null, care_of: null, care_of_relation: null, mother_name: null, marital_status: null,
    occupation: null, religion: null, nationality: null, referred_by: null, channel: null, tag: null, existing_id: null, created_at: '2026-01-05T10:00:00Z', allergies: null,
  },
  outstanding: 0, deposit_balance: 0, deposits: [],
  visits: [{ id: 30, scheduled_at: '2026-11-12 10:00', status: 'reviewed', booked_via: null, doctor, service: null, consultation: null }],
  bills: [], lab_orders: [], pharmacy_bills: [], admissions: [], attachments: [],
} as unknown as PatientOverview
const dayBills = { date: '2026-12-01', patient: overview.patient, bills: [], total: 0, paid: 0, due: 0, deposit_balance: 0 }

/** Where the person is, read from the page itself: the address and what follows the question mark. */
function Where() {
  const at = useLocation()
  return <output data-testid="where">{at.pathname + at.search}</output>
}

let root: HTMLElement
beforeEach(() => {
  get.mockImplementation((url: string) =>
    Promise.resolve({ data: url === '/patients/1/overview' ? overview : url === '/patients/1/app-account' ? { account: null } : url === '/front-desk/day-bills' ? dayBills : url === '/front-desk/due' ? { due: [] } : url === '/doctors' ? [{ ...doctor, department: null }] : url === '/patients' ? { data: [] } : [] }),
  )
  root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'root' }))
})
afterEach(() => {
  cleanup()
  root.remove()
  get.mockReset()
})

const show = () =>
  render(
    <MemoryRouter initialEntries={['/patients/1?part=bills']}>
      <Routes>
        <Route path="/patients/:id" element={<><PatientDashboard /><Where /><AskHost /></>} />
        <Route path="/front-desk" element={<p>The front desk’s day list</p>} />
      </Routes>
    </MemoryRouter>,
    { container: root },
  )
const where = () => screen.getByTestId('where').textContent

describe('the front desk’s work, launched from a patient’s page', () => {
  it('opens the bill over the page, and closing it leaves the person on that page with the keyboard on the button', async () => {
    show()
    const button = await screen.findByRole('button', { name: '+ Bill services or lab tests' })
    button.focus()
    fireEvent.click(button)
    // The patient's window, on the patient's own page: not the front desk's day list.
    expect(await screen.findByRole('dialog', { name: 'Sample Patient' })).toBeTruthy()
    expect(where()).toBe('/patients/1?part=bills')
    expect(screen.queryByText('The front desk’s day list')).toBeNull()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(where()).toBe('/patients/1?part=bills')
    await waitFor(() => expect(document.activeElement).toBe(button))
  })

  it('does the same from its Close button, and for a new appointment', async () => {
    show()
    const bill = await screen.findByRole('button', { name: '+ Bill services or lab tests' })
    bill.focus()
    fireEvent.click(bill)
    await screen.findByRole('dialog', { name: 'Sample Patient' })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(where()).toBe('/patients/1?part=bills')
    await waitFor(() => expect(document.activeElement).toBe(bill))

    const book = screen.getByRole('button', { name: '+ Appointment' })
    book.focus()
    fireEvent.click(book)
    const form = await screen.findByRole('dialog', { name: 'New appointment' })
    // For this patient, already chosen.
    expect(form.textContent).toContain('Sample Patient')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(where()).toBe('/patients/1?part=bills')
    await waitFor(() => expect(document.activeElement).toBe(book))
  })
})
