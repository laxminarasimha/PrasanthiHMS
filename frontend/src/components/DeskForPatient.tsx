import { useEffect, useState } from 'react'
import { api } from '../api'
import { clock, today } from '../format'
import type { Doctor, LabCatalogueTest, LabPackage, Service } from '../types'
import { AppointmentForm } from './AppointmentForm'
import { BillPanel } from './BillPanel'
import { PatientWindow } from './PatientWindow'

type Props = {
  patient: { id: number; uhid: string; name: string; title?: string | null; gender?: string; age?: number | null; age_label?: string; mobile?: string }
  /** What was asked for: the bill, or a new appointment. */
  start: 'bill' | 'book'
  /** The patient's visit of today, when they have one: what is billed joins it instead of a loose bill beside it. */
  visit?: { id: number; doctor: { id: number; name: string } }
  onClose: () => void
  /** Called after anything is booked, billed or paid, so the page behind reads again; with words when there is something to say. */
  onChange: (notice?: string) => void
}

/**
 * The front desk's work for one patient, done in a window over whatever page asked for it: the bill (services and lab
 * tests, the day's bills and their payment) or a new appointment. It used to send the person to the Front Desk's day
 * list and open there, so closing it left them on another screen (live test 2026-12-01). Here the page behind stays
 * as it was (its address, its filters, how far it was scrolled) and the keyboard goes back to the button that was
 * pressed, whichever of these windows is the last to close.
 */
export function DeskForPatient({ patient, start, visit, onClose, onChange }: Props) {
  const [doctors, setDoctors] = useState<Doctor[]>([])
  const [services, setServices] = useState<Service[]>([])
  const [tests, setTests] = useState<LabCatalogueTest[]>([])
  const [packages, setPackages] = useState<LabPackage[]>([])
  // The price list has come: the booking form puts a doctor's fee in by itself only once it has it.
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let live = true
    const read = <T,>(url: string, put: (rows: T) => void, params?: object) => api.get<T>(url, { params }).then((res) => live && put(res.data)).catch(() => undefined)
    void Promise.all([read('/doctors', setDoctors), read('/services', setServices)]).then(() => live && setReady(true))
    void read('/lab/tests', setTests, { brief: 1 })
    void read('/lab/packages', setPackages)
    return () => {
      live = false
    }
  }, [])

  const [showing, setShowing] = useState<'bill' | 'book'>(start)
  // A consultation chosen in the bill opens the booking with its doctor; a booking with money due opens its bill.
  const [bookWith, setBookWith] = useState('')
  const [openBill, setOpenBill] = useState<{ id: number; back: boolean } | null>(null)

  // The button that was pressed, noted before any of these windows takes the keyboard: it gets it back at the end,
  // through however many windows the work went.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  useEffect(
    () => () => {
      // Once the last window has gone and given the keyboard up.
      window.setTimeout(() => {
        const at = document.activeElement
        if (opener && document.contains(opener) && (!at || at === document.body)) opener.focus()
      }, 0)
    },
    [opener],
  )

  if (openBill) {
    return (
      <BillPanel
        key={openBill.id}
        billId={openBill.id}
        services={services}
        as="popup"
        // Opened from the patient's window: back to it. Opened after a booking: the work is done.
        onClose={() => (openBill.back ? setOpenBill(null) : onClose())}
        onChange={() => onChange()}
      />
    )
  }
  if (showing === 'book') {
    return (
      <AppointmentForm
        key={`${patient.id} ${bookWith} ${ready}`}
        date={today()}
        patient={patient as Parameters<typeof AppointmentForm>[0]['patient']}
        doctorId={bookWith}
        doctors={doctors}
        services={services}
        // Reached from the bill: back to the bill. Asked for by itself: the work is done.
        onClose={() => (start === 'bill' ? setShowing('bill') : onClose())}
        onBooked={(a) => {
          onChange(`Appointment saved for ${a.patient.name} at ${clock(a.scheduled_at)}, token ${a.token_no}.`)
          // Straight to the bill when money is still to be collected, as at the front desk.
          const unpaid = a.bills.find((b) => b.due > 0)
          if (unpaid) setOpenBill({ id: unpaid.id, back: false })
          else onClose()
        }}
      />
    )
  }
  return (
    <PatientWindow
      patient={patient as Parameters<typeof PatientWindow>[0]['patient']}
      date={today()}
      appointmentId={visit?.id}
      doctor={visit?.doctor.name}
      doctorId={visit?.doctor.id}
      doctors={doctors}
      services={services}
      tests={tests.filter((t) => t.is_active !== false)}
      packages={packages.filter((p) => p.is_active !== false)}
      onClose={onClose}
      onChange={() => onChange()}
      onOpenBill={(id) => setOpenBill({ id, back: true })}
      onBook={(doctorId) => {
        setBookWith(doctorId ?? '')
        setShowing('book')
      }}
    />
  )
}
