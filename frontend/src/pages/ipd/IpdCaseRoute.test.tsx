import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import type { Admission } from '../../types'
import { setUnsaved } from '../../unsaved'
import { IpdCase } from './IpdCase'

const get = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))
// The chart says only whose it is: what matters here is which patient's chart is drawn, and when.
vi.mock('./IpdCharts', () => ({ IpdCharts: ({ admissionId }: { admissionId: number }) => <p>Chart of case {admissionId}</p> }))
vi.mock('./AdmissionPapersCard', () => ({ AdmissionPapersCard: () => null }))

afterEach(() => {
  cleanup()
  get.mockReset()
  setUnsaved(null)
  vi.restoreAllMocks()
})

const nurse = { id: 9, name: 'Sample Nurse', role: 'nurse', can_ipd: true, can_chart_ipd: true, can_consult: true, can_front_desk: true }
const desk = { id: 2, name: 'Sample Desk', role: 'frontdesk', can_ipd: true, can_chart_ipd: false, can_front_desk: true }

const stay = (id: number, name: string): Admission =>
  ({
    id,
    ipd_no: `IPD-000${id}`,
    status: 'admitted',
    admitted_at: '2026-11-28 18:00',
    discharged_at: null,
    reason: null,
    attendant_name: null,
    attendant_phone: null,
    discharge_summary: null,
    bill_approved_at: null,
    total: 0,
    discount: 0,
    net: 0,
    paid: 0,
    due: 0,
    patient: { id: 100 + id, uhid: `PH00000${id}`, name, gender: 'female', age: 50, age_label: '50y', title: null, mobile: '9000000000', address: null, city: null, blood_group: null },
    doctor: { id: 3, name: 'Dr Sample Rao' },
    bed: null,
    charges: [],
    bills: [],
    payments: [],
  }) as unknown as Admission

/** A case answer held back until the test lets it go, as a slow line would. */
function later<T>() {
  let give: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    give = resolve
  })
  return { promise, give }
}

function GoTo({ to }: { to: string }) {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(to)}>
      Open {to}
    </button>
  )
}
function Where() {
  const at = useLocation()
  return <p data-testid="where">{at.pathname + at.search}</p>
}

/** The case at this address, with the server's answers by address: the case itself, and what its tabs read. */
const openCase = (address: string, cases: Record<string, Promise<{ data: unknown }>>) => {
  get.mockImplementation((url: string) => cases[url] ?? Promise.resolve({ data: [] }))
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route
          path="/ipd/:id"
          element={
            <>
              <IpdCase />
              <GoTo to="/ipd/5" />
              <Where />
            </>
          }
        />
      </Routes>
      <AskHost />
    </MemoryRouter>,
  )
}

describe('a case page moved to another patient', () => {
  it('shows the loading line until the new case comes, never the previous patient’s chart', async () => {
    user = nurse
    const five = later<{ data: Admission }>()
    openCase('/ipd/7', { '/ipd/admissions/7': Promise.resolve({ data: stay(7, 'Seven Sample') }), '/ipd/admissions/5': five.promise })
    expect(await screen.findByText('Chart of case 7')).toBeTruthy()
    expect(screen.getByText('Seven Sample')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Open /ipd/5' }))
    expect(screen.getByText('Loading case…')).toBeTruthy()
    expect(screen.queryByText('Chart of case 7')).toBeNull()
    expect(screen.queryByText('Seven Sample')).toBeNull()

    await act(async () => five.give({ data: stay(5, 'Five Sample') }))
    expect(await screen.findByText('Chart of case 5')).toBeTruthy()
    expect(screen.getByText('Five Sample')).toBeTruthy()
  })

  it('drops the answer for the case left behind when it comes last', async () => {
    user = nurse
    const seven = later<{ data: Admission }>()
    openCase('/ipd/7', { '/ipd/admissions/7': seven.promise, '/ipd/admissions/5': Promise.resolve({ data: stay(5, 'Five Sample') }) })
    expect(screen.getByText('Loading case…')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open /ipd/5' }))
    expect(await screen.findByText('Chart of case 5')).toBeTruthy()
    await act(async () => seven.give({ data: stay(7, 'Seven Sample') }))
    expect(screen.queryByText('Seven Sample')).toBeNull()
    expect(screen.getByText('Chart of case 5')).toBeTruthy()
  })
})

describe('which tab a case opens at', () => {
  it('opens at the chart for a nurse, and at the bill for the front desk, who never gets the chart even by a link', async () => {
    user = nurse
    openCase('/ipd/7', { '/ipd/admissions/7': Promise.resolve({ data: stay(7, 'Seven Sample') }) })
    expect(await screen.findByText('Chart of case 7')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Charts' }).className).toBe('active')
    cleanup()

    user = desk
    openCase('/ipd/7?tab=charts', { '/ipd/admissions/7': Promise.resolve({ data: stay(7, 'Seven Sample') }) })
    expect(await screen.findByText('Seven Sample')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Charts' })).toBeNull()
    expect(screen.queryByText('Chart of case 7')).toBeNull()
    expect(screen.getByRole('button', { name: 'Bill' }).className).toBe('active')
  })
})

describe('moving between the case’s tabs', () => {
  it('asks in the app’s own box when something typed would be lost, and moves only on "leave"', async () => {
    user = nurse
    openCase('/ipd/7', { '/ipd/admissions/7': Promise.resolve({ data: stay(7, 'Seven Sample') }) })
    expect(await screen.findByText('Chart of case 7')).toBeTruthy()
    // A note being written on another part of the case, say.
    setUnsaved('This note is not saved yet. Leave without saving it?')
    const browser = vi.spyOn(window, 'confirm')

    fireEvent.click(screen.getByRole('button', { name: 'Bill' }))
    expect(await screen.findByText('Leave without saving it?')).toBeTruthy()
    expect(screen.getByText('This note is not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving it?')).toBeNull())
    expect(screen.getByRole('button', { name: 'Charts' }).className).toBe('active')
    expect(screen.getByTestId('where').textContent).toBe('/ipd/7')

    fireEvent.click(screen.getByRole('button', { name: 'Bill' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Bill' }).className).toBe('active'))
    expect(screen.getByTestId('where').textContent).toBe('/ipd/7?tab=bill')
    expect(browser).not.toHaveBeenCalled()

    // Nothing left to lose: the next tab opens at once.
    fireEvent.click(screen.getByRole('button', { name: 'Charts' }))
    expect(screen.getByRole('button', { name: 'Charts' }).className).toBe('active')
    expect(screen.queryByText('Leave without saving it?')).toBeNull()
  })

  const aMoment = () => new Promise((done) => setTimeout(done, 50))

  it('leaves the tab already open as it is: no question, and the note being written is still guarded', async () => {
    user = nurse
    openCase('/ipd/7?tab=notes', {
      '/ipd/admissions/7': Promise.resolve({ data: stay(7, 'Seven Sample') }),
      '/patients/107/health': Promise.resolve({ data: { allergies: null, sections: [] } }),
    })
    fireEvent.click(await screen.findByRole('button', { name: '+ Clinical note' }))
    const note = screen.getByLabelText('Note') as HTMLTextAreaElement
    fireEvent.change(note, { target: { value: 'Patient febrile overnight, started paracetamol' } })

    fireEvent.click(screen.getByRole('button', { name: 'Notes' }))
    await aMoment()
    expect(screen.queryByText('Leave without saving it?')).toBeNull()
    expect(screen.getByTestId('where').textContent).toBe('/ipd/7?tab=notes')

    // Another tab still asks, and staying keeps the note.
    fireEvent.click(screen.getByRole('button', { name: 'Bill' }))
    expect(await screen.findByText('This note is not saved yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving it?')).toBeNull())
    expect(note.value).toBe('Patient febrile overnight, started paracetamol')
    expect(screen.getByRole('button', { name: 'Notes' }).className).toBe('active')
  })

  it('does the same for the case’s link to the discharge summary while the summary is open', async () => {
    user = nurse
    const summary = { id: 3, diagnosis: 'Sample fever', course: null, condition_at_discharge: null, advice: null, medicines: null, follow_up_on: null, approved_at: null, ready_at: null, ready_by: null, preparer: null, doctor_hears: true }
    openCase('/ipd/7?tab=summary', {
      '/ipd/admissions/7': Promise.resolve({ data: stay(7, 'Seven Sample') }),
      '/ipd/admissions/7/summary': Promise.resolve({ data: summary }),
      '/ipd/admissions/7/summary/from-stay': Promise.resolve({ data: { investigations: '', treatment_given: '', procedures: '', operative_findings: '', medicines: [] } }),
    })
    fireEvent.change(await screen.findByLabelText('Final diagnosis'), { target: { value: 'Sample fever, settled' } })
    const link = screen.getAllByRole('button', { name: 'Discharge summary' }).find((b) => b.className === 'link')!
    fireEvent.click(link)
    await aMoment()
    expect(screen.queryByText('Leave without saving them?')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Bill' }))
    expect(await screen.findByText('Leave without saving them?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stay here' }))
    await waitFor(() => expect(screen.queryByText('Leave without saving them?')).toBeNull())
    expect((screen.getByLabelText('Final diagnosis') as HTMLTextAreaElement).value).toBe('Sample fever, settled')
  })
})
