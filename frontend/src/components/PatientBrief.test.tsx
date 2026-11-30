import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PatientBrief, type Brief } from './PatientBrief'

const get = vi.fn()
vi.mock('../api', () => ({ api: { get: (...args: unknown[]) => get(...args) } }))

const rao = { id: 2, name: 'Dr Sample Rao' }
const iyer = { id: 3, name: 'Dr Sample Iyer' }
const brief = (more: Partial<Brief> = {}): Brief => ({ date: '2026-11-30', days: 15, reviews: [], asked_back: null, on_day: [], last_visits: [], visits: 0, stay: null, outstanding: 0, deposit_balance: 0, ...more })
const answer = (b: Brief | null) => get.mockImplementation(() => (b ? Promise.resolve({ data: b }) : Promise.reject(new Error('down'))))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-30T10:30:00+05:30'))
})
afterEach(() => {
  cleanup()
  get.mockReset()
  vi.useRealTimers()
})

describe('the patient at a glance, where an appointment is given', () => {
  it('says a visit now is a free review with the doctor, when the doctor asked them back, the last visits and the money', async () => {
    answer(
      brief({
        reviews: [{ doctor: rao, since: '2026-11-20', until: '2026-12-05' }],
        asked_back: { doctor: rao, on: '2026-11-30', advised_on: '2026-11-20' },
        last_visits: [
          { id: 9, at: '2026-11-20 11:00', doctor: rao, service: 'OPD consultation', status: 'reviewed', is_follow_up: false },
          { id: 5, at: '2026-10-01 09:00', doctor: iyer, service: null, status: 'reviewed', is_follow_up: true },
        ],
        visits: 6,
        outstanding: 900,
        deposit_balance: 200,
      }),
    )
    const pick = vi.fn()
    render(<PatientBrief patientId={7} date="2026-11-30" doctorId="" onPickDoctor={pick} />)
    expect(screen.getByText('Looking up earlier visits…')).toBeTruthy()

    expect(await screen.findByText('Review (follow-up) with Dr Sample Rao: no charge.')).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/patients/7/brief', { params: { date: '2026-11-30' } })
    expect(screen.getByText(/Consultation on 20 Nov 2026; a visit up to 05 Dec 2026 is a follow-up\./)).toBeTruthy()
    expect(screen.getByText(/asked them to come back on/).textContent).toBe('Dr Sample Rao asked them to come back on 30 Nov 2026 (today).')
    // Three lines at most of the visits they came for, with how many there are in all; a follow-up is said as one.
    expect(screen.getByText('Last visits (6 in all)')).toBeTruthy()
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['20 Nov 2026Dr Sample RaoOPD consultation', '01 Oct 2026Dr Sample IyerFollow-up'])
    expect(screen.getByText('₹900 due')).toBeTruthy()
    expect(screen.getByText('₹200')).toBeTruthy()
    // With a review on offer, it is not also called a new consultation.
    expect(screen.queryByText('A new consultation.')).toBeNull()

    // One press chooses the doctor of the review.
    fireEvent.click(screen.getByRole('button', { name: 'Choose Dr Sample Rao' }))
    expect(pick).toHaveBeenCalledWith('2')
  })

  it('marks the review’s doctor as chosen, and offers no button where there is nothing to choose with', async () => {
    answer(brief({ reviews: [{ doctor: rao, since: '2026-11-20', until: '2026-12-05' }] }))
    const view = render(<PatientBrief patientId={7} date="2026-11-30" doctorId="2" onPickDoctor={vi.fn()} />)
    expect(await screen.findByText('Chosen')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    view.unmount()
    render(<PatientBrief patientId={7} date="2026-11-30" />)
    await screen.findByText('Review (follow-up) with Dr Sample Rao: no charge.')
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText('Chosen')).toBeNull()
  })

  it('says a first visit, and a new consultation when the last one is too long ago or with another doctor', async () => {
    answer(brief())
    const view = render(<PatientBrief patientId={7} date="2026-11-30" />)
    expect(await screen.findByText('First visit: no earlier visit here.')).toBeTruthy()
    view.unmount()

    answer(brief({ last_visits: [{ id: 5, at: '2026-10-01 09:00', doctor: iyer, service: 'Consultation', status: 'reviewed', is_follow_up: false }], visits: 1 }))
    render(<PatientBrief patientId={8} date="2026-11-30" />)
    expect(await screen.findByText('A new consultation.')).toBeTruthy()
    expect(screen.getByText(/Last came on 01 Oct 2026 \(60 days ago\), to Dr Sample Iyer/)).toBeTruthy()
  })

  it('warns that the patient is already on the day’s list, and tells a stay in a bed with its date to come back', async () => {
    answer(
      brief({
        on_day: [{ id: 11, at: '2026-11-30 09:45', doctor: rao, status: 'arrived', is_follow_up: true }],
        stay: { ipd_no: 'IPD00012', doctor: iyer, status: 'discharged', admitted_on: '2026-11-15', discharged_on: '2026-11-22', follow_up_on: '2026-12-02' },
      }),
    )
    render(<PatientBrief patientId={7} date="2026-11-30" />)
    expect((await screen.findByText('Already on today’s list:')).parentElement?.textContent).toBe('Already on today’s list: 9:45 AM · Dr Sample Rao · Arrived · follow-up')
    expect(screen.getByText(/In hospital 15 Nov 2026 to 22 Nov 2026/).textContent).toContain('To come back on 02 Dec 2026 (in 2 days).')
  })

  it('says so when the earlier visits cannot be read, instead of showing nothing', async () => {
    answer(null)
    const view = render(<PatientBrief patientId={7} date="2026-11-30" />)
    expect(await screen.findByText('Earlier visits could not be loaded. Ask the patient when they last came.')).toBeTruthy()
    view.unmount()
    // An answer of another shape (a server a release behind) is the same: said, and the window still works.
    get.mockImplementation(() => Promise.resolve({ data: [] }))
    render(<PatientBrief patientId={8} date="2026-11-30" />)
    expect(await screen.findByText('Earlier visits could not be loaded. Ask the patient when they last came.')).toBeTruthy()
  })
})
