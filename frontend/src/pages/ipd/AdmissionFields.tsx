import { useId } from 'react'
import type { FieldErrors } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { TextField } from '../../components/Field'
import { ATTENDANT_RELATIONS, asChoices } from '../../patientDetails'
import type { AdminEntry } from '../../types'
import { PAYMENTS, billToOffer, type AttendantValue, type PayAnswer } from './admissionPapers'

const RELATIONS = asChoices(ATTENDANT_RELATIONS)

type PaymentProps = {
  value: PayAnswer
  onChange: (value: PayAnswer) => void
  /** The hospital's insurers and payers, offered as the name is typed. */
  payers: readonly AdminEntry[]
  errors: FieldErrors
  /** What the server puts before each field's name in its messages: 'declaration.' when admitting, '' on the case. */
  prefix?: string
  /** Who settles the bill now, and how to make it the payer typed here when the desk says so. */
  billTo?: { payerId: string | number | null | undefined; onUse: (id: string) => void }
}

/**
 * How the patient says the bill will be paid, for the booklet's declaration: paying themselves, on a company's credit,
 * or by insurance. It records the declaration only. Who the bill is sent to stays "Bill to", which is offered here
 * when the typed name is on the payer list and is never set by itself.
 */
export function PaymentChoice({ value, onChange, payers, errors, prefix = '', billTo }: PaymentProps) {
  const listId = useId()
  const offer = billTo ? billToOffer(payers, value, billTo.payerId) : null
  const named = value.payment === 'company' || value.payment === 'insurance'
  return (
    <>
      <ChoiceChips className="span-2" label="How the bill will be paid" options={PAYMENTS} value={value.payment} onChange={(v) => onChange({ ...value, payment: v as PayAnswer['payment'] })} error={errors[`${prefix}payment`]} />
      {named && (
        <div className="span-2">
          <TextField
            label={value.payment === 'company' ? 'Company name' : 'Insurance company or TPA'}
            required
            maxLength={150}
            list={listId}
            value={value.name}
            onChange={(v) => onChange({ ...value, name: v })}
            error={errors[`${prefix}${value.payment === 'company' ? 'company' : 'insurer'}`]}
          />
          <datalist id={listId}>
            {payers.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
        </div>
      )}
      {value.payment === 'insurance' && (
        <label className="check span-2">
          <input type="checkbox" checked={value.policy_copy} onChange={(e) => onChange({ ...value, policy_copy: e.target.checked })} />
          Policy copy received
        </label>
      )}
      {value.payment && (
        <p className="muted small span-2 grid-note">
          Recorded on the declaration the patient or attendant signs. Who the bill goes to is chosen in Bill to.
          {offer && billTo && (
            <>
              {' '}
              <button type="button" className="link" onClick={() => billTo.onUse(String(offer.id))}>
                Bill to {offer.name}? · Use
              </button>
            </>
          )}
        </p>
      )}
    </>
  )
}

type AttendantProps = {
  value: AttendantValue
  onChange: (value: AttendantValue) => void
  /** The patient's address as it is on their record, shown beside "Lives at the patient's address". */
  patientAddress: string
  errors: FieldErrors
  /** '' when admitting, 'stay.' on the case. */
  prefix?: string
}

/**
 * The attendant or next of kin for the stay: name, phone, how they are related, and their address when it is not the
 * patient's. Where nobody has been asked about the address yet, the box starts unticked and says so.
 */
export function AttendantFields({ value, onChange, patientAddress, errors, prefix = '' }: AttendantProps) {
  const set = (change: Partial<AttendantValue>) => onChange({ ...value, ...change })
  return (
    <>
      <TextField label="Attendant name" maxLength={255} value={value.name} onChange={(v) => set({ name: v })} error={errors[`${prefix}attendant_name`]} />
      <TextField label="Attendant phone" inputMode="tel" maxLength={20} value={value.phone} onChange={(v) => set({ phone: v })} error={errors[`${prefix}attendant_phone`]} />
      <ChoiceChips
        className="span-2"
        label="Relation to the patient"
        options={RELATIONS}
        value={value.relation.chip}
        onChange={(v) => set({ relation: { chip: v, other: v === 'Other' ? value.relation.other : '' } })}
        error={value.relation.chip === 'Other' ? undefined : errors[`${prefix}attendant_relation`]}
      />
      {value.relation.chip === 'Other' && (
        <div className="span-2">
          <TextField label="Relation" maxLength={30} placeholder="e.g. Uncle, neighbour" value={value.relation.other} onChange={(v) => set({ relation: { chip: 'Other', other: v } })} error={errors[`${prefix}attendant_relation`]} />
        </div>
      )}
      <label className="check two-line span-2">
        <input type="checkbox" checked={value.sameAddress === true} onChange={(e) => set({ sameAddress: e.target.checked })} />
        <span>
          Lives at the patient’s address
          {value.sameAddress === null && (
            <>
              {' '}
              <span className="pill warn">Not asked yet</span>
            </>
          )}
          <small className="muted block">{patientAddress.trim() || 'No address on the patient’s record yet'}</small>
        </span>
      </label>
      {value.sameAddress !== true && (
        <div className="span-2">
          {/* An address typed in answers the question: they live elsewhere. */}
          <TextField
            label="Attendant’s address"
            maxLength={255}
            value={value.address}
            onChange={(v) => set({ address: v, sameAddress: value.sameAddress === null && v.trim() ? false : value.sameAddress })}
            error={errors[`${prefix}attendant_address`]}
          />
        </div>
      )}
    </>
  )
}
