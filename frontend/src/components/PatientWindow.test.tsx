import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PatientWindow } from './PatientWindow'

const get = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: () => ({}),
}))
const user = { role: 'frontdesk', can_front_desk: true, can_consult: true, can_run_lab: false, can_ipd: true, can_view_pharmacy: false }
vi.mock('../auth', () => ({ useAuth: () => ({ user }) }))

const patient = { id: 7, uhid: 'PH000007', name: 'Sample Mother', gender: 'female', age_label: '56y', mobile: '9000000007' }
const day = {
  date: '2026-11-30', patient, total: 500, paid: 200, due: 300, deposit_balance: 150,
  bills: [{ id: 31, bill_no: 'B000031', kind: 'appointment', order_no: null, created_at: '2026-11-30 10:05', appointment_id: 11, doctor: 'Dr Sample Rao', subtotal: 500, discount: 0, tax: 0, total: 500, paid: 200, due: 300, moved_to_ipd: 0, cancelled_at: null, cancel_reason: null, items: [{ id: 1, description: 'Consultation', quantity: 1, unit_price: 300, discount: 0, amount: 300 }, { id: 2, description: 'ECG', quantity: 1, unit_price: 200, discount: 0, amount: 200 }], payments: [{ type: 'payment', mode: 'cash', amount: 200 }], lab_order_id: null, tests: [] }],
}
const overview = {
  patient: { ...patient, title: null, age: 56, date_of_birth: '1970-01-01', dob_estimated: true, mobile_alt: null, email: null, blood_group: 'B+', preferred_language: null, address: 'Sample Street', city: 'Sample Town', pincode: null, care_of: null, allergies: null },
  outstanding: 300, deposit_balance: 150,
  deposits: [{ id: 1, type: 'deposit', amount: 150, mode: 'upi', reference: null, created_at: '2026-11-29T05:00:00.000000Z', receiver: { id: 2, name: 'Sample Desk' } }],
  visits: [{ id: 11, scheduled_at: '2026-11-30 10:00', status: 'arrived', booked_via: null, doctor: { id: 2, name: 'Dr Sample Rao' }, service: { name: 'Consultation' }, consultation: null }],
  bills: [{ id: 31, bill_no: 'B000031', kind: 'appointment', total: 500, paid: 200, due: 300, moved_to_ipd: null, created_at: '2026-11-30T04:35:00.000000Z', cancelled_at: null, lab_order: null }],
  lab_orders: [{ id: 41, order_no: 'L000041', status: 'completed', ordered_at: '2026-11-20 09:00', items: [{ id: 1, test_name: 'Complete Blood Picture' }] }],
  pharmacy_bills: [], admissions: [], attachments: [],
}
const received = [{ id: 5, at: '2026-11-30 10:06', bill_id: 31, bill_no: 'B000031', kind: 'appointment', type: 'payment', mode: 'cash', amount: 200, reference: null, received_by: 'Sample Desk' }]

const asked = () => get.mock.calls.map((c) => c[0] as string)
beforeEach(() => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/front-desk/day-bills' ? day : url === '/patients/7/overview' ? overview : url === '/front-desk/payments' ? received : url === '/patients' ? { data: [] } : [] }))
})
afterEach(() => {
  cleanup()
  get.mockReset()
})

const show = (openBill = vi.fn()) =>
  render(
    <MemoryRouter>
      <PatientWindow patient={patient} date="2026-11-30" appointmentId={11} doctor="Dr Sample Rao" services={[]} tests={[]} packages={[]} onClose={vi.fn()} onChange={vi.fn()} onOpenBill={openBill} onBook={vi.fn()} />
    </MemoryRouter>,
  )
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))

describe('the patient’s window at the front desk', () => {
  it('opens at the bill: adding services beside the day’s bills and their payment, and nothing else is read yet', async () => {
    show()
    const box = await screen.findByRole('dialog', { name: 'Sample Mother' })
    expect(within(box).getByRole('tab', { name: 'Add bill' }).getAttribute('aria-selected')).toBe('true')
    expect(within(box).getByLabelText('Find a service or lab test to add')).toBeTruthy()
    expect((await within(box).findAllByText('B000031')).length).toBeGreaterThan(0)
    // The day's lines on the left, their summary and the one payment on the right; the advance can be used on them.
    expect(await within(box).findByRole('button', { name: 'Collect ₹300' })).toBeTruthy()
    expect(within(box).getByRole('button', { name: 'Use ₹150 of the advance' })).toBeTruthy()
    expect(within(box).getByRole('link', { name: 'Print bill B000031' }).getAttribute('href')).toBe('/bills/31/print')
    // Each line of a bill with more than one has its own remove button: a wrong entry comes off without the whole bill.
    expect(within(box).getByRole('button', { name: 'Remove ECG from bill B000031' })).toBeTruthy()
    // Cancelling a bill is for those allowed to, and this person is not.
    expect(within(box).queryByRole('button', { name: 'Cancel bill' })).toBeNull()
    // The visit of the day opens in the doctor's pad from here.
    expect(within(box).getByRole('link', { name: 'Visit pad' }).getAttribute('href')).toBe('/visits/11')
    expect(asked()).not.toContain('/patients/7/overview')
    expect(asked()).not.toContain('/front-desk/payments')
  })

  it('shows every bill, the money received, the visits, the lab orders and the details behind its tabs', async () => {
    const openBill = vi.fn()
    show(openBill)
    await screen.findByRole('dialog', { name: 'Sample Mother' })

    tab('Bills')
    expect(await screen.findByText('Due on all bills')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(openBill).toHaveBeenCalledWith(31)

    tab('Payments')
    // The payment on the bill, and the advance: each says who took it.
    expect(await screen.findAllByText('Sample Desk', { selector: 'td' })).toHaveLength(2)
    expect(screen.getByText('Advance taken')).toBeTruthy()

    tab('Visits')
    expect(screen.getByText('Dr Sample Rao')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'New appointment' })).toBeTruthy()
    // The day's appointments first; "All" has the earlier ones too.
    expect(screen.getByRole('button', { name: /^All/ })).toBeTruthy()

    tab('Lab')
    expect(screen.getByText('L000041')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Report' }).getAttribute('href')).toBe('/lab/orders/41/print')
    // Someone who does not work in the lab is not sent to its screens.
    expect(screen.queryByRole('link', { name: 'Open in lab' })).toBeNull()

    // The details are changed in place: the form itself, with its Save, and the patient's page one link away.
    tab('Profile')
    expect((screen.getByLabelText(/^Mobile/) as HTMLInputElement).value).toBe('9000000007')
    expect(screen.getByRole('button', { name: /^Save/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /the patient’s page/ }).getAttribute('href')).toBe('/patients/7')
    // The patient's past is read once, however many tabs are opened.
    await waitFor(() => expect(asked().filter((url) => url === '/patients/7/overview')).toHaveLength(1))
  })
})
