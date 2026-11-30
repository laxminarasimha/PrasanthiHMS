import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AllBills } from './AllBills'

const get = vi.fn()
const post = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: vi.fn() },
  shownOnScreen: { shownOnScreen: true },
  fieldErrors: (err: { errors?: Record<string, string> }) => err?.errors ?? {},
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 1, role: 'frontdesk', can_front_desk: true, can_delete_bills: false } }) }))

const patient = { id: 7, uhid: 'PH000007', name: 'Sample Mother', title: null, mobile: '9000000007' }
const row = (id: number, more: object) => ({ id, bill_no: `B0000${id}`, kind: 'other', total: 500, paid: 500, due: 0, moved_to_ipd: null, created_at: '2026-11-12T05:35:00.000000Z', patient, appointment: null, lab_order: null, ...more })
const loose = [
  row(31, { consultation: { name: 'Consultation', amount: 200, doctor: null } }),
  row(32, { total: 600, paid: 0, due: 600, consultation: { name: 'OPD consultation', amount: 600, doctor: { id: 2, name: 'Dr Sample Rao' } } }),
]
const doctors = [{ id: 2, name: 'Dr Sample Rao', department: null }, { id: 3, name: 'Dr Sample Iyer', department: null }]

beforeEach(() => {
  get.mockImplementation((url: string, config?: { params?: Record<string, unknown> }) =>
    Promise.resolve({ data: url === '/bills' ? (config?.params?.loose ? loose : []) : url === '/doctors' ? doctors : url === '/front-desk/money' ? { received: {} } : [] }),
  )
})
afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
})

const show = (address: string) =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <AllBills />
    </MemoryRouter>,
  )

describe('consultations billed with no visit, on All bills', () => {
  it('lists them on every date under their own tab, each with its consultation and a way to make it a visit', async () => {
    show('/front-desk/bills')
    fireEvent.click(await screen.findByRole('button', { name: 'Consultation, no visit' }))
    expect(await screen.findByText('B000031')).toBeTruthy()
    // Asked for by itself: no dates, no search, no kind.
    expect(get.mock.calls.filter((c) => c[0] === '/bills').pop()?.[1]).toEqual({ params: { loose: 1 } })
    expect(screen.queryByPlaceholderText('Bill no., patient, mobile or ID')).toBeNull()
    expect(screen.getByText(/Each is on no doctor’s list and is counted for no one/)).toBeTruthy()
    // What the consultation is, and whose when it is a doctor's own.
    expect(screen.getByText('Consultation')).toBeTruthy()
    expect(screen.getByText('OPD consultation · Dr Sample Rao')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Make it a visit' })).toHaveLength(2)
  })

  it('opens from the To do line with the bill ready: the desk says which doctor, and the visit is made', async () => {
    post.mockResolvedValue({ data: {} })
    show('/front-desk/bills?loose=1&make=31')
    const box = await screen.findByRole('dialog', { name: 'Make it a visit' })
    expect(within(box).getByText(/billed on 12 Nov 2026 at \d+:\d\d [AP]M with no visit/)).toBeTruthy()
    // An earlier day's: a visit already seen. Nothing goes until a doctor is chosen.
    expect(within(box).getByText(/A visit to this doctor is made for 12 Nov 2026, marked as seen/)).toBeTruthy()
    expect((within(box).getByRole('button', { name: 'Make it a visit' }) as HTMLButtonElement).disabled).toBe(true)
    // The hospital's doctors, once they have come.
    await within(box).findByRole('option', { name: 'Dr Sample Iyer' })
    fireEvent.change(within(box).getByLabelText(/^Doctor the patient saw/), { target: { value: '3' } })
    fireEvent.click(within(box).getByRole('button', { name: 'Make it a visit' }))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/bills/31/make-visit', { doctor_id: 3 }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Make it a visit' })).toBeNull())
    // The list is read again, so the bill made a visit leaves it.
    expect(get.mock.calls.filter((c) => c[0] === '/bills').length).toBeGreaterThan(1)
  })

  it('offers only its own doctor for a doctor’s own consultation, and says why the server refused', async () => {
    post.mockRejectedValue({ errors: { bill: 'This bill already belongs to a visit.' } })
    show('/front-desk/bills?loose=1&make=32')
    const box = await screen.findByRole('dialog', { name: 'Make it a visit' })
    const doctor = within(box).getByLabelText(/^Doctor the patient saw/) as HTMLSelectElement
    expect(doctor.value).toBe('2')
    expect(Array.from(doctor.options).map((o) => o.textContent)).toEqual(['Select doctor', 'Dr Sample Rao'])
    fireEvent.click(within(box).getByRole('button', { name: 'Make it a visit' }))
    expect(await within(box).findByText('This bill already belongs to a visit.')).toBeTruthy()
  })
})
