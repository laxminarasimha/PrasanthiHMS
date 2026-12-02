import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PatientSearch } from './PatientSearch'

const get = vi.fn()
const post = vi.fn()
vi.mock('../api', () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }))
let user: Record<string, unknown> = { id: 4, role: 'doctor', can_consult: true }
vi.mock('../auth', () => ({ useAuth: () => ({ user }) }))

const patient = { id: 7, uhid: 'PH000007', name: 'Sample Mother', title: null, gender: 'female', age_label: '56y', mobile: '9000000007' }
function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}
const show = (at = '/doctor') => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/patients' ? { data: [patient] } : [] }))
  render(
    <MemoryRouter initialEntries={[at]}>
      <PatientSearch />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
  const box = screen.getByRole('searchbox')
  fireEvent.focus(box)
  return box
}
afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  user = { id: 4, role: 'doctor', can_consult: true }
})

describe('the top bar’s search on the doctor’s screens', () => {
  it('opens the visit pad for a found patient, booked or not', async () => {
    post.mockResolvedValue({ data: { id: 31 } })
    fireEvent.change(show(), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    fireEvent.click(await screen.findByRole('button', { name: /^See now: open the visit pad/ }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/doctor/visits', { patient_id: 7 }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/visits/31'))
  })

  it('sees someone not registered by name alone: a temporary patient, then their visit pad', async () => {
    post.mockImplementation((url: string) => Promise.resolve({ data: url === '/patients/temporary' ? { id: 9 } : { id: 32 } }))
    fireEvent.change(show(), { target: { value: 'Sample Friend' } })
    fireEvent.click(await screen.findByRole('button', { name: '+ See “Sample Friend” now, not registered yet' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/patients/temporary', { name: 'Sample Friend' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/doctor/visits', { patient_id: 9 }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/visits/32'))
  })

  it('asks first, and makes no visit for someone who only wants the patient card', async () => {
    fireEvent.change(show(), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    expect(post).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: /^Patient card/ }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/patients/7'))
    expect(post).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens the pad for a doctor on the patients’ pages too', async () => {
    post.mockResolvedValue({ data: { id: 33 } })
    fireEvent.change(show('/patients/3'), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    fireEvent.click(await screen.findByRole('button', { name: /^See now: open the visit pad/ }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/visits/33'))
  })

  it('opens the pad for the owner signed in as admin, when the patient is here for one doctor', async () => {
    user = { id: 1, role: 'admin', can_consult: true }
    post.mockResolvedValue({ data: { id: 34 } })
    fireEvent.change(show('/doctor'), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    fireEvent.click(await screen.findByRole('button', { name: /^See now: open the visit pad/ }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/doctor/visits', { patient_id: 7 }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/visits/34'))
  })

  it('uses the doctor whose queue is open', async () => {
    user = { id: 1, role: 'admin', can_consult: true }
    post.mockResolvedValue({ data: { id: 35 } })
    get.mockImplementation((url: string) => Promise.resolve({ data: url === '/patients' ? { data: [patient] } : [] }))
    render(
      <MemoryRouter initialEntries={['/doctor?doctor=5']}>
        <PatientSearch />
      </MemoryRouter>,
    )
    const box = screen.getByRole('searchbox')
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    fireEvent.click(await screen.findByRole('button', { name: /^See now: open the visit pad/ }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/doctor/visits', { patient_id: 7, doctor_id: 5 }))
  })

  it('asks an admin which doctor when the server cannot tell, then opens that doctor’s pad', async () => {
    user = { id: 1, role: 'admin', can_consult: true }
    post.mockImplementation((_url: string, body: { doctor_id?: number }) =>
      body.doctor_id ? Promise.resolve({ data: { id: 36 } }) : Promise.reject({ response: { status: 422, data: { message: 'Choose the doctor for this visit.', errors: { doctor_id: ['Choose the doctor for this visit.'] } } } }),
    )
    const box = show('/visits/12')
    get.mockImplementation((url: string) => Promise.resolve({ data: url === '/patients' ? { data: [patient] } : url === '/doctors' ? [{ id: 5, name: 'Dr Sample One' }, { id: 6, name: 'Dr Sample Two' }] : [] }))
    fireEvent.change(box, { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    fireEvent.click(await screen.findByRole('button', { name: /^See now: open the visit pad/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Dr Sample Two' }))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/doctor/visits', { patient_id: 7, doctor_id: 6 }))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/visits/36'))
    expect(screen.queryByText('Which doctor is seeing them?')).toBeNull()
  })

  it('stays as it was elsewhere, and for someone who is not a doctor', async () => {
    user = { id: 8, role: 'frontdesk', can_consult: false }
    fireEvent.change(show('/doctor'), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/patients/7'))
    cleanup()
    user = { id: 4, role: 'doctor', can_consult: true }
    fireEvent.change(show('/reports'), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/patients/7'))
    expect(post).not.toHaveBeenCalled()
    expect(screen.queryByText(/not registered yet/)).toBeNull()
  })
})
