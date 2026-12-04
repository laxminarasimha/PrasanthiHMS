import { testLabel } from '../labName'
import { Icon } from './Icon'

/**
 * A small print sign beside one lab test: the report of that test alone, in a new tab (the owner, 2026-12-04: "a small
 * print button at each test to give the print to the tests individually"). The caller shows it only for a test whose
 * result is ready, and not where the lab holds prints until the bill is paid. `query` carries the choices of the
 * screen it is on (letterhead, one table), when it has any.
 */
export function LabTestPrint({ orderId, item, query }: { orderId: number; item: { id: number; test_name: string; repeat_no?: number | null }; query?: Record<string, string> }) {
  const name = testLabel(item)
  return (
    <a
      className="test-print"
      href={`/lab/orders/${orderId}/print?${new URLSearchParams({ ...query, items: String(item.id) }).toString()}`}
      target="_blank"
      rel="noreferrer"
      title={`Print the report of ${name} alone`}
      aria-label={`Print ${name} alone`}
      onClick={(e) => e.stopPropagation()}
    >
      <Icon name="print" size={14} />
    </a>
  )
}
