/**
 * The lists behind the patient particulars on the case sheet, one copy here and one on the server (Patient,
 * PatientAccountMember), each pinned by a test so the two never drift.
 */
export const CARE_OF_RELATIONS = ['S/o', 'W/o', 'D/o', 'C/o'] as const
export const MARITAL_STATUSES = ['Single', 'Married', 'Divorced', 'Widowed'] as const
/** How an attendant is related to the patient; 'Other' lets the person type their own. */
export const ATTENDANT_RELATIONS = ['Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Grandparent', 'Other'] as const

/** A list as chip choices, each value its own label. */
export const asChoices = (list: readonly string[]) => list.map((value) => ({ value, label: value }))

/** The particulars a patient's record holds for the case sheet, in the order they are asked. */
export const PARTICULAR_KEYS = ['care_of_relation', 'care_of', 'mother_name', 'marital_status', 'occupation', 'religion', 'nationality'] as const
export type ParticularKey = (typeof PARTICULAR_KEYS)[number]
export type Particulars = Record<ParticularKey, string>

/** The particulars as form values: blank for anything not recorded. */
export const toParticulars = (p: Partial<Record<ParticularKey, string | null | undefined>>): Particulars =>
  PARTICULAR_KEYS.reduce((all, key) => ({ ...all, [key]: p[key] ?? '' }), {} as Particulars)

/** The form values as sent: a blank box is sent as nothing recorded. */
export const particularsPayload = (form: Particulars): Record<ParticularKey, string | null> =>
  PARTICULAR_KEYS.reduce((all, key) => ({ ...all, [key]: form[key].trim() === '' ? null : form[key].trim() }), {} as Record<ParticularKey, string | null>)
