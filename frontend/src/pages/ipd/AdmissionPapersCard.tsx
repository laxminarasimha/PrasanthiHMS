import { useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, fieldErrors, type FieldErrors } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { TextField } from '../../components/Field'
import { PatientParticulars } from '../../components/PatientParticulars'
import { Popup } from '../../components/Popup'
import { ReferredBy } from '../../components/ReferredBy'
import { clock, longDate, today } from '../../format'
import { ATTENDANT_RELATIONS, asChoices, toParticulars, type ParticularKey, type Particulars } from '../../patientDetails'
import type { AdminEntry, Admission, PaperKind } from '../../types'
import { AttendantFields, PaymentChoice } from './AdmissionFields'
import {
  ADDRESS_NEEDED,
  LANGUAGES,
  NO_PAY,
  addressMissing,
  attendantFields,
  attendantOf,
  changedOnly,
  consentBody,
  consentSummary,
  declarationBody,
  declarationSummary,
  papersStatus,
  personWithRelation,
  representativeFromAttendant,
  sameAddressAnswer,
  signerFrom,
  type AttendantValue,
  type PaperLanguage,
  type PayAnswer,
  type SignerAnswer,
} from './admissionPapers'

type Props = {
  admission: Admission
  /** Works in IPD: may fill in, record, issue, mark and correct. Everyone else only reads. */
  canEdit: boolean
  /** Manages the hospital's setup, where the consent wording is checked. */
  canSetup: boolean
  /** The signed-in person, offered as the one who explained the general consent. */
  userName: string
  /** The case as the server sends it back after each change. */
  onSaved: (admission: Admission) => void
}

const SIGNERS = [
  { value: 'patient', label: 'The patient' },
  { value: 'representative', label: 'Someone for the patient' },
]
const SEXES = [
  { value: 'male', label: 'Male' },
  { value: 'female', label: 'Female' },
  { value: 'other', label: 'Other' },
]
const RELATIONS = asChoices(ATTENDANT_RELATIONS)
const MLC_CHOICES = [
  { value: 'no', label: 'No' },
  { value: 'yes', label: 'Yes' },
]
const PAPER_NAME: Record<PaperKind, string> = { declaration: 'payment declaration', general: 'general consent' }

/** "24 Nov 2026, 9:00 AM" from "2026-11-24 09:00". */
const when = (at: string) => `${longDate(at)}, ${clock(at)}`

type Opened =
  | { step: 'details' }
  | { step: 'declaration' }
  | { step: 'general' }
  | { step: 'cancel'; kind: PaperKind; id: number; docNo: string }
  | { step: 'mlc'; to: boolean }
  | { step: 'sign' }
  | { step: 'unsign' }

/** The patient's address fields on the pop-up, beside the booklet's particulars. */
type Address = { address: string; city: string; pincode: string }
type StayText = { department: string; referred_by: string }

/**
 * The admission pages of a stay on its case page: what is still blank on them, the payment declaration and the
 * general consent, the MLC mark, printing, and "Signed and filed" once the signed pages are in the file. Each change
 * is made in a small window that keeps its own messages, since the case page's own alert sits behind it.
 */
export function AdmissionPapersCard({ admission, canEdit, canSetup, userName, onSaved }: Props) {
  const papers = admission.papers
  const url = `/ipd/admissions/${admission.id}`
  const [opened, setOpened] = useState<Opened | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState('')
  // What the pop-ups hold while they are open. Each is filled in when its pop-up opens, from the case as it is then.
  const [particulars, setParticulars] = useState<Particulars>(toParticulars({}))
  const [address, setAddress] = useState<Address>({ address: '', city: '', pincode: '' })
  const [attendant, setAttendant] = useState<AttendantValue>(attendantOf(admission))
  const [stay, setStay] = useState<StayText>({ department: '', referred_by: '' })
  const [pay, setPay] = useState<PayAnswer>(NO_PAY)
  const [payers, setPayers] = useState<AdminEntry[]>([])
  const [signer, setSigner] = useState<SignerAnswer>(signerFrom(null, userName))
  const [language, setLanguage] = useState<PaperLanguage>('en')
  const [issuedOn, setIssuedOn] = useState(today())
  const [reason, setReason] = useState('')
  // The ID numbers as typed; null while they are as saved. Their own messages, apart from the pop-ups'.
  const [ids, setIds] = useState<{ aadhaar_no: string; gst_no: string } | null>(null)
  const [idErrors, setIdErrors] = useState<FieldErrors>({})

  const open = (next: Opened) => {
    setErrors({})
    setDone('')
    setReason('')
    setLanguage('en')
    setIssuedOn(today())
    setOpened(next)
  }
  const close = () => setOpened(null)

  /**
   * Sends one change; on success shows the case as it now is and closes the window (unless asked to stay open),
   * otherwise keeps it open with the reasons.
   */
  const send = async (request: Promise<{ data: Admission }>, message: string, stayOpen = false) => {
    setBusy(true)
    setErrors({})
    // An earlier "saved" never stays beside a press that is then refused.
    setDone('')
    try {
      onSaved((await request).data)
      if (!stayOpen) setOpened(null)
      setDone(message)
      return true
    } catch (err) {
      setErrors(fieldErrors(err))
      return false
    } finally {
      setBusy(false)
    }
  }

  /**
   * Saves the ID numbers. Its messages stay with its own boxes, since the card's other messages belong to the pop-ups:
   * a refusal shows under the box it is about, and anything else (no reply, not allowed) under the form.
   */
  const saveIds = async (e: FormEvent) => {
    e.preventDefault()
    if (!ids) return
    setBusy(true)
    setIdErrors({})
    setDone('')
    try {
      onSaved((await api.put<Admission>(url, { aadhaar_no: ids.aadhaar_no.trim() || null, gst_no: ids.gst_no.trim() || null })).data)
      setIds(null)
      setDone('Case details saved.')
    } catch (err) {
      setIdErrors(fieldErrors(err))
    } finally {
      setBusy(false)
    }
  }
  const typeIds = (next: { aadhaar_no: string; gst_no: string }) => {
    setIds(next)
    setIdErrors({})
  }
  const idRefused = idErrors._ ?? Object.entries(idErrors).find(([key]) => key !== 'aadhaar_no' && key !== 'gst_no')?.[1]

  const idForm = canEdit ? (
    <form className="grid gap-top" onSubmit={saveIds}>
      <TextField
        label="Aadhaar number"
        inputMode="numeric"
        maxLength={12}
        value={ids?.aadhaar_no ?? admission.aadhaar_no ?? ''}
        onChange={(v) => typeIds({ aadhaar_no: v, gst_no: ids?.gst_no ?? admission.gst_no ?? '' })}
        error={idErrors.aadhaar_no}
      />
      <TextField label="GST number" maxLength={20} value={ids?.gst_no ?? admission.gst_no ?? ''} onChange={(v) => typeIds({ aadhaar_no: ids?.aadhaar_no ?? admission.aadhaar_no ?? '', gst_no: v })} error={idErrors.gst_no} />
      {idRefused && <p className="form-error span-2">{idRefused}</p>}
      <div className="span-2">
        <button className="btn ghost" disabled={busy || !ids || (ids.aadhaar_no === (admission.aadhaar_no ?? '') && ids.gst_no === (admission.gst_no ?? ''))}>
          Save details
        </button>
      </div>
    </form>
  ) : admission.gst_no ? (
    <p className="small">GST number: {admission.gst_no}</p>
  ) : null

  // Those who may not read the patient's documents are not sent the papers at all.
  if (!papers) {
    if (!idForm) return null
    return (
      <div className="card">
        <h2>Case details</h2>
        {done && <p className="settled small">{done}</p>}
        {idForm}
      </div>
    )
  }

  const patient = admission.patient
  const referral = (patient.referred_by ?? '').trim()
  const status = papersStatus(papers)
  const missingPapers = [!papers.declaration && 'the payment declaration', !papers.general && 'the general consent'].filter((x): x is string => Boolean(x))
  /** The cancelled papers of a kind, each number opening the paper as it was issued, marked cancelled. */
  const cancelled = (kind: PaperKind) =>
    papers.cancelled
      .filter((c) => c.kind === kind)
      .map((c) => (
        <small key={c.id} className="muted block">
          <a className="link" href={`/documents/${c.id}/print`} target="_blank" rel="noreferrer">
            {c.doc_no}
          </a>{' '}
          cancelled{c.canceller ? ` by ${c.canceller.name}` : ''}, {longDate(c.cancelled_at)}
          {c.cancel_reason ? `: ${c.cancel_reason}` : ''}
        </small>
      ))
  const unchecked = (kind: PaperKind) =>
    papers.wording[kind] && !papers.wording[kind].checked ? (
      <small className="muted block">
        Wording not checked yet.{' '}
        {canSetup && (
          <Link className="link" to="/admin?tab=wording">
            Check it in Setup
          </Link>
        )}
      </small>
    ) : null
  const teluguReady = (kind: PaperKind) => Boolean(papers.wording[kind]?.te_ready)

  // ---- The pop-ups' starting points, from the case as it is when each opens ----
  const startDetails = () => {
    setParticulars(toParticulars(patient))
    setAddress({ address: patient.address ?? '', city: patient.city ?? '', pincode: patient.pincode ?? '' })
    setAttendant(attendantOf(admission))
    setStay({ department: admission.department ?? '', referred_by: admission.referred_by ?? '' })
    open({ step: 'details' })
  }
  const startDeclaration = () => {
    setPay(NO_PAY)
    open({ step: 'declaration' })
    api
      .get<AdminEntry[]>('/admin-lists/payer')
      .then((res) => setPayers(res.data))
      .catch(() => setPayers([]))
  }
  const startGeneral = () => {
    setSigner(signerFrom(null, userName))
    open({ step: 'general' })
  }

  // ---- What each pop-up sends ----
  const patientBefore: Record<string, string> = { ...toParticulars(patient), address: patient.address ?? '', city: patient.city ?? '', pincode: patient.pincode ?? '' }
  const patientNow: Record<string, string> = { ...particulars, ...address }
  const stayBefore: Record<string, string> = { ...attendantFields(attendantOf(admission)), department: admission.department ?? '', referred_by: admission.referred_by ?? '' }
  const stayNow: Record<string, string> = { ...attendantFields(attendant), ...stay }
  const patientChanges = changedOnly(patientBefore, patientNow)
  // "Lives at the patient's address" goes as the answer it is, and only once it changes.
  const sameAddress = sameAddressAnswer(attendant)
  const stayChanges: Record<string, string | boolean | null> = {
    ...changedOnly(stayBefore, stayNow),
    ...(sameAddress !== sameAddressAnswer(attendantOf(admission)) ? { attendant_same_address: sameAddress } : {}),
  }
  // An attendant's address left unanswered keeps Save pressable, so pressing it says what is needed.
  const addressAsked = addressMissing(attendant)
  const detailsChanged = Object.keys(patientChanges).length + Object.keys(stayChanges).length > 0 || addressAsked

  const saveDetails = (e: FormEvent) => {
    e.preventDefault()
    if (addressAsked) return setErrors({ 'stay.attendant_address': ADDRESS_NEEDED })
    if (!detailsChanged) return
    const body: Record<string, Record<string, string | boolean | null>> = {}
    if (Object.keys(patientChanges).length) body.patient = patientChanges
    if (Object.keys(stayChanges).length) body.stay = stayChanges
    void send(api.put<Admission>(`${url}/particulars`, body), 'Admission details saved.')
  }

  const saveDeclaration = (e: FormEvent) => {
    e.preventDefault()
    const local: FieldErrors = {}
    if (!pay.payment) local.payment = 'Choose how the bill will be paid.'
    if (pay.payment === 'insurance' && !pay.name.trim()) local.insurer = 'Name the insurance company or TPA, as on the policy.'
    if (pay.payment === 'company' && !pay.name.trim()) local.company = 'Name the company the patient is on credit with.'
    if (Object.keys(local).length) return setErrors(local)
    void send(api.post<Admission>(`${url}/papers/declaration`, { ...declarationBody(pay, language), issued_on: issuedOn }), 'Payment declaration recorded.')
  }

  const saveGeneral = (e: FormEvent) => {
    e.preventDefault()
    const local: FieldErrors = {}
    if (!signer.signer) local.signer = 'Say who signs: the patient, or someone for the patient.'
    if (signer.signer === 'representative' && !signer.name.trim()) local['representative.name'] = 'Write the name of the person signing for the patient.'
    if (signer.explained_by.trim().length < 2) local.explained_by = 'Write who explained the consent.'
    if (Object.keys(local).length) return setErrors(local)
    void send(api.post<Admission>(`${url}/papers/general`, consentBody(signer, language, issuedOn)), 'General consent issued.')
  }

  const attendantAsSigner = representativeFromAttendant(admission)
  const setSign = (change: Partial<SignerAnswer>) => setSigner((s) => ({ ...s, ...change }))

  /** The language chips, for a paper whose Telugu wording the hospital has entered. */
  const languageChips = (kind: PaperKind) =>
    teluguReady(kind) ? <ChoiceChips className="span-2" label="Language of the paper" options={LANGUAGES} value={language} onChange={(v) => setLanguage(v === 'te' ? 'te' : 'en')} allowClear={false} error={errors.language} /> : null
  const dateBox = (
    <TextField label="Date on the paper" type="date" required min={admission.admitted_at.slice(0, 10)} max={today()} value={issuedOn} onChange={(v) => setIssuedOn(v || today())} error={errors.issued_on} />
  )
  // Why the last press was refused, at the foot beside the buttons: on a phone the box it is about may be out of sight.
  const reasonRefused = errors._ || errors.kind || Object.values(errors)[0]
  const refused = reasonRefused ? <p className="form-error">{reasonRefused}</p> : null

  const mlcNow = admission.is_mlc === true ? 'yes' : admission.is_mlc === false ? 'no' : ''
  const mlcWord = (v: boolean) => (v ? 'MLC' : 'not MLC')

  /**
   * Sends the MLC answer. When it is refused, the case may have been marked at another desk since this page was
   * opened, so it is read again and shown as it is now: marked as wanted already, the window closes and says by whom;
   * marked the other way, the window becomes a change of the mark, with its reason box.
   */
  const saveMlc = async (to: boolean) => {
    const body = admission.is_mlc == null ? { is_mlc: to } : { is_mlc: to, reason: reason.trim() }
    if (await send(api.post<Admission>(`${url}/mlc`, body), to ? 'Marked as a medico-legal case.' : 'Marked as not a medico-legal case.')) return
    setBusy(true)
    try {
      const fresh = (await api.get<Admission>(url)).data
      // Not marked differently from what this page shows: the refusal was about something else, and stays on screen.
      if (fresh.is_mlc == null || fresh.is_mlc === admission.is_mlc) return
      onSaved(fresh)
      if (fresh.is_mlc === to) {
        setOpened(null)
        setDone(`Already marked ${mlcWord(fresh.is_mlc)}${fresh.mlc_changer ? ` by ${fresh.mlc_changer.name}` : ''}.`)
      } else {
        // The window now asks for the reason itself.
        setErrors({})
      }
    } catch {
      // Not read again: the refusal stays on screen.
    } finally {
      setBusy(false)
    }
  }

  /** One part of the card, under its own small heading. */
  const part = (name: string, children: ReactNode) => (
    <div className="paper-line">
      <span className="paper-name">{name}</span>
      {children}
    </div>
  )

  return (
    <div className="card admission-papers">
      <h2>Admission papers</h2>
      {done && <p className="settled small">{done}</p>}

      {part(
        'Details',
        <>
          <p className="paper-text">{papers.missing.length > 0 ? `Blank on the admission pages: ${papers.missing.map((m) => m.label).join(', ')}.` : 'Every detail on the admission pages is filled in.'}</p>
          {canEdit && (
            <div className="paper-acts">
              <button type="button" className="link" onClick={startDetails}>
                {papers.missing.length > 0 ? 'Fill in' : 'Change'}
              </button>
            </div>
          )}
        </>,
      )}

      {part(
        'Payment declaration',
        <>
          {papers.declaration ? (
            <>
              <p className="paper-text">
                <span className="mono">{papers.declaration.doc_no}</span> · {declarationSummary(papers.declaration.details)}
                <small className="muted block">
                  {papers.declaration.issuer ? `By ${papers.declaration.issuer.name}, ` : ''}
                  {longDate(papers.declaration.issued_on)}
                  {papers.declaration.language === 'te' ? ' · in Telugu' : ''}
                </small>
              </p>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="link danger" onClick={() => open({ step: 'cancel', kind: 'declaration', id: papers.declaration!.id, docNo: papers.declaration!.doc_no })}>
                    Cancel
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="paper-text muted">Not recorded</p>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="link" onClick={startDeclaration}>
                    Record
                  </button>
                </div>
              )}
            </>
          )}
          {unchecked('declaration')}
          {cancelled('declaration')}
        </>,
      )}

      {part(
        'General consent',
        <>
          {papers.general ? (
            <>
              <p className="paper-text">
                <span className="mono">{papers.general.doc_no}</span> · {consentSummary(papers.general.details)}
                <small className="muted block">
                  {papers.general.issuer ? `By ${papers.general.issuer.name}, ` : ''}
                  {longDate(papers.general.issued_on)}
                  {papers.general.language === 'te' ? ' · in Telugu' : ''}
                </small>
              </p>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="link danger" onClick={() => open({ step: 'cancel', kind: 'general', id: papers.general!.id, docNo: papers.general!.doc_no })}>
                    Cancel
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <p className="paper-text muted">Not issued yet</p>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="link" onClick={startGeneral}>
                    Issue
                  </button>
                </div>
              )}
            </>
          )}
          {unchecked('general')}
          {cancelled('general')}
        </>,
      )}

      {part(
        'MLC',
        <>
          {canEdit ? (
            <>
              <ChoiceChips label="Medico-legal case" options={MLC_CHOICES} value={mlcNow} onChange={(v) => v && v !== mlcNow && open({ step: 'mlc', to: v === 'yes' })} allowClear={false} disabled={busy} />
              {admission.is_mlc == null && <span className="pill warn">Not marked yet</span>}
            </>
          ) : (
            <p className="paper-text">{admission.is_mlc === true ? 'A medico-legal case' : admission.is_mlc === false ? 'Not a medico-legal case' : 'Not marked yet'}</p>
          )}
          {admission.mlc_change_reason ? (
            <small className="muted block">
              Changed{admission.mlc_changer ? ` by ${admission.mlc_changer.name}` : ''}
              {admission.mlc_changed_at ? `, ${when(admission.mlc_changed_at)}` : ''}: {admission.mlc_change_reason}
            </small>
          ) : admission.mlc_changed_at ? (
            <small className="muted block">
              Marked{admission.mlc_changer ? ` by ${admission.mlc_changer.name}` : ''}, {when(admission.mlc_changed_at)}
            </small>
          ) : null}
        </>,
      )}

      {part(
        'Print',
        <>
          <div className="paper-acts">
            <a className="btn ghost small-btn" href={`/ipd/${admission.id}/admission-pages/print`} target="_blank" rel="noreferrer">
              Print admission pages
            </a>
          </div>
          <small className="muted block">{papers.printed_at ? `Printed ${when(papers.printed_at)}${papers.printed_by ? ` by ${papers.printed_by.name}` : ''}` : 'Not printed yet'}</small>
          {!papers.declaration && <small className="muted block">With no declaration recorded, its four lines print unticked, to tick by hand.</small>}
          {!papers.general && <small className="muted block">With no general consent issued, it prints with the signer’s details blank, to fill in by hand.</small>}
        </>,
      )}

      {part(
        'Signed and filed',
        <>
          {status === 'unsigned' && (
            <>
              <p className="paper-text muted">Not marked yet. Once the patient or attendant has signed the printed pages, or put a left thumb impression, and they are in the file, mark it here.</p>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="btn primary small-btn" onClick={() => open({ step: 'sign' })}>
                    Signed and filed
                  </button>
                </div>
              )}
            </>
          )}
          {status === 'signed' && (
            <>
              <p className="paper-text settled">
                Signed and filed{papers.signed_by ? ` by ${papers.signed_by.name}` : ''}, {when(papers.signed_at!)}
              </p>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="link" onClick={() => open({ step: 'unsign' })}>
                    Take back
                  </button>
                </div>
              )}
            </>
          )}
          {status === 'changed' && (
            <>
              <p className="notice warn paper-notice">Changed after signing ({papers.changed_since_signing.join(', ')}): print again, have it signed, then mark it again.</p>
              <small className="muted block">
                Last signed and filed{papers.signed_by ? ` by ${papers.signed_by.name}` : ''}, {when(papers.signed_at!)}
              </small>
              {canEdit && (
                <div className="paper-acts">
                  <button type="button" className="btn primary small-btn" onClick={() => open({ step: 'sign' })}>
                    Signed and filed again
                  </button>
                  <button type="button" className="link" onClick={() => open({ step: 'unsign' })}>
                    Take back
                  </button>
                </div>
              )}
            </>
          )}
        </>,
      )}

      {idForm && part('ID numbers', idForm)}

      {/* ---- The pop-ups ---- */}
      {opened?.step === 'details' && (
        <Popup
          title="Admission details"
          sub={`${patient.name} · ${admission.ipd_no}`}
          size="wide"
          onClose={close}
          onSubmit={saveDetails}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy || !detailsChanged}>
                {busy ? 'Saving…' : 'Save'}
              </button>
            </>
          }
        >
          <p className="muted small">What the admission pages print. Only what you change is saved: the patient’s part goes on their record, the rest stays with this stay.</p>
          <h3>On the patient’s record</h3>
          <div className="grid">
            <PatientParticulars value={particulars} onChange={(key: ParticularKey, v: string) => setParticulars((p) => ({ ...p, [key]: v }))} errors={errors} prefix="patient." />
            <div className="span-2">
              <TextField label="Address" maxLength={255} value={address.address} onChange={(v) => setAddress((a) => ({ ...a, address: v }))} error={errors['patient.address']} />
            </div>
            <TextField label="City" maxLength={255} value={address.city} onChange={(v) => setAddress((a) => ({ ...a, city: v }))} error={errors['patient.city']} />
            <TextField label="PIN code" inputMode="numeric" maxLength={6} value={address.pincode} onChange={(v) => setAddress((a) => ({ ...a, pincode: v }))} error={errors['patient.pincode']} />
          </div>
          <h3>For this stay</h3>
          <div className="grid">
            <AttendantFields value={attendant} onChange={setAttendant} patientAddress={[address.address, address.city, address.pincode].filter((x) => x.trim()).join(', ')} errors={errors} prefix="stay." />
            <TextField
              label="Department"
              maxLength={255}
              placeholder={admission.doctor.department ? `${admission.doctor.department} (the doctor’s)` : 'Optional'}
              value={stay.department}
              onChange={(v) => setStay((s) => ({ ...s, department: v }))}
              error={errors['stay.department']}
            />
            <ReferredBy value={stay.referred_by} onChange={(v) => setStay((s) => ({ ...s, referred_by: v }))} error={errors['stay.referred_by']} />
            {referral && referral !== stay.referred_by.trim() && (
              <p className="span-2 grid-note">
                <button type="button" className="link" onClick={() => setStay((s) => ({ ...s, referred_by: referral }))}>
                  From the patient’s record: {referral} · Use
                </button>
              </p>
            )}
          </div>
          {refused}
        </Popup>
      )}

      {opened?.step === 'declaration' && (
        <Popup
          title="Payment declaration"
          sub={`${patient.name} · ${admission.ipd_no}`}
          onClose={close}
          onSubmit={saveDeclaration}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Recording…' : 'Record'}
              </button>
            </>
          }
        >
          <div className="grid">
            <PaymentChoice
              value={pay}
              onChange={setPay}
              payers={payers}
              errors={errors}
              billTo={{ payerId: admission.payer?.id, onUse: (id) => void send(api.put<Admission>(url, { payer_id: Number(id) }), 'Bill to changed.', true) }}
            />
            {done && <p className="settled small span-2 grid-note">{done} The declaration is not recorded until you press Record.</p>}
            {languageChips('declaration')}
            {dateBox}
          </div>
          <p className="muted small">Once recorded it is not changed: a wrong one is cancelled, with the reason, and recorded again.</p>
          {refused}
        </Popup>
      )}

      {opened?.step === 'general' && (
        <Popup
          title="General consent"
          sub={`${patient.name} · ${admission.ipd_no}`}
          onClose={close}
          onSubmit={saveGeneral}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Issuing…' : 'Issue'}
              </button>
            </>
          }
        >
          <div className="grid">
            <ChoiceChips className="span-2" label="Signed by" required options={SIGNERS} value={signer.signer} onChange={(v) => setSign({ signer: v === 'representative' ? 'representative' : v === 'patient' ? 'patient' : '' })} allowClear={false} error={errors.signer} />
            {signer.signer === 'representative' && (
              <>
                {attendantAsSigner && (
                  <p className="span-2 grid-note">
                    <button type="button" className="link" onClick={() => setSigner((s) => ({ ...signerFrom(attendantAsSigner, s.explained_by), signer: 'representative' }))}>
                      Use the attendant: {personWithRelation(attendantAsSigner.name, attendantAsSigner.relation)}
                    </button>
                  </p>
                )}
                <TextField label="Their name" required maxLength={150} value={signer.name} onChange={(v) => setSign({ name: v })} error={errors['representative.name']} />
                <TextField label="Phone" inputMode="tel" maxLength={20} value={signer.phone} onChange={(v) => setSign({ phone: v })} error={errors['representative.phone']} />
                <ChoiceChips
                  className="span-2"
                  label="Relation to the patient"
                  required
                  options={RELATIONS}
                  value={signer.relation.chip}
                  onChange={(v) => setSign({ relation: { chip: v, other: v === 'Other' ? signer.relation.other : '' } })}
                  error={signer.relation.chip === 'Other' ? undefined : errors['representative.relation']}
                />
                {signer.relation.chip === 'Other' && (
                  <div className="span-2">
                    <TextField label="Relation" maxLength={50} value={signer.relation.other} onChange={(v) => setSign({ relation: { chip: 'Other', other: v } })} error={errors['representative.relation']} />
                  </div>
                )}
                <TextField label="Age" type="number" inputMode="numeric" min={1} max={120} value={signer.age} onChange={(v) => setSign({ age: v })} error={errors['representative.age']} />
                <ChoiceChips label="Sex" options={SEXES} value={signer.gender} onChange={(v) => setSign({ gender: v === 'male' || v === 'female' || v === 'other' ? v : '' })} error={errors['representative.gender']} />
                <div className="span-2">
                  <TextField label="Address for communication" maxLength={500} placeholder="Empty: the patient’s address" value={signer.address} onChange={(v) => setSign({ address: v })} error={errors['representative.address']} />
                </div>
              </>
            )}
            <div className="span-2">
              <TextField label="Explained by" required maxLength={150} value={signer.explained_by} onChange={(v) => setSign({ explained_by: v })} error={errors.explained_by} />
            </div>
            {languageChips('general')}
            {dateBox}
          </div>
          <p className="muted small">Issued once for the stay. A wrong one is cancelled, with the reason, and issued again.</p>
          {refused}
        </Popup>
      )}

      {opened?.step === 'cancel' && (
        <Popup
          title={`Cancel ${opened.docNo}`}
          sub={`The ${PAPER_NAME[opened.kind]} of ${admission.ipd_no}`}
          size="slim"
          onClose={close}
          onSubmit={(e) => {
            e.preventDefault()
            void send(api.post<Admission>(`${url}/papers/${opened.id}/cancel`, { reason: reason.trim() }), `${opened.docNo} cancelled.`)
          }}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Keep it
              </button>
              <button className="btn primary" disabled={busy || reason.trim().length < 3}>
                Cancel the paper
              </button>
            </>
          }
        >
          <p className="muted small">It stays on the record, marked as cancelled, and a new one can then be recorded. The pages already signed should be printed and signed again.</p>
          <TextField label="Why it is being cancelled" required maxLength={255} value={reason} onChange={setReason} error={errors.reason} />
          {refused}
        </Popup>
      )}

      {opened?.step === 'mlc' && (
        <Popup
          title={admission.is_mlc == null ? `Mark as ${mlcWord(opened.to)}` : 'Change the MLC mark'}
          sub={`${patient.name} · ${admission.ipd_no}`}
          size="slim"
          onClose={close}
          onSubmit={(e) => {
            e.preventDefault()
            void saveMlc(opened.to)
          }}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy || (admission.is_mlc != null && reason.trim().length < 3)}>
                {opened.to ? 'Mark as MLC' : 'Mark as not MLC'}
              </button>
            </>
          }
        >
          {admission.is_mlc == null ? (
            <p>{opened.to ? 'This case will be marked as a medico-legal case (MLC).' : 'This case will be marked as not a medico-legal case.'}</p>
          ) : (
            <>
              <p className="muted small">
                Marked {mlcWord(admission.is_mlc)} now. Changing it to {mlcWord(opened.to)} needs a reason, which is kept in the record.
              </p>
              <TextField label="Why it is being changed" required maxLength={255} value={reason} onChange={setReason} error={errors.reason} />
            </>
          )}
          {errors.is_mlc && <p className="form-error">{errors.is_mlc}</p>}
          {refused}
        </Popup>
      )}

      {opened?.step === 'sign' && (
        <Popup
          title={status === 'changed' ? 'Signed and filed again' : 'Signed and filed'}
          sub={`${patient.name} · ${admission.ipd_no}`}
          size="slim"
          onClose={close}
          onSubmit={(e) => {
            e.preventDefault()
            void send(api.post<Admission>(`${url}/papers/signed`, { signed: true }), 'Marked signed and filed.')
          }}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy}>
                {missingPapers.length > 0 ? 'Mark it anyway' : 'Signed and filed'}
              </button>
            </>
          }
        >
          <p>The admission pages were printed, signed by the patient or attendant (or a left thumb impression put), and filed in the case sheet.</p>
          {status === 'changed' && <p className="muted small">Mark it again only once the pages printed after the change are signed.</p>}
          {missingPapers.length > 0 && (
            <p className="notice warn paper-notice">
              Not on the record yet: {missingPapers.join(' and ')}. Mark the pages signed and filed anyway?
            </p>
          )}
          {errors.signed && <p className="form-error">{errors.signed}</p>}
          {refused}
        </Popup>
      )}

      {opened?.step === 'unsign' && (
        <Popup
          title="Take back the signed-and-filed mark"
          sub={`${patient.name} · ${admission.ipd_no}`}
          size="slim"
          onClose={close}
          onSubmit={(e) => {
            e.preventDefault()
            void send(api.post<Admission>(`${url}/papers/signed`, { signed: false, reason: reason.trim() }), 'The signed-and-filed mark was taken back.')
          }}
          foot={
            <>
              <button type="button" className="btn ghost" onClick={close}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy || reason.trim().length < 3}>
                Take back
              </button>
            </>
          }
        >
          <TextField label="Why the mark is being taken back" required maxLength={255} value={reason} onChange={setReason} error={errors.reason} />
          {errors.signed && <p className="form-error">{errors.signed}</p>}
          {refused}
        </Popup>
      )}
    </div>
  )
}
