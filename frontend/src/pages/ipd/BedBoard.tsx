import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { api, fieldErrors } from '../../api'
import { bedName, rupees } from '../../format'
import { ask, tell } from '../../questions'
import type { Admission, Bed } from '../../types'
import { useBedDrag } from './bedDrag'
import { dropKind, movedWords, moveQuestion, overWords, swapQuestion, type Carried } from './bedMoves'
import { dueWords, highFall, stayDays } from './stayWords'

type Props = {
  /** The beds in use: every bed switched on, and any switched off while a patient is still in it. */
  beds: Bed[]
  /** The admitted cases by number, for what the list of beds does not carry (age, doctor, money). */
  cases: Map<number, Admission>
  /** Admitted patients not given a bed yet. */
  noBed: Admission[]
  /** Whether this login may change beds: those who work in IPD. */
  canMove: boolean
  onOpen: (caseId: number) => void
  onAdmit: (bedId: string) => void
  /** A change of beds was saved or refused: the board is read again, to show the wards as they are. */
  onChanged: () => void
}

/**
 * The wards as they stand: each bed with the patient in it, or free to admit into. Those who work in IPD change a
 * patient's bed by dragging them onto a free bed, or onto another patient to swap the two; the app asks first. A
 * click (a tap) still opens the case, or the admit form on a free bed.
 */
/** A patient's new place after a change: their new bed lights up for a moment once the board shows them in it. */
type NewPlace = { bedId: number; caseId: number }

/** The hint over the board, for those who may change beds. */
const HINT = 'To change a bed, drag the patient onto a free bed, or onto another patient to swap them. On a phone, press and hold the patient first.'

export function BedBoard({ beds, cases, noBed, canMove, onOpen, onAdmit, onChanged }: Props) {
  const [sending, setSending] = useState(false)
  // What the board says after a change, and where the patients went.
  const [said, setSaid] = useState<string | null>(null)
  const [moved, setMoved] = useState<NewPlace[]>([])
  const byId = useMemo(() => new Map(beds.map((b) => [String(b.id), b])), [beds])
  const wards = [...new Set(beds.map((b) => b.ward))]

  // Long enough for a slow phone to read the board again: the light comes on only when the bed shows the patient.
  useEffect(() => {
    if (moved.length === 0) return
    const t = window.setTimeout(() => setMoved([]), 8000)
    return () => window.clearTimeout(t)
  }, [moved])
  useEffect(() => {
    if (!said) return
    const t = window.setTimeout(() => setSaid(null), 8000)
    return () => window.clearTimeout(t)
  }, [said])

  const carriedOf = (stay: { id: number; ipd_no: string; patient: { name: string } }, bed: Bed | null): Carried => ({
    caseId: stay.id,
    ipdNo: stay.ipd_no,
    name: stay.patient.name,
    bed,
    dayCare: Boolean(cases.get(stay.id)?.is_day_care),
  })

  const targetAt = useCallback(
    (item: Carried, element: Element | null) => {
      const id = element?.closest('[data-bed-id]')?.getAttribute('data-bed-id')
      const bed = id ? byId.get(id) : undefined
      return bed && dropKind(item, bed) ? String(bed.id) : null
    },
    [byId],
  )

  const drop = useCallback(
    async (item: Carried, target: string) => {
      const bed = byId.get(target)
      const kind = bed ? dropKind(item, bed) : null
      if (!bed || !kind) return
      const other = bed.current_admission
      const swapping = kind === 'swap' && item.bed !== null && other
      const question = swapping && item.bed ? swapQuestion({ ...item, bed: item.bed }, bed, Boolean(other && cases.get(other.id)?.is_day_care)) : moveQuestion(item, bed)
      if (!(await ask(question))) return
      setSending(true)
      setSaid(null)
      try {
        if (swapping && item.bed && other) {
          // Each bed as the board showed it: the server refuses if either patient has been moved since.
          await api.post(`/ipd/admissions/${item.caseId}/swap-bed`, { with: other.id, bed_from: item.bed.id, with_bed_from: bed.id })
          setMoved([
            { bedId: bed.id, caseId: item.caseId },
            { bedId: item.bed.id, caseId: other.id },
          ])
        } else {
          await api.put(`/ipd/admissions/${item.caseId}`, { bed_id: bed.id, bed_from: item.bed ? item.bed.id : null })
          setMoved([{ bedId: bed.id, caseId: item.caseId }])
        }
        setSaid(movedWords(kind, item, bed))
      } catch (err) {
        const errors = fieldErrors(err)
        const answered = Boolean((err as { response?: unknown }).response)
        // Said over the board, which is read again behind it at once to show where everyone is now.
        void tell({ title: answered ? 'The bed was not changed' : 'No reply from the server', body: errors._ ?? Object.values(errors)[0] })
      } finally {
        setSending(false)
        onChanged()
      }
    },
    [byId, cases, onChanged],
  )

  const { carried, over, byTouch, handle, boardRef, ghostRef, onClickCapture } = useBedDrag<Carried>({
    enabled: canMove && !sending,
    targetAt,
    onDrop: (item, target) => void drop(item, target),
  })
  const overBed = over ? (byId.get(over) ?? null) : null
  const overKind = carried && overBed ? dropKind(carried, overBed) : null

  /** A bed card's classes: taken or free, and while a patient is carried, where they may go. */
  const look = (b: Bed) => {
    const parts = ['bed', b.current_admission ? 'taken' : 'free']
    if (canMove && b.current_admission) parts.push('movable')
    if (carried) {
      const kind = dropKind(carried, b)
      if (carried.bed?.id === b.id) parts.push('carried')
      else if (kind) parts.push(kind === 'move' ? 'can-drop' : 'can-swap')
      if (over === String(b.id)) parts.push('drop-here')
    }
    const stay = b.current_admission
    if (stay && moved.some((m) => m.bedId === b.id && m.caseId === stay.id)) parts.push('just-moved')
    return parts.join(' ')
  }
  const anyone = beds.some((b) => b.current_admission) || noBed.length > 0

  return (
    <>
      {/* What was just done shows over the hint, in the same place and height, so the beds below never jump. */}
      {canMove && anyone && (
        <div className="bed-board-note small">
          <p className={said ? 'muted unseen' : 'muted'} aria-hidden={said ? true : undefined}>
            {HINT}
          </p>
          <p className="said" role="status">
            {said ?? ''}
          </p>
        </div>
      )}
      <div ref={boardRef} className={`bed-board${carried ? ' dragging' : ''}`} onClickCapture={onClickCapture} aria-busy={sending || undefined}>
        {wards.map((ward) => {
          const wardBeds = beds.filter((b) => b.ward === ward)
          const taken = wardBeds.filter((b) => b.current_admission).length
          return (
            <section key={ward}>
              <h3>
                {ward} <small className="muted">{taken} of {wardBeds.length} occupied</small>
              </h3>
              <div className="beds">
                {wardBeds.map((b) => {
                  const stay = b.current_admission
                  const c = stay ? cases.get(stay.id) : undefined
                  return stay ? (
                    <button
                      key={b.id}
                      type="button"
                      data-bed-id={b.id}
                      className={look(b)}
                      onClick={() => onOpen(stay.id)}
                      title={canMove ? `Open ${stay.ipd_no}, or drag to another bed` : `Open ${stay.ipd_no}`}
                      {...(canMove ? handle(carriedOf(stay, b)) : {})}
                    >
                      <span className="bed-no">
                        {bedName(b, false)} <small>Day {stayDays(stay.admitted_at)}</small>
                      </span>
                      <strong>{stay.patient.name}</strong>
                      <small className="muted">
                        {stay.ipd_no}
                        {c ? ` · ${c.patient.age_label} / ${c.patient.gender.charAt(0).toUpperCase()}` : ''}
                      </small>
                      {c && <small className="muted">{c.doctor.name}</small>}
                      {c?.is_mlc && <small className="pill warn">MLC</small>}
                      {highFall(c) && <small className="pill off">High fall risk</small>}
                      {c && <small className={c.due > 0 ? 'due' : 'settled'}>{dueWords(c.due)}</small>}
                    </button>
                  ) : (
                    <button key={b.id} type="button" data-bed-id={b.id} className={look(b)} onClick={() => onAdmit(String(b.id))} title={`Admit a patient to bed ${b.bed_no}`}>
                      <span className="bed-no">{bedName(b, false)}</span>
                      <strong>Free</strong>
                      {b.daily_charge > 0 && <small className="muted">{rupees(b.daily_charge)} a day</small>}
                      <small className="admit-here">+ Admit here</small>
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
        {noBed.length > 0 && (
          <section>
            <h3>
              No bed assigned <small className="muted">{noBed.length} admitted</small>
            </h3>
            <div className="beds">
              {noBed.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`bed taken${canMove ? ' movable' : ''}${carried && carried.caseId === c.id ? ' carried' : ''}`}
                  onClick={() => onOpen(c.id)}
                  title={canMove ? `Open ${c.ipd_no}, or drag onto a free bed` : `Open ${c.ipd_no}`}
                  {...(canMove ? handle(carriedOf(c, null)) : {})}
                >
                  <span className="bed-no">
                    No bed <small>Day {stayDays(c.admitted_at)}</small>
                  </span>
                  <strong>{c.patient.name}</strong>
                  <small className="muted">
                    {c.ipd_no} · {c.patient.age_label} / {c.patient.gender.charAt(0).toUpperCase()}
                  </small>
                  <small className="muted">{c.doctor.name}</small>
                  {c.is_mlc && <small className="pill warn">MLC</small>}
                  {highFall(c) && <small className="pill off">High fall risk</small>}
                  <small className={c.due > 0 ? 'due' : 'settled'}>{dueWords(c.due)}</small>
                </button>
              ))}
            </div>
          </section>
        )}
        {beds.length === 0 && noBed.length === 0 && <p className="muted when-loaded">No beds are set up yet. Add them under Beds, services &amp; templates.</p>}
      </div>
      {carried &&
        createPortal(
          <div ref={ghostRef} className={`bed-ghost${byTouch ? ' by-touch' : ''}${overKind ? ` will-${overKind}` : ''}`} aria-hidden="true">
            <strong>{carried.name}</strong>
            <small>{overWords(overKind, overBed, carried.bed !== null)}</small>
          </div>,
          document.body,
        )}
    </>
  )
}
