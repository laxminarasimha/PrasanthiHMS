/// <reference types="node" />
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useEffect, type ReactElement } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Admission, AdmissionPaper, AdmissionPapersState, DeclarationDetails, DeclarationPayment, GeneralDetails, Representative, User } from '../../types'
import { DocumentPrint } from '../DocumentPrint'
import { AdmissionSheet, IpdAdmissionPagesPrint } from './AdmissionPagesPrint'
import { sheetLanguage } from './bookletParts'
import { IpdBookletPrint } from './IpdBookletPrint'
import type { Mar, MarCell, MarDose } from './marTypes'
import type { InfusionRow, IvSheet, Rounds, Scores, SugarSheet, TprRow } from './nursingTypes'

let answers: Record<string, unknown> = {}
const get = vi.fn((url: string) => (url in answers ? Promise.resolve({ data: answers[url] }) : Promise.reject(Object.assign(new Error(`No answer for ${url}`), { response: { status: 404 } }))))
const post = vi.fn((url: string) => Promise.resolve({ data: url }))
vi.mock('../../api', () => ({
  api: { get: (url: string) => get(url), post: (url: string) => post(url) },
  fieldErrors: () => ({}),
}))
let signedIn: Partial<User> | null = { id: 9, name: 'Sample Desk', can_ipd: true }
vi.mock('../../auth', () => ({ useAuth: () => ({ user: signedIn }) }))

// ---- Made-up answers, in the shapes the server sends ----

const declarationOf = (payment: DeclarationPayment | null, over: Partial<DeclarationDetails> = {}): DeclarationDetails => ({
  v: 1,
  title: 'Declaration by patient / attendant',
  answers: payment ? { payment, insurer: payment === 'insurance' ? 'Sample Insurance Co' : null, company: payment === 'company' ? 'Sample Works Ltd' : null, policy_copy: payment === 'insurance' ? true : null } : null,
  lines: [
    { key: 'insurance', text: `I hold a sample health policy issued by ${payment === 'insurance' ? 'Sample Insurance Co' : '____________'}.`, ticked: payment === 'insurance' },
    { key: 'undertaking', text: 'I undertake to pay the bill in full if the sample TPA does not.', ticked: payment === 'insurance' },
    { key: 'company', text: `I am on credit with ${payment === 'company' ? 'Sample Works Ltd' : '____________'}.`, ticked: payment === 'company' },
    { key: 'direct', text: 'I pay the bill myself.', ticked: payment === 'direct' },
  ],
  note: 'Sample note on the declaration.',
  closing: 'Sample closing of the declaration.',
  staff: payment ? { name: 'Sample Desk', employee_no: 'EMP0007' } : null,
  issued_at: payment ? '2026-11-24 09:05' : null,
  wording_checked: true,
  ...over,
})
const generalOf = (answers: GeneralDetails['answers'], over: Partial<GeneralDetails> = {}): GeneralDetails => ({
  v: 1,
  title: 'General consent',
  answers,
  intro: 'Sample opening of the consent:',
  items: ['Sample investigations.', 'Sample medicines.', 'Sample transfer.'],
  clauses: ['Sample rules of the hospital.', 'Sample payment clause.', 'Sample dues clause.', 'Sample clause, explained by Sample Explainer.'],
  closing: 'Sample closing of the consent.',
  staff: answers ? { name: 'Sample Desk', employee_no: null } : null,
  issued_at: answers ? '2026-11-24 09:20' : null,
  wording_checked: true,
  ...over,
})
const issued = <D,>(kind: 'declaration' | 'general', id: number, details: D, language: 'en' | 'te' = 'en'): AdmissionPaper<D> => ({
  id,
  doc_no: `${kind === 'declaration' ? 'DC' : 'GC'}000${id}`,
  kind,
  title: kind === 'declaration' ? 'Declaration by patient / attendant' : 'General consent',
  language,
  issued_on: '2026-11-24',
  created_at: '2026-11-24 09:05',
  issuer: { id: 9, name: 'Sample Desk' },
  details,
})
const son: Representative = { name: 'Sample Son', relation: 'Son', age: 24, gender: 'male', address: null, phone: '9000000003' }
const papersOf = (over: Partial<AdmissionPapersState> = {}): AdmissionPapersState => ({
  declaration: null,
  general: null,
  blank: { declaration: declarationOf(null), general: generalOf(null) },
  cancelled: [],
  missing: [],
  printed_at: null,
  printed_by: null,
  signed_at: null,
  signed_by: null,
  changed_since_signing: [],
  wording: { declaration: { checked: true, te_ready: false }, general: { checked: true, te_ready: false } },
  ...over,
})
const bothIssued = () =>
  papersOf({
    declaration: issued('declaration', 12, declarationOf('insurance')),
    general: issued('general', 13, generalOf({ signer: 'representative', representative: son, explained_by: 'Sample Explainer', explained_by_id: 9 })),
    blank: {},
  })

const admission = (over: Partial<Admission> = {}, patient: Partial<Admission['patient']> = {}): Admission => ({
  id: 5,
  ipd_no: 'IP00005',
  status: 'admitted',
  admitted_at: '2026-11-24 09:00',
  discharged_at: null,
  reason: 'Fever',
  attendant_name: 'Sample Son',
  attendant_phone: '9000000003',
  attendant_relation: 'Son',
  attendant_address: null,
  department: null,
  referred_by: null,
  referral_doctor: null,
  is_mlc: false,
  discharge_summary: null,
  bill_approved_at: null,
  total: 0,
  discount: 0,
  net: 0,
  paid: 0,
  due: 0,
  patient: {
    id: 3,
    uhid: 'PH00012',
    title: 'Mr',
    name: 'Sample Ravi Kumar',
    gender: 'male',
    age: 45,
    age_label: '45y',
    mobile: '9000000001',
    address: '12 Sample Street',
    city: 'Sampletown',
    pincode: '520002',
    blood_group: 'B+',
    care_of: 'Sample Ramaiah',
    care_of_relation: 'S/o',
    mother_name: 'Sample Lakshmi',
    marital_status: 'Married',
    occupation: 'Farmer',
    religion: null,
    nationality: 'Indian',
    referred_by: null,
    ...patient,
  },
  doctor: { id: 2, name: 'Dr Sample Rao', department: 'General Medicine', signature_text: null },
  bed: { id: 4, ward: 'ICU', room: null, bed_no: '1' },
  bed_stays: [
    { id: 1, ward: 'General Ward', room: '12', bed_no: '3', from_at: '2026-11-24 09:00', to_at: '2026-11-25 14:00' },
    { id: 2, ward: 'ICU', room: null, bed_no: '1', from_at: '2026-11-25 14:00', to_at: null },
  ],
  papers: bothIssued(),
  ...over,
})

/** The row of the booklet's form with this question, and what is written beside it. */
const answerTo = (root: HTMLElement, question: string) => {
  const dt = [...root.querySelectorAll('dt')].find((d) => d.textContent === question)
  if (!dt) throw new Error(`No row "${question}"`)
  return dt.nextElementSibling as HTMLElement
}
const sheet = (name: 'cover' | 'record' | 'general', a: Admission) => render(<AdmissionSheet sheet={name} a={a} />).container

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  get.mockClear()
  post.mockClear()
  signedIn = { id: 9, name: 'Sample Desk', can_ipd: true }
})

describe('the cover of the admission pages', () => {
  it('gives the first bed of the stay, its room, and a line for each later bed', () => {
    const cover = sheet('cover', admission())
    expect(answerTo(cover, 'M.R. No. / IP No.').textContent).toBe('PH00012 / IP00005')
    expect(answerTo(cover, 'Bed No.').textContent).toBe('General Ward · Bed 3')
    expect(answerTo(cover, 'Room No.').textContent).toBe('12')
    expect([...cover.querySelectorAll('.bed-moves li')].map((li) => li.textContent)).toEqual(['Moved to ICU · Bed 1 on 25 Nov 2026, 2:00 PM'])
    expect(answerTo(cover, 'D.O.A.').textContent).toBe('24 Nov 2026Time: 9:00 AM')
    expect(answerTo(cover, 'Consulting Doctor').textContent).toBe('Dr Sample Rao · General Medicine')
  })

  it('leaves the day of discharge to write while the patient is in, and names how a stay ended when it was not a discharge', () => {
    expect(answerTo(sheet('cover', admission()), 'D.O.D.').querySelectorAll('.fill')).toHaveLength(2)
    cleanup()
    expect(answerTo(sheet('cover', admission({ status: 'lama', discharged_at: '2026-11-27 18:30' })), 'D.O.D.').textContent).toBe('27 Nov 2026Time: 6:30 PM (LAMA)')
  })

  it('carries the MLC mark only on a case marked MLC', () => {
    expect(sheet('cover', admission({ is_mlc: true })).querySelector('.mlc-mark')?.textContent).toBe('MLC')
    cleanup()
    expect(sheet('cover', admission({ is_mlc: false })).querySelector('.mlc-mark')).toBeNull()
    cleanup()
    expect(sheet('cover', admission({ is_mlc: null })).querySelector('.mlc-mark')).toBeNull()
  })

  it('gives the room Setup has now for a stay still in its first bed whose history was written before the bed had a room', () => {
    const stillThere = admission({
      bed: { id: 3, ward: 'General Ward', room: '12', bed_no: '3' },
      bed_stays: [{ id: 1, bed_id: 3, ward: 'General Ward', room: null, bed_no: '3', from_at: '2026-11-24 09:00', to_at: null }],
    })
    expect(answerTo(sheet('cover', stillThere), 'Room No.').textContent).toBe('12')
    cleanup()
    // A patient who has moved on keeps the first bed's history as it was: the room of the bed they are in now is not theirs.
    const movedOn = admission({
      bed: { id: 4, ward: 'ICU', room: '7', bed_no: '1' },
      bed_stays: [
        { id: 1, bed_id: 3, ward: 'General Ward', room: null, bed_no: '3', from_at: '2026-11-24 09:00', to_at: '2026-11-25 14:00' },
        { id: 2, bed_id: 4, ward: 'ICU', room: '7', bed_no: '1', from_at: '2026-11-25 14:00', to_at: null },
      ],
    })
    expect(answerTo(sheet('cover', movedOn), 'Room No.').querySelector('.fill.short')).toBeTruthy()
  })

  it('takes the current bed when the stay has no bed history, and leaves an empty room to write', () => {
    const cover = sheet('cover', admission({ bed_stays: [] }))
    expect(answerTo(cover, 'Bed No.').textContent).toBe('ICU · Bed 1')
    expect(answerTo(cover, 'Room No.').querySelector('.fill.short')).toBeTruthy()
    expect(cover.querySelector('.bed-moves')).toBeNull()
  })
})

describe('the patient information record', () => {
  it('names the father or husband only for S/o, D/o or W/o, and leaves a plain C/o to write by hand', () => {
    expect(answerTo(sheet('record', admission()), 'Father / Husband Name').textContent).toBe('Sample Ramaiah')
    cleanup()
    const careOf = answerTo(sheet('record', admission({}, { care_of_relation: 'C/o', care_of: 'Sample Friend' })), 'Father / Husband Name')
    expect(careOf.textContent).toBe('')
    expect(careOf.querySelector('.fill')).toBeTruthy()
  })

  it('prints a ruled line for every particular not recorded, never “No” or a dash', () => {
    const record = sheet('record', admission({ attendant_name: null, attendant_phone: null, attendant_relation: null }, { mother_name: null, religion: null, marital_status: null }))
    expect(answerTo(record, 'Mother’s Name').querySelector('.fill')).toBeTruthy()
    expect(answerTo(record, 'Religion / Nationality').textContent).toBe(' / Indian')
    expect(answerTo(record, 'Religion / Nationality').querySelectorAll('.fill.short')).toHaveLength(1)
    expect(answerTo(record, 'Marital Status / Occupation').textContent).toBe(' / Farmer')
    expect(answerTo(record, 'Attendant / Next of Kin: Name & Address').querySelectorAll('.fill')).toHaveLength(2)
    expect(answerTo(record, 'Phone No. (attendant)').querySelector('.fill')).toBeTruthy()
    expect([...record.querySelectorAll('dd')].map((dd) => dd.textContent)).not.toContain('No')
    expect(record.textContent).not.toMatch(/—|Not known/)
  })

  it('gives the attendant’s relation, and the patient’s address for an attendant the desk said lives there', () => {
    const record = sheet('record', admission({ attendant_same_address: true }))
    expect(answerTo(record, 'Attendant / Next of Kin: Name & Address').textContent).toBe('Sample Son (Son)12 Sample Street, Sampletown, 520002')
    cleanup()
    expect(answerTo(sheet('record', admission({ attendant_address: '4 Sample Lane, Othertown' })), 'Attendant / Next of Kin: Name & Address').textContent).toBe('Sample Son (Son)4 Sample Lane, Othertown')
    cleanup()
    // They live at the patient's, but the patient's address is not recorded either: a line to write it on.
    const nowhere = answerTo(sheet('record', admission({ attendant_same_address: true }, { address: null, city: null, pincode: null })), 'Attendant / Next of Kin: Name & Address')
    expect(nowhere.textContent).toBe('Sample Son (Son)')
    expect(nowhere.querySelectorAll('.fill.wide')).toHaveLength(1)
  })

  it('leaves the attendant’s address to write when nobody said they live at the patient’s, as on a stay admitted before that was asked', () => {
    // Not asked (a stay from before the question), or the desk said they live somewhere else but typed no address.
    for (const answer of [undefined, null, false]) {
      const row = answerTo(sheet('record', admission({ attendant_same_address: answer })), 'Attendant / Next of Kin: Name & Address')
      expect(row.textContent).toBe('Sample Son (Son)')
      expect(row.querySelectorAll('.fill.wide')).toHaveLength(1)
      cleanup()
    }
  })

  it('leaves a short line for the attendant’s relation when it is not recorded', () => {
    const row = answerTo(sheet('record', admission({ attendant_relation: null, attendant_same_address: true })), 'Attendant / Next of Kin: Name & Address')
    expect(row.textContent).toBe('Sample Son ()12 Sample Street, Sampletown, 520002')
    expect(row.querySelectorAll('.fill.short')).toHaveLength(1)
  })

  it('prints the stay’s own referral, and leaves it to write when only the patient’s record has one', () => {
    const onlyPatient = sheet('record', admission({}, { referred_by: 'Dr Sample Patient Referral' }))
    expect(answerTo(onlyPatient, 'Ref by Dr.').querySelector('.fill')).toBeTruthy()
    expect(onlyPatient.textContent).not.toContain('Dr Sample Patient Referral')
    cleanup()
    const stay = sheet('record', admission({ referred_by: 'Dr Sample Referrer', referral_doctor: { id: 6, name: 'Dr Sample Referrer', phone: '9000000006', specialization: null, place: null } }))
    expect(answerTo(stay, 'Ref by Dr.').textContent).toBe('Dr Sample Referrer')
    expect(answerTo(stay, 'Phone No. (referring doctor)').textContent).toBe('9000000006')
  })

  it('gives the department of the stay, or else the doctor’s', () => {
    expect(answerTo(sheet('record', admission()), 'Department').textContent).toBe('General Medicine')
    cleanup()
    expect(answerTo(sheet('record', admission({ department: 'Sample Surgery' })), 'Department').textContent).toBe('Sample Surgery')
  })

  it('ticks lines 1 and 2 of the declaration for insurance, with the insurer’s name and the policy copy for the office', () => {
    const record = sheet('record', admission())
    const ticks = [...record.querySelectorAll('.declaration-lines .tick-box')]
    expect(ticks).toHaveLength(4)
    expect(ticks.map((tick) => tick.classList.contains('on'))).toEqual([true, true, false, false])
    expect(record.querySelector('.declaration-lines')?.textContent).toContain('1. I hold a sample health policy issued by Sample Insurance Co.')
    expect(record.querySelector('.office-line')?.textContent).toBe('Policy copy: received')
    expect(record.querySelector('.paper-no')?.textContent).toBe('No. DC00012 · 24 Nov 2026')
  })

  it('has the admission clerk’s name and staff number under the line they sign on', () => {
    const clerk = sheet('record', admission()).querySelector('.sign-block')!
    expect(clerk.textContent).toBe('Signature of Admission ClerkName: Sample DeskEmp. No.: EMP0007Date: 24 Nov 2026')
    expect(clerk.querySelector('.sign-line')).toBeTruthy()
  })

  it('prints the declaration from the hospital’s wording, nothing ticked, when none is recorded yet', () => {
    const record = sheet('record', admission({ papers: papersOf() }))
    expect([...record.querySelectorAll('.tick-box.on')]).toHaveLength(0)
    expect(record.querySelector('.declaration-lines')?.textContent).toContain('issued by ____________')
    expect(record.querySelector('.paper-no')).toBeNull()
    expect(record.querySelector('.office-line')).toBeNull()
    expect(record.querySelector('.sign-block')?.querySelectorAll('.fill')).toHaveLength(3)
  })

  it('leaves the declaration out for a login that cannot see the admission papers', () => {
    expect(sheet('record', admission({ papers: null })).querySelector('.declaration')).toBeNull()
  })
})

describe('the general consent', () => {
  it('names the person signing for the patient, and the patient’s address for one with no address of their own', () => {
    const consent = sheet('general', admission())
    expect(answerTo(consent, 'S/o, W/o, D/o').textContent).toBe('S/o Sample Ramaiah')
    expect(answerTo(consent, 'Representative’s Name').textContent).toBe('Sample Son')
    expect(answerTo(consent, 'Representative’s Age / Sex').textContent).toBe('24 / Male')
    expect(answerTo(consent, 'Address of Communication').textContent).toBe('12 Sample Street, Sampletown, 520002')
    expect(answerTo(consent, 'Relation to Patient').textContent).toBe('Son')
    expect(answerTo(consent, 'Phone No.').textContent).toBe('9000000003')
    expect(answerTo(consent, 'Date / Time').textContent).toBe('24 Nov 2026, 9:20 AM')
  })

  it('numbers the wording as the booklet does: 1 with its items a, b, c, then the clauses from 2', () => {
    const consent = sheet('general', admission())
    // Each numbered line's own words, without the lettered items under the first.
    const lines = [...consent.querySelectorAll('.consent-lines > li')].map((li) => [...li.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent).join(''))
    expect(lines).toEqual(['1. Sample opening of the consent:', '2. Sample rules of the hospital.', '3. Sample payment clause.', '4. Sample dues clause.', '5. Sample clause, explained by Sample Explainer.'])
    expect([...consent.querySelectorAll('.consent-items li')].map((li) => li.textContent)).toEqual(['a. Sample investigations.', 'b. Sample medicines.', 'c. Sample transfer.'])
  })

  it('reads “Self” for a patient who signs for themself, with their own address and phone', () => {
    const consent = sheet('general', admission({ papers: papersOf({ general: issued('general', 13, generalOf({ signer: 'patient', representative: null, explained_by: 'Sample Explainer', explained_by_id: null })) }) }))
    expect(answerTo(consent, 'Relation to Patient').textContent).toBe('Self')
    expect(answerTo(consent, 'Phone No.').textContent).toBe('9000000001')
    const signs = consent.querySelectorAll('.sign-block')
    expect(signs[1].textContent).toContain('Name: Mr Sample Ravi KumarRelation: SelfDate & Time: ')
  })

  it('prints blank, to fill in by hand, when it is not issued yet', () => {
    const consent = sheet('general', admission({ papers: papersOf() }))
    expect(answerTo(consent, 'Representative’s Name').querySelector('.fill')).toBeTruthy()
    expect(answerTo(consent, 'Date / Time').querySelector('.fill')).toBeTruthy()
    expect(consent.textContent).toContain('1. Sample opening of the consent:')
  })

  it('keeps a paper issued in Telugu inside lang="te", with the field names in English', () => {
    const telugu = generalOf({ signer: 'patient', representative: null, explained_by: 'Sample Explainer', explained_by_id: null }, { intro: 'Sample wording the hospital entered for Telugu' })
    const consent = sheet('general', admission({ papers: papersOf({ general: issued('general', 13, telugu, 'te') }) }))
    const words = screen.getByText(/Sample wording the hospital entered for Telugu/)
    expect(words.closest('[lang]')?.getAttribute('lang')).toBe('te')
    expect(answerTo(consent, 'Patient Name').closest('[lang]')).toBeNull()
    expect(sheetLanguage('general', { papers: papersOf({ general: issued('general', 13, telugu, 'te') }) })).toBe('te')
    expect(sheetLanguage('record', { papers: papersOf({ general: issued('general', 13, telugu, 'te') }) })).toBe('en')
  })
})

describe('the patient’s age and sex', () => {
  // A temporary registration, as the server sends it: a placeholder sex, and no birth date, so the age is a dash.
  const temporary: Partial<Admission['patient']> = { is_temporary: true, gender: 'other', age: 0, age_label: '—' }
  const selfSigned = () => papersOf({ general: issued('general', 13, generalOf({ signer: 'patient', representative: null, explained_by: 'Sample Explainer', explained_by_id: null })) })

  it('prints the age and sex the record has, on the cover and on the general consent', () => {
    expect(answerTo(sheet('cover', admission()), 'Age / Sex').textContent).toBe('45y / Male')
    cleanup()
    const consent = sheet('general', admission({ papers: selfSigned() }))
    expect(answerTo(consent, 'Age / Sex').textContent).toBe('45y / Male')
    expect(answerTo(consent, 'Representative’s Age / Sex').textContent).toBe('45y / Male')
  })

  it('leaves a temporary patient’s age and sex as lines to write on, never a dash or the placeholder sex', () => {
    const cover = sheet('cover', admission({}, temporary))
    expect(answerTo(cover, 'Age / Sex').textContent).toBe(' / ')
    expect(answerTo(cover, 'Age / Sex').querySelectorAll('.fill.short')).toHaveLength(2)
    expect(cover.textContent).not.toContain('—')
    cleanup()
    // The patient signing for themself: the same lines for the representative's age and sex.
    const consent = sheet('general', admission({ papers: selfSigned() }, temporary))
    for (const question of ['Age / Sex', 'Representative’s Age / Sex']) {
      expect(answerTo(consent, question).textContent).toBe(' / ')
      expect(answerTo(consent, question).querySelectorAll('.fill.short')).toHaveLength(2)
    }
    expect(consent.textContent).not.toContain('—')
    cleanup()
    // The consent not issued yet: the same lines.
    expect(answerTo(sheet('general', admission({ papers: papersOf() }, temporary)), 'Age / Sex').querySelectorAll('.fill.short')).toHaveLength(2)
  })

  it('leaves an age the record cannot work out to write by hand, and keeps the sex it has', () => {
    for (const age_label of ['—', '']) {
      const row = answerTo(sheet('cover', admission({}, { age_label, gender: 'female' })), 'Age / Sex')
      expect(row.textContent).toBe(' / Female')
      expect(row.querySelectorAll('.fill.short')).toHaveLength(1)
      cleanup()
    }
  })
})

describe('signing on paper', () => {
  it('leaves two boxes for a left thumb impression: one on the declaration, one on the consent', () => {
    const a = admission()
    const both = render(
      <>
        <AdmissionSheet sheet="cover" a={a} />
        <AdmissionSheet sheet="record" a={a} />
        <AdmissionSheet sheet="general" a={a} />
      </>,
    ).container
    expect(both.querySelectorAll('.thumb-box')).toHaveLength(2)
    expect([...both.querySelectorAll('.sign-block strong')].map((s) => s.textContent)).toEqual([
      'Signature of Admission Clerk',
      'Signature or left thumb impression of Patient / Attendant',
      'Signature of Admission Staff',
      'Signature or left thumb impression of Patient / Legal Representative',
    ])
  })
})

// ---- The pages, with the server's answers made up ----

async function settle() {
  for (let i = 0; i < 8; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
}
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
const plainPaper = { print_on_letterhead: false, letterhead_top_mm: 40, letterhead_bottom_mm: 20, bill_heading: 'side', bill_heading_size: 'small', bill_logo_size: 'medium', ipd_print_medicines: true, bill_paper_size: 'a4', print_gstin: true }
const shared = { '/clinic': { name: 'Sample Hospital', tagline: null, address: '1 Sample Road', phone: null, phone_alt: null, email: null, footer: null, logo: null }, '/billing-preferences': plainPaper }
/** Where the page has taken itself, for the case sheet's address. */
let address = ''
function Address() {
  const location = useLocation()
  useEffect(() => {
    address = `${location.pathname}${location.search}`
  })
  return null
}
async function open(path: string, route: string, element: ReactElement) {
  const page = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path={route}
          element={
            <>
              {element}
              <Address />
            </>
          }
        />
      </Routes>
    </MemoryRouter>,
  )
  await settle()
  return page.container
}
/** What the page asked the server for, besides the hospital's heading, the print preferences and signature pictures. */
const asked = () => get.mock.calls.map(([url]) => url).filter((url) => url !== '/clinic' && url !== '/billing-preferences' && !url.startsWith('/users/'))
/**
 * A part's tick on the case sheet's bar, found by its label: each later stage adds parts in the booklet's order, so
 * a tick is never found by where it sits.
 */
const tickOf = (root: HTMLElement, label: string) => {
  const found = [...root.querySelectorAll<HTMLElement>('.part-tick')].find((tick) => tick.querySelector('span')?.firstChild?.textContent === label)
  if (!found) throw new Error(`No tick "${label}"`)
  return found
}
const tickBox = (root: HTMLElement, label: string) => tickOf(root, label).querySelector('input') as HTMLInputElement
const printed = () => window.dispatchEvent(new Event('beforeprint'))

describe('the admission pages print', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.spyOn(window, 'print').mockImplementation(() => undefined)
  })
  const pages = () => open('/ipd/5/admission-pages/print', '/ipd/:id/admission-pages/print', <IpdAdmissionPagesPrint />)

  it('reads the case once, prints its three sheets on their own pages, and opens the print dialog 500 ms after, once both papers are recorded', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission() }
    const root = await pages()
    expect(asked()).toEqual(['/ipd/admissions/5'])
    expect(root.firstElementChild?.className).toBe('receipt prescription booklet')
    const sections = [...root.querySelectorAll('section[data-sheet]')]
    expect(sections.map((s) => s.className)).toEqual(['admission-sheet', 'admission-sheet new-sheet', 'admission-sheet new-sheet'])
    expect(sections.map((s) => s.querySelector('h2')?.textContent)).toEqual(['Admission booklet', 'Patient information record', 'General consent'])
    expect(root.querySelector('.notice')).toBeNull()
    await wait(499)
    expect(window.print).not.toHaveBeenCalled()
    await wait(1)
    expect(window.print).toHaveBeenCalledTimes(1)
  })

  it('does not print by itself while a paper is missing, and says what is missing and blank', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission({ papers: papersOf({ general: issued('general', 13, generalOf({ signer: 'representative', representative: son, explained_by: 'Sample Explainer', explained_by_id: 9 })), blank: { declaration: declarationOf(null) }, missing: [{ key: 'religion', label: 'Religion', where: 'patient' }] }) }) }
    const root = await pages()
    await wait(5000)
    expect(window.print).not.toHaveBeenCalled()
    const notice = root.querySelector('.notice.warn.no-print')?.textContent
    expect(notice).toContain('Blank on these pages: Religion.')
    expect(notice).toContain('The payment declaration is not recorded yet: its four lines print unticked.')
    expect(notice).toContain('So these pages do not print by themselves. Press Print to print them as they are.')
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy()
  })

  it('says when the papers changed after signing, and when the wording is not checked yet', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission({ papers: { ...bothIssued(), changed_since_signing: ['Attendant', 'MLC'], signed_at: '2026-11-24 11:00', wording: { declaration: { checked: false, te_ready: false }, general: { checked: true, te_ready: false } } } }) }
    const root = await pages()
    const notice = root.querySelector('.notice.warn')?.textContent
    expect(notice).toContain('Changed after signing: print again and have it signed again. What changed: Attendant, MLC.')
    expect(notice).toContain('The wording has not been checked yet: Setup → Consent wording')
  })

  it('leaves the papers out, and says why, for a login that cannot see them', async () => {
    signedIn = { id: 4, name: 'Sample Lab', can_ipd: false }
    answers = { ...shared, '/ipd/admissions/5': admission({ papers: null }) }
    const root = await pages()
    expect(root.querySelector('.notice')?.textContent).toBe('Your login cannot see the admission papers, so the payment declaration and the general consent are left out.')
    expect(root.querySelectorAll('section[data-sheet]')).toHaveLength(2)
    await wait(5000)
    expect(window.print).not.toHaveBeenCalled()
    printed()
    expect(post).not.toHaveBeenCalled()
  })

  it('marks the case printed the first time the pages go to the printer, for an IPD login only', async () => {
    answers = { ...shared, '/ipd/admissions/5': admission() }
    await pages()
    printed()
    printed()
    expect(post.mock.calls).toEqual([['/ipd/admissions/5/papers/printed']])
    cleanup()

    signedIn = { id: 2, name: 'Sample Viewer', can_ipd: false }
    await pages()
    printed()
    expect(post.mock.calls).toHaveLength(1)
  })
})

describe('a cancelled admission paper', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.spyOn(window, 'print').mockImplementation(() => undefined)
  })

  it('opens from its own print link for the record: never the stay’s live papers, the print dialog, or the printed mark', async () => {
    const cancelled = {
      id: 11,
      kind: 'declaration',
      doc_no: 'DC00011',
      title: 'Declaration by patient / attendant',
      addressed_to: null,
      body: '[x] 1. I hold a sample health policy issued by Sample Old Insurer.',
      issued_on: '2026-11-24',
      cancelled_at: '2026-11-24 10:00',
      cancel_reason: 'Sample wrong insurer',
      doctor: null,
      admission_id: 5,
      language: 'en',
      issuer: { id: 9, name: 'Sample Desk' },
      patient: { uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age_label: '45y', mobile: '9000000001' },
    }
    // The stay's live papers are DC00012 and GC00013, so its admission pages would print by themselves.
    answers = { ...shared, '/documents/11': cancelled, '/ipd/admissions/5': admission() }
    const root = render(
      <MemoryRouter initialEntries={['/documents/11/print']}>
        <Routes>
          <Route path="/documents/:id/print" element={<DocumentPrint />} />
          <Route path="/ipd/:id/admission-pages/print" element={<IpdAdmissionPagesPrint />} />
        </Routes>
      </MemoryRouter>,
    ).container
    await settle()
    await wait(5000)
    printed()
    expect(asked()).toEqual(['/documents/11'])
    expect(window.print).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
    expect(root.textContent).toContain('CANCELLED on 24 Nov 2026: Sample wrong insurer')
    expect(root.textContent).toContain('issued by Sample Old Insurer')
    expect(root.textContent).not.toContain('DC00012')
  })
})

describe('the case sheet print', () => {
  const contents = {
    parts: {
      admission: { ready: true, readable: true },
      notes: { ready: true, readable: true, count: 2 },
      lab: { ready: true, readable: true, orders: [11] },
      chart: { ready: true, readable: false, count: 0 },
      summary: { ready: false, readable: true, approved: false },
      mar: { ready: true, readable: false, count: 0 },
      papers: { ready: true, readable: true, documents: [7], forms: [9] },
    },
    stay: { from: '2026-11-24', to: '2026-11-29' },
  }
  const labSettings = { lab_name: 'Sample Laboratory', lab_address: '1 Sample Road', technician_1: null, technician_2: null, letterhead_top_mm: 35, letterhead_bottom_mm: 15, each_test_on_new_page: false, allow_print_without_payment: true, print_sample_date: true, print_approved_date: false, approval_required: true, tabular_print: false, departments: [], group_by_department: false, department_on_new_page: false, print_method: false, print_end_mark: false, print_template_version: false, print_outside_lab: false, label_width_mm: 50, label_height_mm: 25, label_barcode: false, report_note: '', technician_1_signature: null, technician_2_signature: null }
  const labOrder = {
    id: 11,
    order_no: 'LB00011',
    status: 'completed',
    ordered_at: '2026-11-25 08:00',
    referred_by: null,
    patient: { id: 3, uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age: 45, age_label: '45y', mobile: '9000000001' },
    items: [{ id: 21, test_name: 'Sample blood count', department: null, sample_type: null, price: 300, remarks: null, kind: 'values', package_name: null, report_text: null, stage: 'approved', collected_at: '2026-11-25 08:10', reported_at: '2026-11-25 10:00', approved_at: '2026-11-25 10:30', approver: { id: 7, name: 'Dr Sample Pathologist', signature_text: null }, reporter: null, results: [{ id: 1, parameter: 'Haemoglobin', is_heading: false, unit: 'g/dL', reference_range: '13 - 17', method: null, value: '12.9', flag: 'low' }] }],
    bill: null,
  }
  const notes = [
    { id: 2, kind: 'nursing', noted_at: '2026-11-25 20:00', body: 'Sample night note', details: { bp: '120/80', pulse: '84' }, author: { id: 8, name: 'Sample Nurse' } },
    { id: 1, kind: 'clinical', noted_at: '2026-11-24 10:00', body: 'Sample round note', details: null, author: { id: 2, name: 'Dr Sample Rao' } },
  ]
  const certificate = { id: 7, kind: 'medical', doc_no: 'MC00007', title: 'Medical certificate', addressed_to: null, body: 'Sample certificate words.', issued_on: '2026-11-26', cancelled_at: null, cancel_reason: null, doctor: { id: 2, name: 'Dr Sample Rao', department: null, signature_text: null }, patient: { uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age_label: '45y', mobile: '9000000001' } }
  const form = { id: 9, name: 'Sample checklist', fields: [{ id: 'c', label: 'Complaint', type: 'text', options: null }], values: { c: 'Sample fever' }, created_at: '2026-11-24 09:40', patient: { id: 3, uhid: 'PH00012', name: 'Sample Ravi Kumar', title: 'Mr', gender: 'male', age_label: '45y' }, admission: { id: 5, ipd_no: 'IP00005', doctor: null } }
  const everything = () => ({
    ...shared,
    '/ipd/admissions/5/booklet': contents,
    '/ipd/admissions/5': admission(),
    '/ipd/admissions/5/notes': notes,
    '/lab/settings': labSettings,
    '/lab/orders/11': labOrder,
    '/documents/7': certificate,
    '/forms/9': form,
  })
  const booklet = (query = '') => open(`/ipd/5/booklet${query}`, '/ipd/:id/booklet', <IpdBookletPrint />)

  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.spyOn(window, 'print').mockImplementation(() => undefined)
    address = ''
  })

  it('ticks every part there is that this login may read, reads each where it always is, and never the chart it may not read', async () => {
    answers = everything()
    const root = await booklet()
    expect(asked().sort()).toEqual(['/documents/7', '/forms/9', '/ipd/admissions/5', '/ipd/admissions/5/booklet', '/ipd/admissions/5/notes', '/lab/orders/11', '/lab/settings'])
    const ticks = [...root.querySelectorAll<HTMLInputElement>('.part-tick input')]
    // Every part this page knows of, in the booklet's order; the nursing pages, which this server's answer does not
    // name, read as empty, never ticked.
    expect(ticks).toHaveLength(13)
    const ticked = ['Admission pages', 'Notes', 'Lab reports', 'Certificates, letters and forms']
    expect(ticks.filter((t) => t.checked).map((t) => t.parentElement?.querySelector('span')?.firstChild?.textContent)).toEqual(ticked)
    expect(ticks.filter((t) => !t.disabled).map((t) => t.parentElement?.querySelector('span')?.firstChild?.textContent)).toEqual(ticked)
    expect(tickOf(root, 'Chart: observations, medicines, intake and output').textContent).toContain('For doctors and nurses')
    // The medicine record is read under the chart's own rule.
    expect(tickOf(root, 'Medication administration record').textContent).toBe('Medication administration recordFor doctors and nurses')

    const sections = [...root.querySelectorAll('section[data-sheet]')]
    expect(sections.map((s) => s.querySelector('h2')?.textContent)).toEqual(['Admission booklet', 'Patient information record', 'General consent', 'Notes', 'Laboratory report', 'Medical certificate', 'Sample checklist'])
    expect(sections.map((s) => s.className)).toEqual(['admission-sheet', 'admission-sheet new-sheet', 'admission-sheet new-sheet', 'new-sheet', 'lab-report new-sheet', 'letter new-sheet', 'new-sheet'])
    // The lab's own heading over its report, and the notes oldest first.
    expect(sections[4].querySelector('header h1')?.textContent).toBe('Sample Laboratory')
    expect([...sections[3].querySelectorAll('.print-note p:first-child')].map((p) => p.textContent)).toEqual(['10:00 AM · Clinical · Dr Sample Rao', '8:00 PM · Nursing · Sample Nurse'])
    expect(sections[3].querySelector('.note-details')?.textContent).toBe('BP: 120/80 · Pulse (/min): 84')
    expect(root.querySelectorAll('[data-sheet] style')).toHaveLength(0)

    await wait(5000)
    expect(window.print).not.toHaveBeenCalled()
  })

  it('says what is missing from the admission pages, without promising to print by itself', async () => {
    answers = { ...everything(), '/ipd/admissions/5': admission({ papers: papersOf() }) }
    const root = await booklet('?parts=admission')
    const notice = root.querySelector('.notice.warn')?.textContent
    expect(notice).toContain('The payment declaration is not recorded yet')
    expect(notice).not.toContain('print by themselves')
    expect(root.querySelector('.part-tick')?.textContent).toContain('Declaration not recorded yet · general consent not issued yet')
  })

  it('prints only the parts named in the address, and reads nothing else', async () => {
    answers = everything()
    const root = await booklet('?parts=admission')
    expect(asked().sort()).toEqual(['/ipd/admissions/5', '/ipd/admissions/5/booklet'])
    expect(root.querySelectorAll('section[data-sheet]')).toHaveLength(3)
  })

  it('reads a part when it is ticked, once, and keeps the choice in the address', async () => {
    answers = everything()
    const root = await booklet('?parts=admission')
    fireEvent.click(tickBox(root, 'Notes'))
    await settle()
    expect(address).toBe('/ipd/5/booklet?parts=admission%2Cnotes')
    expect(root.querySelectorAll('section[data-sheet]')).toHaveLength(4)
    fireEvent.click(tickBox(root, 'Notes'))
    await settle()
    fireEvent.click(tickBox(root, 'Notes'))
    await settle()
    expect(get.mock.calls.filter(([url]) => url === '/ipd/admissions/5/notes')).toHaveLength(1)
  })

  it('keeps the notes and lab reports to the days chosen', async () => {
    answers = everything()
    const root = await booklet('?parts=notes,lab&from=2026-11-25')
    expect(root.querySelectorAll('.print-note')).toHaveLength(1)
    expect((root.querySelector('input[type="date"]') as HTMLInputElement).value).toBe('2026-11-25')
    fireEvent.change(root.querySelectorAll<HTMLInputElement>('input[type="date"]')[1], { target: { value: '2026-11-24' } })
    await settle()
    expect(address).toContain('to=2026-11-24')
    expect(root.querySelectorAll('section[data-sheet]')).toHaveLength(0)
    expect(root.querySelector('.booklet-bar')?.textContent).toContain('Nothing on these days: notes; lab reports.')
  })

  it('marks the case printed when the admission pages go to the printer with it, for an IPD login', async () => {
    answers = everything()
    await booklet('?parts=notes')
    printed()
    expect(post).not.toHaveBeenCalled()
    cleanup()
    await booklet()
    printed()
    printed()
    expect(post.mock.calls).toEqual([['/ipd/admissions/5/papers/printed']])
  })

  it('says about how many A4 pages it comes to, counting each part’s own page breaks', async () => {
    answers = everything()
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
    const height = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { height: this.hasAttribute('data-sheet') ? 1100 : 0 } as DOMRect
    })
    const root = await booklet('?parts=admission')
    await wait(600)
    expect(root.querySelector('.booklet-bar')?.textContent).toContain('About 6 A4 pages.')
    width.mockRestore()
    height.mockRestore()
  })

  describe('with the medication administration record', () => {
    const nurse = { id: 8, name: 'Sample Nurse' }
    const readable = { ...contents, parts: { ...contents.parts, chart: { ready: true, readable: true, count: 3 }, summary: { ready: true, readable: true, approved: true }, mar: { ready: true, readable: true, count: 1 } } }
    const summary = { id: 3, diagnosis: 'Sample fever', course: null, medicines: [], follow_up_on: null, approved_at: '2026-11-28 11:00', approver: { id: 2, name: 'Dr Sample Rao', signature_text: null } }
    const chart = {
      vitals: [{ id: 1, recorded_at: '2026-11-25 08:00', temperature_f: 99.1, pulse: 88, bp_systolic: 120, bp_diastolic: 80, resp_rate: 18, spo2: 98, blood_sugar: null, pain_score: null, notes: null, recorder: nurse }],
      orders: [
        { id: 8, kind: 'medicine', title: 'Inj Sample Ceftriaxone', dose: '1 g', route: 'IV', frequency: 'BD', instructions: null, started_at: '2026-11-24 10:30', stopped_at: null, orderer: { name: 'Dr Sample Rao' }, stopper: null, doses: [{ id: 32, given_at: '2026-11-25 10:10', status: 'held', remarks: 'Nil by mouth', giver: nurse }, { id: 31, given_at: '2026-11-24 22:05', status: 'given', remarks: null, giver: nurse }] },
        { id: 9, kind: 'instruction', title: 'Sample soft diet', dose: null, route: null, frequency: null, instructions: null, started_at: '2026-11-24 10:40', stopped_at: null, orderer: { name: 'Dr Sample Rao' }, stopper: null, doses: [] },
      ],
      fluids: [],
      fluid_days: [],
    }
    const dose = (id: number, given_at: string, slot: string, slot_on: string, over: Partial<MarDose> = {}): MarDose => ({ id, given_at, status: 'given', remarks: null, dose_given: null, slot, slot_on, placed: false, giver: nurse, given_by: nurse.id, created_at: given_at, removable: false, ...over })
    const cell = (day: string, slot: string, doses: MarDose[]): MarCell => ({ slot, at: `${day} ${slot}`, due_from: `${day} ${slot}`, late_from: `${day} ${slot}`, reach_from: `${day} ${slot}`, window_to: `${day} ${slot}`, chase_until: null, state: doses.length === 0 ? 'missed' : doses.some((d) => d.status === 'given') ? 'done' : 'not_given', doses, covered_by: null, other_order_dose: null })
    const mar: Mar = {
      now: '2026-11-29 09:00',
      from: '2026-11-24',
      to: '2026-11-29',
      stay: { from: '2026-11-24', to: '2026-11-29' },
      open: true,
      columns: ['06:00', '10:00', '14:00', '18:00', '22:00'],
      orders: [{ id: 8, title: 'Inj Sample Ceftriaxone', dose: '1 g', route: 'IV', frequency: 'BD', instructions: null, started_at: '2026-11-24 10:30', stopped_at: null, timing: 'times', ticks: ['10:00', '22:00'], ticks_from: 'word', reason_needed: false, first_at: null, last_given: null, given_24h: 0, about_next: null, course_ended_on: null, planned_stop_on: null, dose_each_time: false, orderer: { id: 2, name: 'Dr Sample Rao' }, stopper: null, telephone: null }],
      days: [
        { date: '2026-11-24', rows: [{ order_id: 8, cells: { '10:00': cell('2026-11-24', '10:00', []), '22:00': cell('2026-11-24', '22:00', [dose(31, '2026-11-24 22:05', '22:00', '2026-11-24')]) }, stat: null, prn: [], other: [] }] },
        { date: '2026-11-25', rows: [{ order_id: 8, cells: { '10:00': cell('2026-11-25', '10:00', [dose(32, '2026-11-25 10:10', '10:00', '2026-11-25', { status: 'held', remarks: 'Nil by mouth' })]), '22:00': cell('2026-11-25', '22:00', [dose(33, '2026-11-26 00:30', '22:00', '2026-11-25')]) }, stat: null, prn: [], other: [] }] },
        { date: '2026-11-26', rows: [{ order_id: 8, cells: { '10:00': cell('2026-11-26', '10:00', []), '22:00': cell('2026-11-26', '22:00', []) }, stat: null, prn: [], other: [] }] },
      ],
      words: [],
      doctors: [],
    }
    const withRecord = (over: Record<string, unknown> = {}) => ({ ...everything(), '/ipd/admissions/5/booklet': readable, '/ipd/admissions/5/chart': chart, '/ipd/admissions/5/summary': summary, '/ipd/admissions/5/chart/mar': mar, ...over })
    const sheetsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('section[data-sheet]')]
    const sheetTitled = (root: HTMLElement, title: string) => sheetsOf(root).find((s) => s.querySelector('h2')?.textContent === title)

    it('reads it once, prints it after the discharge summary and before the papers, and leaves the medicines off the chart', async () => {
      answers = withRecord({ '/ipd/admissions/5': admission({}, { allergies: 'Sample penicillin' }) })
      const root = await booklet()
      expect(get.mock.calls.filter(([url]) => url === '/ipd/admissions/5/chart/mar')).toHaveLength(1)
      expect(tickOf(root, 'Medication administration record').textContent).toBe('Medication administration record1 medicine')
      const sheets = sheetsOf(root)
      expect(sheets.map((s) => s.querySelector('h2')?.textContent).slice(4)).toEqual(['Laboratory report', 'Inpatient chart', 'Discharge summary', 'Medication administration record', 'Medical certificate', 'Sample checklist'])
      expect(sheets.map((s) => s.className).slice(5, 8)).toEqual(['chart-print new-sheet', 'new-sheet', 'mar-sheet new-sheet'])

      // The chart keeps its observations and the other orders, and sends the reader to the record for the medicines.
      const chartSheet = sheetTitled(root, 'Inpatient chart')!
      expect(chartSheet.textContent).toContain('Medicines and every dose: see the medication administration record.')
      expect(chartSheet.textContent).toContain('Sample soft diet')
      expect(chartSheet.textContent).not.toContain('Inj Sample Ceftriaxone')
      expect(chartSheet.textContent).not.toContain('No orders written.')

      const record = sheetTitled(root, 'Medication administration record')!
      expect(record.querySelector('.receipt-meta')?.textContent).toContain('IPD no: IP00005')
      expect(record.querySelector('.mar-allergies')?.textContent).toBe('Allergies: Sample penicillin')
      expect([...record.querySelectorAll('.mar-orders tbody td')].map((td) => td.textContent)).toEqual(['Inj Sample Ceftriaxone', '1 g', 'IV', 'BD', '24 Nov 10:30 AMby Dr Sample Rao', ''])
      expect(record.querySelector('.mar-log th.mar-whose')?.textContent).toBe('Mr Sample Ravi Kumar · IP00005')
      expect([...record.querySelectorAll('.mar-log thead tr:last-child th')].map((th) => th.textContent)).toEqual(['Date', 'Drug & dose', 'Route', '06:00', '10:00', '14:00', '18:00', '22:00', 'PRN / other'])
      // One body a day, oldest first, each row dated; a dose not given ringed and pointing to its reason.
      expect([...record.querySelectorAll('.mar-log tbody')].map((tbody) => tbody.querySelector('td')?.textContent)).toEqual(['24 Nov', '25 Nov', '26 Nov'])
      const second = record.querySelectorAll('.mar-log tbody')[1].querySelectorAll('td')
      expect(second[3].textContent).toBe('–')
      expect(second[4].querySelector('.mar-omitted')?.textContent).toBe('SN')
      expect(second[4].textContent).toBe('SN110:10')
      expect(second[7].textContent).toBe('SN26 Nov 00:30')
      expect([...record.querySelectorAll('.mar-notes li')].map((li) => li.textContent)).toEqual(['Not given: Nil by mouth.'])
      expect(record.querySelector('.mar-key')?.textContent).toBe('Initials key: SN = Sample Nurse')
      await wait(5000)
      expect(window.print).not.toHaveBeenCalled()
    })

    it('keeps it to the days chosen, by the day of each chart time, without reading it again', async () => {
      answers = withRecord()
      const root = await booklet('?parts=mar&from=2026-11-25&to=2026-11-25')
      const record = sheetTitled(root, 'Medication administration record')!
      expect([...record.querySelectorAll('.mar-log tbody td:first-child')].map((td) => td.textContent)).toEqual(['25 Nov'])
      // No allergies on the record: no line for them.
      expect(record.querySelector('.mar-allergies')).toBeNull()
      fireEvent.change(root.querySelectorAll<HTMLInputElement>('input[type="date"]')[1], { target: { value: '2026-11-26' } })
      await settle()
      expect([...root.querySelectorAll('.mar-log tbody td:first-child')].map((td) => td.textContent)).toEqual(['25 Nov', '26 Nov'])
      expect(get.mock.calls.filter(([url]) => url === '/ipd/admissions/5/chart/mar')).toHaveLength(1)
    })

    it('is not read when it is not ticked, and then the chart lists the medicines with every dose, as before', async () => {
      answers = withRecord()
      const root = await booklet('?parts=chart')
      expect(asked()).not.toContain('/ipd/admissions/5/chart/mar')
      const chartSheet = sheetTitled(root, 'Inpatient chart')!
      expect(chartSheet.textContent).toContain('Inj Sample Ceftriaxone')
      expect(chartSheet.textContent).toContain('Nil by mouth')
      expect(chartSheet.textContent).not.toContain('see the medication administration record')
    })

    it('leaves the medicines on the chart when the record cannot be read, and says the record was not loaded', async () => {
      answers = Object.fromEntries(Object.entries(withRecord()).filter(([url]) => url !== '/ipd/admissions/5/chart/mar'))
      const root = await booklet('?parts=chart,mar')
      expect(sheetTitled(root, 'Medication administration record')).toBeUndefined()
      const chartSheet = sheetTitled(root, 'Inpatient chart')!
      expect(chartSheet.textContent).toContain('Inj Sample Ceftriaxone')
      expect(chartSheet.textContent).toContain('Nil by mouth')
      expect(root.querySelector('.booklet-bar .form-error')?.textContent).toContain('Not loaded: medication administration record.')
      expect(tickOf(root, 'Medication administration record').textContent).toContain('Could not be loaded')
    })

    it('leaves the medicines on the chart when the record has nothing on the days chosen', async () => {
      answers = withRecord()
      const root = await booklet('?parts=chart,mar&from=2026-11-28')
      expect(sheetTitled(root, 'Medication administration record')).toBeUndefined()
      expect(root.querySelector('.booklet-bar')?.textContent).toContain('Nothing on these days: medication administration record.')
      expect(sheetTitled(root, 'Inpatient chart')?.textContent).toContain('Inj Sample Ceftriaxone')
    })

    it('opens with a server one release behind, which does not name the record yet, and never asks for it', async () => {
      const older: Partial<typeof readable.parts> = { ...readable.parts }
      delete older.mar
      answers = withRecord({ '/ipd/admissions/5/booklet': { ...readable, parts: older } })
      const root = await booklet()
      expect(root.querySelectorAll('.part-tick input')).toHaveLength(13)
      expect([tickBox(root, 'Medication administration record').checked, tickBox(root, 'Medication administration record').disabled]).toEqual([false, true])
      expect(asked()).not.toContain('/ipd/admissions/5/chart/mar')
      expect(sheetTitled(root, 'Inpatient chart')?.textContent).toContain('Inj Sample Ceftriaxone')
    })

    describe('and the nursing pages', () => {
      const nandini = { id: 12, name: 'Sample Nandini' }
      const nursingParts = {
        ...readable.parts,
        pain: { ready: true, readable: true, count: 1 },
        morse: { ready: true, readable: true, count: 1 },
        diabetic: { ready: true, readable: true, count: 2 },
        tpr: { ready: true, readable: true, count: 3 },
        iv: { ready: true, readable: true, count: 2 },
        nursing: { ready: true, readable: true, count: 1 },
      }
      const totals = { iv: 500, oral_rt: 200, other_in: 0, intake: 700, output: 350, others: 0, out: 350, balance: 350 }
      const tprRow = (at: string, over: Partial<TprRow> = {}): TprRow => ({ at, vital_id: null, bp: null, pulse: null, resp_rate: null, temperature_f: null, spo2: null, io: {}, other_in: 0, fluids: [], pain: null, notes: null, by: [nandini], late: false, entered_at: at, after_discharge: false, removable: false, ...over })
      const rounds: Rounds = {
        day_starts: '08:00',
        columns: [],
        days: [
          {
            date: '2026-11-24',
            from: '2026-11-24 09:00',
            to: '2026-11-25 08:00',
            whole: false,
            rows: [
              tprRow('2026-11-24 10:00', { vital_id: 1, bp: '120/80', pulse: 88, resp_rate: 18, temperature_f: 99.1, spo2: 98, io: { iv: 500, oral_rt: 200 }, fluids: [{ id: 1, direction: 'in', kind: 'IV fluid', column: 'iv', amount_ml: 500, notes: null, dose_id: null }, { id: 2, direction: 'in', kind: 'Oral', column: 'oral_rt', amount_ml: 200, notes: null, dose_id: null }] }),
              tprRow('2026-11-25 06:00', { io: { output: 350 }, fluids: [{ id: 3, direction: 'out', kind: 'Urine', column: 'output', amount_ml: 350, notes: null, dose_id: null }] }),
            ],
            totals,
            not_counted: [{ dose_id: 41, order_id: 6, title: 'Sample NS 500 ml', why: 'not_added', at: '2026-11-24 15:00', volume_ml: 500 }],
          },
          { date: '2026-11-25', from: '2026-11-25 08:00', to: '2026-11-26 08:00', whole: true, rows: [tprRow('2026-11-25 10:00', { vital_id: 2, pulse: 84 })], totals: { ...totals, iv: 0, oral_rt: 0, intake: 0, output: 0, out: 0, balance: 0 }, not_counted: [] },
        ],
        pain: [
          { vital_id: 1, at: '2026-11-24 10:00', scale: 'nrs', detail: null, score: 4, by: nandini, removable: false },
          { vital_id: 3, at: '2026-11-24 14:00', scale: 'flacc', detail: { face: 1, legs: 1, activity: 0, cry: 1, consolability: 0 }, score: 3, by: nandini, removable: false },
        ],
        open: true,
        now: '2026-11-29 09:00',
        count: 3,
      }
      const scores: Scores = {
        // The booklet's six risk factors, as the server defines them (AdmissionScore::MORSE).
        scale: {
          items: [
            { key: 'falls', label: 'History of Falls', answers: [{ key: 'yes', label: 'Yes', points: 25 }, { key: 'no', label: 'No', points: 0 }] },
            { key: 'secondary', label: 'Secondary Diagnosis', answers: [{ key: 'yes', label: 'Yes', points: 15 }, { key: 'no', label: 'No', points: 0 }] },
            { key: 'aid', label: 'Ambulatory Aid', answers: [{ key: 'furniture', label: 'Furniture', points: 30 }, { key: 'crutches', label: 'Crutches/Cane/Walker', points: 15 }, { key: 'none', label: 'None / Bedrest / Wheel Chair', points: 0 }] },
            { key: 'iv', label: 'IV / Heparin Lock', answers: [{ key: 'yes', label: 'Yes', points: 20 }, { key: 'no', label: 'No', points: 0 }] },
            { key: 'gait', label: 'Gait / Transferring', answers: [{ key: 'impaired', label: 'Impaired', points: 20 }, { key: 'weak', label: 'Weak', points: 10 }, { key: 'normal', label: 'Normal / Bedrest / Immobile', points: 0 }] },
            { key: 'mental', label: 'Mental Status', answers: [{ key: 'forgets', label: 'Forgets Limitations', points: 15 }, { key: 'oriented', label: 'Oriented to Own Ability', points: 0 }] },
          ],
          bands: [
            { key: 'low', from: 0, to: 24, label: 'Low Risk' },
            { key: 'moderate', from: 25, to: 44, label: 'Moderate Risk' },
            { key: 'high', from: 45, to: null, label: 'High Risk' },
          ],
        },
        scores: [
          {
            id: 1,
            scored_at: '2026-11-25 09:30',
            items: [
              { key: 'falls', answer: 'yes', points: 25 },
              { key: 'secondary', answer: 'no', points: 0 },
              { key: 'aid', answer: 'none', points: 0 },
              { key: 'iv', answer: 'no', points: 0 },
              { key: 'gait', answer: 'impaired', points: 20 },
              { key: 'mental', answer: 'oriented', points: 0 },
            ],
            total: 45,
            band: 'high',
            occasion: 'fall',
            remarks: 'Sample bed rails up',
            by: nurse,
            removable: false,
          },
        ],
        hints: {},
        due: null,
        open: true,
        now: '2026-11-29 09:00',
      }
      const sugar: SugarSheet = {
        dm: { since: { item_id: 4, title: 'Type 2 diabetes', since: '2018' }, home: [] },
        rows: [
          {
            at: '2026-11-25 06:00',
            vital_id: 5,
            grbs: 286,
            grbs_mark: null,
            urine_sugar: '++',
            urine_ketones: 'Nil',
            by: nandini,
            insulin: [{ dose_id: 51, order_id: 7, title: 'Inj Sample Actrapid', group: 'insulin', dose_given: '8 units', dose: null, route: 'SC', status: 'given', remarks: null, given_by: nurse, at: '2026-11-25 06:10', removable: false }],
            removable: false,
          },
          { at: '2026-11-25 22:00', vital_id: 6, grbs: null, grbs_mark: 'HI', urine_sugar: null, urine_ketones: null, by: nurse, insulin: [], removable: true },
        ],
        open: true,
        now: '2026-11-29 09:00',
      }
      const infusion = (dose_id: number, side: 'fluid' | 'drug', title: string, started_at: string, ended_at: string | null): InfusionRow => ({ dose_id, order_id: dose_id, title, dose: null, route: 'IV', instructions: null, side, started_at, started_by: nurse, rate: '100 ml/hr', rates: [], ended_at, ended_by: ended_at ? nandini : null, volume_ml: ended_at ? 500 : null, intake_id: null, remarks: null, removable: false, end_removable: false, intake_addable: false })
      const iv: IvSheet = { rows: [infusion(41, 'fluid', 'Sample NS 500 ml', '2026-11-24 11:00', '2026-11-24 15:00'), infusion(42, 'drug', 'Inj Sample Metronidazole 100 ml', '2026-11-25 10:00', null)], open: true, now: '2026-11-29 09:00' }
      const handover = { ...notes[0], handover_for: '2026-11-25 20:00', handover_kind: 'shift' as const, handover_at: '2026-11-25 20:00', taker: null, taken_at: null }
      const sugarChart = { ...chart, vitals: [...chart.vitals, { id: 7, recorded_at: '2026-11-25 22:00', temperature_f: null, pulse: null, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, blood_sugar_mark: 'HI' as const, pain_score: null, notes: 'Sample meter HI', recorder: nurse }] }
      const withNursing = (over: Record<string, unknown> = {}) =>
        withRecord({
          '/ipd/admissions/5/booklet': { ...readable, parts: nursingParts },
          '/ipd/admissions/5/notes': [handover, notes[1]],
          '/ipd/admissions/5/chart': sugarChart,
          '/ipd/admissions/5/chart/rounds': rounds,
          '/ipd/admissions/5/chart/scores': scores,
          '/ipd/admissions/5/chart/sugar': sugar,
          '/ipd/admissions/5/chart/iv': iv,
          ...over,
        })
      const callsTo = (url: string) => get.mock.calls.filter(([asked]) => asked === url).length
      /** The chart sheet's own section under this heading. */
      const sectionOf = (sheet: HTMLElement, heading: string) => [...sheet.querySelectorAll('section h3')].find((h3) => h3.textContent === heading)?.parentElement as HTMLElement

      it('reads each from where its screen reads it, once: the TPR and pain sheets one read of the rounds, the notes and nurse notes one of the notes', async () => {
        answers = withNursing()
        await booklet()
        for (const url of ['rounds', 'scores', 'sugar', 'iv'].map((source) => `/ipd/admissions/5/chart/${source}`)) expect(callsTo(url)).toBe(1)
        expect(callsTo('/ipd/admissions/5/notes')).toBe(1)
      })

      it('prints them in the booklet’s order: pain and fall risk on one sheet after the admission pages, the nurse’s pages after the chart', async () => {
        answers = withNursing()
        const root = await booklet()
        expect(sheetsOf(root).map((s) => s.querySelector('h2')?.textContent)).toEqual([
          'Admission booklet',
          'Patient information record',
          'General consent',
          'Pain and fall risk assessment',
          'Notes',
          'Laboratory report',
          'Inpatient chart',
          'Diabetic chart',
          'TPR and intake / output chart',
          'Intravenous fluid infusion chart',
          'Nurse notes',
          'Discharge summary',
          'Medication administration record',
          'Medical certificate',
          'Sample checklist',
        ])
        expect(sheetTitled(root, 'Pain and fall risk assessment')?.className).toBe('log-sheet pain-sheet morse-sheet new-sheet')
        expect(tickOf(root, 'TPR and intake / output').textContent).toBe('TPR and intake / output3 entries')
        expect(tickOf(root, 'Nurse notes and handover').textContent).toBe('Nurse notes and handover1 nursing note')
      })

      it('prints each nursing page with whose it is on every printed page, its rows dated, its names typed', async () => {
        answers = withNursing()
        const root = await booklet()
        const tpr = sheetTitled(root, 'TPR and intake / output chart')!
        expect(tpr.querySelector('.tpr-log th.log-whose')?.textContent).toBe('TPR and intake / output chart · Mr Sample Ravi Kumar · PH00012 · IP00005Initials key: SN2 = Sample Nandini')
        expect([...tpr.querySelectorAll('.tpr-log thead tr:last-child th')].map((th) => th.textContent)).toEqual(['Date & Time', 'BPmmHg', 'PR/min', 'RR/min', 'Temp°F', 'SpO₂%', 'IVml', 'Oral / RTml', 'Total inmlTotal (IV+Oral/RT)', 'UrinemlOutput', 'Other outputmlTotal / Others'])
        const first = tpr.querySelectorAll('.tpr-log tbody')[0]
        expect(first.querySelector('tr.log-day')?.textContent).toBe('24 Nov 2026 · 9:00 AM to 8:00 AM 25 Nov')
        expect([...first.querySelectorAll('tr.log-row')[0].querySelectorAll('td')].map((td) => td.textContent)).toEqual(['24 Nov 10:00 SN2', '120/80', '88', '18', '99.1', '98', '500', '200', '700', '', ''])
        expect(first.querySelector('tr.log-total td')?.textContent).toBe('Total, 24 Nov 9:00 AM to 25 Nov 8:00 AM · in 700 · out 350 · balance +350 ml')
        expect(first.querySelector('tr.log-total + tr.log-note')?.textContent).toBe('Not in this total: Sample NS 500 ml finished 3:00 PM, 500 ml, not added to intake.')
        expect(tpr.querySelectorAll('.tpr-log tbody.log-keep')).toHaveLength(2)

        const pain = sheetTitled(root, 'Pain and fall risk assessment')!
        expect([...pain.querySelectorAll('.pain-nrs tbody td')].map((td) => td.textContent)).toEqual(['24 Nov 10:00', '4', 'Uncomfortable', 'SN2'])
        expect(pain.querySelector('.morse-log tbody tr.log-row')?.textContent).toContain('High Risk')
        // Each answer with the points it scored, as stored; what made it due in the time's cell; the nurse by name.
        expect([...pain.querySelectorAll('.morse-log tbody tr.log-row td')].map((td) => td.textContent)).toEqual(['25 Nov 09:30after a fall', 'Yes25', 'No0', 'None / Bedrest / Wheel Chair0', 'No0', 'Impaired20', 'Oriented to Own Ability0', '45', 'High Risk', 'Sample Nurse'])
        expect(pain.querySelector('.morse-log .morse-high')?.textContent).toBe('High Risk')
        expect(pain.querySelector('.morse-log tr.log-note')?.textContent).toBe('Remarks: Sample bed rails up')
        // Whose sheet it is prints once at its head, not again for the fall-risk half.
        expect(pain.querySelectorAll('.receipt-meta')).toHaveLength(1)

        const diabetic = sheetTitled(root, 'Diabetic chart')!
        expect(diabetic.querySelector('.dm-since')?.textContent).toBe('DM since: Type 2 diabetes, since 2018From the health summary')
        expect(diabetic.querySelectorAll('.dm-drugs tr.dm-blank')).toHaveLength(5)
        expect([...diabetic.querySelectorAll('.dm-log tbody tr.log-row')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))).toEqual([
          // The insulin was given ten minutes after the reading it was recorded on: its own time prints under the dose.
          ['25 Nov', '06:00', '++', 'Nil', '286', 'Inj Sample Actrapid', '8 unitsat 06:10', 'GRBS: Sample Nandini · SC · Sample Nurse'],
          ['25 Nov', '22:00', '', '', 'HI', '', '', 'Sample Nurse'],
        ])

        const ivSheet = sheetTitled(root, 'Intravenous fluid infusion chart')!
        expect([...ivSheet.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['IV fluids', 'IV medications'])
        expect([...ivSheet.querySelectorAll('.iv-fluids tbody td')].map((td) => td.textContent)).toEqual(['24 Nov 11:00', 'Sample NS 500 ml', '100 ml/hr from 11:00 AM', 'Sample Nurse', '15:00 · Sample Nandini', '500 ml'])
        expect([...ivSheet.querySelectorAll('.iv-drugs tbody td')].map((td) => td.textContent)).toEqual(['25 Nov', 'Inj Sample Metronidazole 100 ml', '10:00 – running', 'Sample Nurse', '100 ml/hr from 10:00 AM'])

        const nurseNotes = sheetTitled(root, 'Nurse notes')!
        expect([...nurseNotes.querySelectorAll('.nn-log thead tr:last-child th')].map((th) => th.textContent)).toEqual(['Date & Time', 'Nurse notes', 'Hand-over given', 'Hand-over taken'])
        expect([...nurseNotes.querySelectorAll('.nn-log tbody td')].map((td) => td.textContent)).toEqual(['25 Nov 20:00', 'BP: 120/80 · Pulse (/min): 84Sample night note— Sample Nurse', 'Sample Nurse, 8:00 PMfor the 8 PM handover', 'Not marked taken'])
      })

      it('fits every log within the 182 mm the paper leaves, each column given its width by the print rules', async () => {
        answers = withNursing()
        const root = await booklet()
        // Each rule ".booklet .<table> col.<column> { width: Nmm; }" of printSheets.css, read as the browser would match it.
        const css = readFileSync(join(__dirname, '..', '..', 'printSheets.css'), 'utf8')
        const widths = [...css.matchAll(/\.booklet \.([\w-]+) col\.([\w-]+) \{ width: ([\d.]+)mm; \}/g)].map((m) => ({ table: m[1], col: m[2], mm: Number(m[3]) }))
        const logs = [...root.querySelectorAll<HTMLTableElement>('table.log-table')].filter((table) => table.querySelector('col'))
        const sums = logs.map((table) => {
          const cols = [...table.querySelectorAll('col')].map((col) => widths.find((w) => table.classList.contains(w.table) && col.classList.contains(w.col))?.mm)
          expect(cols.every((mm) => mm !== undefined)).toBe(true)
          return [[...table.classList].filter((name) => name !== 'log-table').join(' '), cols.reduce<number>((sum, mm) => sum + (mm ?? 0), 0)] as const
        })
        // Every log of the six pages: the FLACC and 0-10 logs and the FLACC scale, the Morse scale and log, the diabetic
        // drugs and log, the TPR chart, both IV tables and the nurse notes.
        expect(sums.map(([name]) => name).sort()).toEqual(['dm-drugs', 'dm-log', 'iv-log iv-drugs', 'iv-log iv-fluids', 'morse-legend', 'morse-log', 'nn-log', 'pain-legend', 'pain-log pain-flacc', 'pain-log pain-nrs', 'tpr-log'])
        expect(sums.filter(([, mm]) => mm > 182)).toEqual([])
        // Each uses the width the paper gives it, as the booklet's own pages do.
        expect(sums.filter(([, mm]) => mm < 180)).toEqual([])
      })

      it('counts a log’s pages as the printer lays them out: its heading again on each page, and a day moved whole to the next', async () => {
        answers = withNursing()
        const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
        // Plain paper leaves about 1,047 px a page. Whose sheet it is and its heading take 500 px; the log's two days
        // are 600 px each under a 40 px heading: 1,740 px in all, under two pages by height alone, but the first day
        // does not fit beside the heading, and the second not beside the first.
        const height = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
          const px = this.hasAttribute('data-sheet') ? 1740 : this.matches('table.log-table') ? 1240 : this.tagName === 'THEAD' ? 40 : this.matches('tbody.log-keep') ? 600 : 0
          return { height: px } as DOMRect
        })
        const root = await booklet('?parts=tpr')
        await wait(600)
        expect(root.querySelector('.booklet-bar')?.textContent).toContain('About 3 A4 pages.')
        width.mockRestore()
        height.mockRestore()
      })

      it('prints a FLACC score item by item under the booklet’s FLACC scale, and its total as the server worked it out', async () => {
        answers = withNursing()
        const root = await booklet('?parts=pain')
        const pain = sheetTitled(root, 'Pain assessment scale')!
        expect([...pain.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Pain scale: 0–5 years (FLACC)', 'Pain scale: above 5 years (numeric rating, 0–10)'])
        expect([...pain.querySelectorAll('.pain-legend:not(.pain-scale) tbody tr')].map((tr) => tr.querySelector('td')?.textContent)).toEqual(['Face', 'Legs', 'Activity', 'Cry', 'Consolability'])
        expect([...pain.querySelectorAll('.pain-flacc tbody td')].map((td) => td.textContent)).toEqual(['24 Nov 14:00', '1', '1', '0', '1', '0', '3', 'SN'])
      })

      it('leaves to the TPR sheet the chart’s rounds, intake and output, and to the nurse notes the nursing notes, so nothing prints twice', async () => {
        answers = withNursing()
        const root = await booklet()
        const chartSheet = sheetTitled(root, 'Inpatient chart')!
        expect(chartSheet.textContent).toContain('Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart, the pain scores on the pain assessment and the sugar readings on the diabetic chart.')
        expect(chartSheet.textContent).toContain('Every intake and output entry, and each fluid day’s total, print on the TPR and intake / output chart.')
        expect(sectionOf(chartSheet, 'Observations').querySelectorAll('table')).toHaveLength(0)
        // Its other orders stay, and its medicines go to the medicine record as before.
        expect(chartSheet.textContent).toContain('Sample soft diet')
        const notesSheet = sheetTitled(root, 'Notes')!
        expect([...notesSheet.querySelectorAll('.print-note p:first-child')].map((p) => p.textContent)).toEqual(['10:00 AM · Clinical · Dr Sample Rao'])
        expect(notesSheet.textContent).toContain('Nursing notes and handovers: see the nurse notes.')
      })

      it('keeps on the chart, beside the TPR sheet, the sugar readings and pain scores whose own sheets do not print', async () => {
        answers = withNursing()
        const root = await booklet('?parts=chart,tpr')
        const chartSheet = sheetTitled(root, 'Inpatient chart')!
        expect(chartSheet.textContent).toContain('Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart.')
        const table = sectionOf(chartSheet, 'Observations').querySelector('table')!
        expect([...table.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Time', 'Sugar', 'Pain', 'Note', 'By'])
        expect([...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))).toEqual([['25 Nov 2026 10:00 PM', 'HI', '', 'Sample meter HI', 'Sample Nurse']])
        // With the diabetic chart ticked too, only the pain scores stay (none on these days): no table.
        cleanup()
        const both = await booklet('?parts=chart,tpr,diabetic')
        expect(sectionOf(sheetTitled(both, 'Inpatient chart')!, 'Observations').querySelector('table')).toBeNull()
        // With the pain scores printed on their own page, the chart keeps the sugar readings alone, and its line about
        // the readings it could not hold names the page that prints them all.
        cleanup()
        answers = withNursing({ '/ipd/admissions/5/chart': { ...sugarChart, counts: { vitals: 412, fluids: 0 } } })
        const sugarOnly = await booklet('?parts=chart,tpr,pain')
        const kept = sectionOf(sheetTitled(sugarOnly, 'Inpatient chart')!, 'Observations')
        expect([...kept.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Time', 'Sugar', 'Note', 'By'])
        expect(kept.textContent).toContain('The latest 2 of the stay’s 412 observations were read for this chart: the case sheet’s diabetic chart prints them all.')
      })

      describe('printed from a later day', () => {
        // A round at 2:00 AM on the 25th: the server files it in the fluid day of the 24th (8 AM to 8 AM), as on paper.
        const night = { id: 21, recorded_at: '2026-11-25 02:00', temperature_f: 101.2, pulse: 112, bp_systolic: 90, bp_diastolic: 60, resp_rate: 24, spo2: 95, blood_sugar: null, pain_score: null, notes: 'Sample rigors, doctor told', recorder: nandini }
        const morning = { id: 2, recorded_at: '2026-11-25 10:00', temperature_f: null, pulse: 84, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, pain_score: null, notes: null, recorder: nandini }
        const nightRow = tprRow('2026-11-25 02:00', { vital_id: 21, bp: '90/60', pulse: 112, resp_rate: 24, temperature_f: 101.2, spo2: 95, notes: 'Sample rigors, doctor told' })
        const withNight: Rounds = { ...rounds, days: [{ ...rounds.days[0], rows: [...rounds.days[0].rows, nightRow] }, rounds.days[1]] }
        const dayLines = (sheet: HTMLElement) => [...sheet.querySelectorAll('.tpr-log tr.log-day')].map((tr) => tr.textContent)

        it('prints on the TPR sheet, with its whole fluid day, a round of the first day chosen before 8 AM that the chart’s latest readings leave out', async () => {
          // The chart read only the stay's latest observation of 412; the rounds are read whole.
          answers = withNursing({ '/ipd/admissions/5/chart': { ...chart, vitals: [morning], counts: { vitals: 412, fluids: 0 } }, '/ipd/admissions/5/chart/rounds': withNight })
          const root = await booklet('?parts=chart,tpr&from=2026-11-25&to=2026-11-25')
          const tprSheet = sheetTitled(root, 'TPR and intake / output chart')!
          expect(tprSheet.textContent).toContain('101.2')
          expect(tprSheet.textContent).toContain('Sample rigors, doctor told')
          // The fluid day of the 24th runs to 8 AM on the 25th: it prints whole, from its start, with the total
          // the server sent, and then the 25th's own day.
          expect(dayLines(tprSheet)).toEqual(['24 Nov 2026 · 9:00 AM to 8:00 AM 25 Nov', '25 Nov 2026 · 8:00 AM to 8:00 AM 26 Nov'])
          expect(tprSheet.querySelector('.tpr-log tr.log-total td')?.textContent).toBe('Total, 24 Nov 9:00 AM to 25 Nov 8:00 AM · in 700 · out 350 · balance +350 ml')
          // The chart leaves every round to it, and its lines name where the rest of what it could not read prints.
          const chartSheet = sheetTitled(root, 'Inpatient chart')!
          expect(sectionOf(chartSheet, 'Observations').querySelector('table')).toBeNull()
          expect(chartSheet.textContent).not.toContain('Sample rigors, doctor told')
          expect(chartSheet.textContent).toContain('Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart.')
          expect(chartSheet.textContent).toContain('The latest 1 of the stay’s 412 observations were read for this chart: the case sheet’s pain assessment and diabetic chart print them all.')
        })

        it('leaves that round to the TPR sheet when the chart holds it too, so it prints once', async () => {
          answers = withNursing({ '/ipd/admissions/5/chart': { ...chart, vitals: [morning, night] }, '/ipd/admissions/5/chart/rounds': withNight })
          const root = await booklet('?parts=chart,tpr&from=2026-11-25&to=2026-11-25')
          const tprSheet = sheetTitled(root, 'TPR and intake / output chart')!
          expect(tprSheet.textContent).toContain('25 Nov 02:00')
          expect(tprSheet.textContent).toContain('Sample rigors, doctor told')
          const chartSheet = sheetTitled(root, 'Inpatient chart')!
          expect(sectionOf(chartSheet, 'Observations').querySelector('table')).toBeNull()
          expect(chartSheet.textContent).not.toContain('Sample rigors, doctor told')
          expect(chartSheet.textContent).not.toContain('listed here')
        })

        it('keeps on the chart, with its readings and note, a round the TPR sheet does not print', async () => {
          // The rounds were read before the 12:00 round was charted, the chart after: the TPR sheet prints what
          // it read, and the chart keeps the one round it does not hold.
          const noon = { id: 23, recorded_at: '2026-11-25 12:00', temperature_f: 100.4, pulse: 96, bp_systolic: 110, bp_diastolic: 70, resp_rate: 20, spo2: 97, blood_sugar: null, pain_score: null, notes: 'Sample chill, sponged', recorder: nandini }
          answers = withNursing({ '/ipd/admissions/5/chart': { ...chart, vitals: [noon, morning, night] }, '/ipd/admissions/5/chart/rounds': withNight })
          const root = await booklet('?parts=chart,tpr&from=2026-11-25&to=2026-11-25')
          expect(sheetTitled(root, 'TPR and intake / output chart')!.textContent).not.toContain('Sample chill, sponged')
          const chartSheet = sheetTitled(root, 'Inpatient chart')!
          const table = sectionOf(chartSheet, 'Observations').querySelector('table')!
          expect([...table.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Time', 'Temp °F', 'Pulse', 'BP', 'Resp', 'SpO₂', 'Sugar', 'Pain', 'Note', 'By'])
          // That round with its readings and note; the 02:00 and 10:00 ones, on the TPR sheet, not printed twice.
          expect([...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))).toEqual([
            ['25 Nov 2026 12:00 PM', '100.4', '96', '110/70', '20', '97', '', '', 'Sample chill, sponged', 'Sample Nandini'],
          ])
          expect(chartSheet.textContent).toContain('Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart. Rounds not on the TPR chart are listed here.')
        })

        it('keeps the pain, fall-risk, diabetic, IV and nurse notes pages to the days chosen, as before', async () => {
          answers = withNursing()
          const root = await booklet('?parts=pain,morse,diabetic,tpr,iv,nursing&from=2026-11-25&to=2026-11-25')
          // The TPR sheet takes the fluid day of the 24th, which runs to 8 AM on the 25th, with the 25th's own.
          expect(dayLines(sheetTitled(root, 'TPR and intake / output chart')!)).toEqual(['24 Nov 2026 · 9:00 AM to 8:00 AM 25 Nov', '25 Nov 2026 · 8:00 AM to 8:00 AM 26 Nov'])
          // The other pages keep their own days: the pain scores of the 24th stay off, the fall-risk score, the sugar
          // readings and the nurse note of the 25th print, and the IV chart only what ran on the 25th.
          expect(sheetsOf(root).map((s) => s.querySelector('h2')?.textContent)).toEqual(['Fall risk assessment', 'Diabetic chart', 'TPR and intake / output chart', 'Intravenous fluid infusion chart', 'Nurse notes'])
          expect(root.querySelector('.booklet-bar')?.textContent).toContain('Nothing on these days: pain assessment.')
          expect([...sheetTitled(root, 'Fall risk assessment')!.querySelectorAll('.morse-log tbody tr.log-row')].map((tr) => tr.querySelector('td')?.textContent)).toEqual(['25 Nov 09:30after a fall'])
          expect([...sheetTitled(root, 'Diabetic chart')!.querySelectorAll('.dm-log tbody tr.log-row')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 2).map((td) => td.textContent))).toEqual([
            ['25 Nov', '06:00'],
            ['25 Nov', '22:00'],
          ])
          const ivSheet = sheetTitled(root, 'Intravenous fluid infusion chart')!
          expect(ivSheet.querySelector('.iv-fluids')).toBeNull()
          expect([...ivSheet.querySelectorAll('.iv-drugs tbody td')].map((td) => td.textContent).slice(0, 3)).toEqual(['25 Nov', 'Inj Sample Metronidazole 100 ml', '10:00 – running'])
          expect([...sheetTitled(root, 'Nurse notes')!.querySelectorAll('.nn-log tbody tr.log-row')].map((tr) => tr.querySelector('td')?.textContent)).toEqual(['25 Nov 20:00'])
        })

        it('counts the pages of the fluid day it reaches back into, as the printer lays them out', async () => {
          answers = withNursing()
          const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
          // As in the count of the whole stay: whose sheet it is and its heading take 500 px, and each day of the
          // log is 600 px under a 40 px heading, here as many days as the sheet shows.
          const height = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const days = this.querySelectorAll('tbody.log-keep').length
            const px = this.hasAttribute('data-sheet') ? 540 + 600 * days : this.matches('table.log-table') ? 40 + 600 * days : this.tagName === 'THEAD' ? 40 : this.matches('tbody.log-keep') ? 600 : 0
            return { height: px } as DOMRect
          })
          const root = await booklet('?parts=tpr&from=2026-11-25&to=2026-11-25')
          await wait(600)
          // The day of the 24th and the 25th's: neither fits beside the other, so three pages.
          expect(root.querySelector('.booklet-bar')?.textContent).toContain('About 3 A4 pages.')
          expect(root.querySelectorAll('.tpr-log tbody.log-keep')).toHaveLength(2)
          width.mockRestore()
          height.mockRestore()
        })
      })

      it('keeps a urine check on the chart, and says under its fluid days what their intake leaves out', async () => {
        const urine = { id: 8, recorded_at: '2026-11-25 07:00', temperature_f: null, pulse: null, bp_systolic: null, bp_diastolic: null, resp_rate: null, spo2: null, blood_sugar: null, urine_sugar: '++', urine_ketones: 'Nil', pain_score: null, notes: null, recorder: nurse }
        const fluid = { id: 1, recorded_at: '2026-11-25 06:00', direction: 'out' as const, kind: 'Urine', amount_ml: 350, notes: null, recorder: nandini }
        const chartWithDays = {
          ...sugarChart,
          vitals: [...sugarChart.vitals, urine],
          fluids: [fluid],
          fluid_days: [{ date: '2026-11-24', in: 0, out: 350, balance: -350, from: '2026-11-24 09:00', to: '2026-11-25 08:00', whole: false, not_counted: [{ dose_id: 41, order_id: 6, title: 'Sample NS 500 ml', why: 'running' as const, at: '2026-11-24 15:00', volume_ml: null }] }],
        }
        answers = withNursing({ '/ipd/admissions/5/chart': chartWithDays })
        const root = await booklet('?parts=chart')
        const chartSheet = sheetTitled(root, 'Inpatient chart')!
        const rows = [...sectionOf(chartSheet, 'Observations').querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
        expect(rows.find((cells) => cells[0] === '25 Nov 2026 7:00 AM')?.[6]).toBe('Urine sugar ++ · ketones Nil')
        const io = sectionOf(chartSheet, 'Intake and output')
        expect(io.querySelector('tbody td')?.textContent).toBe('24 Nov, 9:00 AM to 8:00 AM 25 Nov')
        expect(io.textContent).toContain('Not in these totals: 24 Nov, 9:00 AM to 8:00 AM 25 Nov: Sample NS 500 ml running since 3:00 PM, counted when finished.')
        // Beside the TPR sheet with the diabetic chart not printed, the urine check is kept with the sugar readings.
        cleanup()
        const beside = await booklet('?parts=chart,tpr')
        const keptRows = [...sectionOf(sheetTitled(beside, 'Inpatient chart')!, 'Observations').querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td')?.textContent)
        expect(keptRows).toEqual(['25 Nov 2026 7:00 AM', '25 Nov 2026 10:00 PM'])
      })

      it('keeps the chart as it always was when the TPR sheet does not print, and says what its latest readings leave out', async () => {
        answers = withNursing({ '/ipd/admissions/5/chart': { ...sugarChart, counts: { vitals: 412, fluids: 0 } } })
        const root = await booklet('?parts=chart')
        const chartSheet = sheetTitled(root, 'Inpatient chart')!
        expect([...sectionOf(chartSheet, 'Observations').querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Time', 'Temp °F', 'Pulse', 'BP', 'Resp', 'SpO₂', 'Sugar', 'Pain', 'Note', 'By'])
        expect(chartSheet.textContent).toContain('The latest 2 of the stay’s 412 observations were read for this chart: the case sheet’s TPR and intake / output chart prints them all.')
        // The nursing pages' reads are never made for a part not ticked.
        expect(asked()).not.toContain('/ipd/admissions/5/chart/rounds')
      })

      it('prints the pain scale and the fall-risk score each on its own sheet when only one of them prints', async () => {
        answers = withNursing()
        const root = await booklet('?parts=morse')
        expect(sheetsOf(root).map((s) => [s.querySelector('h2')?.textContent, s.className])).toEqual([['Fall risk assessment', 'log-sheet morse-sheet']])
        cleanup()
        const pain = await booklet('?parts=pain')
        expect(sheetsOf(pain).map((s) => [s.querySelector('h2')?.textContent, s.className])).toEqual([['Pain assessment scale', 'log-sheet pain-sheet']])
        // Whose initials they are: on the pain sheet alone, Sample Nandini is the only SN.
        expect(pain.querySelector('.pain-nrs th.log-whose')?.textContent).toBe('Pain assessment · Mr Sample Ravi Kumar · PH00012 · IP00005Initials key: SN = Sample Nandini')
      })

      it('gives each person one set of initials across the medicine record, the TPR sheet and the pain sheet', async () => {
        answers = withNursing()
        const root = await booklet()
        // Sample Nurse (8) gave the medicines; Sample Nandini (12) charted the rounds: one SN, the other SN2, on every sheet.
        expect(sheetTitled(root, 'Medication administration record')?.querySelector('.mar-key')?.textContent).toBe('Initials key: SN = Sample Nurse')
        expect(sheetTitled(root, 'TPR and intake / output chart')?.querySelector('.log-key')?.textContent).toBe('Initials key: SN2 = Sample Nandini')
        expect(sheetTitled(root, 'Pain and fall risk assessment')?.querySelector('.log-key')?.textContent).toBe('Initials key: SN2 = Sample Nandini')
      })

      it('says which ticked pages have nothing on the days chosen, TPR and IV in their own capitals', async () => {
        answers = withNursing()
        const root = await booklet('?parts=tpr,iv,morse,nursing&from=2026-11-27')
        // The run started on the 25th has no end recorded: it is kept for these days, so the IV chart still prints it.
        expect(sheetsOf(root).map((s) => s.querySelector('h2')?.textContent)).toEqual(['Intravenous fluid infusion chart'])
        expect(root.querySelector('.booklet-bar')?.textContent).toContain('Nothing on these days: fall risk (Morse); TPR and intake / output; nurse notes and handover.')
        cleanup()
        answers = withNursing({ '/ipd/admissions/5/chart/iv': { ...iv, rows: iv.rows.slice(0, 1) } })
        const quiet = await booklet('?parts=tpr,iv,morse,nursing&from=2026-11-27')
        expect(quiet.querySelector('.booklet-bar')?.textContent).toContain('Nothing on these days: fall risk (Morse); TPR and intake / output; IV fluid infusion chart; nurse notes and handover.')
        expect(quiet.querySelector('.booklet-bar')?.textContent).toContain('The TPR and intake / output chart keeps whole fluid days, 8 AM to 8 AM.')
      })

      it('prints the IV chart from a bottle that ran on the days chosen, though it started before them', async () => {
        answers = withNursing()
        const root = await booklet('?parts=iv&from=2026-11-27')
        expect([...root.querySelectorAll('.iv-drugs tbody td')].map((td) => td.textContent).slice(0, 3)).toEqual(['25 Nov', 'Inj Sample Metronidazole 100 ml', '10:00 – running'])
      })

      it('never asks for a nursing page this login may not read, and says who they are for; the nurse notes stay open', async () => {
        const closed = Object.fromEntries(Object.entries(nursingParts).map(([key, part]) => [key, ['pain', 'morse', 'diabetic', 'tpr', 'iv', 'chart', 'mar'].includes(key) ? { ...part, ready: false, readable: false, count: 0 } : part]))
        answers = withNursing({ '/ipd/admissions/5/booklet': { ...readable, parts: closed } })
        const root = await booklet()
        for (const source of ['rounds', 'scores', 'sugar', 'iv', 'mar']) expect(asked()).not.toContain(`/ipd/admissions/5/chart/${source}`)
        for (const label of ['Pain assessment', 'Fall risk (Morse)', 'Diabetic chart', 'TPR and intake / output', 'IV fluid infusion chart']) expect(tickOf(root, label).textContent).toBe(`${label}For doctors and nurses`)
        expect(sheetTitled(root, 'Nurse notes')).toBeDefined()
      })

      it('says a nursing page could not be loaded, and still prints the others', async () => {
        answers = Object.fromEntries(Object.entries(withNursing()).filter(([url]) => url !== '/ipd/admissions/5/chart/rounds'))
        const root = await booklet('?parts=pain,tpr,iv')
        expect(root.querySelector('.booklet-bar .form-error')?.textContent).toBe('Not loaded: pain assessment, TPR and intake / output. Close this tab and open the case sheet again.')
        expect(tickOf(root, 'TPR and intake / output').textContent).toContain('Could not be loaded')
        expect(sheetsOf(root).map((s) => s.querySelector('h2')?.textContent)).toEqual(['Intravenous fluid infusion chart'])
      })
    })
  })
})

describe('the words of the new print files', () => {
  // Telugu letters and signs, U+0C00 to U+0C7F, made from their numbers so that this file holds none itself.
  const TELUGU = new RegExp(`[${String.fromCharCode(0x0c00)}-${String.fromCharCode(0x0c7f)}]`)

  it('have no Telugu written by us: the hospital enters its own', () => {
    const files = [
      'pages/ipd/AdmissionPagesPrint.tsx',
      'pages/ipd/AdmissionPagesPrint.test.tsx',
      'pages/ipd/IpdBookletPrint.tsx',
      'pages/ipd/NotesSheet.tsx',
      'pages/ipd/MarSheet.tsx',
      'pages/ipd/marPrint.ts',
      'pages/ipd/marPrint.test.ts',
      'pages/ipd/bookletParts.ts',
      'pages/ipd/bookletParts.test.ts',
      'pages/ipd/noteWords.ts',
      'pages/labReportPlan.ts',
      'pages/printSplit.test.tsx',
      'printSheets.css',
      // The nursing pages (case sheet stage 3): the booklet has no Telugu on them.
      'pages/ipd/IpdChartPrint.tsx',
      'pages/ipd/CaseSheetMeta.tsx',
      'pages/ipd/nursingPrint.ts',
      'pages/ipd/nursingPrint.test.ts',
      'pages/ipd/painScales.ts',
      'pages/ipd/TprSheet.tsx',
      'pages/ipd/tprPrint.ts',
      'pages/ipd/tprPrint.test.ts',
      'pages/ipd/PainSheet.tsx',
      'pages/ipd/painPrint.ts',
      'pages/ipd/painPrint.test.ts',
      'pages/ipd/MorseSheet.tsx',
      'pages/ipd/morsePrint.ts',
      'pages/ipd/morsePrint.test.ts',
      'pages/ipd/IvSheet.tsx',
      'pages/ipd/ivPrint.ts',
      'pages/ipd/ivPrint.test.ts',
      'pages/ipd/SugarSheet.tsx',
      'pages/ipd/sugarPrint.ts',
      'pages/ipd/sugarPrint.test.ts',
      'pages/ipd/NurseNotesSheet.tsx',
      'pages/ipd/nurseNotesPrint.ts',
      'pages/ipd/nurseNotesPrint.test.ts',
    ]
    const telugu = files.filter((file) => TELUGU.test(readFileSync(join(__dirname, '..', '..', file), 'utf8')))
    expect(telugu).toEqual([])
  })
})
