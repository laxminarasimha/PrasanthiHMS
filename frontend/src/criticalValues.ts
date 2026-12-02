/**
 * Critical (panic) values of the lab, as the server decides them (App\Support\CriticalValues): shown to the technician
 * while a result is typed, so the doctor is told before the report is saved. The server checks again on saving and
 * refuses a critical result until the lab says whom it told; this is only the warning on the way.
 */
export type CriticalLimit = { name: string; match: string; low: number | null; high: number | null; unit: string }

const NOT_THESE = /urine|urinary|spot|ratio|clearance|post glucose|glucose load|\bmch|hba1c|glycos|ioni[sz]ed|fluid|csf/i
const plain = (n: number) => String(Math.round(n * 100) / 100)
/** Counts are typed two ways (platelets 2.4 lakhs or 240000; white cells 7300 or 7.3 thousand): read in the limit's unit. */
const inUnitOf = (n: number, unit: string) => (/lakh/i.test(unit) && n >= 1000 ? n / 100000 : /cells/i.test(unit) && n < 200 ? n * 1000 : n)

/** "below 2.5" / "above 6.5" when the value typed for this reading is critical, else ''. */
export function criticalFor(parameter: string, value: string | null | undefined, limits: CriticalLimit[] | undefined): string {
  const typed = (value ?? '').trim().replace(/,/g, '')
  if (!limits || typed === '' || !/^-?\d*\.?\d+$/.test(typed) || NOT_THESE.test(parameter)) return ''
  const name = parameter.toLowerCase()
  for (const line of limits) {
    const words = line.match.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)
    if (!words.some((w) => { const at = name.indexOf(w); return at >= 0 && !/[a-z]/.test(name.charAt(at - 1)) })) continue
    const n = inUnitOf(Number(typed), line.unit ?? '')
    if (line.low !== null && n < line.low) return `below ${plain(line.low)}`
    if (line.high !== null && n > line.high) return `above ${plain(line.high)}`
    return ''
  }
  return ''
}
