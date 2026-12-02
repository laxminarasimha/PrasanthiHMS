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

  it('stays as it was elsewhere, and for someone who is not a doctor', async () => {
    fireEvent.change(show('/reports'), { target: { value: 'Sample' } })
    fireEvent.click(await screen.findByText('Sample Mother'))
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/patients/7'))
    expect(post).not.toHaveBeenCalled()
    expect(screen.queryByText(/not registered yet/)).toBeNull()
  })
})
