import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api } from '../api'
import { medicineKind } from '../medicineKind'
import type { PrescribedMedicine as Medicine } from '../types'

/** A medicine the pharmacy lists, as offered while prescribing. */
type Found = { name: string; composition: string | null; type: string | null; in_stock: number; combination: boolean; by_drug: boolean; before?: boolean; /** A brand from a company's catalogue that the pharmacy does not list: the company's name. */ catalogue?: string | null }
/** What the pharmacy knows about a medicine named on the prescription. */
type About = { name: string; listed: boolean; composition: string | null; in_stock: number; combination: boolean; type?: string | null }
type FieldKey = 'dose' | 'frequency' | 'timing' | 'duration'

/** The amounts and lengths written most often, offered as one-click choices. */
const DOSES = ['1 tablet', '½ tablet', '2 tablets', '1 capsule', '5 ml', '10 ml', '1 puff', 'Apply locally']
const DURATIONS = ['3 days', '5 days', '7 days', '10 days', '15 days', '1 month', '3 months', 'To continue']
const QUICK_LABEL: Record<FieldKey, string> = { dose: 'Dose', frequency: 'How often', timing: 'When', duration: 'For how long' }
const NEXT: Record<FieldKey, string> = { dose: 'frequency', frequency: 'timing', timing: 'duration', duration: 'instructions' }

type Offer = { row: number; at: number; left: number; top: number; width: number; up: boolean }

/** Where the list of medicines sits: under the box, or above it when the box is near the bottom of the screen. */
const place = (box: HTMLInputElement) => {
  const at = box.getBoundingClientRect()
  const up = at.bottom + 300 > window.innerHeight && at.top > 300
  return { left: Math.max(8, Math.min(at.left, window.innerWidth - 468)), top: up ? at.top - 4 : at.bottom + 4, width: Math.min(460, window.innerWidth - 16), up }
}

export const FREQUENCIES = ['1-0-0', '0-1-0', '0-0-1', '1-0-1', '1-1-0', '0-1-1', '1-1-1', '1-1-1-1', 'SOS', 'Once a week']
export const TIMINGS = ['After food', 'Before food', 'Empty stomach', 'At bedtime']
export const emptyMedicine = (): Medicine => ({ medicine: '', dose: '', frequency: '', timing: '', duration: '', instructions: '' })

/** Rows left completely blank are dropped rather than reported as errors. */
export const filledMedicines = (rows: Medicine[]) =>
  rows
    .filter((m) => Object.entries(m).some(([k, v]) => k !== 'id' && v))
    .map(({ medicine, dose, frequency, timing, duration, instructions }) => ({ medicine, dose, frequency, timing, duration, instructions }))

type Props = {
  rows: Medicine[]
  onChange: (rows: Medicine[]) => void
  names?: string[]
  /** How this doctor usually gives each medicine; fills the rest of a row when its name is chosen. */
  defaults?: Medicine[]
  invalid?: (index: number) => boolean
  /** Where the prescription is written for a patient: each line says how many tablets or capsules it comes to. */
  quantities?: boolean
  /** The doctor's own lists for the Frequency and When suggestions. */
  frequencies?: string[]
  timings?: string[]
}

/** The medicine grid used on the visit pad and in Rx groups. */
export function MedicineRows({ rows: given, onChange, names = [], defaults = [], invalid, quantities = false, frequencies = FREQUENCIES, timings = TIMINGS }: Props) {
  // There is always one empty row at the foot, so the next medicine is typed without pressing anything (the owner,
  // 2026-12-02, as in HealthPlix). It is only shown: it joins the list when something is typed in it.
  const rows = given.length === 0 || given[given.length - 1].medicine.trim() ? [...given, emptyMedicine()] : given
  const set = (index: number, key: keyof Medicine, value: string) =>
    onChange(
      rows.map((row, i) => {
        if (i !== index) return row
        const next = { ...row, [key]: value }
        if (key !== 'medicine' || row.dose || row.frequency || row.timing || row.duration || row.instructions) return next
        const usual = defaults.find((d) => d.medicine.toLowerCase() === value.trim().toLowerCase())
        return usual ? { ...next, dose: usual.dose ?? '', frequency: usual.frequency ?? '', timing: usual.timing ?? '', duration: usual.duration ?? '', instructions: usual.instructions ?? '' } : next
      }),
    )

  // What each named medicine contains and whether the pharmacy has it, shown under the name.
  const [about, setAbout] = useState<Record<string, About>>({})
  const wanted = rows.map((r) => r.medicine.trim().toLowerCase().replace(/\s+/g, ' ')).filter((n) => n.length >= 2 && !(n in about)).join('\n')
  useEffect(() => {
    if (!wanted) return
    const wait = window.setTimeout(() => {
      api.get<About[]>('/medicines/describe', { params: { names: wanted.split('\n') } }).then(
        (res) => setAbout((known) => ({ ...known, ...Object.fromEntries(res.data.map((a) => [a.name, a])) })),
        () => undefined,
      )
    }, 500)
    return () => window.clearTimeout(wait)
  }, [wanted])

  // What each line comes to, by the pharmacy counter's own rule (asked of the server, so the two never differ).
  const [counts, setCounts] = useState<Record<string, { quantity: number; worked_out: string } | null>>({})
  const lineKey = (m: Medicine) => [m.dose, m.frequency, m.duration, m.timing, m.instructions].map((part) => (part ?? '').trim()).join('|')
  const uncounted = quantities ? given.filter((m) => m.medicine.trim() && (m.duration ?? '').trim() && !(lineKey(m) in counts)) : []
  const asking = uncounted.map(lineKey).filter((key, i, all) => all.indexOf(key) === i).join('\n')
  useEffect(() => {
    if (!asking) return
    const keys = asking.split('\n')
    const wait = window.setTimeout(() => {
      const lines = keys.map((key) => {
        const [dose, frequency, duration, timing, instructions] = key.split('|')
        return { dose: dose || null, frequency: frequency || null, duration: duration || null, timing: timing || null, instructions: instructions || null }
      })
      api.post<({ quantity: number; worked_out: string } | null)[]>('/doctor/rx-quantities', { lines }).then(
        (res) => setCounts((known) => ({ ...known, ...Object.fromEntries(keys.map((key, i) => [key, res.data[i] ?? null])) })),
        () => undefined,
      )
    }, 600)
    return () => window.clearTimeout(wait)
  }, [asking])

  // The box the cursor is in, so its usual choices can be offered beneath that line.
  const [focus, setFocus] = useState<{ row: number; field: FieldKey } | null>(null)
  const quick: Record<FieldKey, string[]> = { dose: DOSES, frequency: frequencies, timing: timings, duration: DURATIONS }
  const goTo = (row: number, field: string) => window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-rx="${row}-${field}"]`)?.focus(), 0)
  const move = (index: number, by: number) => {
    const to = index + by
    if (to < 0 || to >= rows.length) return
    const next = [...rows]
    ;[next[index], next[to]] = [next[to], next[index]]
    onChange(next)
  }

  // While a medicine is being typed, the pharmacy's list is searched by brand and by the drug inside,
  // so the doctor sees the single drugs and the combinations on the shelf, not only a name that matches.
  const [offer, setOffer] = useState<Offer | null>(null)
  const [found, setFound] = useState<Found[]>([])
  // The words the list on screen was found for. While a newer search is still on its way the list is the old one,
  // and Enter must not pick from it: that would put a medicine from the previous search on the prescription.
  const [foundFor, setFoundFor] = useState('')
  const asked = useRef(0)
  const timer = useRef<number | undefined>(undefined)

  const look = (index: number, text: string, box: HTMLInputElement) => {
    window.clearTimeout(timer.current)
    const term = text.trim()
    if (term.length < 2) {
      setOffer(null)
      return
    }
    setOffer({ row: index, at: 0, ...place(box) })
    const mine = ++asked.current
    timer.current = window.setTimeout(() => {
      api.get<Found[]>('/medicines/find', { params: { q: term } }).then((res) => {
        if (mine !== asked.current) return
        setFoundFor(term)
        const listed = new Set(res.data.map((f) => f.name.toLowerCase()))
        // Names this doctor has written before that the pharmacy does not list are still offered.
        const before = names.filter((n) => n.toLowerCase().includes(term.toLowerCase()) && !listed.has(n.toLowerCase())).slice(0, 5)
        setFound([...res.data, ...before.map((name) => ({ name, composition: null, type: null, in_stock: 0, combination: false, by_drug: false, before: true }))])
      })
    }, 180)
  }
  const choose = (index: number, name: string) => {
    set(index, 'medicine', name)
    setOffer(null)
    // On to how much of it, without reaching for the mouse.
    goTo(index, 'dose')
  }
  const onMedicineKey = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (!offer || offer.row !== index || found.length === 0) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOffer({ ...offer, at: Math.min(offer.at + 1, found.length - 1) })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setOffer({ ...offer, at: Math.max(offer.at - 1, 0) })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      // Only from a list that answers what is in the box now; a moment later it will.
      if (foundFor === rows[index].medicine.trim()) choose(index, found[offer.at].name)
    } else if (e.key === 'Escape') {
      setOffer(null)
    }
  }
  // The list floats over the page, so when the page moves it follows the box being typed in.
  const showing = offer !== null
  useEffect(() => {
    if (!showing) return
    const follow = (e: Event) => {
      if (e.target instanceof Element && e.target.closest('.rx-pick')) return
      const box = document.activeElement
      if (!(box instanceof HTMLInputElement) || !box.closest('.rx-row')) {
        setOffer(null)
        return
      }
      setOffer((o) => (o ? { ...o, ...place(box) } : o))
    }
    window.addEventListener('scroll', follow, true)
    window.addEventListener('resize', follow)
    return () => {
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
    }
  }, [showing])

  return (
    <>
      <datalist id="frequencies">
        {frequencies.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <datalist id="timings">
        {timings.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <div className={`rx${quantities ? ' with-qty' : ''}`}>
        <div className="rx-row rx-head">
          <span>#</span>
          <span className="rx-type">Type</span>
          <span>Medicine</span>
          <span>Dose</span>
          <span>Frequency</span>
          <span>When</span>
          <span>Duration</span>
          <span>Instructions</span>
          {quantities && <span className="rx-count">Qty</span>}
          <span />
        </div>
        {rows.map((m, i) => {
          const known = about[m.medicine.trim().toLowerCase().replace(/\s+/g, ' ')]
          // Tablet, syrup, injection…: from the pharmacy's list, or from the name where the pharmacy does not list it.
          const kind = m.medicine.trim() ? medicineKind(known?.type, m.medicine) : null
          const count = quantities && m.medicine.trim() ? counts[lineKey(m)] : null
          const box = (field: FieldKey | 'instructions', placeholder: string, label: string, list?: string) => (
            <input
              className={`f-${field}`}
              data-rx={`${i}-${field}`}
              list={list}
              placeholder={placeholder}
              value={m[field] ?? ''}
              onChange={(e) => set(i, field, e.target.value)}
              onFocus={() => setFocus(field === 'instructions' ? null : { row: i, field })}
              onKeyDown={(e) => {
                // Enter on the last box of a line goes to the next medicine: the empty row is already there.
                if (e.key === 'Enter' && field === 'instructions' && m.medicine.trim()) {
                  e.preventDefault()
                  goTo(i + 1, 'medicine')
                }
              }}
              aria-label={`${label} of medicine ${i + 1}`}
            />
          )
          return (
            <div key={i} className="rx-line">
              <div className="rx-row">
                <span className="rx-no" aria-hidden="true">
                  {i + 1}.
                </span>
                <span className="rx-type" title={kind ? 'The form of the medicine, from the pharmacy’s list or its name' : undefined}>
                  {kind?.short ?? ''}
                </span>
                <div className="rx-med">
                  <input
                    data-rx={`${i}-medicine`}
                    placeholder="Brand or drug name"
                    value={m.medicine}
                    onChange={(e) => {
                      set(i, 'medicine', e.target.value)
                      look(i, e.target.value, e.target)
                    }}
                    onFocus={() => setFocus(null)}
                    onKeyDown={(e) => onMedicineKey(i, e)}
                    onBlur={() => window.setTimeout(() => setOffer((o) => (o?.row === i ? null : o)), 180)}
                    aria-label={`Medicine ${i + 1}`}
                    aria-invalid={invalid?.(i) ?? false}
                    autoComplete="off"
                    role="combobox"
                    aria-expanded={offer?.row === i && found.length > 0}
                    aria-controls="rx-pick"
                  />
                  {/* On a narrow screen, where the table has no Qty column. */}
                  {count && (
                    <small className="rx-about rx-qty" title={count.worked_out}>
                      {kind ? `${kind.short} · ` : ''}Comes to <b>{count.quantity}</b> · {count.worked_out}
                    </small>
                  )}
                  {known?.listed && (
                    <small className="rx-about">
                      {known.composition ? `${known.combination ? 'Combination: ' : ''}${known.composition} · ` : ''}
                      <span className={known.in_stock > 0 ? 'in' : 'out'}>{known.in_stock > 0 ? `In stock · ${known.in_stock}` : 'Not in our pharmacy’s stock'}</span>
                    </small>
                  )}
                </div>
                {box('dose', kind?.doses[0] ?? '1 tablet', 'Dose')}
                {box('frequency', '1-0-1', 'Frequency', 'frequencies')}
                {box('timing', 'After food', 'When to take', 'timings')}
                {box('duration', '5 days', 'Duration')}
                {box('instructions', 'Instructions', 'Instructions')}
                {quantities && (
                  <span className="rx-count" title={count ? `${count.worked_out}: worked out as the pharmacy counter does` : 'Worked out from the dose, the frequency and the duration'} aria-label={count ? `Medicine ${i + 1} comes to ${count.quantity}` : undefined}>
                    {count ? count.quantity : ''}
                  </span>
                )}
                <span className="rx-acts">
                  <button type="button" className="link" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move medicine ${i + 1} up`} title="Move up">
                    ↑
                  </button>
                  <button type="button" className="link" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Move medicine ${i + 1} down`} title="Move down">
                    ↓
                  </button>
                  <button type="button" className="link danger" onClick={() => onChange(rows.length > 1 ? rows.filter((_, r) => r !== i) : [emptyMedicine()])} aria-label={`Remove medicine ${i + 1}`} title="Remove">
                    ✕
                  </button>
                </span>
              </div>
              {focus?.row === i && (
                <div className="rx-quick" role="group" aria-label={`${QUICK_LABEL[focus.field]} for medicine ${i + 1}`}>
                  <span className="muted">{QUICK_LABEL[focus.field]}:</span>
                  {(focus.field === 'dose' && kind && kind.doses.length ? kind.doses : quick[focus.field]).map((choice) => (
                    // Chosen on mouse-down, so the box keeps the cursor until the next box takes it.
                    <button
                      key={choice}
                      type="button"
                      className={m[focus.field] === choice ? 'on' : ''}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        set(i, focus.field, choice)
                        goTo(i, NEXT[focus.field])
                      }}
                    >
                      {choice}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {offer && found.length > 0 && (
        <ul className={`rx-pick ${offer.up ? 'up' : ''}`} id="rx-pick" role="listbox" style={{ left: offer.left, top: offer.top, width: offer.width }}>
          {found.map((f, n) => (
            <li key={f.name} role="option" aria-selected={n === offer.at}>
              {/* Chosen on mouse-down, before the box loses the cursor and the list closes. */}
              <button type="button" className={n === offer.at ? 'on' : ''} onMouseDown={(e) => { e.preventDefault(); choose(offer.row, f.name) }} onMouseEnter={() => setOffer({ ...offer, at: n })}>
                <span className="rx-pick-line">
                  <strong>{f.name}</strong>
                  {f.before ? <span className="pill status-booked">written before</span> : f.catalogue ? <span className="pill status-ongoing">{f.catalogue} catalogue · not in our pharmacy</span> : f.in_stock > 0 ? <span className="pill ok">In stock · {f.in_stock}</span> : <span className="pill status-booked">Not in stock</span>}
                </span>
                {(f.composition || f.type) && (
                  <small className="muted">
                    {f.combination ? 'Combination: ' : ''}
                    {[f.composition, f.type].filter(Boolean).join(' · ')}
                  </small>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
