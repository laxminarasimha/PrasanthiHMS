import { useEffect, useRef, useState } from 'react'
import { api, fieldErrors } from '../../api'
import { ask } from '../../questions'
import { systemOf } from '../../complaintList'
import type { OwnComplaint } from '../../types'
import { Popup } from '../Popup'
import { PAST, addSaying, formatHeaded, parseHeaded, promptFor } from '../../padText'

type Props = {
  /** The history as text, a heading a line. */
  value: string
  onChange: (value: string) => void
  /** What each complaint of this visit is called: each has its own line of history. */
  complaints: string[]
  /**
   * The patient whose own record keeps the past history (the owner, 2026-12-02: written once, seen at every visit, by
   * every doctor). Without it, or where the record may not be read, the past history is this visit's text only.
   */
  patientId?: number
  /** Whether the patient's record may be added to and taken from here. */
  canEdit?: boolean
  /** Changes when the record may have been changed elsewhere (the Health summary window closed): it is read again. */
  refresh?: number
  /** Told the past history as the patient's record has it, a heading each, for the visit's text to carry when it is saved. */
  onPast?: (past: Record<string, string> | null) => void
  /** The doctor's own ways of taking a history, and the way to keep one: given, each complaint's questions can be made the doctor's own. */
  own?: OwnComplaint[]
  onOwn?: (next: OwnComplaint[]) => Promise<unknown>
}

type Item = { id: number; kind: string; title: string; detail: string | null; since: string | null; is_active: boolean }
type Summary = { sections: { kind: string; items: Item[] }[] }
/** Which part of the patient's health summary each box is. */
const KIND: Record<string, string> = { 'Past illnesses': 'condition', 'Past surgeries': 'surgery', 'Personal history': 'habit', 'Family history': 'family' }
const said = (item: Item) => `${item.title}${item.since ? ` (${item.since})` : ''}`

/** The usual entries of each part of the past history, to press. */
const USUAL: Record<string, string[]> = {
  'Past illnesses': ['Diabetes', 'Hypertension', 'Asthma', 'Thyroid disorder', 'Heart disease', 'Tuberculosis', 'Epilepsy', 'Kidney disease', 'Nothing significant'],
  'Past surgeries': ['Appendicectomy', 'Caesarean section', 'Hernia repair', 'Cholecystectomy', 'Hysterectomy', 'Cataract surgery', 'None'],
  'Personal history': ['Smoker', 'Non-smoker', 'Alcohol', 'No alcohol', 'Tobacco chewing', 'Mixed diet', 'Vegetarian', 'Sleep normal', 'Bowel and bladder regular'],
  'Family history': ['Diabetes', 'Hypertension', 'Heart disease', 'Cancer', 'Tuberculosis', 'Nothing significant'],
}

/**
 * The history, in the two parts a doctor takes it in (the owner, 2026-12-02). First the history of the present
 * illness: a line for each complaint of this visit, with what to ask about it and the usual answers to press. Then the
 * past history, as small boxes: illnesses, surgeries, personal and family history. All of it is the one history text,
 * a heading a line, so it prints and is brought over from an earlier visit as before; anything written before these
 * boxes is kept under "Other history".
 */
export function HistoryParts({ value, onChange, complaints, patientId, canEdit = false, refresh = 0, onPast, own = [], onOwn }: Props) {
  // The complaint whose questions are being made the doctor's own, with what is typed so far.
  const [editing, setEditing] = useState<{ name: string; ask: string; say: string } | null>(null)
  const [keeping, setKeeping] = useState(false)
  const isOwn = (name: string) => own.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())
  const keepOwn = async (next: OwnComplaint[]) => {
    if (!onOwn) return
    setKeeping(true)
    try {
      await onOwn(next)
      setEditing(null)
    } finally {
      setKeeping(false)
    }
  }
  // A complaint named twice has one line; one named as a past heading would be taken for it, so it is left out.
  const mine = complaints.filter((name, i) => complaints.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === i && !PAST.some((p) => p.toLowerCase() === name.toLowerCase()))
  const headings = [...mine, ...PAST]
  const { known, rest } = parseHeaded(value, headings)
  const [at, setAt] = useState('')
  // The patient's own record, once read. Null until then, and where it may not be read (the boxes are then this visit's text).
  const [record, setRecord] = useState<Summary | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [trouble, setTrouble] = useState('')
  const tell = useRef(onPast)
  useEffect(() => {
    tell.current = onPast
  })
  useEffect(() => {
    if (!patientId) return
    let live = true
    api.get<Summary>(`/patients/${patientId}/health`).then(
      (res) => live && setRecord(res.data && Array.isArray(res.data.sections) ? res.data : null),
      () => live && setRecord(null),
    )
    return () => {
      live = false
    }
  }, [patientId, refresh])
  const onRecord = (heading: string) => (record?.sections.find((section) => section.kind === KIND[heading])?.items ?? []).filter((item) => item.is_active)
  const pastNow = record ? JSON.stringify(Object.fromEntries(PAST.map((heading) => [heading, onRecord(heading).map(said).join(', ')]))) : ''
  useEffect(() => {
    tell.current?.(pastNow ? (JSON.parse(pastNow) as Record<string, string>) : null)
  }, [pastNow])
  const keep = async (heading: string, title: string) => {
    const text = title.trim()
    if (!text || !patientId) return
    setTrouble('')
    try {
      setRecord((await api.post<Summary>(`/patients/${patientId}/health`, { kind: KIND[heading], title: text, detail: null, since: null })).data)
      setDraft((d) => ({ ...d, [heading]: '' }))
    } catch (err) {
      setTrouble(Object.values(fieldErrors(err))[0] ?? 'That was not saved on the patient’s record. Try again.')
    }
  }
  const drop = async (item: Item) => {
    if (!(await ask({ title: `Remove “${item.title}” from this patient’s record?`, body: 'It will no longer show at their visits. For something that is over, not a mistake, mark it so in the Health summary instead.', yes: 'Remove', danger: true }))) return
    setTrouble('')
    try {
      setRecord((await api.delete<Summary>(`/health-items/${item.id}`)).data)
    } catch {
      setTrouble('That was not removed. Try again.')
    }
  }
  /** What this visit's own text says under a heading that the patient's record does not have yet. */
  const onlyHere = (heading: string) =>
    (known[heading] ?? '')
      .split(/[,;]/)
      .map((piece) => piece.trim())
      .filter((piece) => piece && !/^(none|none known|nil|nothing significant)$/i.test(piece) && !onRecord(heading).some((item) => said(item).toLowerCase() === piece.toLowerCase() || item.title.toLowerCase() === piece.toLowerCase()))
  const write = (heading: string, text: string) => onChange(formatHeaded(headings, { ...known, [heading]: text }, rest))
  const sayings = (heading: string, list: string[]) =>
    at === heading && (
      <div className="chips pad-sayings">
        {list
          .filter((saying) => !(known[heading] ?? '').toLowerCase().includes(saying.toLowerCase()))
          .map((saying) => (
            // Pressed on mouse-down, so the box keeps the cursor.
            <button key={saying} type="button" className="chip" onMouseDown={(e) => (e.preventDefault(), write(heading, addSaying(known[heading] ?? '', saying)))}>
              {saying}
            </button>
          ))}
      </div>
    )

  return (
    <div className="history-parts">
      <h4>Of the present illness</h4>
      {mine.length === 0 && <p className="muted small">Write a complaint above: a line to describe each one comes here, with what to ask about it.</p>}
      {mine.map((name) => {
        const prompt = promptFor(name, own)
        return (
          <div className="hpi-row" key={name}>
            <label>
              <span className="hpi-name">{name}</span>
              <input value={known[name] ?? ''} placeholder={prompt.ask} onFocus={() => setAt(name)} onChange={(e) => write(name, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} aria-label={`About ${name}`} autoComplete="off" />
            </label>
            {at === name && (
              <small className="muted hpi-ask">
                Ask: {prompt.ask}
                {onOwn && (
                  // Pressed on mouse-down, so the box keeps the cursor until the window opens.
                  <button type="button" className="link hpi-edit" onMouseDown={(e) => (e.preventDefault(), setEditing({ name, ask: prompt.ask, say: prompt.say.join('\n') }))}>
                    {isOwn(name) ? 'Edit my questions' : 'Make these my own'}
                  </button>
                )}
              </small>
            )}
            {sayings(name, prompt.say)}
          </div>
        )
      })}

      <h4>Past history{record ? ' · kept on the patient’s record' : ''}</h4>
      {record && (
        <>
          <div className="past-boxes on-record">
            {PAST.map((heading) => (
              <div className="past-box" key={heading}>
                <span className="field-label">{heading}</span>
                <div className="past-items">
                  {onRecord(heading).map((item) => (
                    <span className="past-item" key={item.id} title={item.detail ?? undefined}>
                      {said(item)}
                      {canEdit && (
                        <button type="button" className="link danger" onClick={() => void drop(item)} aria-label={`Remove ${item.title}`} title="Remove from the patient’s record">
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                  {/* Written at an earlier visit, before the record kept these: one press keeps it for good. */}
                  {canEdit &&
                    onlyHere(heading).map((piece) => (
                      <button key={piece} type="button" className="past-item loose" onClick={() => void keep(heading, piece)} title="Written in this visit’s notes. Press to keep it on the patient’s record.">
                        + {piece}
                      </button>
                    ))}
                  {canEdit && (
                    <input
                      value={draft[heading] ?? ''}
                      placeholder={onRecord(heading).length ? 'Add…' : heading === 'Personal history' ? 'Smoking, alcohol, diet' : 'None known. Add…'}
                      onFocus={() => setAt(heading)}
                      onChange={(e) => setDraft((d) => ({ ...d, [heading]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return
                        e.preventDefault()
                        void keep(heading, draft[heading] ?? '')
                      }}
                      onBlur={() => (draft[heading] ?? '').trim() && void keep(heading, draft[heading] ?? '')}
                      aria-label={`Add to ${heading.toLowerCase()}`}
                      autoComplete="off"
                    />
                  )}
                  {!canEdit && onRecord(heading).length === 0 && <span className="muted small">None recorded</span>}
                </div>
              </div>
            ))}
          </div>
          {canEdit &&
            PAST.map(
              (heading) =>
                at === heading && (
                  <div className="chips pad-sayings" key={heading}>
                    {USUAL[heading]
                      .filter((saying) => !/^(none|nothing significant)$/i.test(saying) && !onRecord(heading).some((item) => item.title.toLowerCase() === saying.toLowerCase()))
                      .map((saying) => (
                        <button key={saying} type="button" className="chip" onMouseDown={(e) => (e.preventDefault(), void keep(heading, saying))}>
                          {saying}
                        </button>
                      ))}
                  </div>
                ),
            )}
          {trouble && <p className="form-error">{trouble}</p>}
        </>
      )}
      <div className="past-boxes" hidden={Boolean(record)}>
        {PAST.map((heading) => (
          <div className="past-box" key={heading}>
            <label>
              <span className="field-label">{heading}</span>
              <input value={known[heading] ?? ''} placeholder={heading === 'Personal history' ? 'Smoking, alcohol, diet, sleep' : 'None known'} onFocus={() => setAt(heading)} onChange={(e) => write(heading, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()} autoComplete="off" />
            </label>
          </div>
        ))}
      </div>
      {!record && PAST.map((heading) => <div key={heading}>{sayings(heading, USUAL[heading])}</div>)}
      {editing && (
        <Popup
          size="slim"
          kind="own-questions"
          title={`My questions for ${editing.name}`}
          sub="Kept for you, for every patient with this complaint"
          onClose={() => setEditing(null)}
          busy={keeping}
          onSubmit={(e) => {
            e.preventDefault()
            const say = editing.say.split('\n').map((line) => line.trim()).filter(Boolean)
            void keepOwn([...own.filter((c) => c.name.trim().toLowerCase() !== editing.name.trim().toLowerCase()), { name: editing.name.trim(), system: systemOf(editing.name, own), ask: editing.ask.trim() || null, say }])
          }}
          foot={
            <>
              {isOwn(editing.name) && (
                <button type="button" className="btn ghost" disabled={keeping} onClick={() => void keepOwn(own.filter((c) => c.name.trim().toLowerCase() !== editing.name.trim().toLowerCase()))} title="Your own questions for this complaint are dropped; the hospital's are shown again">
                  Back to the hospital’s
                </button>
              )}
              <button className="btn primary" disabled={keeping}>
                {keeping ? 'Saving…' : 'Save my questions'}
              </button>
            </>
          }
        >
          <label className="field">
            <span className="field-label">What to ask</span>
            <input value={editing.ask} maxLength={300} onChange={(e) => setEditing({ ...editing, ask: e.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">The usual answers, one a line</span>
            <textarea rows={10} value={editing.say} onChange={(e) => setEditing({ ...editing, say: e.target.value })} />
          </label>
        </Popup>
      )}
      {rest.trim() !== '' && (
        <label className="field">
          <span className="field-label">Other history</span>
          <textarea rows={2} value={rest} onFocus={() => setAt('')} onChange={(e) => onChange(formatHeaded(headings, known, e.target.value))} />
        </label>
      )}
    </div>
  )
}
