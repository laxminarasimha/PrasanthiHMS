import type { FieldErrors } from '../api'
import { careOfWho } from '../format'
import { CARE_OF_RELATIONS, MARITAL_STATUSES, asChoices, type ParticularKey, type Particulars } from '../patientDetails'
import { ChoiceChips } from './ChoiceChips'
import { TextField } from './Field'

const RELATIONS = asChoices(CARE_OF_RELATIONS)
const MARITAL = asChoices(MARITAL_STATUSES)

type Props = {
  value: Particulars
  onChange: (key: ParticularKey, value: string) => void
  errors: FieldErrors
  /** What the server puts before each field's name in its messages: '' on the patient form, 'patient.' on an IPD case. */
  prefix?: string
}

/**
 * The patient information record of the admission booklet: father, husband or care of, mother, marital status,
 * occupation, religion and nationality. Every one is optional and nothing is filled in by itself: a blank stays blank.
 * Drawn as cells of the form's grid.
 */
export function PatientParticulars({ value, onChange, errors, prefix = '' }: Props) {
  const who = careOfWho(value.care_of_relation)
  return (
    <>
      <ChoiceChips className="span-2" label="Father, husband or care of" options={RELATIONS} value={value.care_of_relation} onChange={(v) => onChange('care_of_relation', v)} error={errors[`${prefix}care_of_relation`]} />
      <TextField label={who === 'Care of' ? 'Care of (C/O)' : `${who}’s name`} maxLength={255} value={value.care_of} onChange={(v) => onChange('care_of', v)} error={errors[`${prefix}care_of`]} />
      <TextField label="Mother’s name" maxLength={255} value={value.mother_name} onChange={(v) => onChange('mother_name', v)} error={errors[`${prefix}mother_name`]} />
      <ChoiceChips className="span-2" label="Marital status" options={MARITAL} value={value.marital_status} onChange={(v) => onChange('marital_status', v)} error={errors[`${prefix}marital_status`]} />
      <TextField label="Occupation" maxLength={255} value={value.occupation} onChange={(v) => onChange('occupation', v)} error={errors[`${prefix}occupation`]} />
      <TextField label="Religion" maxLength={50} value={value.religion} onChange={(v) => onChange('religion', v)} error={errors[`${prefix}religion`]} />
      <TextField label="Nationality" maxLength={50} placeholder="e.g. Indian" value={value.nationality} onChange={(v) => onChange('nationality', v)} error={errors[`${prefix}nationality`]} />
    </>
  )
}
