import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LabCatalogueTest, LabPackage, Service } from '../types'
import { ChargePanel } from './ChargePanel'

const post = vi.fn()
vi.mock('../api', () => ({
  api: { get: vi.fn(() => Promise.resolve({ data: { due: [] } })), post: (...args: unknown[]) => post(...args), put: vi.fn(), delete: vi.fn() },
  fieldErrors: (err: { errors?: Record<string, string> }) => err?.errors ?? {},
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'frontdesk', can_front_desk: true, can_change_price: false } }) }))

const test = (id: number, name: string, price: number) => ({ id, code: null, name, kind: 'values', default_comment: null, department: null, sample_type: 'Blood', price, print_order: id, is_active: true, version: 1 }) as LabCatalogueTest
const tests = [test(1, 'CBP', 350), test(2, 'FBS', 80)]
const packages: LabPackage[] = [{ id: 5, name: 'Diabetes check', price: 500, is_active: true, tests: [{ id: 2, name: 'FBS', price: 80 }] }]
const services = [{ id: 9, code: null, name: 'ECG', type: 'other', price: 300, gst_percent: 0, priority: 0, doctor_id: null, is_active: true }] as unknown as Service[]

afterEach(() => {
  cleanup()
  post.mockReset()
})

const show = () => render(<ChargePanel as="part" collect={false} patient={{ id: 7, name: 'Sample Mother', uhid: 'PH000007' }} services={services} tests={tests} packages={packages} onClose={vi.fn()} onChange={vi.fn()} onOpenBill={vi.fn()} />)
/** Finds what was typed in the one search box and puts the first match in the list to add. */
const add = (words: string) => {
  const find = screen.getByLabelText('Find a service or lab test to add')
  fireEvent.change(find, { target: { value: words } })
  fireEvent.keyDown(find, { key: 'Enter' })
}
const off = (name: string) => screen.getByLabelText(`Discount on ${name}`) as HTMLInputElement
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })

describe('the discount while adding to a bill at the desk', () => {
  it('is typed on each line of its own: a lab test and a package as well as a service', async () => {
    post.mockResolvedValue({ data: { made: [31, 32], due: [] } })
    show()
    add('CBP')
    add('Diabetes')
    add('ECG')

    // Every line that is charged has its own box; nothing is asked until rupees are taken off.
    expect(screen.queryByPlaceholderText('Why it is given')).toBeNull()
    type(off('CBP'), '50')
    type(off('Diabetes check'), '100')
    type(off('ECG'), '20')
    // 350 − 50, 500 − 100, 300 − 20.
    expect(screen.getByText('₹980')).toBeTruthy()
    expect(screen.getByText(/after ₹170 discount/)).toBeTruthy()

    // One reason and one name for all of them.
    fireEvent.change(screen.getByPlaceholderText('Why it is given'), { target: { value: 'Staff family' } })
    fireEvent.change(screen.getByPlaceholderText('Who allowed it'), { target: { value: 'Dr Sample Rao' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save to the bill' }))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][0]).toBe('/front-desk/charges')
    expect(post.mock.calls[0][1]).toMatchObject({
      patient_id: 7,
      services: [{ service_id: 9, line_discount: '20' }],
      test_ids: [1],
      package_ids: [5],
      test_discounts: { 1: 50 },
      package_discounts: { 5: 100 },
      discount_reason: 'Staff family',
      discount_allowed_by: 'Dr Sample Rao',
    })
  })

  it('is of the whole line when a test is done more than once, and never more than the line', () => {
    show()
    add('CBP')
    type(screen.getByLabelText('Quantity of CBP'), '2')
    type(off('CBP'), '100')
    expect(screen.getByText(/after ₹100 discount/)).toBeTruthy()

    // More than the two tests cost: said under the total, and it cannot be saved.
    type(off('CBP'), '701')
    expect(screen.getByText('The discount on CBP is more than its charge.')).toBeTruthy()
    expect(off('CBP').getAttribute('aria-invalid')).toBe('true')
    expect((screen.getByRole('button', { name: 'Save to the bill' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('has nothing to take off a test that is done inside a chosen package', async () => {
    post.mockResolvedValue({ data: { made: [32], due: [] } })
    show()
    add('FBS')
    type(off('FBS'), '30')
    add('Diabetes')
    // FBS is now in the package, charged there: its own box is gone and its discount is not sent.
    expect(screen.queryByLabelText('Discount on FBS')).toBeNull()
    expect(screen.queryByPlaceholderText('Why it is given')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save to the bill' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ test_discounts: {}, package_discounts: {} })
    expect(post.mock.calls[0][1]).not.toHaveProperty('discount_reason')
  })
})
