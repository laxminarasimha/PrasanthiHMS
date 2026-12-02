import { useState } from 'react'
import { longDate, today } from '../format'
import { testLabel } from '../labName'
import type { LabOrder } from '../types'

/** How many days' columns are shown before "Earlier days" is pressed. */
const DAYS_SHOWN = 3

type Cell = { value: string; flag: 'high' | 'low' | null }
type Row = { key: string; test: string; parameter: string; unit: string; range: string; byDay: Record<string, Cell> }

/**
 * The lab's results for one patient as a sheet, inside the visit pad: one row for each reading (under its test), one
 * column for each day the lab reported on, newest first, so today's values sit beside the earlier ones without the
 * doctor typing or opening anything. A value outside its range is shaded and marked with an arrow. It fills by itself
 * from what the lab has entered; nothing is typed here. (After the reference app's Investigations table, 2026-12-02.)
 */
export function LabResultsTable({ orders, daysShown = DAYS_SHOWN, dated = false }: { orders: LabOrder[]; /** How many days' columns before "Earlier days": more on the printed sheet than in the pad. */ daysShown?: number; /** On paper every column says its date, today's too. */ dated?: boolean }) {
  const [all, setAll] = useState(false)
  const rows = new Map<string, Row>()
  const days = new Set<string>()
  // Oldest first, so a later reading of the same thing on the same day is the one kept.
  for (const order of orders.slice().sort((a, b) => a.ordered_at.localeCompare(b.ordered_at))) {
    for (const item of order.items) {
      if (!item.reported_at) continue
      const day = item.reported_at.slice(0, 10)
      for (const r of item.results ?? []) {
        if (r.is_heading || r.value === null || r.value === '') continue
        days.add(day)
        const key = `${item.test_name}|${r.parameter}`
        const row = rows.get(key) ?? { key, test: testLabel({ test_name: item.test_name }), parameter: r.parameter, unit: r.unit ?? '', range: r.reference_range ?? '', byDay: {} }
        row.byDay[day] = { value: r.value, flag: r.flag }
        rows.set(key, row)
      }
    }
  }
  if (rows.size === 0) return null
  const ordered = [...days].sort().reverse()
  const shown = all ? ordered : ordered.slice(0, daysShown)
  const list = [...rows.values()].filter((row) => shown.some((d) => row.byDay[d]))
  const out = list.filter((row) => shown.some((d) => row.byDay[d]?.flag)).length

  return (
    <div className="lab-sheet">
      <p className="muted small lab-sheet-note">
        From our lab, as it was reported: {list.length} {list.length === 1 ? 'reading' : 'readings'}
        {out > 0 && (
          <>
            , <strong className="due">{out} outside the range</strong>
          </>
        )}
        .{' '}
        {ordered.length > daysShown && (
          <button type="button" className="link no-print" onClick={() => setAll(!all)}>
            {all ? 'Latest days only' : `Earlier days too (${ordered.length - daysShown})`}
          </button>
        )}
      </p>
      <div className="table-wrap">
        <table className="compact lab-sheet-table">
          <thead>
            <tr>
              <th>Test</th>
              <th>Units</th>
              {shown.map((d) => (
                <th key={d} className="num">
                  {d === today() && !dated ? 'Today' : longDate(d)}
                </th>
              ))}
              <th>Range</th>
            </tr>
          </thead>
          <tbody>
            {list.map((row, i) => (
              <tr key={row.key} className="static">
                <td className="wrap">
                  {/* The test's name once, over its readings. */}
                  {(i === 0 || list[i - 1].test !== row.test) && row.parameter !== row.test && <small className="muted block">{row.test}</small>}
                  {row.parameter}
                </td>
                <td className="muted">{row.unit}</td>
                {shown.map((d) => {
                  const cell = row.byDay[d]
                  return (
                    <td key={d} className={`num${cell?.flag ? ' out' : ''}`} title={cell?.flag ? (cell.flag === 'high' ? 'Above the range' : 'Below the range') : undefined}>
                      {cell ? `${cell.value}${cell.flag === 'high' ? ' ↑' : cell.flag === 'low' ? ' ↓' : ''}` : ''}
                    </td>
                  )
                })}
                <td className="muted">{row.range}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
