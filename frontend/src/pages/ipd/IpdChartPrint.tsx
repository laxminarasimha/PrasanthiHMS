import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../../api'
import { ClinicFooter, ClinicHeader } from '../../components/ClinicHeader'
import { ObservationGraphs, type Reading } from '../../components/ObservationGraphs'
import { ADMISSION_STATUS, bedName, clock, fullName, longDate } from '../../format'
import type { Admission } from '../../types'
import { cappedOf, cappedWords, fluidDayWords, hasTpr, leftToTpr, notCountedWords, observationsKept, urineWords } from './nursingPrint'
import type { NotCounted } from './nursingTypes'

type Who = { name: string } | null
/** An observation as the chart sends it. The nursing chart's fields are optional: a chart answered before them has none. */
export type Vital = Reading & {
  id: number
  pain_score: number | null
  notes: string | null
  recorder: Who
  /** The scale a pain score was recorded on; empty on an older score. */
  pain_scale?: 'nrs' | 'flacc' | null
  /** A sugar meter's HI or LO, as it showed it; blood_sugar is then empty. */
  blood_sugar_mark?: 'HI' | 'LO' | null
  /** A urine strip's words ("++", "Nil"); empty: not tested. */
  urine_sugar?: string | null
  urine_ketones?: string | null
}
/** A dose on the chart. The medicine chart's fields are optional: a chart answered before them has none. */
export type Dose = {
  id: number
  given_at: string
  status: 'given' | 'held' | 'refused'
  remarks: string | null
  giver: Who
  /** The chart time it was given for ("HH:mm", "PRN" or "STAT") and that time's day. */
  slot?: string | null
  slot_on?: string | null
  /** The amount given of a dose decided at each time, as it was written ("8 units"). */
  dose_given?: string | null
}
export type Order = {
  id: number
  kind: string
  title: string
  dose: string | null
  route: string | null
  frequency: string | null
  instructions: string | null
  started_at: string
  stopped_at: string | null
  orderer: Who
  stopper: Who
  doses: Dose[]
  slots?: string[] | null
  prn?: boolean | null
  stat?: boolean | null
  planned_stop_on?: string | null
  dose_each_time?: boolean | null
  /** A telephone order (T.O.): the doctor who gave it. The orderer is then whoever took it down. */
  telephone_doctor_id?: number | null
  telephone_doctor?: Who
  confirmed_at?: string | null
  confirmed_by?: number | null
  confirmer?: Who
}
export type Fluid = { id: number; recorded_at: string; direction: 'in' | 'out'; kind: string; amount_ml: number; notes: string | null; recorder: Who }
/**
 * A day of intake and output as the chart sends it, newest first: from the nursing chart on, a fluid day (8 AM to 8
 * AM) of the whole stay, named by its window; two may share a date, so each is told apart by its start.
 * `not_counted`: the bottles its intake leaves out, as the server lists them.
 */
export type ChartFluidDay = { date: string; in: number; out: number; balance: number; from?: string; to?: string; whole?: boolean; not_counted?: NotCounted[] }
/**
 * The bedside chart of a stay as the server sends it: newest first. Its observations and entries are the latest 300
 * and 500 of the stay; `counts` (from the nursing chart on) says how many the stay holds.
 */
export type Chart = { vitals: Vital[]; orders: Order[]; fluids: Fluid[]; fluid_days: ChartFluidDay[]; counts?: { vitals: number; fluids: number } }

/**
 * Which observations the chart's table prints. `all`, as it always has. When the case sheet prints the TPR and intake
 * / output chart, the readings of the rounds print there: then only the sugar readings and the pain scores are kept
 * here, those whose own sheet (the diabetic chart, the pain assessment) does not print with it (`sugar_pain`, `sugar`,
 * `pain`), or none at all.
 */
export type ObservationsShown = 'all' | 'sugar_pain' | 'sugar' | 'pain' | 'none'

/** How many of the stay's observations and intake and output entries the chart left out of its latest ones, if any. */
export type Capped = { vitals: { shown: number; of: number } | null; fluids: { shown: number; of: number } | null }

const at = (value: string) => `${longDate(value)} ${clock(value)}`
const DOSE = { given: 'Given', held: 'Held', refused: 'Refused' } as const

/** Where the readings that are not printed here print instead, in the case sheet. */
const ELSEWHERE: Record<Exclude<ObservationsShown, 'all'>, string> = {
  sugar_pain: 'Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart.',
  sugar: 'Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart, and the pain scores on the pain assessment.',
  pain: 'Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart, and the sugar readings on the diabetic chart.',
  none: 'Temperature, pulse, BP, breathing and SpO₂ print on the TPR and intake / output chart, the pain scores on the pain assessment and the sugar readings on the diabetic chart.',
}

/** Which page of the case sheet prints every one of the readings this table keeps, when the chart read only the latest. */
const CAPPED_ELSEWHERE: Record<Exclude<ObservationsShown, 'none'>, string> = {
  all: 'the case sheet’s TPR and intake / output chart prints',
  sugar_pain: 'the case sheet’s pain assessment and diabetic chart print',
  sugar: 'the case sheet’s diabetic chart prints',
  pain: 'the case sheet’s pain assessment prints',
}

/** A day of intake and output by its window when the server names it ("29 Nov, 2:00 AM to 8:00 AM"), else by its date. */
const dayWords = (d: ChartFluidDay) => (d.from ? fluidDayWords(d.from, d.to) : longDate(d.date))

/**
 * A reading's sugar: the meter's number, or its HI or LO as it showed it, and a urine strip's words small under it,
 * the diabetic chart's readings all in one cell. A reading with neither prints as it always has.
 */
const sugarOf = (v: Vital) => {
  const meter = v.blood_sugar ?? (v.blood_sugar_mark ? <strong>{v.blood_sugar_mark}</strong> : '')
  const urine = urineWords(v)
  if (!urine) return meter
  return (
    <>
      {meter}
      {meter !== '' && <br />}
      <small>{urine}</small>
    </>
  )
}
/** A pain score, with its scale when it was FLACC. */
const painOf = (v: Vital) => (v.pain_scale === 'flacc' && v.pain_score !== null ? `FLACC ${v.pain_score}` : (v.pain_score ?? ''))

/** The whole bedside chart of one stay on paper: observations with graphs, orders and doses, fluids. */
export function IpdChartPrint() {
  const { id } = useParams()
  const [a, setA] = useState<Admission | null>(null)
  const [chart, setChart] = useState<Chart | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([api.get<Admission>(`/ipd/admissions/${id}`), api.get<Chart>(`/ipd/admissions/${id}/chart`)])
      .then(([admission, c]) => {
        setA(admission.data)
        setChart(c.data)
        setTimeout(() => window.print(), 700)
      })
      .catch(() => setError('The chart could not be opened. It is for doctors and nurses.'))
  }, [id])

  if (error) return <p className="form-error">{error}</p>
  if (!a || !chart) return <p className="loading">Loading chart…</p>

  return (
    <div className="receipt prescription chart-print">
      <ClinicHeader>
        <h2>Inpatient chart</h2>
      </ClinicHeader>
      <ChartBody a={a} chart={chart} capped={cappedOf(chart)} />
      <ClinicFooter />
    </div>
  )
}

/** Who an order came from, for a telephone order: the doctor who gave it, who took it down, and whether it is confirmed. */
const telephoneLine = (o: Order) =>
  `T.O. from ${o.telephone_doctor?.name ?? 'a doctor'}, ${at(o.started_at)} (taken by ${o.orderer?.name ?? 'not known'}; ${o.confirmed_at ? `confirmed${o.confirmer?.name ? ` by ${o.confirmer.name}` : ''} ${at(o.confirmed_at)}` : 'not yet confirmed'})`

/**
 * The bedside chart below its heading, oldest first: whose it is, the observations with their graphs, the orders with
 * every dose, and intake and output. Used by the chart print and by the case sheet. When the case sheet prints the
 * medication administration record with it, `medicines` is false: the medicines and their doses are on that record,
 * so they are not printed twice, and only the other orders are listed here. In the same way, when the case sheet
 * prints the TPR and intake / output chart, `fluids` is false and `observations` keeps only the readings no other
 * sheet prints (the graphs stay here): `onTprSheet` names, by reading, the rounds that sheet prints, and a round it
 * does not print stays here with its readings. `capped`: what the chart's latest readings left out of the stay, said
 * under each table, since the nursing pages print them all.
 */
export function ChartBody({ a, chart, medicines = true, observations = 'all', fluids = true, capped = null, onTprSheet }: { a: Admission; chart: Chart; medicines?: boolean; observations?: ObservationsShown; fluids?: boolean; capped?: Capped | null; onTprSheet?: ReadonlySet<number> }) {
  const oldestFirst = <T,>(rows: T[]) => [...rows].reverse()
  const listed = medicines ? chart.orders : chart.orders.filter((o) => o.kind !== 'medicine')
  const keepSugar = observations === 'sugar_pain' || observations === 'sugar'
  const keepPain = observations === 'sugar_pain' || observations === 'pain'
  const kept = observationsKept(chart.vitals, observations, onTprSheet)
  // A round the TPR sheet does not print (one before its first fluid day) keeps its readings here; one it prints never.
  const tprHere = (v: Vital) => hasTpr(v) && !leftToTpr(v, onTprSheet)
  const keepTpr = kept.some(tprHere)
  // What each fluid day's intake leaves out (a bottle finished but not added, one with no volume, one still running),
  // as the server lists it, oldest day first; nothing is said when it lists none.
  const leftOut = oldestFirst(chart.fluid_days).flatMap((d) => (d.not_counted ?? []).map((item) => `${dayWords(d)}: ${notCountedWords(item, d.from ?? d.date)}`))

  return (
    <>
      <div className="receipt-meta">
        <div>
          <strong>{fullName(a.patient)}</strong>
          <br />
          {a.patient.age_label} / {a.patient.gender.charAt(0).toUpperCase()} · Patient ID: {a.patient.uhid}
          <br />
          Doctor: {a.doctor.name}
        </div>
        <div className="right">
          IPD no: <strong>{a.ipd_no}</strong>
          <br />
          Admitted: {at(a.admitted_at)}
          <br />
          {a.discharged_at ? `${ADMISSION_STATUS[a.status]}: ${at(a.discharged_at)}` : `Still admitted${a.bed ? ` · ${bedName(a.bed)}` : ''}`}
        </div>
      </div>

      <section>
        <h3>Observations</h3>
        <ObservationGraphs readings={chart.vitals} />
        {observations !== 'all' ? (
          <>
            <p>
              {ELSEWHERE[observations]}
              {keepTpr && ' Rounds before the TPR chart’s first fluid day are listed here.'}
            </p>
            {kept.length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    {keepTpr && (
                      <>
                        <th className="num">Temp °F</th>
                        <th className="num">Pulse</th>
                        <th className="num">BP</th>
                        <th className="num">Resp</th>
                        <th className="num">SpO₂</th>
                      </>
                    )}
                    {keepSugar && <th className="num">Sugar</th>}
                    {keepPain && <th className="num">Pain</th>}
                    <th>Note</th>
                    <th>By</th>
                  </tr>
                </thead>
                <tbody>
                  {oldestFirst(kept).map((v) => {
                    const own = tprHere(v) ? v : null
                    return (
                      <tr key={v.id}>
                        <td>{at(v.recorded_at)}</td>
                        {keepTpr && (
                          <>
                            <td className="num">{own?.temperature_f ?? ''}</td>
                            <td className="num">{own?.pulse ?? ''}</td>
                            <td className="num">{own?.bp_systolic ? `${own.bp_systolic}/${own.bp_diastolic}` : ''}</td>
                            <td className="num">{own?.resp_rate ?? ''}</td>
                            <td className="num">{own?.spo2 ?? ''}</td>
                          </>
                        )}
                        {keepSugar && <td className="num">{sugarOf(v)}</td>}
                        {keepPain && <td className="num">{painOf(v)}</td>}
                        <td>{v.notes ?? ''}</td>
                        <td>{v.recorder?.name ?? ''}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </>
        ) : chart.vitals.length === 0 ? (
          <p>None recorded.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th className="num">Temp °F</th>
                <th className="num">Pulse</th>
                <th className="num">BP</th>
                <th className="num">Resp</th>
                <th className="num">SpO₂</th>
                <th className="num">Sugar</th>
                <th className="num">Pain</th>
                <th>Note</th>
                <th>By</th>
              </tr>
            </thead>
            <tbody>
              {oldestFirst(chart.vitals).map((v) => (
                <tr key={v.id}>
                  <td>{at(v.recorded_at)}</td>
                  <td className="num">{v.temperature_f ?? ''}</td>
                  <td className="num">{v.pulse ?? ''}</td>
                  <td className="num">{v.bp_systolic ? `${v.bp_systolic}/${v.bp_diastolic}` : ''}</td>
                  <td className="num">{v.resp_rate ?? ''}</td>
                  <td className="num">{v.spo2 ?? ''}</td>
                  <td className="num">{sugarOf(v)}</td>
                  <td className="num">{painOf(v)}</td>
                  <td>{v.notes ?? ''}</td>
                  <td>{v.recorder?.name ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {capped?.vitals && observations !== 'none' && <p>{cappedWords('observations', capped.vitals, CAPPED_ELSEWHERE[observations])}</p>}
      </section>

      <section>
        <h3>Orders and medicines given</h3>
        {chart.orders.length === 0 && <p>No orders written.</p>}
        {listed.length < chart.orders.length && <p>Medicines and every dose: see the medication administration record.</p>}
        {[...listed].sort((x, y) => x.started_at.localeCompare(y.started_at)).map((o) => (
          <div key={o.id} className="print-order">
            <p>
              <strong>{o.title}</strong> {[o.dose, o.route, o.frequency].filter(Boolean).join(' · ')}
              {o.instructions ? ` · ${o.instructions}` : ''}
              <br />
              <small>
                {typeof o.telephone_doctor_id === 'number' ? (
                  telephoneLine(o)
                ) : (
                  <>
                    Ordered {at(o.started_at)} by {o.orderer?.name ?? 'a doctor'}
                  </>
                )}
                {o.stopped_at ? `; stopped ${at(o.stopped_at)} by ${o.stopper?.name ?? 'a doctor'}` : ''}
              </small>
            </p>
            {o.doses.length > 0 && (
              <table>
                <tbody>
                  {oldestFirst(o.doses).map((d) => (
                    <tr key={d.id}>
                      <td>{at(d.given_at)}</td>
                      <td>
                        {DOSE[d.status]}
                        {d.dose_given ? ` · ${d.dose_given}` : null}
                      </td>
                      <td>{d.remarks ?? ''}</td>
                      <td>{d.giver?.name ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        ))}
      </section>

      <section>
        <h3>Intake and output</h3>
        {!fluids ? (
          <p>Every intake and output entry, and each fluid day’s total, print on the TPR and intake / output chart.</p>
        ) : chart.fluids.length === 0 ? (
          <p>None recorded.</p>
        ) : (
          <>
            <table>
              <thead>
                <tr>
                  <th>Day</th>
                  <th className="num">Intake (ml)</th>
                  <th className="num">Output (ml)</th>
                  <th className="num">Balance (ml)</th>
                </tr>
              </thead>
              <tbody>
                {oldestFirst(chart.fluid_days).map((d) => (
                  <tr key={d.from ?? d.date}>
                    <td>{dayWords(d)}</td>
                    <td className="num">{d.in}</td>
                    <td className="num">{d.out}</td>
                    <td className="num">
                      {d.balance > 0 ? '+' : ''}
                      {d.balance}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {leftOut.length > 0 && <p>Not in these totals: {leftOut.join('; ')}.</p>}
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>What</th>
                  <th className="num">Intake (ml)</th>
                  <th className="num">Output (ml)</th>
                  <th>Note</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {oldestFirst(chart.fluids).map((f) => (
                  <tr key={f.id}>
                    <td>{at(f.recorded_at)}</td>
                    <td>{f.kind}</td>
                    <td className="num">{f.direction === 'in' ? f.amount_ml : ''}</td>
                    <td className="num">{f.direction === 'out' ? f.amount_ml : ''}</td>
                    <td>{f.notes ?? ''}</td>
                    <td>{f.recorder?.name ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {capped?.fluids && <p>{cappedWords('intake and output entries', capped.fluids, 'the case sheet’s TPR and intake / output chart prints')}</p>}
          </>
        )}
      </section>
    </>
  )
}
