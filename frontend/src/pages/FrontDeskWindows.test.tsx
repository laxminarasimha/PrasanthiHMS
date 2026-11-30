import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { today } from '../format'
import type { Appointment } from '../types'
import { FrontDesk } from './FrontDesk'

const get = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: () => ({}),
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'frontdesk', can_front_desk: true, can_ipd: true } }) }))

const doctor = { id: 2, name: 'Dr Sample Rao' }
const visit: Appointment = {
  id: 1, scheduled_at: `${today()} 10:45`, duration_minutes: 15, status: 'arrived', token_no: 1, notes: null, booked_via: null,
  patient: { id: 1, uhid: 'PH000001', name: 'Sample Mother', gender: 'female', age: 56, age_label: '56y', title: null, mobile: '9000000001' },
  doctor, service: null, bills: [],
}

/** Where the screen's address is: the day, filters and search the front desk keeps in it. */
function Where() {
  const at = useLocation()
  return <output data-testid="where">{at.pathname + at.search}</output>
}

let root: HTMLElement
beforeEach(() => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/appointments' ? { data: [visit], counts: { arrived: 1 } } : url === '/doctors' ? [doctor] : [] }))
  root = document.body.appendChild(Object.assign(document.createElement('div'), { id: 'root' }))
})
afterEach(() => {
  cleanup()
  root.remove()
  get.mockReset()
})

const where = () => screen.getByTestId('where').textContent

describe('the front desk’s day list', () => {
  it('opens a window for what was pressed: the name the patient, the time the appointment, the lab tests the lab’s progress', async () => {
    const labBill = { id: 32, bill_no: 'B000032', kind: 'lab', total: 600, paid: 600, due: 0, moved_to_ipd: null, lab_order: { id: 41, order_no: 'L000041', items: [{ id: 1 }, { id: 2 }] } }
    const dayBills = {
      date: today(), patient: visit.patient, total: 600, paid: 600, due: 0,
      bills: [{ ...labBill, order_no: 'L000041', lab_order_id: 41, created_at: `${today()} 10:50`, appointment_id: 1, doctor: doctor.name, subtotal: 600, discount: 0, tax: 0, moved_to_ipd: 0, cancelled_at: null, cancel_reason: null, items: [], payments: [], tests: [{ id: 1, name: 'Complete Blood Picture', stage: 'approved', price: 350 }, { id: 2, name: 'Fasting Blood Sugar', stage: 'booked', price: 250 }] }],
    }
    get.mockImplementation((url: string) => Promise.resolve({ data: url === '/appointments' ? { data: [{ ...visit, bills: [labBill] }], counts: { arrived: 1 } } : url === '/doctors' ? [doctor] : url === '/front-desk/day-bills' ? dayBills : [] }))
    render(
      <MemoryRouter initialEntries={['/front-desk']}>
        <FrontDesk />
      </MemoryRouter>,
      { container: root },
    )
    const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

    // The name: the patient's window, at the bill, with its tabs.
    fireEvent.click(await screen.findByRole('button', { name: 'Sample Mother' }))
    const patient = await screen.findByRole('dialog', { name: 'Sample Mother' })
    expect(within(patient).getByRole('tab', { name: 'Add bill' }).getAttribute('aria-selected')).toBe('true')
    expect(within(patient).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Add bill', 'Bills', 'Payments', 'Visits', 'Lab', 'Profile'])
    escape()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // The time: that appointment, to change.
    fireEvent.click(screen.getByRole('button', { name: '10:45 AM' }))
    expect(await screen.findByRole('dialog', { name: 'Edit appointment' })).toBeTruthy()
    escape()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    // A bill prints from its own printer on the row.
    expect(screen.getByRole('link', { name: 'Print bill B000032' }).getAttribute('href')).toBe('/bills/32/print')

    // The lab tests: each with its price and how far the lab has got.
    fireEvent.click(screen.getByRole('button', { name: '2 lab tests' }))
    const lab = await screen.findByRole('dialog', { name: 'Lab tests for Sample Mother' })
    expect(await within(lab).findByText('Ready')).toBeTruthy()
    expect(within(lab).getByText('Sample to collect')).toBeTruthy()
    expect(within(lab).getByText('1 of 2 ready', { exact: false })).toBeTruthy()
    expect(within(lab).getByRole('link', { name: 'Print the report' }).getAttribute('href')).toBe('/lab/orders/41/print')
  })
})

describe('the front desk’s window for whoever has walked up', () => {
  it('the top bar’s New button opens a new patient’s details; the page behind is out of reach, Escape closes it, the filters stay', async () => {
    render(
      // As the top bar's button leaves it: the front desk's own address, with word that New was pressed.
      <MemoryRouter initialEntries={[{ pathname: '/front-desk', search: '?status=arrived&q=Sample', state: { fresh: 1 } }]}>
        <FrontDesk />
        <Where />
      </MemoryRouter>,
      { container: root },
    )
    const box = await screen.findByRole('dialog', { name: 'New patient' })
    expect(box.getAttribute('aria-modal')).toBe('true')
    const before = where()
    expect(before).toContain('status=arrived')
    expect(before).toContain('q=Sample')
    // Straight at the details, not at another search: the person was looked for already. The search is one link away.
    expect(within(box).getByText('New patient', { selector: 'strong' })).toBeTruthy()
    expect(within(box).getByRole('button', { name: 'Search instead' })).toBeTruthy()
    // The appointment or the bill comes once the patient is added, neither before.
    expect((within(box).getByRole('button', { name: 'Book an appointment' }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(box).getByRole('button', { name: 'Make a bill' }) as HTMLButtonElement).disabled).toBe(true)
    // Drawn over the page, not inside it, and the page is inert, hidden from screen readers and does not scroll.
    expect(root.contains(box)).toBe(false)
    expect(root.hasAttribute('inert')).toBe(true)
    expect(root.getAttribute('aria-hidden')).toBe('true')
    expect(document.documentElement.classList.contains('window-open')).toBe(true)
    await waitFor(() => expect(box.contains(document.activeElement)).toBe(true))

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New patient' })).toBeNull())
    expect(root.hasAttribute('inert')).toBe(false)
    expect(document.documentElement.classList.contains('window-open')).toBe(false)
    // The day list's address, its filters and search, are as they were; the desk has no button of its own for this.
    expect(where()).toBe(before)
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
    // The list is not filtered by doctor or kind of bill any more: the desk sees the whole day.
    expect(screen.queryByLabelText('Doctor')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Kind of bill' })).toBeNull()
  })

  it('“add as a new patient” under the top bar’s search starts the details with what was typed', async () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/front-desk', state: { fresh: 1, typed: 'Sample Newcomer' } }]}>
        <FrontDesk />
      </MemoryRouter>,
      { container: root },
    )
    const box = await screen.findByRole('dialog', { name: 'New patient' })
    expect((within(box).getByLabelText(/^Name/) as HTMLInputElement).value).toBe('Sample Newcomer')
  })

  it('a patient found in the top bar’s search is offered an appointment or a bill', async () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/front-desk', state: { fresh: 1, found: visit.patient } }]}>
        <FrontDesk />
      </MemoryRouter>,
      { container: root },
    )
    const box = await screen.findByRole('dialog', { name: 'Appointment or bill' })
    // The patient is already chosen: no search, no details to fill in.
    expect(within(box).getByText('Sample Mother')).toBeTruthy()
    expect(within(box).queryByRole('searchbox')).toBeNull()
    fireEvent.click(within(box).getByRole('button', { name: 'Book an appointment' }))
    const booking = await screen.findByRole('dialog', { name: 'New appointment' })
    expect(within(booking).getByText('Sample Mother')).toBeTruthy()
  })
})
