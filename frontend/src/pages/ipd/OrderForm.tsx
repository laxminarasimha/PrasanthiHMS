import { useState, type FormEvent } from 'react'
import { api, type FieldErrors } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { Popup } from '../../components/Popup'
import { ask } from '../../questions'
import { useSendOnce } from '../../sendOnce'
import { useUnsaved } from '../../unsaved'
import { addDays, roundClock, shortDate, slotWord } from './chartClock'
import { asking, cellOf, type BedsideChart, type Sent } from './marGrid'
import type { Mar, OrderBody } from './marTypes'
import type { InfusionSide } from './nursingTypes'

const ROUTES = ['Oral', 'IV', 'IM', 'SC', 'Nebulised', 'Topical', 'PR', 'Sublingual']
const KINDS = [
  { value: 'medicine', label: 'Medicine' },
  { value: 'instruction', label: 'Instruction' },
]
/** How a medicine is given as an infusion, as the doctor says it: never worked out from its name or route. */
const INFUSIONS: { value: InfusionSide; label: string }[] = [
  { value: 'fluid', label: 'IV fluid' },
  { value: 'drug', label: 'A medicine run in' },
]
/** The server's own words for the two marks that do not go together, said before Save. */
const EACH_TIME_INFUSION = 'An infusion’s dose is not decided at each time: untick that, write its strength in Dose (for example 50 units in 50 ml), and its rate when each bottle is started.'
const INSULIN_FLUID = 'An insulin drip is given as a medicine run in: choose that, with its strength in Dose (for example 50 units in 50 ml).'
/** How a medicine is timed: at ticked chart times, only when needed, once now, or at no set times at all. */
type Timing = 'times' | 'prn' | 'stat' | 'none' | ''
const OTHER_TIMINGS: { value: Exclude<Timing, 'times' | ''>; label: string }[] = [
  { value: 'prn', label: 'As needed' },
  { value: 'stat', label: 'STAT (once, now)' },
  { value: 'none', label: 'No set times' },
]

type Props = {
  /** The medicine chart: its words, columns and the doctors who can be named. Missing from a server a release behind: a plain order then. */
  mar: Mar | null
  /** A chart writer who does not approve IPD writes down a doctor's order given by telephone. */
  telephone: boolean
  caseDoctor: { id: number; name: string } | null
  url: string
  /** The orders there were when the form opened, so the new one can be found in the answer. */
  before: number[]
  send: (request: () => Promise<{ data: BedsideChart }>) => Promise<Sent>
  onClose: () => void
  onSaved: (message: string) => void
}

/**
 * A doctor's order for the chart: a medicine with its times, or an instruction. The word chips come from the server,
 * with the times each word follows, so the form and the chart never disagree; a word typed by hand ticks nothing.
 * Written by someone who does not approve IPD it is a telephone order, marked T.O., for the named doctor to confirm.
 */
export function OrderForm({ mar, telephone, caseDoctor, url, before, send, onClose, onSaved }: Props) {
  const [kind, setKind] = useState<'medicine' | 'instruction'>('medicine')
  const [title, setTitle] = useState('')
  const [dose, setDose] = useState('')
  const [route, setRoute] = useState('')
  const [frequency, setFrequency] = useState('')
  const [timing, setTiming] = useState<Timing>('')
  const [ticks, setTicks] = useState<string[]>([])
  const [days, setDays] = useState('')
  const [lastDay, setLastDay] = useState('')
  const [eachTime, setEachTime] = useState(false)
  // Given as an infusion (its bottles started and finished on the IV chart), and insulin (on the diabetic chart): the
  // doctor's marks, neither ever chosen for them.
  const [infusion, setInfusion] = useState<InfusionSide | ''>('')
  const [insulin, setInsulin] = useState(false)
  const [note, setNote] = useState('')
  const [doctorId, setDoctorId] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  // Sent once, however quickly Save is pressed twice (or Enter in a box).
  const [saving, once] = useSendOnce()

  // A half-written order is not lost by leaving the page (Back, a notice tapped, closing the tab) without being asked,
  // as with any half-filled form. The window is told too, so Close, Escape or a click outside ask before losing it, also
  // after a Save that was refused; while the order is on its way they do nothing, and Cancel waits for its answer.
  const started = [title, dose, route, frequency, days, lastDay, note, doctorId].some((v) => v.trim() !== '') || ticks.length > 0 || timing !== '' || eachTime || infusion !== '' || insulin
  useUnsaved(started, telephone ? 'This telephone order is not saved yet. Leave without saving it?' : 'This order is not saved yet. Leave without saving it?')

  const medicine = telephone || kind === 'medicine'
  const columns = mar?.columns ?? []
  // The server's date: the course's last day is counted from it. The course is asked only when the server sent the chart.
  const today = mar ? mar.now.slice(0, 10) : ''
  // The case's own doctor first, never chosen for the person: who gave the order is always picked.
  const doctors = mar ? [...mar.doctors.filter((d) => d.id === caseDoctor?.id), ...mar.doctors.filter((d) => d.id !== caseDoctor?.id)] : []

  const pickWord = (word: Mar['words'][number]) => {
    setFrequency(word.frequency)
    setErrors({})
    setTiming(word.stat ? 'stat' : word.prn ? 'prn' : 'times')
    setTicks(word.stat || word.prn ? [] : columns.filter((c) => word.ticks.indexOf(c) !== -1))
  }
  const toggleTick = (column: string) => {
    const next = ticks.indexOf(column) === -1 ? columns.filter((c) => c === column || ticks.indexOf(c) !== -1) : ticks.filter((t) => t !== column)
    setTicks(next)
    setTiming(next.length ? 'times' : '')
  }
  /** A word chip as it is said and hovered: the word, then the times it ticks ("TDS: 6 AM, 2 PM, 10 PM"). */
  const wordName = (word: Mar['words'][number]) => {
    const times = word.stat ? 'once, now' : word.prn ? 'as needed' : word.ticks.map(slotWord).join(', ')
    return times ? `${word.label}: ${times}` : word.label
  }
  const pickTiming = (value: Timing) => {
    setTiming(timing === value ? '' : value)
    setTicks([])
  }
  const setCourse = (value: string) => {
    setDays(value)
    const n = Number(value)
    setLastDay(Number.isInteger(n) && n >= 1 && n <= 365 ? addDays(today, n - 1) : '')
  }

  /** What the doctor is told once it is saved: when the first dose falls, and how to give one sooner. */
  const savedWords = (next: BedsideChart) => {
    const added = next.orders.find((o) => before.indexOf(o.id) === -1)
    const doctor = doctors.find((d) => String(d.id) === doctorId)
    const confirm = telephone && doctor ? ` ${doctor.name} confirms it on their To do list.` : ''
    if (!added || added.kind === 'instruction') return added ? 'Instruction written.' : `Order written.${confirm}`
    const o = next.mar?.orders.find((m) => m.id === added.id)
    if (!o) return `Order written.${confirm}`
    if (o.timing === 'stat') return `STAT order written: it shows first on the chart until it is recorded.${confirm}`
    if (o.timing === 'prn') return `Order written: given only when needed.${confirm}`
    if (o.timing === 'unset') return `Order written with no set times: nothing will show as due.${confirm}`
    if (!o.first_at || !next.mar) return `Order written.${confirm}`
    const first = o.first_at
    const date = first.slice(0, 10)
    const onDay = next.mar.now.slice(0, 10)
    const when = `${roundClock(first.slice(11, 16))} ${date === onDay ? 'today' : date === addDays(onDay, 1) ? 'tomorrow' : shortDate(date)}`
    const cell = cellOf(
      next.mar.days.find((d) => d.date === date),
      o.id,
      first.slice(11, 16),
    )
    return cell && asking(cell.state) ? `First dose: ${when} (due now).${confirm}` : `First dose: ${when}. If a dose is needed sooner, also write it as a STAT.${confirm}`
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    const missing: FieldErrors = {}
    if (!title.trim()) missing.title = 'Write the medicine or the instruction.'
    if (medicine && mar) {
      if (!timing) missing.slots = 'Tick the times it is given, or choose As needed, STAT or No set times.'
      else if ((timing === 'times' || timing === 'none') && !frequency.trim()) missing.frequency = 'Write how often, or tap a word.'
      if (infusion && eachTime) missing.infusion = EACH_TIME_INFUSION
      if (infusion === 'fluid' && insulin) missing.insulin = INSULIN_FLUID
    }
    if (telephone && !doctorId) missing.telephone_doctor_id = 'Choose the doctor who gave this order by telephone.'
    if (Object.keys(missing).length) return setErrors(missing)
    // Asked in the app's own box: an order with no set times is never chased by the chart, To do or the Ward view.
    if (
      medicine &&
      timing === 'none' &&
      !(await ask({
        title: 'Save it without set times?',
        sub: title.trim(),
        body: 'Nothing will ever be shown as due for this medicine: the nurses record each dose by hand.',
        yes: 'Save without set times',
        no: 'Go back',
      }))
    )
      return

    const body: OrderBody = { kind: medicine ? 'medicine' : 'instruction', title: title.trim(), instructions: note.trim() || null }
    if (medicine) {
      body.dose = eachTime ? null : dose.trim() || null
      body.route = route.trim() || null
      body.frequency = frequency.trim() || null
      if (mar) {
        body.slots = timing === 'times' ? ticks : []
        body.prn = timing === 'prn'
        body.stat = timing === 'stat'
        body.dose_each_time = eachTime
        if (lastDay) body.planned_stop_on = lastDay
        // Asked on this form, so sent either way: an order left unticked is "not insulin", never "not said".
        body.infusion = infusion || null
        body.insulin = insulin
      }
      if (telephone) body.telephone_doctor_id = Number(doctorId)
    }
    setErrors({})
    const sent = await once(() => send(() => api.post(`${url}/orders`, body)))
    // One already on its way: this press writes nothing more.
    if (!sent) return
    if (!sent.ok) return setErrors(sent.errors)
    onSaved(savedWords(sent.chart))
  }

  const error = (key: string) => errors[key] && <span className="field-error">{errors[key]}</span>
  const shownHere = ['title', 'dose', 'frequency', 'slots', 'prn', 'stat', 'planned_stop_on', 'dose_each_time', 'telephone_doctor_id', 'infusion', 'insulin']
  const elsewhere = Object.entries(errors).filter(([key]) => shownHere.indexOf(key) === -1)

  return (
    <Popup
      title={telephone ? 'Telephone order (T.O.)' : 'New order'}
      sub={telephone ? 'A doctor’s order given by telephone. It is marked T.O. until that doctor confirms it.' : 'For the bedside chart. Nurses record each dose against it.'}
      size="wide"
      onClose={onClose}
      onSubmit={save}
      busy={saving}
      unsaved={started}
      foot={
        <>
          <button type="button" className="btn ghost" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={saving}>
            {saving ? 'Saving…' : telephone ? 'Save telephone order' : 'Save order'}
          </button>
        </>
      }
    >
      <div className="grid order-form">
        {telephone && (
          <label className="field span-2">
            <span className="field-label">
              From the doctor<span className="req"> *</span>
            </span>
            <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)} aria-invalid={Boolean(errors.telephone_doctor_id)}>
              <option value="">Choose the doctor who gave it</option>
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.id === caseDoctor?.id ? ' (the patient’s doctor)' : ''}
                </option>
              ))}
            </select>
            {error('telephone_doctor_id')}
          </label>
        )}
        {!telephone && <ChoiceChips className="span-2" label="Order" options={KINDS} value={kind} onChange={(v) => setKind(v === 'instruction' ? 'instruction' : 'medicine')} allowClear={false} />}
        <label className="field span-2">
          <span className="field-label">
            {medicine ? 'Medicine' : 'Instruction'}
            <span className="req"> *</span>
          </span>
          <input maxLength={255} placeholder={medicine ? 'e.g. Inj Ceftriaxone 1g' : 'e.g. Soft diet; check sugar before meals'} value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={Boolean(errors.title)} />
          {error('title')}
        </label>
        {medicine && (
          <>
            <label className="field">
              <span className="field-label">Dose</span>
              <input
                maxLength={60}
                placeholder={eachTime ? 'Decided at each time' : infusion === 'fluid' ? '500 ml' : infusion === 'drug' ? '1 g in 100 ml' : '1 g'}
                value={eachTime ? '' : dose}
                disabled={eachTime}
                onChange={(e) => setDose(e.target.value)}
                aria-invalid={Boolean(errors.dose)}
              />
              {error('dose')}
            </label>
            <label className="field">
              <span className="field-label">Route</span>
              <input list="order-routes" maxLength={30} value={route} onChange={(e) => setRoute(e.target.value)} />
              <datalist id="order-routes">
                {ROUTES.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </label>
            {mar && (
              <label className="check span-2 two-line">
                <input type="checkbox" checked={eachTime} onChange={(e) => setEachTime(e.target.checked)} />
                <span>
                  Dose decided at each time
                  <small className="muted block">The nurse writes the amount given each time. Put the guidance, such as a sliding scale, in the note: the nurse sees it in full when giving it.</small>
                </span>
              </label>
            )}
            {error('dose_each_time')}
            {mar && (
              <label className="check span-2 two-line">
                <input type="checkbox" checked={insulin} onChange={(e) => setInsulin(e.target.checked)} />
                <span>
                  Insulin (shows on the diabetic chart)
                  <small className="muted block">Tick for any insulin, a fixed dose too. A dose decided at each time that is not insulin (heparin by APTT, potassium by level) stays unticked.</small>
                </span>
              </label>
            )}
            {error('insulin')}
            {mar && (
              <div className="span-2">
                <ChoiceChips label="Given as an infusion" options={INFUSIONS} value={infusion} onChange={(v) => setInfusion(v === 'fluid' || v === 'drug' ? v : '')} error={errors.infusion} />
                <small className="muted block">
                  {infusion === 'fluid'
                    ? 'Each bottle is started, then Finished with the volume that went in, on the IV chart. Its rate is written when each bottle is started.'
                    : infusion === 'drug'
                      ? 'Each run is started, its rate changed while it runs, and Finished, on the IV chart. An insulin drip is one of these, ticked Insulin, its strength in Dose.'
                      : 'Only for a bottle of IV fluid, or a medicine run in over time. An injection pushed in one go is not: it stays on the medicine chart.'}
                </small>
              </div>
            )}
            <div className="field span-2">
              <span className="field-label">
                How often{mar && <span className="req"> *</span>}
              </span>
              {mar && mar.words.length > 0 && (
                <div className="chips choice-chips" role="group" aria-label="How often">
                  {mar.words.map((w) => (
                    <button key={w.key} type="button" className={`chip ${frequency === w.frequency ? 'on' : ''}`} aria-pressed={frequency === w.frequency} onClick={() => pickWord(w)} aria-label={wordName(w)} title={wordName(w)}>
                      {w.label}
                    </button>
                  ))}
                </div>
              )}
              <input maxLength={60} placeholder={mar ? 'Or write it, e.g. 6 hourly, or if fever' : '8 hourly, or if fever'} value={frequency} onChange={(e) => setFrequency(e.target.value)} aria-label="How often, in words" aria-invalid={Boolean(errors.frequency)} />
              {error('frequency')}
            </div>
            {mar && (
              <div className="field span-2">
                <span className="field-label">
                  Given at<span className="req"> *</span>
                </span>
                <div className="chips choice-chips" role="group" aria-label="Times on the chart">
                  {columns.map((c) => (
                    <button key={c} type="button" className={`chip ${ticks.indexOf(c) !== -1 ? 'on' : ''}`} aria-pressed={ticks.indexOf(c) !== -1} onClick={() => toggleTick(c)}>
                      {slotWord(c)}
                    </button>
                  ))}
                  {OTHER_TIMINGS.map((t) => (
                    <button key={t.value} type="button" className={`chip ${timing === t.value ? 'on' : ''}`} aria-pressed={timing === t.value} onClick={() => pickTiming(t.value)}>
                      {t.label}
                    </button>
                  ))}
                </div>
                {timing === 'none' && <small className="muted">Nothing will ever be shown as due for this medicine: the nurses record each dose by hand.</small>}
                {error('slots') || error('prn') || error('stat')}
              </div>
            )}
            {mar && (
              <>
                <label className="field">
                  <span className="field-label">For how many days</span>
                  <input type="number" min={1} max={365} inputMode="numeric" placeholder="Leave empty if not known" value={days} onChange={(e) => setCourse(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">Last day of the course</span>
                  <input
                    type="date"
                    min={today}
                    value={lastDay}
                    onChange={(e) => {
                      setLastDay(e.target.value)
                      setDays('')
                    }}
                    aria-invalid={Boolean(errors.planned_stop_on)}
                  />
                  {lastDay && <small className="muted">Last day {shortDate(lastDay)}. Shown on the chart; the order runs until a doctor stops it.</small>}
                  {error('planned_stop_on')}
                </label>
              </>
            )}
          </>
        )}
        <label className="field span-2">
          <span className="field-label">Note</span>
          <input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
      {elsewhere.length > 0 && <p className="form-error">{elsewhere[0][1]}</p>}
    </Popup>
  )
}
