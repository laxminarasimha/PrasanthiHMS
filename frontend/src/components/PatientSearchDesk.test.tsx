import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PatientSearch } from './PatientSearch'

const get = vi.fn()
vi.mock('../api', () => ({ api: { get: (...args: unknown[]) => get(...args) } }))
let user = { can_front_desk: true }
vi.mock('../auth', () => ({ useAuth: () => ({ user }) }))
vi.mock('../recentPatients', () => ({ recentLine: () => '', useRecentPatients: () => ({ recent: [], ask: () => undefined }) }))

const found = { id: 7, uhid: 'PH000007', name: 'Sample Mother', title: null, gender: 'female', age_label: '56y', mobile: '9000000007' }

/** Where the search sent the person, and what it asked the front desk for. */
function Where() {
  const at = useLocation()
  const asked = at.state as { found?: { id: number }; typed?: string } | null
  return <output data-testid="where">{`${at.pathname}${at.search} found:${asked?.found?.id ?? ''} typed:${asked?.typed ?? ''}`}</output>
}
const show = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <PatientSearch />
      <Where />
    </MemoryRouter>,
  )
const type = async (words: string) => {
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/patients' ? { data: [found] } : [] }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: words } })
  await screen.findByText('Sample Mother')
}
const where = () => screen.getByTestId('where').textContent

afterEach(() => {
  cleanup()
  get.mockReset()
  user = { can_front_desk: true }
})

describe('the top bar’s search', () => {
  it('at the front desk hands a found patient to the desk, to be given an appointment or a bill, keeping the day shown', async () => {
    show('/front-desk?day=2026-11-29')
    await type('Sample')
    fireEvent.click(screen.getByText('Sample Mother'))
    await waitFor(() => expect(where()).toBe('/front-desk?day=2026-11-29 found:7 typed:'))
  })

  it('at the front desk looks for patients only: no bills, medicines, doctors or staff are asked for or shown', async () => {
    show('/front-desk')
    await type('Sample')
    expect(get.mock.calls.map((c) => c[0])).not.toContain('/search')
    expect(screen.getByRole('searchbox').getAttribute('aria-label')).toBe('Find a patient by name, mobile or patient ID')
    cleanup()
    get.mockReset()

    // On any other screen the same box also finds the rest.
    show('/doctor')
    await type('Sample')
    expect(get.mock.calls.map((c) => c[0])).toContain('/search')
  })

  it('offers to add what was typed as a new patient, under the results', async () => {
    show('/front-desk/bills')
    await type('Sample Newcomer')
    fireEvent.click(screen.getByRole('button', { name: '+ Add “Sample Newcomer” as a new patient' }))
    await waitFor(() => expect(where()).toBe('/front-desk found: typed:Sample Newcomer'))
  })

  it('elsewhere opens the patient’s page, and adding is offered only to those who work the front desk', async () => {
    user = { can_front_desk: false }
    show('/doctor')
    await type('Sample')
    expect(screen.queryByRole('button', { name: /as a new patient/ })).toBeNull()
    fireEvent.click(screen.getByText('Sample Mother'))
    await waitFor(() => expect(where()).toBe('/patients/7 found: typed:'))
  })
})
