import { clock, longDate, today } from '../../format'

/**
 * Times on the bedside chart. The server sends its own local time as "YYYY-MM-DD HH:mm". The medicine chart reads those
 * by hand into milliseconds on the server's clock face, never through the phone's time zone, and compares them with the
 * server's "now" carried forward by the time since it was sent. So a phone whose clock is wrong still shows what is due
 * when the server says, and the tests can work in plain strings.
 */

const DAY_MS = 86400000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number) => String(n).padStart(2, '0')

/** "2026-11-29 22:00" (or with seconds, or a "T") → milliseconds on the server's clock face; NaN for anything else. */
export function serverMs(stamp: string | null | undefined): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(stamp ?? '')
  if (!m) return NaN
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0))
}

/** Back from milliseconds on the server's clock face to "YYYY-MM-DD HH:mm". */
export function serverStamp(ms: number): string {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
}

/** How far the server's clock is ahead of this device's: its "now" in an answer, against when the answer arrived here. */
export const clockOffset = (serverNow: string, receivedAt: number): number => {
  const ms = serverMs(serverNow)
  return Number.isNaN(ms) ? 0 : ms - receivedAt
}

/** The date some days before or after a "YYYY-MM-DD" date. */
export const addDays = (date: string, days: number) => serverStamp(serverMs(date) + days * DAY_MS).slice(0, 10)

/** "2026-11-28" → "28 Nov", for a day of this stay. */
export function shortDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date)
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ''}`.trim() : date
}

/** "08:00" → "8 AM", "14:30" → "2:30 PM", "00:00" → "12 midnight", "12:00" → "12 noon": a time on the chart. */
export const roundClock = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  if (m === 0 && h === 0) return '12 midnight'
  if (m === 0 && h === 12) return '12 noon'
  return `${h % 12 || 12}${m ? `:${two(m)}` : ''} ${h < 12 ? 'AM' : 'PM'}`
}

/** A column or cell of the chart in words: "10 PM", or STAT and PRN as they are. */
export const slotWord = (slot: string) => (/^\d{2}:\d{2}$/.test(slot) ? roundClock(slot) : slot === 'PRN' ? 'as needed' : slot)

/** An exact time of this stay in words, with the day when it is not `day`: "9:45 AM", "yesterday 11:30 PM", "27 Nov 9:45 AM". */
export function whenAt(stamp: string, day: string): string {
  const date = stamp.slice(0, 10)
  if (date === day) return clock(stamp)
  return `${date === addDays(day, -1) ? 'yesterday' : shortDate(date)} ${clock(stamp)}`
}

/** A chart time in words, with the day when it is not `day`: "11 AM", "yesterday 11 PM", "27 Nov 10 PM". */
export function whenSlot(stamp: string, day: string): string {
  const date = stamp.slice(0, 10)
  const time = roundClock(stamp.slice(11, 16))
  if (date === day) return time
  if (date === addDays(day, 1)) return `${time} tomorrow`
  return `${date === addDays(day, -1) ? 'yesterday' : shortDate(date)} ${time}`
}

/** "12 min ago", "1 h 10 min ago", "2 d 3 h ago". */
export const ago = (minutes: number) => (minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min ago` : `${Math.floor(minutes / 1440)} d ${Math.floor((minutes % 1440) / 60)} h ago`)

/** "Today 2:05 PM" or "29 Nov 2026 2:05 PM". `todayDate` is the server's date where the screen knows it. */
export const at = (value: string, todayDate: string = today()) => `${value.slice(0, 10) === todayDate ? 'Today' : longDate(value)} ${clock(value)}`

/** A date-time box's "YYYY-MM-DDTHH:mm" as the server writes it, with a space. */
export const stamp = (value: string) => value.replace('T', ' ')

/** The server's "YYYY-MM-DD HH:mm" as a date-time box holds it. */
export const inputValue = (value: string) => value.slice(0, 16).replace(' ', 'T')

/**
 * Whether the signed-in person may take back an observation or a fluid entry: their own, made today. Those entries'
 * created_at comes in universal time, so it is read as such; the medicine chart's entries say so themselves (removable).
 */
export const mine = (userId: number | undefined, madeBy: number | null, createdAt: string) => madeBy === userId && new Date(createdAt).toDateString() === new Date().toDateString()
