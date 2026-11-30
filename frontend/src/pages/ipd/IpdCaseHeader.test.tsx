import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskHost } from '../../components/AskHost'
import type { Admission } from '../../types'
import { IpdCase } from './IpdCase'
import type { IpdNotes } from './IpdNotes'
import type { FallRisk } from './nursingTypes'

const get = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  fieldErrors: () => ({ _: 'Something went wrong. Please try again.' }),
  shownOnScreen: { shownOnScreen: true },
}))
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))
// The chart, the notes and the admission papers as the case gives them their props and callbacks: the header, and
// what the case hands them, is what is looked at here, never what they draw or read for themselves.
let tell: ((risk: FallRisk | null) => void) | null = null
let saved: ((admission: Admission) => void) | null = null
let notes: Parameters<typeof IpdNotes>[0] | null = null
vi.mock('./IpdNotes', () => ({
  IpdNotes: (props: Parameters<typeof IpdNotes>[0]) => {
    notes = props
    return <p>The notes</p>
  },
}))
vi.mock('./IpdCharts', () => ({
  IpdCharts: ({ onFallRisk }: { onFallRisk?: (risk: FallRisk | null) => void }) => {
    tell = onFallRisk ?? null
    return <p>The chart</p>
  },
}))
vi.mock('./AdmissionPapersCard', () => ({
  AdmissionPapersCard: ({ onSaved }: { onSaved: (admission: Admission) => void }) => {
    saved = onSaved
    return null
  },
}))

afterEach(() => {
  cleanup()
  get.mockReset()
  tell = null
  saved = null
  notes = null
  vi.restoreAllMocks()
})

const nurse = { id: 9, name: 'Sample Nurse', role: 'nurse', can_ipd: true, can_chart_ipd: true, can_consult: true }
const stay = (over: Partial<Admission> = {}): Admission =>
  ({
    id: 7,
    ipd_no: 'IPD-0007',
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
    patient: { id: 107, uhid: 'PH000007', name: 'Seven Sample', gender: 'female', age: 50, age_label: '50y', title: null, mobile: '9000000000', address: null, city: null, blood_group: null, allergies: 'Sample penicillin' },
    doctor: { id: 3, name: 'Dr Sample Rao' },
    bed: { id: 4, ward: 'General Ward', bed_no: '4' },
    charges: [],
    bills: [],
    payments: [],
    ...over,
  }) as unknown as Admission

const open = (address: string, answer: Admission) => {
  user = nurse
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/ipd/admissions/7' ? answer : url === '/patients/107/health' ? { allergies: null, sections: [] } : [] }))
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route path="/ipd/:id" element={<IpdCase />} />
      </Routes>
      <AskHost />
    </MemoryRouter>,
  )
}
const identity = () => document.querySelector('.case-identity')

describe('whose chart it is, on a phone', () => {
  it('names the bed, the patient and the age on the chart and the notes, as one line, and the name stays one element', async () => {
    open('/ipd/7', stay())
    expect(await screen.findByText('The chart')).toBeTruthy()
    expect(identity()?.firstChild?.textContent).toMatch(/General Ward.*4 · Seven Sample · 50y \/ F$/)
    expect(identity()?.querySelector('.pill.off')?.textContent).toBe('Allergies')
    // The name is still found once, as the case's other screens look for it.
    expect(screen.getByText('Seven Sample')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Notes' }))
    expect(await screen.findByText('The notes')).toBeTruthy()
    expect(identity()).not.toBeNull()
    // The notes are told whether the stay is open, whether this login charts and works on the ward, and who it is.
    expect([notes?.admissionId, notes?.open, notes?.charts, notes?.onWard, notes?.userId]).toEqual([7, true, true, true, 9])

    fireEvent.click(screen.getByRole('button', { name: 'Bill' }))
    expect(identity()).toBeNull()
  })

  it('says when there is no bed yet', async () => {
    open('/ipd/7', stay({ bed: null }))
    await screen.findByText('The chart')
    expect(identity()?.firstChild?.textContent).toBe('No bed · Seven Sample · 50y / F')
  })
})

describe('the High fall risk pill on the case', () => {
  const high = { band: 'high' as const, total: 55, scored_at: '2026-11-29 08:00' }

  it('shows only while the patient is admitted and the latest score is High; no score shows nothing', async () => {
    open('/ipd/7', stay({ fall_risk: high }))
    await screen.findByText('The chart')
    // One wording, on the header and on the line pinned over the tabs, as on the bed board and the Ward view.
    expect(screen.getAllByText('High fall risk').map((pill) => pill.className)).toEqual(['pill off', 'pill off'])
    cleanup()

    for (const answer of [stay({ fall_risk: { ...high, band: 'moderate', total: 30 } }), stay({ fall_risk: null }), stay({ fall_risk: high, status: 'discharged', discharged_at: '2026-11-29 10:00' })]) {
      open('/ipd/7?tab=notes', answer)
      await screen.findByRole('heading', { name: /Seven Sample/ })
      expect(screen.queryByText('High fall risk')).toBeNull()
      cleanup()
    }
  })

  it('shows a score the chart tells of at once, and keeps it over an answer asked before it', async () => {
    open('/ipd/7', stay())
    await screen.findByText('The chart')
    expect(screen.queryByText('High fall risk')).toBeNull()
    act(() => tell!(high))
    expect(screen.getAllByText('High fall risk')).toHaveLength(2)
    // The admission papers' own save, answered with the case as it stood: the score just told stands.
    act(() => saved!(stay({ fall_risk: null })))
    expect(screen.getAllByText('High fall risk')).toHaveLength(2)
    // A later score is told just as well, a removal included.
    act(() => tell!(null))
    expect(screen.queryByText('High fall risk')).toBeNull()
  })
})
