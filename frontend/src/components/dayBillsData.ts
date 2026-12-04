import { useCallback, useEffect, useState } from 'react'
import { api, fieldErrors } from '../api'
import type { BillKind } from '../types'

export type DayBill = {
  id: number
  bill_no: string
  kind: BillKind
  order_no: string | null
  created_at: string
  appointment_id: number | null
  doctor: string | null
  subtotal: number
  discount: number
  tax: number
  total: number
  paid: number
  due: number
  moved_to_ipd: number
  cancelled_at: string | null
  cancel_reason: string | null
  /** Why a discount on this bill was given and who allowed it: asked once per bill. */
  discount_reason?: string | null
  discount_allowed_by?: string | null
  /** A line's `amount` is what it comes to after its discount, GST included. */
  /** `printed_at` is set once the line has been given to the patient on a printed bill. */
  items: { id: number; description: string; quantity: number; unit_price: number; discount: number; gst_percent?: number; amount: number; added_at?: string | null; printed_at?: string | null }[]
  payments: { type: 'payment' | 'refund'; mode: string; amount: number }[]
}
export type Day = { date: string; patient: { id: number; uhid: string; title: string | null; name: string; gender: string; age_label: string; mobile: string }; bills: DayBill[]; total: number; paid: number; due: number; deposit_balance: number }

/**
 * Everything billed to one patient on one day, read once for both halves of the patient's window: the bills' lines
 * on the left (DayLines) and their summary with the one payment on the right (DaySummary).
 */
export function useDayBills(patientId: number, date: string) {
  const [day, setDay] = useState<Day | null>(null)
  const [error, setError] = useState('')
  const load = useCallback(
    () =>
      api
        .get<Day>('/front-desk/day-bills', { params: { patient_id: patientId, date } })
        .then((res) => {
          setDay(res.data)
          setError('')
        })
        .catch((err) => setError(Object.values(fieldErrors(err))[0] ?? 'Could not load the bills. Close this and try again.')),
    [patientId, date],
  )
  useEffect(() => {
    void load()
  }, [load])
  return { day, error, load }
}
