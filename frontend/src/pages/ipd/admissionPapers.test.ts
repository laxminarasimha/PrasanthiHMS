/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createElement as h, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { today } from '../../format'
import type { AdminEntry, Admission, AdmissionPapersState, ConsentWordingSet, Patient } from '../../types'
import { AdmissionPapersCard } from './AdmissionPapersCard'
import { ConsentWordingSetup } from '../ConsentWordingSetup'
import { Ipd } from './Ipd'
import {
  ADDRESS_NEEDED,
  NO_ATTENDANT,
  NO_PAY,
  addressMissing,
  attendantFields,
  attendantOf,
  billToOffer,
  changedOnly,
  consentBody,
  consentSummary,
  declarationBody,
  declarationSummary,
  papersStatus,
  relationParts,
  relationValue,
  representativeFromAttendant,
  sameAddressAnswer,
  signerFrom,
} from './admissionPapers'

const get = vi.fn()
const post = vi.fn()
const put = vi.fn()
vi.mock('../../api', () => ({
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), put: (...args: unknown[]) => put(...args), delete: vi.fn() },
  // As the real one: the first message of each field, or one message for the whole form.
  fieldErrors: (err: { response?: { data?: { errors?: Record<string, string[]>; message?: string } } }) =>
    err.response?.data?.errors ? Object.fromEntries(Object.entries(err.response.data.errors).map(([k, v]) => [k, v[0]])) : { _: err.response?.data?.message ?? 'Something went wrong. Please try again.' },
  shownOnScreen: { shownOnScreen: true },
}))
let user: Record<string, unknown> = {}
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))

afterEach(() => {
  cleanup()
  get.mockReset()
  post.mockReset()
  put.mockReset()
})

const payer = (id: number, name: string, is_active = true): AdminEntry => ({ id, kind: 'payer', name, details: null, is_active })
const refused = (errors: Record<string, string>) => Promise.reject({ response: { status: 422, data: { message: 'Not saved', errors: Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, [v]])) } } })

describe('what the payment chips send', () => {
  it('sends nothing when no chip was chosen, and only the name that goes with the chip chosen', () => {
    expect(declarationBody(NO_PAY)).toBeNull()
    expect(declarationBody({ payment: 'direct', name: 'Sample Co', policy_copy: true })).toEqual({ payment: 'direct', insurer: null, company: null, policy_copy: null, language: 'en' })
    expect(declarationBody({ payment: 'company', name: '  Sample Works  ', policy_copy: true })).toEqual({ payment: 'company', insurer: null, company: 'Sample Works', policy_copy: null, language: 'en' })
    expect(declarationBody({ payment: 'insurance', name: ' Sample Insurance Co ', policy_copy: false }, 'te')).toEqual({ payment: 'insurance', insurer: 'Sample Insurance Co', company: null, policy_copy: false, language: 'te' })
    expect(declarationBody({ payment: 'insurance', name: ' ', policy_copy: true })?.insurer).toBeNull()
  })

  it('offers the payer typed for Bill to, but not when it already settles the bill, nor for the patient’s own payment', () => {
    const payers = [payer(3, 'Sample Insurance Co'), payer(4, 'Sample Old Payer', false)]
    const insurance = { payment: 'insurance' as const, name: 'sample insurance co ', policy_copy: true }
    expect(billToOffer(payers, insurance, '')?.id).toBe(3)
    expect(billToOffer(payers, { ...insurance, name: 'SampleInsurance  Co' }, null)?.id).toBe(3)
    expect(billToOffer(payers, insurance, 3)).toBeNull()
    expect(billToOffer(payers, insurance, '3')).toBeNull()
    expect(billToOffer(payers, { ...insurance, payment: 'direct' }, '')).toBeNull()
    expect(billToOffer(payers, { ...insurance, name: 'Another Insurer' }, '')).toBeNull()
    expect(billToOffer(payers, { ...insurance, name: 'Sample Old Payer' }, '')).toBeNull()
    expect(billToOffer(payers, { payment: 'company', name: 'Sample Insurance Co', policy_copy: false }, '')?.id).toBe(3)
  })
})

describe('the attendant and the person signing for the patient', () => {
  it('keeps a relation from the list as its chip, and one typed for "Other" as typed', () => {
    expect(relationParts('Son')).toEqual({ chip: 'Son', other: '' })
    expect(relationValue(relationParts('Son'))).toBe('Son')
    expect(relationParts('Uncle')).toEqual({ chip: 'Other', other: 'Uncle' })
    expect(relationValue(relationParts('Uncle'))).toBe('Uncle')
    expect(relationValue({ chip: 'Other', other: '  ' })).toBe('Other')
    expect(relationValue({ chip: '', other: 'Uncle' })).toBeNull()
    expect(relationParts(null)).toEqual({ chip: '', other: '' })
  })

  it('keeps "Lives at the patient’s address" as the answer given, and never takes a stay nobody was asked about as living there', () => {
    const son = { attendant_name: 'Sample Son', attendant_phone: '9000000002', attendant_relation: 'Son', attendant_address: null }
    // Admitted before the question was asked: nothing on the stay says where the attendant lives.
    const notAsked = attendantOf(son)
    expect(notAsked.sameAddress).toBeNull()
    expect(attendantOf({ ...son, attendant_same_address: null }).sameAddress).toBeNull()
    expect(sameAddressAnswer(notAsked)).toBeNull()
    // Not asked is not refused: the "Not asked yet" note and the blank on the pages ask for it, and other details still save.
    expect(addressMissing(notAsked)).toBe(false)

    const ticked = attendantOf({ ...son, attendant_same_address: true })
    expect(ticked.sameAddress).toBe(true)
    expect(sameAddressAnswer(ticked)).toBe(true)
    expect(addressMissing(ticked)).toBe(false)
    expect(attendantFields({ ...ticked, address: 'Typed then ticked again' }).attendant_address).toBe('')

    const elsewhere = { ...ticked, sameAddress: false, address: ' Sample Lane ' }
    expect(attendantFields(elsewhere)).toEqual({ attendant_name: 'Sample Son', attendant_phone: '9000000002', attendant_relation: 'Son', attendant_address: 'Sample Lane' })
    expect(sameAddressAnswer(elsewhere)).toBe(false)
    expect(addressMissing(elsewhere)).toBe(false)
    // Unticked with nothing written is neither answer: it is asked for before anything is sent.
    expect(addressMissing({ ...elsewhere, address: ' ' })).toBe(true)
    // An address of their own answers it, whatever was kept beside it.
    expect(attendantOf({ ...son, attendant_address: 'Sample Lane', attendant_same_address: null }).sameAddress).toBe(false)
    expect(sameAddressAnswer({ ...notAsked, address: 'Sample Lane' })).toBe(false)

    // With nobody named there is nobody to ask about.
    expect(sameAddressAnswer(NO_ATTENDANT)).toBeNull()
    expect(addressMissing({ ...NO_ATTENDANT, sameAddress: false })).toBe(false)
    expect(sameAddressAnswer({ ...NO_ATTENDANT, name: 'Sample Son' })).toBe(true)
  })

  it('offers the attendant as the person signing only when there is one, without guessing their age or sex', () => {
    expect(representativeFromAttendant({ attendant_name: ' ', attendant_phone: null, attendant_relation: null, attendant_address: null })).toBeNull()
    expect(representativeFromAttendant({ attendant_name: 'Sample Son', attendant_phone: '9000000002', attendant_relation: 'Son', attendant_address: '' })).toEqual({ name: 'Sample Son', relation: 'Son', age: null, gender: null, address: null, phone: '9000000002' })
  })

  it('sends the person signing only when someone signs for the patient', () => {
    const patient = { ...signerFrom(null, 'Sample Desk'), signer: 'patient' as const, name: 'Left over' }
    expect(consentBody(patient, 'en', '2026-11-24')).toEqual({ signer: 'patient', explained_by: 'Sample Desk', language: 'en', issued_on: '2026-11-24' })
    const someone = { ...signerFrom(null, ' Sample Desk '), signer: 'representative' as const, name: ' Sample Son ', relation: { chip: 'Other', other: 'Nephew' }, age: '34', gender: 'male' as const }
    expect(consentBody(someone, 'en', '2026-11-24').representative).toEqual({ name: 'Sample Son', relation: 'Nephew', age: 34, gender: 'male', address: null, phone: null })
    expect(consentBody(someone, 'en', '2026-11-24').explained_by).toBe('Sample Desk')
  })
})

describe('where the papers stand', () => {
  it('is unsigned, signed, or changed since signing', () => {
    expect(papersStatus({ signed_at: null, changed_since_signing: [] })).toBe('unsigned')
    expect(papersStatus({ signed_at: '2026-11-24 11:00', changed_since_signing: [] })).toBe('signed')
    expect(papersStatus({ signed_at: '2026-11-24 11:00', changed_since_signing: ['Attendant'] })).toBe('changed')
  })

  it('sends only the boxes that changed, an emptied box as nothing recorded', () => {
    expect(changedOnly({ a: 'Same', b: 'Old', c: 'Gone', d: '' }, { a: ' Same ', b: 'New ', c: ' ', d: '' })).toEqual({ b: 'New', c: null })
    expect(changedOnly({}, { mother_name: 'Sample Mother' })).toEqual({ mother_name: 'Sample Mother' })
  })

  it('says each paper in a line', () => {
    expect(declarationSummary({ answers: { payment: 'insurance', insurer: 'Sample Insurance Co', company: null, policy_copy: false } })).toBe('Insurance: Sample Insurance Co · policy copy not yet received')
    expect(declarationSummary({ answers: { payment: 'company', insurer: null, company: 'Sample Works', policy_copy: null } })).toBe('Company credit: Sample Works')
    expect(declarationSummary({ answers: { payment: 'direct', insurer: null, company: null, policy_copy: null } })).toBe('Paying ourselves')
    expect(declarationSummary({ answers: null })).toBe('Nothing chosen')
    expect(consentSummary({ answers: { signer: 'representative', representative: { name: 'Sample Son', relation: 'Son', age: null, gender: null, address: null, phone: null }, explained_by: 'Sample Desk', explained_by_id: 2 } })).toBe(
      'Explained by Sample Desk · signed by Sample Son (Son) for the patient',
    )
    expect(consentSummary({ answers: { signer: 'patient', representative: null, explained_by: 'Sample Desk', explained_by_id: null } })).toBe('Explained by Sample Desk · signed by the patient')
  })
})

describe('the new screens', () => {
  it('write no Telugu: the hospital enters its own', () => {
    const src = join(__dirname, '..', '..')
    const files = [
      'components/ChoiceChips.tsx',
      'components/PatientParticulars.tsx',
      'patientDetails.ts',
      'pages/ConsentWordingSetup.tsx',
      'pages/ipd/admissionPapers.ts',
      'pages/ipd/AdmissionFields.tsx',
      'pages/ipd/AdmissionPapersCard.tsx',
      'pages/ipd/Ipd.tsx',
      'pages/ipd/IpdCase.tsx',
      'pages/Patients.tsx',
      'pages/PatientDashboard.tsx',
      'pages/Admin.tsx',
      'components/PatientDocuments.tsx',
      'notices.ts',
    ]
    const telugu = files.filter((f) => /[ఀ-౿]/.test(readFileSync(join(src, f), 'utf8')))
    expect(telugu).toEqual([])
  })

  it('print the admission pages on white paper to the foot of the last sheet, with no grey band below them', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // Each "@media print { … }" block, inner braces and all.
    const blocks: string[] = []
    for (const m of css.matchAll(/@media print\s*\{/g)) {
      let depth = 1
      let i = (m.index ?? 0) + m[0].length
      const from = i
      for (; i < css.length && depth > 0; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0
      blocks.push(css.slice(from, i - 1))
    }
    const rules = blocks.flatMap((b) => [...b.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((r) => ({ selectors: r[1].split(',').map((s) => s.trim()), body: r[2] })))
    expect(rules.length).toBeGreaterThan(10)
    // What shows below the end of the last sheet is the page's own background (the root's), not the body's.
    const white = rules.filter((r) => r.selectors.includes(':root') && /(^|;)\s*background(-color)?\s*:\s*(#fff|#ffffff|white)\s*(;|$)/i.test(r.body.trim()))
    expect(white.length).toBe(1)
  })
})

// ---- The admission papers card on the case page ----

const papers = (over: Partial<AdmissionPapersState> = {}): AdmissionPapersState => ({
  declaration: null,
  general: null,
  blank: {},
  cancelled: [],
  missing: [
    { key: 'mother_name', label: 'Mother’s name', where: 'patient' },
    { key: 'religion', label: 'Religion', where: 'patient' },
  ],
  printed_at: null,
  printed_by: null,
  signed_at: null,
  signed_by: null,
  changed_since_signing: [],
  wording: { declaration: { checked: false, te_ready: false }, general: { checked: true, te_ready: false } },
  ...over,
})
const stay = (over: Partial<Admission> = {}): Admission => ({
  id: 5,
  ipd_no: 'IP00005',
  status: 'admitted',
  admitted_at: '2026-11-24 09:00',
  discharged_at: null,
  reason: null,
  attendant_name: 'Sample Son',
  attendant_phone: '9000000002',
  attendant_relation: 'Son',
  attendant_address: null,
  // Admitted with "Lives at the patient's address" ticked. A stay from before it was asked has null here.
  attendant_same_address: true,
  department: null,
  referred_by: null,
  is_mlc: null,
  discharge_summary: null,
  bill_approved_at: null,
  payer: null,
  total: 0,
  discount: 0,
  net: 0,
  paid: 0,
  due: 0,
  patient: { id: 1, uhid: 'PH000001', name: 'Sample Patient', gender: 'female', age: 56, age_label: '56y', title: null, mobile: '9000000001', address: 'Sample Street', city: 'Sample Town', blood_group: null, pincode: null, referred_by: 'Dr Sample Referrer' },
  doctor: { id: 4, name: 'Dr Sample Rao', department: 'General Medicine' },
  bed: null,
  papers: papers(),
  ...over,
})
const declared = {
  id: 12,
  doc_no: 'DC00012',
  kind: 'declaration' as const,
  title: 'Declaration by patient / attendant',
  language: 'en' as const,
  issued_on: '2026-11-24',
  created_at: '2026-11-24T09:05:00Z',
  issuer: { id: 2, name: 'Sample Desk' },
  details: {
    v: 1 as const,
    title: 'Declaration by patient / attendant',
    answers: { payment: 'insurance' as const, insurer: 'Sample Insurance Co', company: null, policy_copy: true },
    lines: [],
    note: '',
    closing: '',
    staff: { name: 'Sample Desk', employee_no: null },
    issued_at: '2026-11-24 09:05',
    wording_checked: false,
  },
}

const showCard = (admission: Admission, over: { canEdit?: boolean; canSetup?: boolean } = {}) => {
  const onSaved = vi.fn()
  get.mockImplementation((url: string) => Promise.resolve({ data: url === '/admin-lists/payer' ? [payer(3, 'Sample Insurance Co')] : [] }))
  const view = render(h(MemoryRouter, null, h(AdmissionPapersCard, { admission, canEdit: over.canEdit ?? true, canSetup: over.canSetup ?? false, userName: 'Sample Desk', onSaved })))
  return { onSaved, view }
}
/** The card on a page that keeps the case it is sent back, as the IPD case page does. */
const showHeldCard = (first: Admission) => {
  const onSaved = vi.fn()
  function Held() {
    const [admission, setAdmission] = useState(first)
    const keep = (next: Admission) => {
      onSaved(next)
      setAdmission(next)
    }
    return h(AdmissionPapersCard, { admission, canEdit: true, canSetup: false, userName: 'Sample Desk', onSaved: keep })
  }
  render(h(MemoryRouter, null, h(Held)))
  return { onSaved }
}
const dialog = () => screen.getByRole('dialog')
const button = (name: string | RegExp, within_: HTMLElement = document.body) => within(within_).getByRole('button', { name })

describe('the admission papers card', () => {
  it('records the payment declaration from the chips, and never sets who pays the bill by itself', async () => {
    const saved = stay({ papers: papers({ declaration: declared }) })
    post.mockResolvedValue({ data: saved })
    const { onSaved } = showCard(stay())
    expect(screen.getByText('Blank on the admission pages: Mother’s name, Religion.')).toBeTruthy()
    expect(screen.getByText(/^Wording not checked yet/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Check it in Setup' })).toBeNull()

    fireEvent.click(button('Record'))
    expect(within(dialog()).getByRole('heading', { name: 'Payment declaration' })).toBeTruthy()
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin-lists/payer'))
    fireEvent.click(button('Insurance', dialog()))
    fireEvent.change(within(dialog()).getByLabelText(/^Insurance company or TPA/), { target: { value: 'sample insurance co ' } })
    expect(await within(dialog()).findByRole('button', { name: 'Bill to Sample Insurance Co? · Use' })).toBeTruthy()
    fireEvent.click(within(dialog()).getByLabelText('Policy copy received'))
    fireEvent.click(button('Record', dialog()))

    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/papers/declaration', { payment: 'insurance', insurer: 'sample insurance co', company: null, policy_copy: true, language: 'en', issued_on: today() }))
    expect(put).not.toHaveBeenCalled()
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('Payment declaration recorded.')).toBeTruthy()
  })

  it('makes the typed payer the Bill to only when that is pressed, and keeps the declaration open', async () => {
    put.mockResolvedValue({ data: stay({ payer: { id: 3, name: 'Sample Insurance Co' } }) })
    const { onSaved } = showCard(stay())
    fireEvent.click(button('Record'))
    await waitFor(() => expect(get).toHaveBeenCalledWith('/admin-lists/payer'))
    fireEvent.click(button('Company credit', dialog()))
    fireEvent.change(within(dialog()).getByLabelText(/^Company name/), { target: { value: 'Sample Insurance Co' } })
    fireEvent.click(await within(dialog()).findByRole('button', { name: 'Bill to Sample Insurance Co? · Use' }))

    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/5', { payer_id: 3 }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(within(dialog()).getByText(/Bill to changed\. The declaration is not recorded until you press Record\./)).toBeTruthy()
    expect(post).not.toHaveBeenCalled()
  })

  it('asks for the name before sending, and keeps a refusal inside its own window', async () => {
    post.mockImplementation(() => refused({ kind: 'This stay already has a declaration by patient / attendant, DC00012. Cancel it, with the reason, to record it again.' }))
    const { onSaved } = showCard(stay())
    fireEvent.click(button('Record'))
    fireEvent.click(button('Record', dialog()))
    expect(within(dialog()).getAllByText('Choose how the bill will be paid.').length).toBeGreaterThan(0)
    fireEvent.click(button('Company credit', dialog()))
    fireEvent.click(button('Record', dialog()))
    expect(within(dialog()).getAllByText('Name the company the patient is on credit with.').length).toBeGreaterThan(0)
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(button('Paying ourselves', dialog()))
    fireEvent.click(button('Record', dialog()))
    expect(await within(dialog()).findByText(/This stay already has a declaration/)).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('asks for a reason only when an MLC answer already given is changed', async () => {
    post.mockResolvedValue({ data: stay({ is_mlc: true }) })
    const first = showCard(stay())
    expect(screen.getByText('Not marked yet')).toBeTruthy()
    fireEvent.click(button('Yes'))
    expect(within(dialog()).getByRole('heading', { name: 'Mark as MLC' })).toBeTruthy()
    expect(within(dialog()).queryByLabelText(/Why it is being changed/)).toBeNull()
    fireEvent.click(button('Mark as MLC', dialog()))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/mlc', { is_mlc: true }))
    first.view.unmount()

    post.mockReset()
    post.mockResolvedValue({ data: stay({ is_mlc: false }) })
    showCard(stay({ is_mlc: true, mlc_changed_at: '2026-11-24 10:00', mlc_change_reason: 'Sample first reason', mlc_changer: { id: 2, name: 'Sample Desk' } }))
    expect(screen.getByText(/^Changed by Sample Desk, 24 Nov 2026, 10:00 AM: Sample first reason/)).toBeTruthy()
    expect(button('Yes').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button('No'))
    expect(within(dialog()).getByRole('heading', { name: 'Change the MLC mark' })).toBeTruthy()
    const mark = button('Mark as not MLC', dialog()) as HTMLButtonElement
    expect(mark.disabled).toBe(true)
    fireEvent.change(within(dialog()).getByLabelText(/Why it is being changed/), { target: { value: 'Sample police note' } })
    expect(mark.disabled).toBe(false)
    fireEvent.click(mark)
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/mlc', { is_mlc: false, reason: 'Sample police note' }))
  })

  const markedByNurse = { mlc_changed_at: '2026-11-24 10:00', mlc_changer: { id: 3, name: 'Sample Nurse' } }
  const caseNow = (now: Admission) => get.mockImplementation((url: string) => Promise.resolve({ data: url === '/ipd/admissions/5' ? now : [] }))

  it('reads the case again when an MLC answer is refused, and asks for the reason once another desk has marked it the other way', async () => {
    post.mockImplementationOnce(() => refused({ reason: 'Say why the MLC mark is being changed.' }))
    caseNow(stay({ is_mlc: false, ...markedByNurse }))
    const { onSaved } = showHeldCard(stay())
    fireEvent.click(button('Yes'))
    expect(within(dialog()).getByRole('heading', { name: 'Mark as MLC' })).toBeTruthy()
    fireEvent.click(button('Mark as MLC', dialog()))

    // Shown as it is now: marked not MLC at the other desk, so this is a change, and the reason box is there.
    expect(await within(dialog()).findByRole('heading', { name: 'Change the MLC mark' })).toBeTruthy()
    expect(get).toHaveBeenCalledWith('/ipd/admissions/5')
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(within(dialog()).getByText('Marked not MLC now. Changing it to MLC needs a reason, which is kept in the record.')).toBeTruthy()
    expect(within(dialog()).queryByText('Say why the MLC mark is being changed.')).toBeNull()
    expect(screen.queryByText('Not marked yet')).toBeNull()

    post.mockResolvedValue({ data: stay({ is_mlc: true, ...markedByNurse }) })
    fireEvent.change(within(dialog()).getByLabelText(/Why it is being changed/), { target: { value: 'Sample police intimation' } })
    fireEvent.click(button('Mark as MLC', dialog()))
    await waitFor(() => expect(post).toHaveBeenLastCalledWith('/ipd/admissions/5/mlc', { is_mlc: true, reason: 'Sample police intimation' }))
  })

  it('closes the MLC window, saying by whom, when another desk has already given the same answer', async () => {
    post.mockImplementation(() => refused({ is_mlc: 'This case is already marked MLC.' }))
    caseNow(stay({ is_mlc: true, ...markedByNurse }))
    showHeldCard(stay())
    fireEvent.click(button('Yes'))
    fireEvent.click(button('Mark as MLC', dialog()))

    expect(await screen.findByText('Already marked MLC by Sample Nurse.')).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button('Yes').getAttribute('aria-pressed')).toBe('true')
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('keeps an MLC refusal on screen when the case reads the same as before', async () => {
    post.mockImplementation(() => Promise.reject({ response: { status: 403, data: { message: 'This action is unauthorized.' } } }))
    caseNow(stay())
    const { onSaved } = showHeldCard(stay())
    fireEvent.click(button('No'))
    fireEvent.click(button('Mark as not MLC', dialog()))

    expect(await within(dialog()).findByText('This action is unauthorized.')).toBeTruthy()
    await waitFor(() => expect(get).toHaveBeenCalledWith('/ipd/admissions/5'))
    expect(within(dialog()).getByRole('heading', { name: 'Mark as not MLC' })).toBeTruthy()
    expect(within(dialog()).getByText('This action is unauthorized.')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('shows a refused ID number under its own box, and never leaves an earlier “saved” beside the refusal', async () => {
    put.mockResolvedValueOnce({ data: stay({ gst_no: '36SAMPLE0000Z1' }) })
    const { onSaved } = showHeldCard(stay())
    fireEvent.change(screen.getByLabelText('GST number'), { target: { value: '36SAMPLE0000Z1' } })
    fireEvent.click(button('Save details'))
    expect(await screen.findByText('Case details saved.')).toBeTruthy()

    put.mockImplementationOnce(() => refused({ aadhaar_no: 'An Aadhaar number has 12 digits.' }))
    fireEvent.change(screen.getByLabelText('Aadhaar number'), { target: { value: '1234 5678 90' } })
    fireEvent.click(button('Save details'))
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/ipd/admissions/5', { aadhaar_no: '1234 5678 90', gst_no: '36SAMPLE0000Z1' }))

    const aadhaar = (await screen.findByLabelText(/^Aadhaar number/)) as HTMLInputElement
    await waitFor(() => expect(aadhaar.getAttribute('aria-invalid')).toBe('true'))
    expect(within(aadhaar.closest('label') as HTMLElement).getByText('An Aadhaar number has 12 digits.')).toBeTruthy()
    expect(screen.queryByText('Case details saved.')).toBeNull()
    // The number typed stays, to be put right.
    expect(aadhaar.value).toBe('1234 5678 90')
    expect(onSaved).toHaveBeenCalledTimes(1)

    // Typed again, the old reason goes.
    fireEvent.change(aadhaar, { target: { value: '123456789012' } })
    expect(screen.queryByText('An Aadhaar number has 12 digits.')).toBeNull()
  })

  it('shows a save of the ID numbers that went wrong under the form, also where the papers are not shown', async () => {
    put.mockImplementation(() => Promise.reject({ response: { status: 500, data: { message: 'Server Error' } } }))
    showCard(stay({ papers: null }))
    expect(screen.getByRole('heading', { name: 'Case details' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Aadhaar number'), { target: { value: '123456789012' } })
    fireEvent.click(button('Save details'))

    const line = await screen.findByText('Server Error')
    expect(line.className).toContain('form-error')
    expect(line.closest('form')).toBeTruthy()
    expect(screen.queryByText('Case details saved.')).toBeNull()
  })

  it('marks the pages signed and filed after saying what is not on the record, and names what changed after signing', async () => {
    post.mockResolvedValue({ data: stay() })
    const first = showCard(stay())
    fireEvent.click(button('Signed and filed'))
    expect(within(dialog()).getByText('Not on the record yet: the payment declaration and the general consent. Mark the pages signed and filed anyway?')).toBeTruthy()
    fireEvent.click(button('Mark it anyway', dialog()))
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/papers/signed', { signed: true }))
    first.view.unmount()

    post.mockReset()
    post.mockResolvedValue({ data: stay() })
    showCard(stay({ papers: papers({ signed_at: '2026-11-24 11:30', signed_by: { id: 2, name: 'Sample Desk' }, changed_since_signing: ['Attendant', 'MLC'] }) }))
    expect(screen.getByText('Changed after signing (Attendant, MLC): print again, have it signed, then mark it again.')).toBeTruthy()
    expect(button('Signed and filed again')).toBeTruthy()
    fireEvent.click(button('Take back'))
    const take = button('Take back', dialog()) as HTMLButtonElement
    expect(take.disabled).toBe(true)
    fireEvent.change(within(dialog()).getByLabelText(/Why the mark is being taken back/), { target: { value: 'Pressed on the wrong case' } })
    fireEvent.click(take)
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/papers/signed', { signed: false, reason: 'Pressed on the wrong case' }))
  })

  it('fills in the blanks, sending only what changed: the patient’s part and the stay’s apart', async () => {
    put.mockResolvedValue({ data: stay() })
    showCard(stay())
    fireEvent.click(button('Fill in'))
    const save = button('Save', dialog()) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    fireEvent.change(within(dialog()).getByLabelText('Mother’s name'), { target: { value: 'Sample Mother' } })
    expect(save.disabled).toBe(false)
    fireEvent.click(button('Other', dialog()))
    fireEvent.change(within(dialog()).getByLabelText('Relation'), { target: { value: 'Nephew' } })
    fireEvent.click(within(dialog()).getByLabelText(/^Lives at the patient’s address/))
    fireEvent.change(within(dialog()).getByLabelText('Attendant’s address'), { target: { value: 'Sample Lane' } })
    // Who referred the patient is offered from their record, and taken only when pressed.
    fireEvent.click(button('From the patient’s record: Dr Sample Referrer · Use', dialog()))
    fireEvent.click(save)

    await waitFor(() =>
      expect(put).toHaveBeenCalledWith('/ipd/admissions/5/particulars', {
        patient: { mother_name: 'Sample Mother' },
        stay: { attendant_relation: 'Nephew', attendant_address: 'Sample Lane', attendant_same_address: false, referred_by: 'Dr Sample Referrer' },
      }),
    )
  })

  it('asks where the attendant lives on a stay nobody was asked about, without holding up other details, and sends the answer itself', async () => {
    put.mockResolvedValue({ data: stay() })
    showCard(stay({ attendant_same_address: null }))
    fireEvent.click(button('Fill in'))
    const box = within(dialog()).getByLabelText(/^Lives at the patient’s address/) as HTMLInputElement
    expect(box.checked).toBe(false)
    expect(within(dialog()).getByText('Not asked yet')).toBeTruthy()

    // Another detail saves on its own: the address question stays open, and nothing about it is sent.
    fireEvent.change(within(dialog()).getByLabelText('Mother’s name'), { target: { value: 'Sample Mother' } })
    fireEvent.click(button('Save', dialog()))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/5/particulars', { patient: { mother_name: 'Sample Mother' } }))
    expect(screen.queryByText(ADDRESS_NEEDED)).toBeNull()

    // Ticked later, the answer itself is sent.
    put.mockClear()
    fireEvent.click(button('Fill in'))
    fireEvent.click(within(dialog()).getByLabelText(/^Lives at the patient’s address/))
    expect(within(dialog()).queryByText('Not asked yet')).toBeNull()
    fireEvent.click(button('Save', dialog()))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/5/particulars', { stay: { attendant_same_address: true } }))
  })

  it('never sends an unticked box with no address, nor an emptied address, as the patient’s address', async () => {
    put.mockResolvedValue({ data: stay() })
    const filled = papers({ missing: [] })
    const first = showCard(stay({ papers: filled }))
    fireEvent.click(button('Change'))
    // Unticked with nothing written: Save is pressable, and says what is needed.
    fireEvent.click(within(dialog()).getByLabelText(/^Lives at the patient’s address/))
    const save = button('Save', dialog()) as HTMLButtonElement
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    expect(within(dialog()).getAllByText(ADDRESS_NEEDED).length).toBe(2)
    expect(put).not.toHaveBeenCalled()
    first.view.unmount()

    // An address of their own, emptied while the box stays unticked.
    showCard(stay({ attendant_address: 'Sample Wrong Lane', attendant_same_address: false, papers: filled }))
    fireEvent.click(button('Change'))
    expect((within(dialog()).getByLabelText(/^Lives at the patient’s address/) as HTMLInputElement).checked).toBe(false)
    fireEvent.change(within(dialog()).getByLabelText('Attendant’s address'), { target: { value: ' ' } })
    fireEvent.click(button('Save', dialog()))
    expect(within(dialog()).getAllByText(ADDRESS_NEEDED).length).toBe(2)
    expect(put).not.toHaveBeenCalled()

    // Ticked instead: the address goes, and the answer with it.
    fireEvent.click(within(dialog()).getByLabelText(/^Lives at the patient’s address/))
    fireEvent.click(button('Save', dialog()))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/ipd/admissions/5/particulars', { stay: { attendant_address: null, attendant_same_address: true } }))
  })

  it('issues the general consent, filling in the attendant as the signer only when asked', async () => {
    post.mockResolvedValue({ data: stay() })
    showCard(stay())
    fireEvent.click(button('Issue'))
    expect((within(dialog()).getByLabelText(/^Explained by/) as HTMLInputElement).value).toBe('Sample Desk')
    fireEvent.click(button('Issue', dialog()))
    expect(within(dialog()).getAllByText('Say who signs: the patient, or someone for the patient.').length).toBeGreaterThan(0)
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(button('Someone for the patient', dialog()))
    expect((within(dialog()).getByLabelText(/^Their name/) as HTMLInputElement).value).toBe('')
    fireEvent.click(button('Use the attendant: Sample Son (Son)', dialog()))
    expect((within(dialog()).getByLabelText(/^Their name/) as HTMLInputElement).value).toBe('Sample Son')
    expect(button('Son', dialog()).getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(within(dialog()).getByLabelText('Age'), { target: { value: '34' } })
    fireEvent.click(button('Issue', dialog()))

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/ipd/admissions/5/papers/general', {
        signer: 'representative',
        explained_by: 'Sample Desk',
        language: 'en',
        issued_on: today(),
        representative: { name: 'Sample Son', relation: 'Son', age: 34, gender: null, address: null, phone: '9000000002' },
      }),
    )
  })

  it('cancels a paper with the reason, and lists the cancelled ones under their part', async () => {
    post.mockResolvedValue({ data: stay() })
    showCard(
      stay({
        papers: papers({ declaration: declared, cancelled: [{ id: 7, doc_no: 'DC00007', kind: 'declaration', cancel_reason: 'Wrong insurer', cancelled_at: '2026-11-24 09:01', canceller: { id: 2, name: 'Sample Desk' } }] }),
      }),
    )
    expect(screen.getByText('DC00012')).toBeTruthy()
    expect(screen.getByText(/Insurance: Sample Insurance Co · policy copy received/)).toBeTruthy()
    // The cancelled paper's number opens it as it was issued, marked cancelled: never the stay's admission pages.
    const old = screen.getByRole('link', { name: 'DC00007' })
    expect(old.getAttribute('href')).toBe('/documents/7/print')
    expect(old.closest('small')?.textContent).toBe('DC00007 cancelled by Sample Desk, 24 Nov 2026: Wrong insurer')

    fireEvent.click(button('Cancel'))
    expect(within(dialog()).getByRole('heading', { name: 'Cancel DC00012' })).toBeTruthy()
    const cancel = button('Cancel the paper', dialog()) as HTMLButtonElement
    expect(cancel.disabled).toBe(true)
    fireEvent.change(within(dialog()).getByLabelText(/Why it is being cancelled/), { target: { value: 'Signed by the wrong person' } })
    fireEvent.click(cancel)
    await waitFor(() => expect(post).toHaveBeenCalledWith('/ipd/admissions/5/papers/12/cancel', { reason: 'Signed by the wrong person' }))
  })

  it('shows those who only read the papers without a button, and the GST number as text', () => {
    showCard(stay({ gst_no: '36SAMPLE0000Z1', papers: papers({ printed_at: '2026-11-24 10:15', printed_by: { id: 2, name: 'Sample Desk' } }) }), { canEdit: false })
    for (const name of ['Record', 'Issue', 'Fill in', 'Signed and filed', 'Yes', 'No']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getByRole('link', { name: 'Print admission pages' }).getAttribute('href')).toBe('/ipd/5/admission-pages/print')
    expect(screen.getByText('Printed 24 Nov 2026, 10:15 AM by Sample Desk')).toBeTruthy()
    expect(screen.getByText('GST number: 36SAMPLE0000Z1')).toBeTruthy()
    expect(screen.getByText('Not marked yet')).toBeTruthy()
  })

  it('links those who set up the hospital to the wording to check, and hides the papers from those not sent them', () => {
    const first = showCard(stay(), { canSetup: true })
    expect(screen.getByRole('link', { name: 'Check it in Setup' }).getAttribute('href')).toBe('/admin?tab=wording')
    first.view.unmount()

    const hidden = showCard(stay({ papers: null }), { canEdit: false })
    expect(hidden.view.container.textContent).toBe('')
    hidden.view.unmount()

    showCard(stay({ papers: null, gst_no: '36SAMPLE0000Z1' }), { canEdit: false })
    expect(screen.queryByRole('heading', { name: 'Admission papers' })).toBeNull()
    expect(screen.getByText('GST number: 36SAMPLE0000Z1')).toBeTruthy()
  })
})

// ---- The admit pop-up ----

describe('admitting a patient', () => {
  const patient = { id: 1, uhid: 'PH000001', name: 'Sample Patient', gender: 'female', age: 56, age_label: '56y', title: null, mobile: '9000000001' } as unknown as Patient
  const answers: Record<string, unknown> = {
    '/ipd/admissions': [],
    '/ipd/beds': [{ id: 8, ward: 'General Ward', room: '12', bed_no: '3', daily_charge: 1500, day_care_charge: null, is_active: true, current_admission: null }],
    '/ipd/advised': [],
    '/admin-lists/payer': [payer(3, 'Sample Insurance Co')],
    '/admin-lists/department': [{ id: 1, kind: 'department', name: 'Orthopaedics', details: null, is_active: true }],
    '/doctors': [{ id: 4, name: 'Dr Sample Rao', department: 'General Medicine' }],
    '/consent-wording': { declaration: { te_ready: false }, general: { te_ready: false } },
    '/patients/1': { ...patient, address: 'Sample Street', allergies: 'Penicillin', referred_by: 'Dr Sample Referrer' },
  }
  const openAdmit = () => {
    user = { id: 2, name: 'Sample Desk', can_ipd: true }
    get.mockImplementation((url: string) => Promise.resolve({ data: answers[url] ?? [] }))
    return render(h(MemoryRouter, { initialEntries: [{ pathname: '/ipd', state: { admit: patient } }] }, h(Ipd)))
  }

  it('asks whether it is an MLC, records the declaration and the attendant, and never fills in who referred them', async () => {
    post.mockResolvedValue({ data: { id: 31 } })
    openAdmit()
    expect(await screen.findByText('Allergies: Penicillin')).toBeTruthy()
    await waitFor(() => expect(within(dialog()).getByRole('option', { name: 'General Ward · Room 12 · Bed 3 (₹1500/day)' })).toBeTruthy())
    // The doctor's department is only shown, never copied into the stay.
    await waitFor(() => expect((within(dialog()).getByLabelText('Department') as HTMLInputElement).placeholder).toBe('General Medicine (the doctor’s)'))

    fireEvent.click(button('Admit', dialog()))
    expect(within(dialog()).getAllByText('Say whether this is a medico-legal case (MLC).').length).toBeGreaterThan(0)
    expect(post).not.toHaveBeenCalled()

    fireEvent.click(button('No', dialog()))
    fireEvent.change(within(dialog()).getByLabelText('Attendant name'), { target: { value: 'Sample Son' } })
    fireEvent.click(button('Son', dialog()))
    fireEvent.click(button('Insurance', dialog()))
    fireEvent.change(within(dialog()).getByLabelText(/^Insurance company or TPA/), { target: { value: 'Sample Insurance Co' } })
    expect(button('From the patient’s record: Dr Sample Referrer · Use', dialog())).toBeTruthy()
    fireEvent.click(button('Admit', dialog()))

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    const [url, body] = post.mock.calls[0] as [string, Record<string, unknown>]
    expect(url).toBe('/ipd/admissions')
    expect(body).toMatchObject({
      patient_id: 1,
      doctor_id: '4',
      attendant_name: 'Sample Son',
      attendant_relation: 'Son',
      attendant_address: null,
      // Left ticked on screen: the answer goes with the stay, so the pages know it was asked.
      attendant_same_address: true,
      department: null,
      referred_by: null,
      is_mlc: false,
      payer_id: null,
      declaration: { payment: 'insurance', insurer: 'Sample Insurance Co', company: null, policy_copy: false, language: 'en' },
    })
  })

  it('asks for a named attendant’s address when the box is unticked and nothing is written, and sends what was answered', async () => {
    post.mockResolvedValue({ data: { id: 31 } })
    openAdmit()
    await screen.findByText('Allergies: Penicillin')
    fireEvent.click(button('No', dialog()))
    fireEvent.change(within(dialog()).getByLabelText('Attendant name'), { target: { value: 'Sample Neighbour' } })
    fireEvent.click(button('Other', dialog()))
    fireEvent.change(within(dialog()).getByLabelText('Relation'), { target: { value: 'Neighbour' } })
    // Asked here on screen, so it starts ticked, and is not "not asked".
    const box = within(dialog()).getByLabelText(/^Lives at the patient’s address/) as HTMLInputElement
    expect(box.checked).toBe(true)
    expect(within(dialog()).queryByText('Not asked yet')).toBeNull()

    fireEvent.click(box)
    fireEvent.click(button('Admit', dialog()))
    expect(within(dialog()).getAllByText(ADDRESS_NEEDED).length).toBe(2)
    expect(post).not.toHaveBeenCalled()

    fireEvent.change(within(dialog()).getByLabelText(/^Attendant’s address/), { target: { value: ' Sample Lane, Sample Town ' } })
    fireEvent.click(button('Admit', dialog()))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ attendant_name: 'Sample Neighbour', attendant_relation: 'Neighbour', attendant_address: 'Sample Lane, Sample Town', attendant_same_address: false })
  })

  it('sends no answer about the address when no attendant is named', async () => {
    post.mockResolvedValue({ data: { id: 31 } })
    openAdmit()
    await screen.findByText('Allergies: Penicillin')
    fireEvent.click(button('No', dialog()))
    fireEvent.click(within(dialog()).getByLabelText(/^Lives at the patient’s address/))
    fireEvent.click(button('Admit', dialog()))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    expect(post.mock.calls[0][1]).toMatchObject({ attendant_name: null, attendant_address: null, attendant_same_address: null })
  })
})

// ---- Setup → Consent wording ----

const wording = (): ConsentWordingSet => ({
  declaration: {
    label: 'Declaration by patient / attendant',
    en: { title: 'Declaration by patient / attendant', insurance: 'Sample line with {insurer}.', undertaking: 'Sample undertaking.', company: 'Sample line with {company}.', direct: 'Sample direct line.', note: 'Sample note.', closing: 'Sample closing.' },
    te: { title: '', insurance: '', undertaking: '', company: '', direct: '', note: '', closing: '' },
    te_ready: false,
    checked_at: null,
    checked_by: null,
    blanks: ['insurer', 'company', 'hospital'],
  },
  general: {
    label: 'General consent',
    en: { title: 'General consent', intro: 'Sample intro.', items: ['Sample a.', 'Sample b.', 'Sample c.'], clauses: ['Sample 2.', 'Sample 3.', 'Sample 4.', 'Sample 5 by {explained_by}.'], closing: 'Sample closing.' },
    te: { title: '', intro: '', items: [], clauses: [], closing: '' },
    te_ready: false,
    checked_at: null,
    checked_by: null,
    blanks: ['explained_by', 'hospital'],
  },
})

describe('the consent wording in Setup', () => {
  it('asks for the English to be checked before first use, and starts the Telugu empty', async () => {
    get.mockResolvedValue({ data: wording() })
    const checked = wording()
    checked.declaration.checked_at = '2026-11-29 10:00'
    checked.declaration.checked_by = 'Sample Admin'
    put.mockResolvedValue({ data: checked })
    render(h(ConsentWordingSetup))

    expect((await screen.findAllByText('Check before first use')).length).toBe(2)
    const telugu = document.querySelectorAll('textarea[lang="te"]')
    expect(telugu.length).toBe(7 + 3 + 3 + 4)
    expect([...telugu].every((t) => (t as HTMLTextAreaElement).value === '')).toBe(true)
    const sections = document.querySelectorAll('.wording-kind')
    const declaration = sections[0] as HTMLElement

    // Saving unchanged is how the English is marked as checked.
    expect((button('Undo changes', declaration) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button('Save and mark as checked', declaration))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/consent-wording/declaration', { en: wording().declaration.en, te: wording().declaration.te }))
    expect(await within(declaration).findByText('Checked by Sample Admin, 29 Nov 2026')).toBeTruthy()
  })

  it('sends Telugu left empty as empty, keeps a change until undone, and shows a refusal under its box', async () => {
    get.mockResolvedValue({ data: wording() })
    put.mockImplementation(() => refused({ 'en.clauses': 'Keep {explained_by} in one of the clauses: the name of who explained it is written there.' }))
    render(h(ConsentWordingSetup))
    await screen.findAllByText('Check before first use')
    const general = document.querySelectorAll('.wording-kind')[1] as HTMLElement

    fireEvent.change(within(general).getByLabelText('Heading, English'), { target: { value: 'Sample changed heading' } })
    expect((button('Undo changes', general) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(button('Undo changes', general))
    expect((within(general).getByLabelText('Heading, English') as HTMLTextAreaElement).value).toBe('General consent')

    fireEvent.click(button('+ Add item', general))
    expect(within(general).getByLabelText('Item d, English')).toBeTruthy()
    fireEvent.click(within(general).getAllByRole('button', { name: 'Remove' })[3])
    expect(within(general).queryByLabelText('Item d, English')).toBeNull()

    fireEvent.click(button('Save and mark as checked', general))
    await waitFor(() => expect(put).toHaveBeenCalledWith('/consent-wording/general', { en: wording().general.en, te: { title: '', intro: '', items: [], clauses: [], closing: '' } }))
    expect(await within(general).findByText(/Keep \{explained_by\} in one of the clauses/)).toBeTruthy()
  })

  it('lets no closing run longer than the server keeps: 500 letters, in English and in Telugu', async () => {
    get.mockResolvedValue({ data: wording() })
    render(h(ConsentWordingSetup))
    await screen.findAllByText('Check before first use')
    const sections = [...document.querySelectorAll('.wording-kind')] as HTMLElement[]
    expect(sections.length).toBe(2)
    for (const section of sections) {
      for (const side of ['English', 'Telugu']) expect(within(section).getByLabelText(`Closing, ${side}`).getAttribute('maxlength')).toBe('500')
    }
  })
})
