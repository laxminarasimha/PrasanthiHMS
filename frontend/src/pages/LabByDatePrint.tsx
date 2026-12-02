import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../api'
import { ClinicFooter, ClinicHeader } from '../components/ClinicHeader'
import { LabResultsTable } from '../components/LabResultsTable'
import { fullName, longDate } from '../format'
import type { LabOrder, LabSettings } from '../types'

/** How many days stand side by side on an A4 sheet before the table would be too narrow to read. */
const DAYS_ON_A_SHEET = 6

/**
 * A patient's lab results by date: one row for each reading, one column for each day it was reported, newest first,
 * so repeated tests (haemoglobin, creatinine, sugars) are read across as a trend. Made from the results the lab has
 * already reported; nothing is typed here. Opened from the lab (a patient's orders, or a results window) to be looked
 * at, printed on A4 or saved as a PDF. It is a summary beside the reports, not a report itself: it carries no
 * signature.
 */
export function LabByDatePrint() {
  const { id } = useParams()
  const [orders, setOrders] = useState<LabOrder[] | null>(null)
  const [settings, setSettings] = useState<LabSettings | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    Promise.all([api.get<LabOrder[]>('/lab/orders', { params: { patient_id: id } }), api.get<LabSettings>('/lab/settings')]).then(
      ([list, s]) => {
        setOrders(list.data)
        setSettings(s.data)
      },
      () => setFailed(true),
    )
  }, [id])

  const patient = orders?.[0]?.patient
  const title = patient ? `Lab results by date - ${fullName(patient)}` : ''
  useEffect(() => {
    if (!title) return
    const before = document.title
    document.title = title
    return () => {
      document.title = before
    }
  }, [title])

  if (failed) return <p className="loading">The results could not be loaded. Refresh the page to try again.</p>
  if (!orders || !settings) return <p className="loading">Loading results…</p>
  // Only what may be given out: approved results where the lab approves, reported ones otherwise.
  const given = orders.map((o) => ({ ...o, items: o.items.filter((item) => (settings.approval_required ? item.approved_at : item.reported_at)) })).filter((o) => o.items.length > 0)
  const days = [...new Set(given.flatMap((o) => o.items.map((item) => (item.reported_at ?? '').slice(0, 10))).filter(Boolean))].sort()
  if (!patient || days.length === 0) return <p className="loading">No reported lab results for this patient yet.</p>

  return (
    <div className="receipt prescription lab-report lab-by-date">
      <style>{`@media print { @page { size: A4; margin: 10mm; } .receipt.lab-by-date { padding: 0; } }`}</style>
      <div className="rxp-bar no-print">
        <button type="button" className="btn" onClick={() => window.print()}>
          Print
        </button>
        <button type="button" className="btn ghost" onClick={() => window.print()} title="In the print window, choose “Save as PDF” as the printer">
          Save as PDF
        </button>
        <span className="muted small">A4. For a PDF, choose “Save as PDF” as the printer in the window that opens.</span>
      </div>
      <ClinicHeader name={settings.lab_name} address={settings.lab_address}>
        <h2>Lab results by date</h2>
      </ClinicHeader>
      <dl className="lab-patient">
        <div>
          <dt>Patient</dt>
          <dd>
            <strong>{fullName(patient)}</strong>
          </dd>
        </div>
        <div>
          <dt>Patient ID</dt>
          <dd>{patient.uhid}</dd>
        </div>
        <div>
          <dt>Age / Sex</dt>
          <dd>
            {patient.age_label} / {patient.gender.charAt(0).toUpperCase()}
            {patient.gender.slice(1)}
          </dd>
        </div>
        <div>
          <dt>Results of</dt>
          <dd>
            {longDate(days[0])}
            {days.length > 1 ? ` to ${longDate(days[days.length - 1])}` : ''} · {days.length} {days.length === 1 ? 'day' : 'days'}
          </dd>
        </div>
      </dl>
      <LabResultsTable orders={given} daysShown={DAYS_ON_A_SHEET} dated />
      <p className="lab-legend">Each column is a day the lab reported on, the newest first. ↑ above the reference range, ↓ below it. A summary of reports already given; see each report for its details.</p>
      <ClinicFooter />
    </div>
  )
}
