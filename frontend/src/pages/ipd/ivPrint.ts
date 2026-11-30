import { atWords, byDay, dateTime, hm, ml, oldestFirst } from './nursingPrint'
import { dayLabel } from './marPrint'
import type { InfusionRow } from './nursingTypes'

/*
 * The IV fluid infusion chart laid out for paper, as the owner chose it (30 Nov): two tables, "IV fluids" and then
 * "IV medications", each row one bottle or one run, oldest first, a group for each day one started on. Each prints
 * what was recorded: its start and who started it, every rate as it was set and changed, its end and who recorded it,
 * and the volume that went in. Nothing is worked out from a rate, and a volume is never added up here: only an intake
 * entry counts, on the TPR and intake / output chart, so a bottle only says it was "added to intake".
 */

export type IvFluidRow = {
  key: string
  /** "29 Nov 09:05". */
  start: string
  fluid: string
  /** Its additives (the order's instructions), a remark, an order stopped while it ran. */
  details: string[]
  /** Each rate as set: "100 ml/hr from 9:00 AM", "60 ml/hr from 11:00 AM, Sample Nurse B". */
  rates: string[]
  startedBy: string
  /** "15:10 · Sample Nurse B", "Running", "End not recorded". */
  end: string
  /** "450 ml", with "added to intake" when it was. */
  volume: string
  addedToIntake: boolean
}

export type IvDrugRow = {
  key: string
  /** "29 Nov". */
  date: string
  medicine: string
  details: string[]
  /** "09:05 – 09:35", "09:05 – running". */
  span: string
  /** "Sample Nurse A / Sample Nurse B". */
  who: string
  rates: string[]
}

export type IvDay<Row> = { date: string; rows: Row[] }
export type IvPrint = { fluids: IvDay<IvFluidRow>[]; drugs: IvDay<IvDrugRow>[] }

const titleOf = (row: InfusionRow) => [row.title, row.dose].filter((part) => part && part.trim()).join(' · ')

/** The order was stopped while this bottle ran: after its start, and before its end when one is recorded. */
const stoppedWhileRunning = (row: InfusionRow) => Boolean(row.order_stopped && row.order_stopped.at >= row.started_at && (row.ended_at === null || row.order_stopped.at < row.ended_at))

function detailsOf(row: InfusionRow): string[] {
  const out: string[] = []
  if (row.instructions && row.instructions.trim()) out.push(row.instructions.trim())
  if (row.remarks && row.remarks.trim()) out.push(`Remark: ${row.remarks.trim()}`)
  if (row.order_stopped && stoppedWhileRunning(row)) out.push(`Order stopped ${atWords(row.order_stopped.at, row.started_at)}${row.order_stopped.by ? ` by ${row.order_stopped.by.name}` : ''}`)
  return out
}

/** Every rate as it was set: the one it started at, then each change and who made it, as the nurses recorded them. */
function ratesOf(row: InfusionRow): string[] {
  const out: string[] = []
  if (row.rate && row.rate.trim()) out.push(`${row.rate.trim()} from ${atWords(row.started_at, row.started_at)}`)
  for (const entry of oldestFirst(row.rates ?? [], (r) => r.at, (r) => r.id)) out.push(`${entry.rate} from ${atWords(entry.at, row.started_at)}${entry.by ? `, ${entry.by.name}` : ''}`)
  return out
}

/**
 * A bottle with no end recorded, as the record stands: still running on an open case, unless a later bottle of the
 * same order was started; never "running" on a closed one. Said as it starts a cell (`lead`) or follows a time.
 */
function noEnd(row: InfusionRow, all: InfusionRow[], open: boolean, lead: boolean): string {
  const word = (text: string) => (lead ? text.charAt(0).toUpperCase() + text.slice(1) : text)
  if (!open) return word('end not recorded')
  const later = oldestFirst(
    all.filter((other) => other.order_id === row.order_id && other.dose_id !== row.dose_id && other.started_at > row.started_at),
    (other) => other.started_at,
    (other) => other.dose_id,
  )[0]
  return later ? word(`no end recorded · a later bottle started ${atWords(later.started_at, row.started_at)}`) : word('running')
}

/** When a bottle ended, as its cell prints it: the time, with its day when that is not the day it started. */
const endTime = (row: InfusionRow, ended: string) => (ended.slice(0, 10) === row.started_at.slice(0, 10) ? hm(ended) : dateTime(ended))

/** The rows a group for each day one started on. */
const byStartDay = <Row,>(rows: { row: InfusionRow; printed: Row }[]): IvDay<Row>[] =>
  byDay(rows, (entry) => entry.row.started_at.slice(0, 10)).map((day) => ({ date: day.date, rows: day.rows.map((entry) => entry.printed) }))

/** The chart laid out for paper. `rows` are already kept to the days to print; `open`: the case is still open. */
export function ivPrint(rows: InfusionRow[], open: boolean): IvPrint {
  const ordered = oldestFirst(rows, (row) => row.started_at, (row) => row.dose_id)
  const fluids = ordered
    .filter((row) => row.side === 'fluid')
    .map((row) => {
      const ended = row.ended_at ? `${endTime(row, row.ended_at)} · ${row.ended_by?.name ?? 'Not known'}` : noEnd(row, ordered, open, true)
      const printed: IvFluidRow = {
        key: `f${row.dose_id}`,
        start: dateTime(row.started_at),
        fluid: titleOf(row),
        details: detailsOf(row),
        rates: ratesOf(row),
        startedBy: row.started_by?.name ?? 'Not known',
        end: ended,
        volume: row.volume_ml !== null ? `${ml(row.volume_ml)} ml` : '',
        addedToIntake: row.intake_id !== null,
      }
      return { row, printed }
    })
  const drugs = ordered
    .filter((row) => row.side === 'drug')
    .map((row) => {
      const end = row.ended_at ? endTime(row, row.ended_at) : noEnd(row, ordered, open, false)
      const starter = row.started_by?.name ?? 'Not known'
      const ender = row.ended_at ? (row.ended_by?.name ?? 'Not known') : null
      const details = detailsOf(row)
      if (row.volume_ml !== null) details.push(`${ml(row.volume_ml)} ml${row.intake_id !== null ? ' · added to intake' : ''}`)
      const printed: IvDrugRow = {
        key: `d${row.dose_id}`,
        date: dayLabel(row.started_at),
        medicine: titleOf(row),
        details,
        span: `${hm(row.started_at)} – ${end}`,
        who: ender === null || ender === starter ? starter : `${starter} / ${ender}`,
        rates: ratesOf(row),
      }
      return { row, printed }
    })
  return { fluids: byStartDay(fluids), drugs: byStartDay(drugs) }
}
