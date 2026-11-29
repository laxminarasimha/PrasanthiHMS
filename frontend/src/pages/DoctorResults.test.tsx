import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DoctorResults } from './DoctorResults'

const report = (id: number, name: string) => ({
  id, order_no: `L0000${id}`, ready_at: '2026-11-30T09:00:00', seen_at: null, mine: true, doctor: 'Dr Rao',
  patient: { id: id + 10, uhid: `202611000${id}`, title: null, name, gender: 'female', age_label: '40y' },
  inpatient: null, tests: ['Lipid Profile'], awaited: [], abnormal: [],
})
vi.mock('../api', () => ({
  api: { get: (url: string) => Promise.resolve({ data: url === '/doctor/ready-results' ? [report(1, 'Sample First'), report(2, 'Sample Second')] : [] }), put: vi.fn() },
}))

afterEach(cleanup)

function Address() {
  const { search } = useLocation()
  return <output>{search}</output>
}

describe('the doctor’s results, opened from a To do line', () => {
  it('brings the report the line is about into view and marks it, once', async () => {
    const scrolled = vi.fn()
    window.HTMLElement.prototype.scrollIntoView = scrolled
    render(
      <MemoryRouter initialEntries={['/doctor/results?open=2']}>
        <Routes>
          <Route path="/doctor/results" element={<DoctorResults />} />
        </Routes>
        <Address />
      </MemoryRouter>,
    )
    const second = (await screen.findByText('Sample Second')).closest('li') as HTMLLIElement
    expect(second.className).toContain('asked')
    expect((screen.getByText('Sample First').closest('li') as HTMLLIElement).className).not.toContain('asked')
    await waitFor(() => expect(scrolled).toHaveBeenCalled())
    // Asked once: the address lets it go, so a refresh does not mark it again.
    expect(screen.getByRole('status').textContent).toBe('')
  })
})
