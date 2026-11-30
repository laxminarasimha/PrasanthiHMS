import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Service } from '../types'
import { ChargePanel } from './ChargePanel'

const post = vi.fn()
vi.mock('../api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: { due: [] } })), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: vi.fn() },
  fieldErrors: (err: { errors?: Record<string, string> }) => err?.errors ?? {},
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'frontdesk', can_front_desk: true, can_change_price: false } }) }))

const service = (id: number, more: Partial<Service>) => ({ id, code: null, name: `Service ${id}`, type: 'other', price: 100, gst_percent: 0, priority: 2, doctor_id: null, doctor: null, is_active: true, ...more }) as Service
// As on a hospital's price list: one doctor with a fee of their own, a shared consultation for the rest, and plain services.
const services = [
  service(1, { name: 'OPD consultation', type: 'appointment', price: 600, doctor_id: 7, is_doctor_fee: true }),
  service(2, { name: 'Consultation', type: 'appointment', price: 200 }),
  service(3, { name: 'ECG', price: 300 }),
  service(4, { name: 'Consultation room dressing', price: 150 }),
]
const doctors = [{ id: 7, name: 'Dr Sample Rao' }, { id: 8, name: 'Dr Sample Iyer' }]

afterEach(() => {
  cleanup()
  post.mockReset()
})

const show = (more: Partial<Parameters<typeof ChargePanel>[0]> = {}) => {
  const book = vi.fn()
  render(<ChargePanel as="part" collect={false} patient={{ id: 5, name: 'Sample Mother', uhid: 'PH000005' }} services={services} tests={[]} packages={[]} doctors={doctors} onBook={book} onClose={vi.fn()} onChange={vi.fn()} onOpenBill={vi.fn()} {...more} />)
  return book
}
const find = (words: string) => fireEvent.change(screen.getByLabelText('Find a service or lab test to add'), { target: { value: words } })
const found = () => screen.getAllByRole('option').map((o) => o.textContent)

describe('a consultation in the desk’s bill', () => {
  it('is not a loose service: for someone with no visit it is booked with a doctor, at that doctor’s fee', () => {
    const book = show()
    find('consult')
    // Each doctor, with their own fee where they have one (else the hospital's one shared consultation); the
    // consultations on the price list are not offered as lines.
    expect(found()).toEqual([expect.stringMatching(/^Consultation · Dr Sample Rao Consultation₹600/), expect.stringMatching(/^Consultation · Dr Sample Iyer Consultation₹200/), expect.stringMatching(/^Consultation room dressing Service₹150/)])
    expect(screen.queryByText('OPD consultation')).toBeNull()

    // Found by the doctor's name too. Choosing it opens the booking form with that doctor; nothing joins the list.
    find('iyer')
    fireEvent.click(screen.getByRole('button', { name: /Consultation · Dr Sample Iyer/ }))
    expect(book).toHaveBeenCalledWith('8')
    expect(screen.queryByText('To add')).toBeNull()
  })

  it('asks for what is waiting in the list to be saved before it leaves for the booking form', () => {
    const book = show()
    find('ecg')
    fireEvent.click(screen.getByRole('button', { name: /^ECG/ }))
    find('rao')
    fireEvent.click(screen.getByRole('button', { name: /Consultation · Dr Sample Rao/ }))
    expect(book).not.toHaveBeenCalled()
    expect(screen.getByText('Save the items in the list to the bill first, then book the consultation.')).toBeTruthy()
  })

  it('on a visit’s bill is that visit’s own: what its doctor gives, added as a line, and no other doctor’s', async () => {
    post.mockResolvedValue({ data: { made: [31], due: [] } })
    const book = show({ appointmentId: 11, doctor: 'Dr Sample Rao', doctorId: 7 })
    find('consult')
    // Dr Rao has a fee of their own, so the shared consultation is not offered; no doctor is offered for booking.
    expect(found()).toEqual([expect.stringMatching(/^OPD consultation Consultation₹600/), expect.stringMatching(/^Consultation room dressing/)])
    fireEvent.click(screen.getByRole('button', { name: /^OPD consultation/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save to the bill' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ patient_id: 5, appointment_id: 11, services: [{ service_id: 1 }] })
    expect(book).not.toHaveBeenCalled()

    // A doctor with no fee of their own: the hospital's shared consultation, for this visit.
    cleanup()
    show({ appointmentId: 12, doctor: 'Dr Sample Iyer', doctorId: 8 })
    find('consult')
    expect(found()).toEqual([expect.stringMatching(/^Consultation Consultation₹200/), expect.stringMatching(/^Consultation room dressing/)])
  })
})
