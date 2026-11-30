import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { AxiosError } from 'axios'
import { api, fieldErrors, shownOnScreen } from '../../api'
import { ChoiceChips } from '../../components/ChoiceChips'
import { TextField } from '../../components/Field'
import { FreshnessNote } from '../../components/FreshnessNote'
import { Popup } from '../../components/Popup'
import { useFreshness } from '../../freshness'
import { useInOrder } from '../../inOrder'
import { useListCards } from '../../listCards'
import { ask } from '../../questions'
import { useLandOn } from '../../rangeInAddress'
import { useSendOnce } from '../../sendOnce'
import { at } from './chartClock'
import { answersLine, askBeforeNo, bandLabel, bandPill, blankDraft, chipsOf, missingErrors, occasionWords, readable, riskOf, scoreBody, touched, type MorseDraft } from './morseForm'
import type { MorseItemKey, MorsePartProps, MorseScore, Scores } from './nursingTypes'

/** How often the scores are read again while the part is in view: another nurse's score shows here, and in the header. */
const LOOK_EVERY_MS = 2 * 60 * 1000

/**
 * The fall-risk score (Morse): the latest score, its band, when and who; why one is due now, in the words of the Ward
 * view and To do; "Assess now", the booklet's six questions in a window, each with what was recorded beside it (a fall,
 * a bottle running, the ongoing conditions), shown and never chosen; and every score of the stay. The total, the band
 * and what made the score due are the server's, never worked out here or asked of the nurse. A score made by mistake
 * is removed by who made it, the same day, while the patient is admitted; a wrong one is put right by a new one.
 *
 * The scores are read again every two minutes while in view, in order (a look asked before a score is never shown
 * after it), and the case header is told the latest after every read and every write, removals included. A link with
 * assess=1 (To do, the Ward view) opens the window once.
 */
export function IpdMorse({ admissionId, url, write, fromLink, onFallRisk }: MorsePartProps) {
  const scoresUrl = `${url}/scores`
  const [scores, setScores] = useState<Scores | null>(null)
  const [denied, setDenied] = useState(false)
  const fresh = useFreshness(String(admissionId))
  const { track } = fresh
  const order = useInOrder()
  const [listBox, cards] = useListCards()
  const [busy, once] = useSendOnce()
  const [assessing, setAssessing] = useState(false)
  const [draft, setDraft] = useState<MorseDraft>(blankDraft)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState('')
  // The No to an item that has something recorded against it is asked once a window.
  const confirmed = useRef<MorseItemKey[]>([])
  const tell = useRef(onFallRisk)
  const writes = useRef(write)
  // A link asked for the window (assess=1): it opens with the scores read for it.
  const wanted = useRef(false)
  useEffect(() => {
    tell.current = onFallRisk
    writes.current = write
  })

  const begin = useCallback(() => {
    setDraft(blankDraft())
    setErrors({})
    confirmed.current = []
    setAssessing(true)
  }, [])

  /** An answer of the scores, shown, and the case header told the latest; the window opened if a link asked for it. */
  const show = useCallback(
    (next: unknown) => {
      if (!readable(next)) return
      setScores(next)
      tell.current?.(riskOf(next))
      if (wanted.current) {
        wanted.current = false
        if (writes.current && next.open) begin()
      }
    },
    [begin],
  )

  const read = useCallback(() => {
    const load = order.read(
      () =>
        api.get<Scores>(scoresUrl, shownOnScreen).then((res) => {
          // An answer this part cannot read is not shown as "no scores".
          if (!readable(res.data)) throw new Error('The fall-risk scores came back in a form this screen cannot read.')
          return res.data
        }),
      show,
    )
    load.catch((err: AxiosError) => {
      if (err?.response?.status === 403) setDenied(true)
    })
    return track(load)
  }, [order, scoresUrl, show, track])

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

  const canAssess = write && Boolean(scores?.open)

  // A link with assess=1 opens the window once, with the scores read afresh for it (why it is due, what is recorded),
  // then lets go of the key, so a refresh does not open it again.
  const [params, setParams] = useSearchParams()
  const assessAsked = params.get('assess') === '1'
  useEffect(() => {
    if (!assessAsked) return
    setParams(
      (old) => {
        const next = new URLSearchParams(old)
        next.delete('assess')
        return next
      },
      { replace: true },
    )
    wanted.current = true
    void read()
  }, [assessAsked, read, setParams])

  // Opened by a link that named this part: its first action is brought into view once the scores have come.
  const place = useLandOn<HTMLDivElement>(fromLink, scores !== null)

  if (denied) return <p className="muted">The fall-risk scores are for those who may read the chart.</p>

  const choose = async (key: MorseItemKey, answer: string) => {
    if (!scores) return
    const question = confirmed.current.indexOf(key) === -1 ? askBeforeNo(scores, key, answer) : null
    if (question) {
      if (!(await ask({ title: question, yes: 'Answer No', no: 'Go back' }))) return
      confirmed.current = [...confirmed.current, key]
    }
    setDraft((d) => ({ ...d, answers: { ...d.answers, [key]: answer } }))
    setErrors((e) => {
      const rest = { ...e }
      delete rest[`answers.${key}`]
      return rest
    })
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    if (!scores) return
    const body = scoreBody(scores.scale, draft)
    // Nothing unanswered is ever sent, so none of it can be stored as No.
    if (!body) {
      setErrors(missingErrors(scores.scale, draft))
      return
    }
    setErrors({})
    void once(async () => {
      try {
        await order.write(() => api.post<Scores>(scoresUrl, body).then((res) => res.data), show)
        setAssessing(false)
      } catch (err) {
        // Refused, or not reached: said in the window, which keeps the answers, and the scores read again.
        setErrors(fieldErrors(err))
        void read()
      }
    })
  }

  const remove = async (score: MorseScore) => {
    if (!scores) return
    const yes = await ask({
      title: 'Remove this fall-risk score?',
      sub: `${at(score.scored_at, scores.now.slice(0, 10))} · ${score.total}, ${bandLabel(scores.scale, score.band)}`,
      body: 'Remove only a score entered by mistake. A score that was wrong is put right by scoring again: the latest counts.',
      yes: 'Remove the score',
      no: 'Keep it',
      danger: true,
    })
    if (!yes) return
    setNotice('')
    void once(async () => {
      try {
        await order.write(() => api.delete<Scores>(`${scoresUrl}/${score.id}`).then((res) => res.data), show)
      } catch (err) {
        const said = fieldErrors(err)
        setNotice(said.entry ?? said.admission ?? Object.values(said)[0] ?? 'Could not remove the score.')
        void read()
      }
    })
  }

  const today = scores ? scores.now.slice(0, 10) : ''
  const latest = scores?.scores[0] ?? null
  const other = errors._ ?? errors.admission ?? errors.scored_at

  return (
    <section className="chart-part fallrisk-part" aria-label="Fall risk (Morse)">
      <h3>Fall risk (Morse)</h3>
      <FreshnessNote fresh={fresh} what="the fall-risk scores" onRetry={() => void read()} />
      {!scores ? (
        !fresh.failed && <p className="loading">Loading the fall-risk scores…</p>
      ) : (
        <>
          <div className="fallrisk-latest" ref={place}>
            {latest ? (
              <p>
                <span className={`pill ${bandPill(latest.band)}`}>
                  {bandLabel(scores.scale, latest.band)} · {latest.total}
                </span>{' '}
                Scored {at(latest.scored_at, today)}
                {latest.by ? ` by ${latest.by.name}` : ''}
              </p>
            ) : (
              <p className="muted">No fall-risk score yet this stay.</p>
            )}
            {scores.due && <p className="notice warn fallrisk-due">{scores.due.why}</p>}
            {canAssess && (
              <button type="button" className="btn primary" onClick={begin} disabled={busy}>
                Assess now
              </button>
            )}
            {!scores.open && <p className="muted small">The patient is no longer admitted: the scores can be read, not added to.</p>}
          </div>
          {notice && (
            <p className="form-error" role="alert">
              {notice}
            </p>
          )}
          <div ref={listBox} className={`table-wrap ${cards ? 'as-cards' : 'sticky-head'}`}>
            <table className="fit-table fallrisk-table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Score</th>
                  <th>Answers</th>
                  <th>Why</th>
                  <th>By</th>
                  <th />
                </tr>
              </thead>
              <tbody className={fresh.showingOther ? 'stale' : ''}>
                {scores.scores.map((s) => (
                  <tr key={s.id}>
                    <td className="when">{at(s.scored_at, today)}</td>
                    <td className="score">
                      <strong>{s.total}</strong> <span className={`pill ${bandPill(s.band)}`}>{bandLabel(scores.scale, s.band)}</span>
                    </td>
                    <td className="fit-wrap answers" data-label="Answers">
                      {answersLine(scores.scale, s)}
                    </td>
                    <td className="fit-wrap why" data-label="Why">
                      {occasionWords(s.occasion) || '—'}
                      {s.remarks && <small className="muted block">{s.remarks}</small>}
                    </td>
                    <td className="wrap by" data-label="By">
                      {s.by?.name ?? '—'}
                    </td>
                    <td className="act">
                      {s.removable && (
                        <button type="button" className="btn ghost small-btn" onClick={() => void remove(s)} disabled={busy}>
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {scores.scores.length === 0 && (
                  <tr className="empty">
                    <td colSpan={6}>No scores yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {assessing && scores && (
        <Popup
          title="Assess fall risk (Morse)"
          sub={scores.due ? scores.due.why : 'Not due now: kept as a score between the due times.'}
          onClose={() => setAssessing(false)}
          onSubmit={save}
          busy={busy}
          unsaved={touched(draft)}
          // Opened at its first question: its only box to type in, the remarks, is at its foot.
          focus="window"
        >
          <div className="fallrisk-window">
            {scores.scale.items.map((item) => (
              <div key={item.key} className="fallrisk-item">
                <ChoiceChips
                  label={item.label}
                  required
                  allowClear={false}
                  options={chipsOf(scores.scale, item.key)}
                  value={draft.answers[item.key] ?? ''}
                  onChange={(answer) => void choose(item.key, answer)}
                  error={errors[`answers.${item.key}`]}
                  disabled={busy}
                />
                {scores.hints[item.key] && <small className="muted fallrisk-hint">{scores.hints[item.key]}</small>}
              </div>
            ))}
            <TextField label="Remarks" maxLength={255} value={draft.remarks} onChange={(remarks) => setDraft((d) => ({ ...d, remarks }))} error={errors.remarks} disabled={busy} />
            <p className="muted small">The total and the band are worked out from these six answers when the score is saved.</p>
            {other && (
              <p className="form-error" role="alert">
                {other}
              </p>
            )}
            <div className="fallrisk-foot">
              <button type="button" className="btn ghost" onClick={() => setAssessing(false)} disabled={busy}>
                Cancel
              </button>
              <button className="btn primary" disabled={busy}>
                {busy ? 'Saving…' : 'Save score'}
              </button>
            </div>
          </div>
        </Popup>
      )}
    </section>
  )
}
