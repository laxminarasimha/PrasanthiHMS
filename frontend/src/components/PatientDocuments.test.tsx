import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PatientDocuments } from './PatientDocuments'

const get = vi.fn()
vi.mock('../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: vi.fn() },
  fieldErrors: () => ({ _: 'Not saved' }),
}))

afterEach(() => {
  cleanup()
  get.mockReset()
})

const patient = { id: 1, name: 'Sample Patient', title: null, gender: 'female', age_label: '56y', uhid: 'PH000001' }
const desk = { name: 'Sample Desk' }
const doc = (over: Record<string, unknown>) => ({
  id: 1,
  kind: 'medical',
  doc_no: 'MC00001',
  title: 'Medical certificate',
  addressed_to: null,
  issued_on: '2026-11-24',
  cancelled_at: null,
  cancel_reason: null,
  admission_id: null,
  doctor: { id: 4, name: 'Dr Sample Rao' },
  issuer: null,
  canceller: null,
  ...over,
})
const paper = (over: Record<string, unknown>) => doc({ kind: 'declaration', title: 'Declaration by patient / attendant', admission_id: 5, doctor: null, issuer: desk, ...over })

/** The Print link on the row of one document. */
const printOf = async (docNo: string) => within((await screen.findByText(docNo)).closest('tr') as HTMLElement).getByRole('link', { name: 'Print' }).getAttribute('href')

describe('the documents list', () => {
  it('prints a paper in force with its stay’s admission pages, and opens a cancelled one on its own, marked cancelled', async () => {
    get.mockResolvedValue({
      data: [
        paper({ id: 15, doc_no: 'DC00015' }),
        paper({ id: 12, doc_no: 'DC00012', cancelled_at: '2026-11-24 09:30', cancel_reason: 'Wrong insurer', canceller: desk }),
        paper({ id: 13, kind: 'general', doc_no: 'GC00013', title: 'General consent', cancelled_at: '2026-11-24 09:40', cancel_reason: 'Signed by the wrong person', canceller: desk }),
        doc({ id: 7, doc_no: 'MC00007', cancelled_at: '2026-11-24 10:00', cancel_reason: 'Wrong date', canceller: { name: 'Dr Sample Rao' } }),
      ],
    })
    render(<PatientDocuments patient={patient} canIssue />)

    // The pages carry the stay's papers in force: a cancelled paper printed there would show another one.
    expect(await printOf('DC00015')).toBe('/ipd/5/admission-pages/print')
    expect(await printOf('DC00012')).toBe('/documents/12/print')
    expect(await printOf('GC00013')).toBe('/documents/13/print')
    expect(await printOf('MC00007')).toBe('/documents/7/print')
    expect(screen.getByText('Cancelled by Sample Desk: Wrong insurer')).toBeTruthy()
    // Only the paper in force is pointed to the IPD case, where papers are cancelled.
    expect(screen.getAllByText('On the IPD case').length).toBe(1)
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
  })
})
