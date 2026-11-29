import type { LabOrder, LabOrderItem, LabSettings } from '../types'

/** What one lab report prints, worked out from its orders: shared by the lab report print and the case sheet. */
export type LabPlan = {
  /** The orders read as one: their numbers side by side, the earliest time, and every test of all of them. */
  order: LabOrder | null
  /** How many orders the report is made of. */
  count: number
  /** The orders are not all the same patient's, so they cannot be one report. */
  mixed: boolean
  /** Orders whose bill still has something to pay. */
  owing: LabOrder[]
  /** Tests ready to print: approved, or reported where the lab does not approve. */
  ready: LabOrderItem[]
  /** The ready tests that go on this report. */
  printed: LabOrderItem[]
  /** Held back until the bill is paid. */
  unpaid: boolean
  canPrint: boolean
}

/**
 * The report made of these orders. `only` keeps it to those tests (the print's ?items=); left out, every ready test
 * is printed.
 */
export function labReportPlan(orders: LabOrder[], settings: LabSettings, only?: number[]): LabPlan {
  const mixed = orders.some((o) => o.patient.id !== orders[0].patient.id)
  const owing = orders.filter((o) => o.bill && o.bill.due > 0)
  const order: LabOrder | null =
    orders.length > 0
      ? {
          ...orders[0],
          order_no: orders.map((o) => o.order_no).join(', '),
          referred_by: [...new Set(orders.map((o) => o.referred_by).filter(Boolean))].join(', ') || null,
          items: orders.flatMap((o) => o.items),
        }
      : null
  const ready = (order?.items ?? []).filter((item) => (settings.approval_required ? item.approved_at : item.reported_at))
  const printed = ready.filter((item) => !only || only.includes(item.id))
  const unpaid = Boolean(order && !settings.allow_print_without_payment && owing.length > 0)
  return { order, count: orders.length, mixed, owing, ready, printed, unpaid, canPrint: printed.length > 0 && !unpaid }
}
