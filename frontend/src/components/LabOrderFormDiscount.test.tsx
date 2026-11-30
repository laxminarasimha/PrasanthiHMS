import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LabCatalogueTest, LabPackage, Patient } from '../types'
import { LabOrderForm } from './LabOrderForm'

const post = vi.fn()
vi.mock('../api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: [] })), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: vi.fn() },
  fieldErrors: (err: { errors?: Record<string, string> }) => err?.errors ?? {},
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'lab_tech', can_run_lab: true } }) }))

const test = (id: number, name: string, price: number) => ({ id, code: null, name, kind: 'values', default_comment: null, department: null, sample_type: 'Blood', price, print_order: id, is_active: true, version: 1 }) as LabCatalogueTest
const tests = [test(1, 'CBP', 350), test(2, 'FBS', 80)]
const packages: LabPackage[] = [{ id: 5, name: 'Diabetes check', price: 500, is_active: true, tests: [{ id: 2, name: 'FBS', price: 80 }] }]
const patient = { id: 7, uhid: 'PH000007', name: 'Sample Mother', gender: 'female', age: 56, age_label: '56y', mobile: '9000000007' } as unknown as Patient

afterEach(() => {
  cleanup()
  post.mockReset()
})

const show = (admission?: { id: number; ipdNo: string; patient: Pick<Patient, 'id' | 'uhid' | 'name'>; doctor: string }) =>
  render(
    <MemoryRouter>
      <LabOrderForm tests={tests} packages={packages} patient={patient} admission={admission} onClose={vi.fn()} onCreated={vi.fn()} />
    </MemoryRouter>,
  )
const tick = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }))
const off = (name: string) => screen.getByLabelText(`Discount on ${name}`) as HTMLInputElement
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })

describe('a discount on the lab’s own order form', () => {
  it('is typed beside each ticked test and package, with its reason asked once', async () => {
    post.mockResolvedValue({ data: { id: 41 } })
    show()
    // Nothing ticked: no box to type a discount in.
    expect(screen.queryByLabelText('Discount on CBP')).toBeNull()

    tick(/^CBP/)
    tick(/^Diabetes check/)
    type(screen.getByLabelText('How many times CBP is done'), '2')
    expect(screen.queryByPlaceholderText('Why it is given')).toBeNull()
    type(off('CBP'), '100')
    type(off('Diabetes check'), '50')
    // Each line says what came off it; the foot says what the order comes to. 700 − 100, 500 − 50.
    expect(screen.getByText('₹100 off')).toBeTruthy()
    expect(screen.getByText('₹50 off')).toBeTruthy()
    expect(screen.getByText('₹1,050')).toBeTruthy()
    expect(screen.getByText(/after ₹150 discount/)).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('Why it is given'), { target: { value: 'Camp or offer' } })
    fireEvent.change(screen.getByPlaceholderText('Who allowed it'), { target: { value: 'Dr Sample Rao' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create order' }))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][0]).toBe('/lab/orders')
    expect(post.mock.calls[0][1]).toMatchObject({
      patient_id: 7, test_ids: [1], package_ids: [5], test_counts: { 1: 2 },
      test_discounts: { 1: 100 }, package_discounts: { 5: 50 },
      discount_reason: 'Camp or offer', discount_allowed_by: 'Dr Sample Rao',
    })
  })

  it('sends nothing about discounts when none is typed, nor for a test that was unticked or is inside a package', async () => {
    post.mockResolvedValue({ data: { id: 41 } })
    show()
    tick(/^FBS/)
    type(off('FBS'), '30')
    expect(screen.getByPlaceholderText('Why it is given')).toBeTruthy()
    // The package has FBS in it: the test is charged there, so its own discount no longer counts.
    tick(/^Diabetes check/)
    expect(screen.queryByLabelText('Discount on FBS')).toBeNull()
    expect(screen.queryByPlaceholderText('Why it is given')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create order' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).not.toHaveProperty('test_discounts')
    expect(post.mock.calls[0][1]).not.toHaveProperty('discount_reason')
  })

  it('cannot be more than the line, and shows what the server says about a missing reason', async () => {
    post.mockRejectedValue({ errors: { discount_reason: 'Say why the discount is given.' } })
    show()
    tick(/^CBP/)
    type(off('CBP'), '351')
    expect(screen.getByText('The discount on CBP is more than its charge.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Create order' }) as HTMLButtonElement).disabled).toBe(true)

    type(off('CBP'), '50')
    fireEvent.click(screen.getByRole('button', { name: 'Create order' }))
    expect(await screen.findByText('Say why the discount is given.')).toBeTruthy()
  })

  it('is not offered on tests ordered from an IPD case: that discount is given on the IPD bill', () => {
    show({ id: 3, ipdNo: 'IPD00003', patient, doctor: 'Dr Sample Rao' })
    tick(/^CBP/)
    expect(screen.getByLabelText('How many times CBP is done')).toBeTruthy()
    expect(screen.queryByLabelText('Discount on CBP')).toBeNull()
  })
})
