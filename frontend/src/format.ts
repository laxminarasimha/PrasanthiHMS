import type { AppointmentStatus } from './types'
import { tell } from './questions'

export const rupees = (amount: number) =>
  (amount < 0 ? '-₹' : '₹') + Math.abs(amount).toLocaleString('en-IN', { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 })

/** Today's date as YYYY-MM-DD in the browser's own time zone. */
export const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** "2026-11-12 14:05" -> "2:05 PM" */
export const clock = (dateTime: string) => {
  const [h, m] = dateTime.slice(11, 16).split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

export const longDate = (date: string) =>
  new Date(date.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  booked: 'Booked',
  arrived: 'Arrived',
  ongoing: 'Ongoing',
  reviewed: 'Reviewed',
  cancelled: 'Cancelled',
}

export const PAYMENT_MODES = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI / Mobile' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'insurance', label: 'Insurance' },
]

export const modeLabel = (mode: string) => (mode === 'ipd' ? 'Moved to IPD bill' : mode === 'deposit' ? 'From deposit' : (PAYMENT_MODES.find((m) => m.value === mode)?.label ?? mode))

/** "2027-05-31" -> "May 2027", the way expiry is printed on a strip. */
export const expiryLabel = (date: string) =>
  new Date(date.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })

/** Whole days from today until the given date (negative once it has passed). */
export const daysUntil = (date: string) => Math.round((new Date(date.slice(0, 10) + 'T00:00:00').getTime() - new Date(today() + 'T00:00:00').getTime()) / 86400000)

export const ADMISSION_STATUS: Record<string, string> = {
  admitted: 'Admitted',
  discharged: 'Discharged',
  lama: 'LAMA',
  dama: 'DAMA',
  absconded: 'Absconded',
  died: 'Died',
}

/** Current local date and time as "YYYY-MM-DDTHH:MM", the format date-time inputs use. */
export const nowLocal = () => {
  const d = new Date()
  return `${today()}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * How a bill's payment state reads in a list: an amount due, "On IPD bill" when it was moved there,
 * "No charge" when the bill came to nothing (a full discount), or "Paid". A bill of ₹0 is never
 * called paid, because no money was taken for it.
 */
export const settlement = (due: number, movedToIpd: number | null | undefined, total?: number) =>
  due > 0 ? `${rupees(due)} due` : Number(movedToIpd) > 0 ? 'On IPD bill' : total !== undefined && Number(total) <= 0 ? 'No charge' : 'Paid'

/**
 * Where a medicine is kept, the way staff say it: "Rack A · Box 3". Nothing when it has no place yet.
 * A value that already says "rack" or "box" (as some type it) is not given the word twice.
 */
export const placeLabel = (rack?: string | null, box?: string | null) => {
  const word = (name: string, value: string) => (new RegExp(`^${name}\\b`, 'i').test(value) ? value : `${name} ${value}`)
  const r = (rack ?? '').trim()
  const b = (box ?? '').trim()
  return r ? `${word('Rack', r)}${b ? ` · ${word('Box', b)}` : ''}` : ''
}

/** Saves rows as a CSV file the pharmacist can open in Excel. */
// Whether the person signed in may take lists and reports away as a file. Set when they sign in or their permissions change.
let mayExport = true
export const setMayExport = (allowed: boolean) => {
  mayExport = allowed
}

export function downloadCsv(filename: string, headers: string[], rows: (string | number | null | undefined)[][]) {
  if (!mayExport) {
    void tell({ title: 'You are not allowed to export to a file', body: 'Ask an admin for the “Export to a file” permission.' })
    return
  }
  const cell = (value: string | number | null | undefined) => `"${String(value ?? '').replace(/"/g, '""')}"`
  const text = [headers, ...rows].map((row) => row.map(cell).join(',')).join('\r\n')
  const link = document.createElement('a')
  // The BOM makes Excel read the rupee sign and other non-English characters correctly.
  link.href = URL.createObjectURL(new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' }))
  link.download = filename
  link.click()
  URL.revokeObjectURL(link.href)
}

/** First day of the current month, as YYYY-MM-DD. */
export const monthStart = () => today().slice(0, 8) + '01'

/** For timestamps the server sends in universal time (bill and payment creation): shown in the viewer's own time. */
export const stampTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toUpperCase()
export const stampDate = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
/** The day of a saved stamp on this computer's clock, as YYYY-MM-DD: to compare with today(). */
export const stampDay = (iso: string) => {
  const d = new Date(iso)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const STAGE_LABEL = { booked: 'Booked', collected: 'Sample collected', reported: 'Reported', approved: 'Approved' } as const
export const STAGE_CLASS = { booked: 'status-booked', collected: 'status-arrived', reported: 'status-ongoing', approved: 'ok' } as const

export const TITLES = ['Mr', 'Mrs', 'Ms', 'Dr', 'Md', 'Smt', 'Sri', 'Kumari', 'Master', 'Baby']
export const AGE_UNITS = [
  { value: 'years', label: 'Years' },
  { value: 'months', label: 'Months' },
  { value: 'weeks', label: 'Weeks' },
  { value: 'days', label: 'Days' },
]

/** A patient's name with their title, as it is printed: "Smt Lakshmi Devi". */
export const fullName = (p: { name: string; title?: string | null }) => (p.title ? `${p.title} ${p.name}` : p.name)

/** Reads the text of a CSV file into rows of cells. Handles quoted cells, commas and line breaks inside quotes, and Excel's BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  const source = text.replace(/^﻿/, '')
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',' || ch === '\t') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''))
}

/** Who the C/O person is, from how they are related: S/o and D/o name the father, W/o the husband. */
export const careOfWho = (relation?: string | null): 'Father' | 'Husband' | 'Care of' =>
  relation === 'S/o' || relation === 'D/o' ? 'Father' : relation === 'W/o' ? 'Husband' : 'Care of'

/**
 * The C/O line of a patient, as printed ("S/o Ramaiah"), and whether it names the father or the husband. Null when no
 * name is written. A name with no relation reads as plain "C/o".
 */
export function careOf(p: { care_of?: string | null; care_of_relation?: string | null }): { name: string; who: 'Father' | 'Husband' | 'Care of'; line: string; fatherOrHusband: boolean } | null {
  const name = (p.care_of ?? '').trim()
  if (!name) return null
  const relation = p.care_of_relation || 'C/o'
  const who = careOfWho(relation)
  return { name, who, line: `${relation} ${name}`, fatherOrHusband: who !== 'Care of' }
}

/** A bed as read out: "General Ward · Room 12 · Bed 3", leaving out the room when the hospital has not numbered it. */
export function bedName(b: { ward?: string | null; room?: string | null; bed_no: string } | null | undefined, withWard = true): string {
  if (!b) return ''
  const room = (b.room ?? '').trim()
  return [withWard ? b.ward : null, room ? `Room ${room}` : null, `Bed ${b.bed_no}`].filter((part) => part !== null && part !== undefined && part !== '').join(' · ')
}
