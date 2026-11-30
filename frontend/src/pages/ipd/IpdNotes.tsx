import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import type { AxiosError, AxiosResponse } from 'axios'
import { api, fieldErrors, shownOnScreen } from '../../api'
import { FreshnessNote } from '../../components/FreshnessNote'
import { clock, nowLocal, today as deviceToday } from '../../format'
import { useFreshness } from '../../freshness'
import { useInOrder } from '../../inOrder'
import { ask } from '../../questions'
import { useSendOnce } from '../../sendOnce'
import type { AdmissionNote, NoteKind } from '../../types'
import { leaveThen, useUnsaved } from '../../unsaved'
import { ChoiceChips } from '../../components/ChoiceChips'
import { inputValue, serverMs, serverStamp, stamp } from './chartClock'
import {
  changedLine,
  dayHeading,
  editedLine,
  fellLine,
  figuresLine,
  handoverHead,
  handoverLine,
  handoverPreview,
  takenButton,
  type HandoverChoices,
  type HandoverNow,
  type NotesLook,
} from './handoverWords'
import { HANDOVER_FILTER, kindOf, NOTE_DETAILS, NOTE_KINDS, NOTE_LAYOUTS } from './noteWords'
import type { HandoverAction, NoteExtras, NoteFigures, PainScale, RoundDraft, RoundTimeValue } from './nursingTypes'
import { RoundFields, RoundTime } from './RoundFields'
import { blankRound, hasReading, roundBody, roundProblems, roundSummary, timeOf, timeProblem } from './roundForm'

const TAG_CLASS: Record<string, string> = { clinical: 'status-ongoing', nursing: 'ok', ot: 'status-arrived' }
const BODY_LABEL: Record<string, string> = { clinical: 'Note', nursing: 'Nursing note', ot: 'Procedure notes' }
/** How often the notes are read again while the tab is shown: a handover given on another phone appears. */
const LOOK_EVERY_MS = 2 * 60 * 1000
/** The second a question must stay on screen before its "yes" works, so the second tap of a double tap cannot answer it. */
const ANSWER_AFTER_MS = 1000
const UNSAVED = 'This note is not saved yet. Leave without saving it?'
/** The refusals the form shows beside their own field; any other is shown at its foot. */
const AT_A_FIELD = /^(noted_at|fell|fell_at|handover|handover_kind|round\..+)$/

type Filter = NoteKind | 'all' | 'handover'
type Busy = { id: number; text: string } | null

/** A note as it is being written or corrected. */
type Draft = {
  id: number | null
  kind: NoteKind
  /** The date-time box ("YYYY-MM-DDTHH:mm"): a clinical or OT note, a note by a login that does not chart, and a change. */
  noted_at: string
  /** The time of a new nursing note that may chart its figures: Now (the server's, stamped at save) or another time. */
  time: RoundTimeValue
  body: string
  details: Record<string, string>
  /** Given as the writer's handover: a new nursing note, by a nurse on the ward, while the patient is in. */
  handover: boolean
  /** After a bed move in the window: which handover the note is for, chosen by the nurse, never for her. */
  handoverKind: '' | 'shift' | 'move'
  fell: boolean
  /** "YYYY-MM-DD HH:mm", typed or tapped; never filled in by itself. */
  fellAt: string
  /** The fall the note recorded when its change was opened: a change says "fell" only when it is changed here. */
  fellWas: string | null
  round: RoundDraft
  figuresOpen: boolean
  /** A changed note's figures, as the chart has them: corrected on the chart, never here. */
  figures: NoteFigures | null
  /** Opened by a link from To do or the Ward view to write the handover. */
  fromLink: boolean
}

const newDraft = (kind: NoteKind, painScale: PainScale | null, handover = false, fromLink = false): Draft => ({
  id: null,
  kind,
  noted_at: nowLocal(),
  time: { now: true },
  body: '',
  details: {},
  handover,
  handoverKind: '',
  fell: false,
  fellAt: '',
  fellWas: null,
  round: blankRound(painScale),
  figuresOpen: false,
  figures: null,
  fromLink,
})

const editDraft = (n: AdmissionNote): Draft => ({
  ...newDraft(n.kind, null),
  id: n.id,
  noted_at: n.noted_at.replace(' ', 'T'),
  body: n.body ?? '',
  details: { ...(n.details ?? {}) },
  fell: Boolean(n.fell_at),
  fellAt: n.fell_at ?? '',
  fellWas: n.fell_at ?? null,
  figuresOpen: Boolean(n.figures),
  figures: n.figures ?? null,
})

/** Something typed or tapped that leaving would lose. A change opened counts at once, as it always has. */
const typedIn = (d: Draft) =>
  d.body.trim() !== '' || Object.values(d.details).some((v) => String(v ?? '').trim() !== '') || hasReading(d.round) || (d.id === null ? d.fell : (d.fell ? d.fellAt : null) !== d.fellWas)

const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/

/**
 * Clinical, nursing and operation notes of one stay, newest first: together as one story, one kind at a time, or the
 * handovers. A nurse on the ward writes a nursing note first; it may be given as her handover (its text first, with an
 * SBAR layout to start from), record that the patient fell and when, and chart readings taken now, saved on the chart
 * in the same step. The incoming nurse presses Taken on the note as her screen shows it. The notes are read again
 * every two minutes while the tab is shown, in order with what is saved here, so a look never undoes a Taken. Links
 * from To do and the Ward view open a note (?note=) or the handover form (?write=handover), also while the tab is open.
 * Who may write, change or delete a note is as it always was.
 */
export function IpdNotes({
  admissionId,
  canEdit,
  open = false,
  charts = false,
  userId,
  onWard = false,
}: {
  admissionId: number
  canEdit: boolean
  /** The stay is admitted: handovers are given and taken, and a note's figures charted, only then. */
  open?: boolean
  /** This login writes the bedside chart: a new nursing note may carry its figures. */
  charts?: boolean
  userId?: number
  /** This login works on the ward (charts, does not approve IPD work): it gives and takes handovers. */
  onWard?: boolean
}) {
  const url = `/ipd/admissions/${admissionId}/notes`
  const [notes, setNotes] = useState<AdmissionNote[] | null>(null)
  const [server, setServer] = useState<{ now: string; at: number } | null>(null)
  const [handoverNow, setHandoverNow] = useState<HandoverNow | null>(null)
  const [painScale, setPainScale] = useState<PainScale | null>(null)
  const [filter, setFilter] = useState<Filter>('all')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  // The server asked whether readings repeating a round just recorded were taken again: its words, and the body to send again.
  const [repeat, setRepeat] = useState<{ words: string; body: Record<string, unknown> } | null>(null)
  const [ready, setReady] = useState(false)
  // After a bed move in the window, the two handovers to choose between, as the server worded them.
  const [choices, setChoices] = useState<HandoverChoices | null>(null)
  const [lost, setLost] = useState(false)
  const [done, setDone] = useState<{ words: string; ward: boolean } | null>(null)
  const [cardError, setCardError] = useState<Busy>(null)
  const [cardChoices, setCardChoices] = useState<{ id: number; choices: HandoverChoices } | null>(null)
  const [saving, saveOnce] = useSendOnce()
  const [acting, actOnce] = useSendOnce()
  const fresh = useFreshness(url)
  const lists = useInOrder()
  const textBox = useRef<HTMLTextAreaElement | null>(null)
  const [focusAsked, setFocusAsked] = useState(0)

  // The device's clock, moved on every half minute; the server's is this plus how far apart they were at the last read.
  const [deviceNow, setDeviceNow] = useState(0)
  useEffect(() => {
    const tick = () => setDeviceNow(Date.now())
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 30000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [])
  const nowMs = server ? serverMs(server.now) + (deviceNow > 0 ? deviceNow - server.at : 0) : NaN
  const day = Number.isFinite(nowMs) ? serverStamp(nowMs).slice(0, 10) : deviceToday()

  // ---- Reads: on opening, every two minutes while shown, and after each write, in order with the writes ----
  const { track } = fresh
  const read = useCallback(
    () =>
      track(
        lists.read(
          () => api.get<NotesLook | AdmissionNote[]>(url, { params: { with: 'handover' }, ...shownOnScreen }),
          (res) => {
            const look = res.data
            if (Array.isArray(look)) return setNotes(look)
            setNotes(look.notes)
            setServer({ now: look.now, at: Date.now() })
            setHandoverNow(look.handover ?? null)
            setPainScale(look.pain_scale ?? null)
          },
        ),
      ),
    [url, track, lists],
  )
  useEffect(() => {
    void read()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void read()
    }, LOOK_EVERY_MS)
    const shown = () => {
      if (document.visibilityState === 'visible') void read()
    }
    document.addEventListener('visibilitychange', shown)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', shown)
    }
  }, [read])

  // ---- Links: ?note= (a handover to take) and ?write=handover, read whenever the address brings one ----
  // A link pushes the address, also while the tab is open (a second "to take" row, a notice), so each new address is
  // read afresh; the keys are then let go of, so a refresh does not open them again.
  const [params, setParams] = useSearchParams()
  const arrived = useLocation().key
  const namedNote = Number(params.get('note')) || null
  const namedWrite = params.get('write') === 'handover'
  // `late`: the link came while the tab was open, after the list was first asked for.
  const [link, setLink] = useState(() => ({ at: arrived, note: namedNote, write: namedWrite, seq: namedNote || namedWrite ? 1 : 0, late: false }))
  if (link.at !== arrived && (namedNote || namedWrite)) setLink({ at: arrived, note: namedNote, write: namedWrite, seq: link.seq + 1, late: true })
  useEffect(() => {
    if (!params.has('note') && !params.has('write')) return
    setParams(
      (old) => {
        const kept = new URLSearchParams(old)
        kept.delete('note')
        kept.delete('write')
        return kept
      },
      { replace: true },
    )
  }, [params, setParams])

  const giving = onWard && open && canEdit
  /** The handover form: a nursing note, ticked, its text first with the cursor in it. */
  const openHandover = useCallback(
    (fromLink: boolean) => {
      setDraft(newDraft('nursing', painScale, giving, fromLink))
      setErrors({})
      setRepeat(null)
      setChoices(null)
      setLost(false)
      setDone(null)
      setFocusAsked((n) => n + 1)
    },
    [painScale, giving],
  )
  const handled = useRef(0)
  useEffect(() => {
    if (link.seq === 0 || handled.current === link.seq) return
    handled.current = link.seq
    if (link.write && canEdit) leaveThen(() => openHandover(true))
    // A note named after the list was read (given a moment ago on another phone) is read for.
    if (link.note && link.late) void read()
  }, [link, canEdit, openHandover, read])
  // The named note brought into the middle of the screen once it is there, once for each link.
  const landed = useRef(0)
  useEffect(() => {
    if (!link.note || landed.current === link.seq) return
    const card = document.getElementById(`note-${link.note}`)
    if (!card) return
    landed.current = link.seq
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' })
  })
  // A form opened by a link or by Edit: its text box in view, with the cursor in it.
  useEffect(() => {
    if (focusAsked === 0) return
    const box = textBox.current
    if (!box) return
    box.focus({ preventScroll: true })
    if (typeof box.scrollIntoView === 'function') box.scrollIntoView({ block: 'center' })
  }, [focusAsked])

  useEffect(() => {
    if (!repeat) return
    const timer = window.setTimeout(() => setReady(true), ANSWER_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [repeat])

  // A note being written is lost by leaving, so leaving asks first. An untouched blank form is nothing to lose.
  useUnsaved(Boolean(draft && typedIn(draft)), UNSAVED)

  // ---- The form ----
  /** A new nursing note by a login that charts, on a stay still admitted: its readings may go on the chart, at Now. */
  const charting = (d: Draft) => d.id === null && d.kind === 'nursing' && charts && open
  const change = (next: Draft) => {
    setDraft(next)
    setRepeat(null)
    setReady(false)
    setLost(false)
  }
  /** The note's own time as it will be saved, for the fall's "At the note's time": Now is the server's clock now. */
  const noteTime = (d: Draft): string | null => {
    if (!charting(d)) return d.noted_at ? stamp(d.noted_at) : null
    if (!d.time.now) return STAMP.test(d.time.at) ? d.time.at : null
    return Number.isFinite(nowMs) ? serverStamp(nowMs) : null
  }
  const preview = draft && draft.handover && handoverNow ? handoverPreview(handoverNow, nowMs) : null
  const choosing = choices ?? (preview && preview.kind === 'choose' ? preview.choices : null)

  const problemsOf = (d: Draft): Record<string, string> => {
    const problems: Record<string, string> = {}
    if (charting(d)) {
      Object.assign(problems, roundProblems(d.round, { io: false, pain: true }, 'round.'))
      const wrong = timeProblem(d.time)
      if (wrong) problems.noted_at = wrong
    } else if (!d.noted_at) problems.noted_at = 'Enter the date and time.'
    if (d.kind === 'nursing' && d.fell && !STAMP.test(d.fellAt)) problems.fell_at = 'Enter the time of the fall, or tap “At the note’s time”.'
    if (d.id === null && d.handover && choosing && !d.handoverKind) problems.handover_kind = 'Choose which handover this note is for.'
    const words = d.body.trim() !== '' || Object.values(d.details).some((v) => String(v ?? '').trim() !== '')
    if (!words && !(charting(d) && hasReading(d.round)) && !(d.id !== null && d.figures)) problems.body = 'Write something in the note.'
    return problems
  }

  const bodyOf = (d: Draft): Record<string, unknown> => {
    const body: Record<string, unknown> & NoteExtras = { kind: d.kind, body: d.body.trim() === '' ? null : d.body, details: d.details }
    if (!charting(d)) body.noted_at = stamp(d.noted_at)
    else {
      const at = timeOf(d.time)
      if (at) body.noted_at = at
    }
    if (d.id === null && d.handover) {
      body.handover = true
      if (choosing && d.handoverKind) body.handover_kind = d.handoverKind
    }
    if (d.kind === 'nursing') {
      const fall = d.fell ? d.fellAt : null
      if (d.id === null ? d.fell : fall !== d.fellWas) {
        body.fell = d.fell
        if (d.fell) body.fell_at = d.fellAt
      }
    }
    if (charting(d) && hasReading(d.round)) {
      const round = roundBody(d.round)
      delete round.fluids
      body.round = round
    }
    return body
  }

  const save = async (confirm: boolean) => {
    const d = draft
    if (!d || saving) return
    const problems = confirm ? {} : problemsOf(d)
    if (Object.keys(problems).length > 0) return setErrors(problems)
    const body = confirm && repeat ? { ...repeat.body, round: { ...(repeat.body.round as object), confirm_repeat: true } } : bodyOf(d)
    const sent = await saveOnce(async () => {
      setErrors({})
      setLost(false)
      setDone(null)
      try {
        const before = new Set((notes ?? []).map((n) => n.id))
        const answer = await lists.write(
          () => (d.id ? api.put<AdmissionNote[]>(`${url}/${d.id}`, body) : api.post<AdmissionNote[]>(url, body)),
          (res) => setNotes(res.data),
        )
        return { ok: true as const, added: answer.data.filter((n) => !before.has(n.id) && n.created_by === userId) }
      } catch (err) {
        return { ok: false as const, err: err as AxiosError<{ choices?: HandoverChoices }> }
      }
    })
    if (!sent) return
    void read()
    if (sent.ok) {
      const given = sent.added.find((n) => n.handover_for)
      const head = given ? handoverHead(given, day) : null
      setDraft(null)
      setRepeat(null)
      setReady(false)
      setChoices(null)
      if (head) setDone({ words: `Saved: ${head}, given by you.`, ward: d.fromLink })
      return
    }
    // No answer at all: it may or may not be in. The list is read again; the form keeps every word.
    if (!sent.err.response) {
      setLost(true)
      return setErrors({ _: fieldErrors(sent.err)._ ?? 'No reply came back from the server.' })
    }
    const refused = fieldErrors(sent.err)
    if (refused['round.confirm_repeat'] && !confirm) {
      setReady(false)
      return setRepeat({ words: refused['round.confirm_repeat'], body })
    }
    setRepeat(null)
    if (sent.err.response.status === 422 && sent.err.response.data?.choices) setChoices(sent.err.response.data.choices)
    setErrors(refused)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void save(false)
  }
  /** Ctrl+Enter (or ⌘+Enter) saves from inside the note. */
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      void save(false)
    }
  }
  const start = (kind: NoteKind | 'handover') =>
    leaveThen(() => {
      if (kind === 'handover') return openHandover(false)
      setDraft(newDraft(kind, painScale))
      setErrors({})
      setRepeat(null)
      setChoices(null)
      setLost(false)
      setDone(null)
      setFocusAsked((n) => n + 1)
    })
  const edit = (n: AdmissionNote) =>
    leaveThen(() => {
      setDraft(editDraft(n))
      setErrors({})
      setRepeat(null)
      setChoices(null)
      setLost(false)
      setDone(null)
      setFocusAsked((k) => k + 1)
    })

  // ---- A card's steps: each sent once, refused or not followed by a read, its refusal shown on the card ----
  const act = async (n: AdmissionNote, step: () => Promise<AxiosResponse<AdmissionNote[]>>) => {
    const result = await actOnce(async () => {
      setCardError(null)
      setCardChoices(null)
      try {
        await lists.write(step, (res) => setNotes(res.data))
        return true
      } catch (err) {
        const e = err as AxiosError<{ choices?: HandoverChoices }>
        if (e.response?.status === 422 && e.response.data?.choices) setCardChoices({ id: n.id, choices: e.response.data.choices })
        else {
          const refused = fieldErrors(err)
          setCardError({ id: n.id, text: refused.mark ?? refused.note ?? refused._ ?? Object.values(refused)[0] ?? 'Not saved: try again.' })
        }
        return false
      }
    })
    if (result !== undefined) void read()
    return result
  }
  const take = (n: AdmissionNote) => act(n, () => api.post<AdmissionNote[]>(`${url}/${n.id}/taken`, { mark: n.mark }))
  const give = (n: AdmissionNote, kind?: 'shift' | 'move') => act(n, () => api.post<AdmissionNote[]>(`${url}/${n.id}/handover`, kind ? { handover_kind: kind } : {}))
  const takeBack = async (n: AdmissionNote) => {
    if (!(await ask({ title: 'Take back this handover?', sub: handoverHead(n, day) ?? undefined, body: 'The note stays, as a nursing note. The patient’s handover is then still to be written.', yes: 'Take back the handover', no: 'Keep it given' }))) return
    await act(n, () => api.delete<AdmissionNote[]>(`${url}/${n.id}/handover`))
  }
  const untake = async (n: AdmissionNote) => {
    if (!(await ask({ title: 'Take back your Taken?', sub: handoverHead(n, day) ?? undefined, body: 'Only if you pressed Taken by mistake. The handover is then to be taken by the nurse it is for.', yes: 'Take back my Taken', no: 'Keep it taken' }))) return
    await act(n, () => api.delete<AdmissionNote[]>(`${url}/${n.id}/taken`))
  }
  const remove = async (n: AdmissionNote) => {
    if (!(await ask({ title: 'Delete this note?', body: n.body ? (n.body.length > 120 ? `${n.body.slice(0, 120)}…` : n.body) : undefined, yes: 'Delete the note', no: 'Keep it', danger: true }))) return
    await act(n, () => api.delete<AdmissionNote[]>(`${url}/${n.id}`))
  }
  /** The handover form's offer: her own note of this window, given instead of writing another. */
  const giveInstead = async (n: AdmissionNote) => {
    setDraft(null)
    await give(n)
  }

  // ---- What is shown ----
  const all = notes ?? []
  const asked = link.note
  const shown = all.filter((n) => filter === 'all' || (filter === 'handover' ? Boolean(n.handover_for) : n.kind === filter) || n.id === asked)
  const days = [...new Set(shown.map((n) => n.noted_at.slice(0, 10)))]
  const firstKinds = onWard ? ['nursing', 'clinical', 'ot'] : ['clinical', 'nursing', 'ot']
  const adding: { key: NoteKind | 'handover'; add: string }[] =
    filter === 'all'
      ? firstKinds.map((key) => ({ key: key as NoteKind, add: kindOf(key).add }))
      : filter === 'handover'
        ? [giving ? { key: 'handover', add: 'Handover note' } : { key: 'nursing', add: 'Nursing note' }]
        : [{ key: filter, add: kindOf(filter).add }]
  const earlier = draft && draft.id === null && draft.fromLink && draft.handover && !typedIn(draft) ? all.find((n) => (n.handover_actions ?? []).indexOf('give') !== -1) : undefined
  const footErrors = Object.keys(errors)
    .filter((key) => !AT_A_FIELD.test(key))
    .map((key) => errors[key])
  const countOf = (f: Filter) => (f === 'all' ? all.length : f === 'handover' ? all.filter((n) => n.handover_for).length : all.filter((n) => n.kind === f).length)
  const filters: { key: Filter; label: string; tag: string }[] = [
    { key: 'all', label: 'All', tag: 'All' },
    ...NOTE_KINDS.map((k) => ({ key: k.key, label: k.label, tag: k.tag })),
    { key: 'handover', label: HANDOVER_FILTER.label, tag: HANDOVER_FILTER.tag },
  ]

  return (
    <div className="notes-part">
      <div className="notes-bar">
        <div className="tabs sub" role="group" aria-label="Which notes">
          {filters.map((f) => (
            <button key={f.key} className={filter === f.key ? 'active' : ''} aria-label={`${f.label} ${countOf(f.key)}`} onClick={() => setFilter(f.key)}>
              <span className="note-filter-long">{f.label}</span>
              <span className="note-filter-short">{f.tag}</span> <span>{countOf(f.key)}</span>
            </button>
          ))}
        </div>
        {canEdit && !draft && (
          <div className="row">
            {adding.map((k, i) => (
              <button key={k.key} className={`btn small-btn ${i === 0 ? 'primary' : ''}`} onClick={() => start(k.key)}>
                + {k.add}
              </button>
            ))}
          </div>
        )}
      </div>

      {done && (
        <p className="notice note-done" role="status">
          {done.words}{' '}
          {done.ward && (
            <Link to="/ipd?view=ward&show=handover" className="note-ward-link">
              Back to the ward’s handovers
            </Link>
          )}
        </p>
      )}

      {draft && (
        <form className="note-form" onSubmit={submit} onKeyDown={onKey} noValidate>
          <div className="row gap-bottom">
            <strong className="grow">{draft.id ? `Correct the ${kindOf(draft.kind).add.toLowerCase()}` : draft.handover ? 'New handover note' : `New ${kindOf(draft.kind).add.toLowerCase()}`}</strong>
            {draft.kind === 'clinical' && draft.body.trim() === '' && (
              <button type="button" className="chip" onClick={() => change({ ...draft, body: NOTE_LAYOUTS.soap.text })} title={NOTE_LAYOUTS.soap.title}>
                {NOTE_LAYOUTS.soap.label}
              </button>
            )}
            {draft.kind === 'nursing' && draft.handover && draft.body.trim() === '' && (
              <button type="button" className="chip" onClick={() => change({ ...draft, body: NOTE_LAYOUTS.sbar.text })} title={NOTE_LAYOUTS.sbar.title}>
                {NOTE_LAYOUTS.sbar.label}
              </button>
            )}
          </div>

          {earlier && (
            <p className="note-offer">
              You wrote a nursing note at {clock(earlier.noted_at)}.{' '}
              <button type="button" className="link" disabled={acting} onClick={() => void giveInstead(earlier)}>
                Give your {clock(earlier.noted_at)} note as the handover
              </button>
            </p>
          )}

          {draft.kind !== 'nursing' && (
            <div className="grid">
              <label className="field">
                <span className="field-label">Date and time</span>
                <input type="datetime-local" required max={nowLocal()} value={draft.noted_at} aria-invalid={Boolean(errors.noted_at)} onChange={(e) => change({ ...draft, noted_at: e.target.value })} />
                {errors.noted_at && <span className="field-error">{errors.noted_at}</span>}
              </label>
              {(NOTE_DETAILS[draft.kind] ?? []).map((d) => (
                <label className={`field ${d.wide ? 'span-2' : ''}`} key={d.key}>
                  <span className="field-label">{d.label}</span>
                  <input value={draft.details[d.key] ?? ''} onChange={(e) => change({ ...draft, details: { ...draft.details, [d.key]: e.target.value } })} />
                </label>
              ))}
            </div>
          )}

          <label className="field note-text">
            <span className="field-label">{draft.handover ? 'Handover note' : (BODY_LABEL[draft.kind] ?? 'Note')}</span>
            <textarea ref={textBox} rows={draft.kind !== 'nursing' ? 6 : draft.handover ? 8 : 4} value={draft.body} onChange={(e) => change({ ...draft, body: e.target.value })} />
          </label>

          {draft.kind === 'nursing' && (
            <div className="note-nursing">
              <div className="note-ticks">
                {draft.id === null && giving && (
                  <label className="check note-tick">
                    <input
                      type="checkbox"
                      checked={draft.handover}
                      onChange={(e) => {
                        setChoices(null)
                        change({ ...draft, handover: e.target.checked, handoverKind: '' })
                      }}
                    />
                    This is my handover
                  </label>
                )}
                <label className="check note-tick">
                  <input type="checkbox" checked={draft.fell} onChange={(e) => change({ ...draft, fell: e.target.checked, fellAt: e.target.checked ? draft.fellAt : '' })} />
                  Patient fell
                </label>
              </div>
              {draft.handover && (
                <div className="note-handover-now">
                  {choosing ? (
                    <ChoiceChips
                      label={choices ? 'Which handover is this note for?' : preview && preview.kind === 'choose' ? preview.why : 'Which handover is this note for?'}
                      options={[
                        { value: 'shift', label: choosing.shift },
                        { value: 'move', label: choosing.move },
                      ]}
                      value={draft.handoverKind}
                      onChange={(next) => change({ ...draft, handoverKind: next === 'shift' || next === 'move' ? next : '' })}
                      error={errors.handover_kind}
                    />
                  ) : (
                    preview && preview.kind !== 'choose' && <p className="note-for">{preview.words}</p>
                  )}
                  {errors.handover && <span className="field-error">{errors.handover}</span>}
                  {!choosing && errors.handover_kind && <span className="field-error">{errors.handover_kind}</span>}
                </div>
              )}
              {draft.fell && (
                <div className="note-fall">
                  <label className="field">
                    <span className="field-label">When the patient fell</span>
                    <input type="datetime-local" value={inputValue(draft.fellAt)} aria-invalid={Boolean(errors.fell_at)} onChange={(e) => change({ ...draft, fellAt: stamp(e.target.value) })} />
                  </label>
                  <button
                    type="button"
                    className="chip note-fall-chip"
                    disabled={noteTime(draft) === null}
                    onClick={() => {
                      const at = noteTime(draft)
                      if (at) change({ ...draft, fellAt: at })
                    }}
                  >
                    At the note’s time
                  </button>
                  {(errors.fell_at || errors.fell) && <span className="field-error">{errors.fell_at ?? errors.fell}</span>}
                </div>
              )}

              {charting(draft) &&
                (draft.figuresOpen ? (
                  <div className="note-obs">
                    <p className="muted small note-obs-say">Readings taken now, at this note’s time, go on the chart. Intake and output are recorded on the chart’s TPR and I/O form.</p>
                    <RoundFields value={draft.round} onChange={(round) => change({ ...draft, round })} errors={errors} prefix="round." show={{ io: false, pain: true }} painScale={painScale} disabled={saving} />
                    {hasReading(draft.round) && <p className="muted small">On the chart: {roundSummary(draft.round)}</p>}
                    {errors['round.readings'] && <span className="field-error">{errors['round.readings']}</span>}
                  </div>
                ) : (
                  <button type="button" className="link note-obs-open" onClick={() => change({ ...draft, figuresOpen: true })}>
                    + Observations (BP, pulse, temperature…)
                  </button>
                ))}
              {draft.id !== null && draft.figures && <p className="note-figures">{figuresLine(draft.figures, day)} · corrected on the chart, not here</p>}

              {charting(draft) ? (
                <RoundTime value={draft.time} onChange={(time) => change({ ...draft, time })} error={errors.noted_at} />
              ) : (
                <label className="field note-when">
                  <span className="field-label">Date and time</span>
                  <input type="datetime-local" required max={nowLocal()} value={draft.noted_at} aria-invalid={Boolean(errors.noted_at)} onChange={(e) => change({ ...draft, noted_at: e.target.value })} />
                  {errors.noted_at && <span className="field-error">{errors.noted_at}</span>}
                </label>
              )}
              {Object.keys(draft.details).some((key) => String(draft.details[key] ?? '').trim() !== '') && (
                <div className="grid note-old-boxes">
                  {NOTE_DETAILS.nursing.map((d) => (
                    <label className="field" key={d.key}>
                      <span className="field-label">{d.label}</span>
                      <input value={draft.details[d.key] ?? ''} onChange={(e) => change({ ...draft, details: { ...draft.details, [d.key]: e.target.value } })} />
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          {repeat && (
            <div className="round-repeat note-repeat" role="alert">
              <p>{repeat.words}</p>
              <button type="button" className="btn ghost" disabled={!ready || saving} onClick={() => void save(true)}>
                {saving ? 'Saving…' : 'Yes, record these too'}
              </button>
            </div>
          )}
          {lost && <p className="form-error">No reply came back, so this note may or may not be saved: check the notes below before saving it again.</p>}
          {!lost && footErrors.length > 0 && (
            <p className="form-error" role="alert">
              {footErrors.join(' ')}
            </p>
          )}
          <div className="panel-foot row note-foot">
            <span className="muted small grow">Ctrl + Enter saves</span>
            <button type="button" className="btn ghost" onClick={() => leaveThen(() => setDraft(null))}>
              Cancel
            </button>
            <button className="btn primary" disabled={saving}>
              {saving ? 'Saving…' : draft.id ? 'Save changes' : draft.handover ? 'Save the handover' : 'Save note'}
            </button>
          </div>
        </form>
      )}

      <FreshnessNote fresh={fresh} what="the notes" onRetry={() => void read()} />
      {notes === null ? (
        !fresh.failed && <p className="loading">Loading notes…</p>
      ) : shown.length === 0 ? (
        <p className="muted">{filter === 'all' ? 'No notes written yet.' : filter === 'handover' ? 'No handovers given yet.' : `No ${kindOf(filter).label.toLowerCase()} yet.`}</p>
      ) : (
        days.map((d) => (
          <section key={d} className="note-day">
            <h3>{dayHeading(d, day)}</h3>
            {shown
              .filter((n) => n.noted_at.slice(0, 10) === d)
              .map((n) => (
                <NoteCard
                  key={n.id}
                  n={n}
                  all={filter === 'all'}
                  day={d}
                  viewer={userId}
                  canEdit={canEdit}
                  asked={n.id === asked}
                  busy={acting}
                  error={cardError && cardError.id === n.id ? cardError.text : null}
                  choices={cardChoices && cardChoices.id === n.id ? cardChoices.choices : null}
                  onEdit={() => edit(n)}
                  onDelete={() => void remove(n)}
                  onAction={(action, kind) => {
                    if (action === 'take') void take(n)
                    else if (action === 'untake') void untake(n)
                    else if (action === 'take_back') void takeBack(n)
                    else void give(n, kind)
                  }}
                />
              ))}
          </section>
        ))
      )}
    </div>
  )
}

/** One note: its time, kind, author, the handover it is, the fall it records, its figures from the chart, its text. */
function NoteCard({
  n,
  all,
  day,
  viewer,
  canEdit,
  asked,
  busy,
  error,
  choices,
  onEdit,
  onDelete,
  onAction,
}: {
  n: AdmissionNote
  all: boolean
  day: string
  viewer: number | undefined
  canEdit: boolean
  asked: boolean
  busy: boolean
  error: string | null
  choices: HandoverChoices | null
  onEdit: () => void
  onDelete: () => void
  onAction: (action: HandoverAction, kind?: 'shift' | 'move') => void
}) {
  const kind = kindOf(n.kind)
  const actions = n.handover_actions ?? []
  const handover = handoverLine(n, viewer, day)
  const changed = changedLine(n, day)
  const edited = editedLine(n, day)
  const fell = fellLine(n, day)
  const boxes = (NOTE_DETAILS[n.kind] ?? []).filter((d) => n.details?.[d.key])
  return (
    <article id={`note-${n.id}`} className={`note ${n.kind}${asked ? ' asked' : ''}${n.handover_for ? ' given' : ''}`}>
      <header>
        <strong>{clock(n.noted_at)}</strong>
        {all && <span className={`pill ${TAG_CLASS[n.kind] ?? 'warn'}`}>{kind.tag}</span>}
        <span className="muted grow">{n.author?.name ?? 'Unknown'}</span>
        {canEdit && (
          <>
            <button className="link" onClick={onEdit}>
              Edit
            </button>
            <button className="link danger" onClick={onDelete}>
              Delete
            </button>
          </>
        )}
      </header>
      {handover && <p className="note-handover">{handover}</p>}
      {changed && <p className="note-changed">{changed}</p>}
      {fell && <p className="note-fell">{fell}</p>}
      {n.figures && <p className="note-figures">{figuresLine(n.figures, day)}</p>}
      {boxes.length > 0 && (
        <p className="note-details">
          {boxes.map((d) => (
            <span key={d.key}>
              <b>{d.label}:</b> {n.details?.[d.key]}
            </span>
          ))}
        </p>
      )}
      {n.body && <p className="report-text">{n.body}</p>}
      {edited && <p className="muted small note-edited">{edited}</p>}
      {actions.length > 0 && (
        <div className="note-acts">
          {actions.indexOf('take') !== -1 && (
            <button type="button" className="btn primary small-btn note-take" disabled={busy} onClick={() => onAction('take')}>
              {takenButton(n, viewer)}
            </button>
          )}
          {actions.indexOf('untake') !== -1 && (
            <button type="button" className="btn ghost small-btn" disabled={busy} onClick={() => onAction('untake')}>
              Not mine: take back
            </button>
          )}
          {actions.indexOf('take_back') !== -1 && (
            <button type="button" className="btn ghost small-btn" disabled={busy} onClick={() => onAction('take_back')}>
              Take back the handover
            </button>
          )}
          {actions.indexOf('give') !== -1 && (
            <button type="button" className="btn ghost small-btn" disabled={busy} onClick={() => onAction('give')}>
              Give as my handover
            </button>
          )}
        </div>
      )}
      {choices && (
        <div className="note-acts note-choose" role="group" aria-label="Which handover is this note for?">
          <span className="small">Which handover is this note for?</span>
          <button type="button" className="btn ghost small-btn" disabled={busy} onClick={() => onAction('give', 'shift')}>
            {choices.shift}
          </button>
          <button type="button" className="btn ghost small-btn" disabled={busy} onClick={() => onAction('give', 'move')}>
            {choices.move}
          </button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </article>
  )
}
