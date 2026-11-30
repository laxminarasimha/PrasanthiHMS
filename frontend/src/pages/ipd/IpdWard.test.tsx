import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ARRIVED } from '../../notices'
import type { Admission } from '../../types'
import { Ipd } from './Ipd'
import type { Ward, WardBed } from './marTypes'
import type { WardForViewer, WardNursing } from './nursingTypes'

const get = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))

afterEach(() => {
  cleanup()
  get.mockReset()
  localStorage.clear()
})

const nurse = { id: 7, name: 'Sample Nurse', role: 'nurse', can_ipd: true, can_chart_ipd: true, can_consult: true, can_front_desk: true }
const desk = { id: 2, name: 'Sample Desk', role: 'frontdesk', can_ipd: true, can_chart_ipd: false, can_front_desk: true }
const doctor = { id: 3, name: 'Dr Sample Rao', role: 'doctor', can_ipd: true, can_chart_ipd: true, can_consult: true, can_approve_ipd: true }

const bed = (over: Partial<WardBed> = {}): WardBed => ({
  admission_id: 31,
  ipd_no: 'IPD-0031',
  admitted_at: '2026-11-28 18:00',
  bed: { ward: 'General Ward', room: null, bed_no: '3' },
  patient: { id: 5, title: null, name: 'Sample Patient', age_label: '56y', gender: 'female', allergies: 'Penicillin' },
  doctor: { id: 3, name: 'Dr Sample Rao' },
  stat: [],
  overdue: [],
  due: [
    {
      order_id: 1,
      title: 'Inj Sample 1 g',
      dose: '1 g',
      route: 'IV',
      slot: '10:00',
      day: '2026-11-29',
      at: '2026-11-29 10:00',
      due_from: '2026-11-29 09:00',
      late_from: '2026-11-29 11:00',
      chase_until: '2026-11-29 21:00',
      state: 'due',
      dose_each_time: false,
      remarks: null,
      last_given_at: null,
      other_order_dose: null,
      course_ended_on: null,
      ordered_by: 'Dr Sample Rao',
    },
  ],
  untimed: [],
  next: null,
  to_confirm: 0,
  failed: false,
  ...over,
})
const ward = (beds: WardBed[]): Ward => ({ now: '2026-11-29 09:30', columns: ['06:00', '10:00', '14:00', '18:00', '22:00'], beds })

/** The server: the ward for the Ward view (or a refusal), an empty list for everything else. */
const answers = (wardAnswer: (Ward & WardForViewer) | 'refused' = ward([bed()])) =>
  get.mockImplementation((url: string) => (url !== '/ipd/ward' ? Promise.resolve({ data: [] }) : wardAnswer === 'refused' ? Promise.reject({ response: { status: 403 } }) : Promise.resolve({ data: wardAnswer })))

function Where() {
  const at = useLocation()
  return <p data-testid="where">{at.pathname + at.search}</p>
}
const openIpd = (who: Record<string, unknown>, address = '/ipd') => {
  user = who
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route path="/ipd" element={<Ipd />} />
        <Route path="/ipd/:id" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}
const asked = (url: string) => get.mock.calls.filter(([u]) => u === url).length
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe('the Ward view of the IPD page', () => {
  it('opens for a nurse, asks only for the ward, and never for the cases, the beds or the money', async () => {
    answers()
    openIpd(nurse)
    expect(await screen.findByText('Due 10 AM: Inj Sample 1 g')).toBeTruthy()
    await pause(300)
    expect(asked('/ipd/ward')).toBe(1)
    expect(asked('/ipd/admissions')).toBe(0)
    expect(asked('/ipd/beds')).toBe(0)
    expect(asked('/ipd/advised')).toBe(0)
    expect(screen.queryByText('Due from admitted patients')).toBeNull()
    expect(screen.getByText('Allergies: Penicillin')).toBeTruthy()
    expect(screen.getByText('Due 1')).toBeTruthy()
  })

  it('shows the list as soon as a search is typed, and asks for the cases then', async () => {
    answers()
    openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    fireEvent.change(screen.getByPlaceholderText(/Patient, mobile, ID or IPD no/), { target: { value: 'Sample' } })
    await waitFor(() => expect(get).toHaveBeenCalledWith('/ipd/admissions', expect.objectContaining({ params: { status: 'admitted', q: 'Sample' } })))
    expect(screen.queryByText('Due 10 AM: Inj Sample 1 g')).toBeNull()
  })

  it('opens a bed’s medicine chart from its card', async () => {
    answers()
    openIpd(nurse)
    fireEvent.click(await screen.findByRole('button', { name: /Sample Patient/ }))
    expect(screen.getByTestId('where').textContent).toBe('/ipd/31?tab=charts&part=medicines')
  })

  it('remembers the view each login chose, and opens at the ward for a doctor only when asked', async () => {
    answers()
    const first = openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    fireEvent.click(screen.getByRole('button', { name: 'Beds' }))
    expect(localStorage.getItem('ipd_view:7')).toBe('beds')
    first.unmount()

    get.mockClear()
    openIpd(doctor)
    await pause(50)
    expect(screen.getByRole('button', { name: 'Ward' })).toBeTruthy()
    expect(asked('/ipd/ward')).toBe(0)
    cleanup()

    openIpd(doctor, '/ipd?view=ward')
    expect(await screen.findByText('Due 10 AM: Inj Sample 1 g')).toBeTruthy()
  })

  it('offers no Ward view to the front desk, which never asks for it', async () => {
    answers()
    openIpd(desk, '/ipd?view=ward')
    await waitFor(() => expect(asked('/ipd/admissions')).toBe(1))
    expect(screen.queryByRole('button', { name: 'Ward' })).toBeNull()
    expect(asked('/ipd/ward')).toBe(0)
  })

  it('reads the ward again when a STAT is written, and stops asking once refused', async () => {
    answers()
    openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await waitFor(() => expect(asked('/ipd/ward')).toBe(2), { timeout: 1500 })

    answers('refused')
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'admitted' }))
    expect(await screen.findByText('The Ward view is for those who write the bedside chart.', undefined, { timeout: 1500 })).toBeTruthy()
    const before = asked('/ipd/ward')
    window.dispatchEvent(new CustomEvent(ARRIVED, { detail: 'stat' }))
    await pause(700)
    expect(asked('/ipd/ward')).toBe(before)
  })

  it('says when nothing is due, and when a bed’s medicines could not be worked out', async () => {
    answers(ward([bed({ due: [], next: '2026-11-29 14:00' }), bed({ admission_id: 32, patient: { id: 6, title: null, name: 'Other Sample', age_label: '40y', gender: 'male', allergies: null }, due: [], failed: true })]))
    openIpd(nurse)
    expect(await screen.findByText('Nothing due now · next at 2 PM')).toBeTruthy()
    expect(screen.getByText('The medicines could not be worked out: open the chart and check by hand.')).toBeTruthy()
  })

  it('calls its button for what is due on every bed', async () => {
    answers()
    openIpd(nurse)
    await screen.findByText('Due 10 AM: Inj Sample 1 g')
    expect(screen.getByRole('button', { name: 'Ward' }).getAttribute('title')).toBe('What is due on every bed')
  })
})

// ---- The nursing checks on the Ward view: the "Show" strip, and each card opening its place ----

const nursing = (over: Partial<WardNursing> = {}): WardNursing => ({
  vitals: { last_at: '2026-11-29 08:00', by: 'Sample Nurse A', due_at: '2026-11-29 12:00', late_from: '2026-11-29 13:00', urgent_from: '2026-11-29 16:00', missing: [], latest_partial: null },
  fall_risk: { band: 'low', total: 15, scored_at: '2026-11-29 08:00', by: 'Sample Nurse B', due_from: '2026-11-30 08:00', urgent_from: '2026-11-30 20:00', occasion: 'daily', why: 'Due again: last scored at 8:00 AM (daily)' },
  handover: null,
  to_take: [],
  failed: { vitals: false, fall_risk: false, handover: false },
  ...over,
})
const someone = (id: number, name: string) => ({ id: 40 + id, title: null, name, age_label: '60y', gender: 'female', allergies: null })
/** At 9:30 AM, inside the 8 AM handover's line: bed 3 with its vitals late and its handover written, bed 4 with its fall risk due and none written. */
const nursingWard = () =>
  ward([
    bed({
      nursing: nursing({
        vitals: { last_at: '2026-11-29 02:10', by: 'Sample Nurse A', due_at: '2026-11-29 06:10', late_from: '2026-11-29 07:10', urgent_from: '2026-11-29 10:10', missing: [], latest_partial: null },
        handover: {
          for: '2026-11-29 08:00',
          opens_at: '2026-11-29 07:00',
          write_until: '2026-11-29 10:00',
          urgent_from: '2026-11-29 08:00',
          until: '2026-11-29 19:00',
          written: [
            { id: 71, kind: 'shift', for: '2026-11-29 08:00', given_by: { id: 3, name: 'Sample Nurse A' }, given_at: '2026-11-29 07:40', taken_by: null, taken_at: null, changed: false, take_from: '2026-11-29 07:40', urgent_from: '2026-11-29 08:30', until: '2026-11-29 19:00' },
          ],
        },
        to_take: [
          { id: 71, kind: 'shift', for: '2026-11-29 08:00', given_by: { id: 3, name: 'Sample Nurse A' }, given_at: '2026-11-29 07:40', taken_by: null, taken_at: null, changed: false, take_from: '2026-11-29 07:40', urgent_from: '2026-11-29 08:30', until: '2026-11-29 19:00' },
        ],
      }),
    }),
    bed({
      admission_id: 32,
      ipd_no: 'IPD-0032',
      bed: { ward: 'General Ward', room: null, bed_no: '4' },
      patient: someone(2, 'Sample Fall Risk'),
      due: [],
      next: '2026-11-29 14:00',
      nursing: nursing({
        fall_risk: { band: 'high', total: 50, scored_at: '2026-11-28 09:00', by: 'Sample Nurse B', due_from: '2026-11-29 09:00', urgent_from: '2026-11-29 20:00', occasion: 'daily', why: 'Due again: last scored yesterday at 9:00 AM (daily)' },
        handover: { for: '2026-11-29 08:00', opens_at: '2026-11-29 07:00', write_until: '2026-11-29 10:00', urgent_from: '2026-11-29 08:00', until: '2026-11-29 19:00', written: [] },
      }),
    }),
  ])

function Address() {
  const at = useLocation()
  return <p data-testid="address">{at.pathname + at.search}</p>
}
const openWard = (address: string) => {
  user = nurse
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route
          path="/ipd"
          element={
            <>
              <Ipd />
              <Address />
            </>
          }
        />
        <Route path="/ipd/:id" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  )
}
const choice = (name: RegExp) => screen.getByRole('button', { name })

describe('the nursing checks on the Ward view', () => {
  it('words each bed’s checks as To do does, with the High fall risk pill', async () => {
    answers(nursingWard())
    openWard('/ipd?view=ward')
    expect(await screen.findByText('Vitals not recorded since 2:10 AM · last by Sample Nurse A')).toBeTruthy()
    expect(screen.getByText('Handover note to take · For the 8 AM handover · given by Sample Nurse A at 7:40 AM')).toBeTruthy()
    expect(screen.getByText('Handover note to write · For the 8 AM handover')).toBeTruthy()
    expect(screen.getByText('Fall risk to assess · Due again: last scored yesterday at 9:00 AM (daily)')).toBeTruthy()
    expect(screen.getByText('High fall risk')).toBeTruthy()
    expect(screen.getByText('Handover 8 AM given')).toBeTruthy()
    // The ward's heading counts its handovers.
    expect(screen.getByText(/2 admitted · handover 1 of 2 written/)).toBeTruthy()
  })

  it('offers a strip of choices with their counts; a choice shows only those beds, is kept in the address, and a card opens its place', async () => {
    answers(nursingWard())
    openWard('/ipd?view=ward')
    await screen.findByText('Vitals not recorded since 2:10 AM · last by Sample Nurse A')
    expect(['All 2', 'Medicines 1', 'Vitals 1', 'Fall risk 1', 'Handover 8 AM 1 of 2 written, 0 taken'].map((name) => choice(new RegExp(`^${name}$`)).getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false'])

    fireEvent.click(choice(/^Fall risk 1$/))
    expect(screen.getByTestId('address').textContent).toBe('/ipd?view=ward&show=fall_risk')
    expect(screen.queryByRole('button', { name: /Sample Patient/ })).toBeNull()
    expect(screen.getByText(/1 of 2 admitted/)).toBeTruthy()
    const card = screen.getByRole('button', { name: /Sample Fall Risk/ })
    expect(card.getAttribute('title')).toBe('Assess the fall risk of IPD-0032')
    fireEvent.click(card)
    expect(screen.getByTestId('where').textContent).toBe('/ipd/32?tab=charts&part=morse&assess=1')
  })

  it('opens at the choice To do’s line names, and back at All shows every bed again', async () => {
    answers(nursingWard())
    openWard('/ipd?view=ward&show=vitals')
    const card = await screen.findByRole('button', { name: /Sample Patient/ })
    expect(screen.queryByRole('button', { name: /Sample Fall Risk/ })).toBeNull()
    expect(choice(/^Vitals 1$/).getAttribute('aria-pressed')).toBe('true')
    expect(card.getAttribute('title')).toBe('Open the TPR and I/O chart of IPD-0031')
    fireEvent.click(choice(/^All 2$/))
    expect(screen.getByTestId('address').textContent).toBe('/ipd?view=ward')
    expect(screen.getByRole('button', { name: /Sample Fall Risk/ })).toBeTruthy()
    // Choosing another view lets go of the Ward view's choice.
    fireEvent.click(choice(/^Vitals 1$/))
    fireEvent.click(screen.getByRole('button', { name: 'Beds' }))
    await waitFor(() => expect(screen.getByTestId('address').textContent).toBe('/ipd'))
  })

  it('opens a card at its most pressing line: the handover to take, after the medicines due', async () => {
    answers(nursingWard())
    openWard('/ipd?view=ward')
    const card = await screen.findByRole('button', { name: /Sample Patient/ })
    // Vitals late (urgent from 10:10), a dose due at 10 AM, and the 8 AM note to take, urgent since 8:30.
    expect(card.getAttribute('title')).toBe('Read the handover note to take of IPD-0031')
    fireEvent.click(card)
    expect(screen.getByTestId('where').textContent).toBe('/ipd/31?tab=notes&note=71')
  })

  it('asks no note to write of one who took a note of that handover on any stay, a patient gone home since included', async () => {
    // The server names the 8 AM handover as taken by this login: the note was a patient's who has left the ward.
    answers({ ...nursingWard(), took: ['2026-11-29 08:00'] })
    openWard('/ipd?view=ward')
    await screen.findByText('Vitals not recorded since 2:10 AM · last by Sample Nurse A')
    expect(screen.queryByText('Handover note to write · For the 8 AM handover')).toBeNull()
    // The rest of the cards stand.
    expect(screen.getByText('Fall risk to assess · Due again: last scored yesterday at 9:00 AM (daily)')).toBeTruthy()
  })

  it('says a nursing check could not be worked out, and lists the bed under that choice', async () => {
    answers(ward([bed({ nursing: nursing({ failed: { vitals: true, fall_risk: false, handover: false } }) })]))
    openWard('/ipd?view=ward')
    expect(await screen.findByText('The nursing checks could not be worked out: open the chart and check by hand.')).toBeTruthy()
    expect(choice(/^Vitals 1$/)).toBeTruthy()
  })
})

describe('the High fall-risk pill on the bed board and the list', () => {
  const admission = (over: Record<string, unknown>) =>
    ({
      id: 31,
      ipd_no: 'IPD-0031',
      status: 'admitted',
      admitted_at: '2026-11-28 18:00',
      discharged_at: null,
      bed: { ward: 'General Ward', room: null, bed_no: '3' },
      patient: { id: 5, uhid: 'P-0005', name: 'Sample Patient', gender: 'female', age_label: '56y' },
      doctor: { id: 3, name: 'Dr Sample Rao' },
      net: 0,
      paid: 0,
      due: 0,
      is_mlc: false,
      fall_risk: { band: 'high', total: 50, scored_at: '2026-11-29 08:00' },
      ...over,
    }) as unknown as Admission
  const board = (cases: Admission[]) =>
    get.mockImplementation((url: string) =>
      Promise.resolve({
        data:
          url === '/ipd/admissions'
            ? cases
            : url === '/ipd/beds'
              ? [{ id: 1, ward: 'General Ward', bed_no: '3', daily_charge: 800, is_active: true, current_admission: { id: 31, ipd_no: 'IPD-0031', admitted_at: '2026-11-28 18:00', patient: { id: 5, name: 'Sample Patient', uhid: 'P-0005' } } }]
              : [],
      }),
    )

  it('shows on a bed taken, on a stay with no bed and in the list’s status, only while admitted and only for High', async () => {
    board([admission({}), admission({ id: 33, ipd_no: 'IPD-0033', bed: null, patient: { id: 7, uhid: 'P-0007', name: 'Sample No Bed', gender: 'male', age_label: '70y' } }), admission({ id: 34, ipd_no: 'IPD-0034', bed: null, fall_risk: { band: 'moderate', total: 30, scored_at: '2026-11-29 08:00' }, patient: { id: 8, uhid: 'P-0008', name: 'Sample Moderate', gender: 'male', age_label: '40y' } })])
    openIpd(desk)
    await screen.findByText('Sample No Bed')
    expect(screen.getAllByText('High fall risk')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'List' }))
    await waitFor(() => expect(screen.getAllByText('High fall risk')).toHaveLength(2))
    // A closed case never shows it.
    cleanup()
    board([admission({ status: 'discharged', discharged_at: '2026-11-29 09:00' })])
    openIpd(desk, '/ipd')
    fireEvent.click(await screen.findByRole('button', { name: 'All' }))
    await waitFor(() => expect(screen.getAllByText('Discharged').length).toBeGreaterThan(0))
    expect(screen.queryByText('High fall risk')).toBeNull()
  })
})
