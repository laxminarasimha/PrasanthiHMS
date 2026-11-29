import { ATTENDANT_RELATIONS } from '../../patientDetails'
import type { AdminEntry, Admission, AdmissionPapersState, DeclarationDetails, DeclarationPayment, GeneralDetails, Representative } from '../../types'

/**
 * The admission papers the desk records, worked out without the screens: what the payment chips send, when a payer
 * from the list is offered for "Bill to", how a relation typed as "Other" is kept, and whether the signed pages
 * still match the record. Kept here, away from the components, so each rule is tested on its own.
 */

/** How the bill will be paid, as the booklet's declaration asks it (AdmissionPapers::PAYMENTS on the server). */
export const PAYMENTS: readonly { value: DeclarationPayment; label: string }[] = [
  { value: 'direct', label: 'Paying ourselves' },
  { value: 'company', label: 'Company credit' },
  { value: 'insurance', label: 'Insurance' },
]
export const PAYMENT_LABEL: Record<DeclarationPayment, string> = { direct: 'Paying ourselves', company: 'Company credit', insurance: 'Insurance' }

/** The language a paper is issued in. Telugu is offered only once the hospital has entered its own wording. */
export const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'te', label: 'Telugu' },
] as const
export type PaperLanguage = 'en' | 'te'

/** The payment chips as the form holds them: nothing chosen until the desk taps one. */
export type PayAnswer = { payment: '' | DeclarationPayment; name: string; policy_copy: boolean }
export const NO_PAY: PayAnswer = { payment: '', name: '', policy_copy: false }

/** The declaration as sent, or null when no chip was chosen: then no declaration is recorded at all. */
export function declarationBody(p: PayAnswer, language: PaperLanguage = 'en') {
  if (!p.payment) return null
  const name = p.name.trim() || null
  return {
    payment: p.payment,
    insurer: p.payment === 'insurance' ? name : null,
    company: p.payment === 'company' ? name : null,
    policy_copy: p.payment === 'insurance' ? p.policy_copy : null,
    language,
  }
}

/** A name as compared with the payer list: no capitals, no spaces. */
const plain = (name: string) => name.toLowerCase().replace(/\s+/g, '')

/**
 * The payer from the hospital's list whose name was typed on the declaration, to offer for "Bill to". Never chosen
 * by itself: who the bill goes to is the desk's own choice. Null when nothing matches, when the payment is the
 * patient's own, or when that payer already settles the bill.
 */
export function billToOffer(payers: readonly AdminEntry[], p: PayAnswer, payerId: string | number | null | undefined): AdminEntry | null {
  if (p.payment !== 'company' && p.payment !== 'insurance') return null
  const typed = plain(p.name)
  if (!typed) return null
  const payer = payers.find((x) => x.is_active !== false && plain(x.name) === typed)
  if (!payer || String(payer.id) === String(payerId ?? '')) return null
  return payer
}

/** A relation as the chips hold it: one of the listed words, or "Other" with what was typed for it. */
export type RelationParts = { chip: string; other: string }
const LISTED: readonly string[] = ATTENDANT_RELATIONS

export function relationParts(value: string | null | undefined): RelationParts {
  const v = (value ?? '').trim()
  if (!v) return { chip: '', other: '' }
  return LISTED.includes(v) ? { chip: v, other: '' } : { chip: 'Other', other: v }
}

/** The relation as saved: the chip's word, or for "Other" what was typed (plain "Other" when nothing was). */
export function relationValue(r: RelationParts): string | null {
  if (!r.chip) return null
  if (r.chip === 'Other') return r.other.trim() || 'Other'
  return r.chip
}

/**
 * The attendant of a stay as the form holds it. "Lives at the patient's address" is an answer of its own: ticked
 * (true), not ticked because they live elsewhere (false), or null while nobody has been asked, as on every stay
 * admitted before the question was on the admit form. Null shows the box unticked, "Not asked yet", and is never
 * taken as either answer.
 */
export type AttendantValue = { name: string; phone: string; relation: RelationParts; sameAddress: boolean | null; address: string }
/** The admit form asks it on screen, under the attendant's name, so there it starts ticked. */
export const NO_ATTENDANT: AttendantValue = { name: '', phone: '', relation: { chip: '', other: '' }, sameAddress: true, address: '' }

export function attendantOf(a: Pick<Admission, 'attendant_name' | 'attendant_phone' | 'attendant_relation' | 'attendant_address' | 'attendant_same_address'>): AttendantValue {
  const address = a.attendant_address ?? ''
  return {
    name: a.attendant_name ?? '',
    phone: a.attendant_phone ?? '',
    relation: relationParts(a.attendant_relation),
    // An address of their own answers it: they do not live at the patient's.
    sameAddress: address.trim() ? false : (a.attendant_same_address ?? null),
    address,
  }
}

/** The attendant's fields as the stay keeps them, each as text ('' for nothing), ready to compare or send. */
export function attendantFields(v: AttendantValue): Record<'attendant_name' | 'attendant_phone' | 'attendant_relation' | 'attendant_address', string> {
  return {
    attendant_name: v.name.trim(),
    attendant_phone: v.phone.trim(),
    attendant_relation: relationValue(v.relation) ?? '',
    // Ticked, the attendant lives with the patient: nothing of their own is kept, and the patient's address is printed.
    attendant_address: v.sameAddress === true ? '' : v.address.trim(),
  }
}

/**
 * "Lives at the patient's address" as the stay keeps it (attendant_same_address): true or false once answered, null
 * while nobody has been asked. Asked only of a named attendant; with nobody named there is nobody to ask about.
 */
export function sameAddressAnswer(v: AttendantValue): boolean | null {
  if (!v.name.trim()) return null
  if (v.sameAddress === true) return true
  return v.address.trim() ? false : v.sameAddress
}

/** Said before anything is sent when a named attendant's address is neither written nor said to be the patient's. */
export const ADDRESS_NEEDED = 'Write the attendant’s address, or tick Lives at the patient’s address.'

/**
 * A named attendant whose address is not answered: the box is not ticked and no address is written. That can be
 * saved neither as the patient's address nor as one of their own, so it is asked before anything is sent.
 */
// Refused only when the desk has said the attendant does not live at the patient's address and written none. A stay nobody
// was asked about (null) is left to the "Not asked yet" note and the blank on the pages, so other details still save.
export const addressMissing = (v: AttendantValue) => v.name.trim() !== '' && v.sameAddress === false && !v.address.trim()

/** Where the admission papers stand: not yet signed and filed, signed and filed, or changed since they were. */
export function papersStatus(papers: Pick<AdmissionPapersState, 'signed_at' | 'changed_since_signing'>): 'unsigned' | 'signed' | 'changed' {
  if (!papers.signed_at) return 'unsigned'
  return papers.changed_since_signing.length > 0 ? 'changed' : 'signed'
}

/** Only the boxes whose text changed, each as sent: trimmed, and a box emptied as nothing recorded. */
export function changedOnly(before: Record<string, string>, now: Record<string, string>): Record<string, string | null> {
  const changed: Record<string, string | null> = {}
  for (const key of Object.keys(now)) {
    const value = now[key].trim()
    if (value !== (before[key] ?? '').trim()) changed[key] = value === '' ? null : value
  }
  return changed
}

/**
 * The stay's attendant, offered as the person signing the general consent for the patient: filled in only when the
 * desk presses "Use the attendant". Their address is the stay's (null: they live at the patient's). Null without a name.
 */
export function representativeFromAttendant(a: Pick<Admission, 'attendant_name' | 'attendant_phone' | 'attendant_relation' | 'attendant_address'>): Representative | null {
  const name = (a.attendant_name ?? '').trim()
  if (!name) return null
  return { name, relation: (a.attendant_relation ?? '').trim(), age: null, gender: null, address: (a.attendant_address ?? '').trim() || null, phone: (a.attendant_phone ?? '').trim() || null }
}

/** "Ravi (Son)", or the name alone. */
export const personWithRelation = (name: string, relation?: string | null) => (relation ? `${name} (${relation})` : name)

/** A declaration in a line: "Insurance: Star Health · policy copy received". */
export function declarationSummary(details: Pick<DeclarationDetails, 'answers'>): string {
  const a = details.answers
  if (!a) return 'Nothing chosen'
  if (a.payment === 'insurance') return `Insurance${a.insurer ? `: ${a.insurer}` : ''} · ${a.policy_copy ? 'policy copy received' : 'policy copy not yet received'}`
  if (a.payment === 'company') return `Company credit${a.company ? `: ${a.company}` : ''}`
  return PAYMENT_LABEL.direct
}

/** A general consent in a line: who explained it and who signed. */
export function consentSummary(details: Pick<GeneralDetails, 'answers'>): string {
  const a = details.answers
  if (!a) return 'Nothing recorded'
  const signer = a.signer === 'representative' && a.representative ? `signed by ${personWithRelation(a.representative.name, a.representative.relation)} for the patient` : 'signed by the patient'
  return `Explained by ${a.explained_by} · ${signer}`
}

/** The general consent's "signed by" answer as the form holds it. */
export type SignerAnswer = { signer: '' | 'patient' | 'representative'; name: string; relation: RelationParts; age: string; gender: '' | 'male' | 'female' | 'other'; address: string; phone: string; explained_by: string }

export const signerFrom = (r: Representative | null, explainedBy: string): SignerAnswer => ({
  signer: '',
  name: r?.name ?? '',
  relation: relationParts(r?.relation),
  age: r?.age ? String(r.age) : '',
  gender: r?.gender ?? '',
  address: r?.address ?? '',
  phone: r?.phone ?? '',
  explained_by: explainedBy,
})

/** The general consent as sent: the person signing for the patient only when someone else signs. */
export function consentBody(s: SignerAnswer, language: PaperLanguage, issuedOn: string) {
  const body: Record<string, unknown> = { signer: s.signer || null, explained_by: s.explained_by.trim(), language, issued_on: issuedOn }
  if (s.signer === 'representative') {
    body.representative = {
      name: s.name.trim(),
      relation: relationValue(s.relation) ?? '',
      age: s.age.trim() ? Number(s.age) : null,
      gender: s.gender || null,
      address: s.address.trim() || null,
      phone: s.phone.trim() || null,
    }
  }
  return body
}
