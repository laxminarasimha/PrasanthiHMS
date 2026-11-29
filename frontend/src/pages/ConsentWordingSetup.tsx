import { useEffect, useState } from 'react'
import { api, fieldErrors, type FieldErrors } from '../api'
import { longDate } from '../format'
import type { ConsentWordingSet, PaperKind } from '../types'
import { useUnsaved } from '../unsaved'

/** One language of one paper's wording, as the boxes hold it. */
type Text = Record<string, string | string[]>
type Draft = Record<PaperKind, { en: Text; te: Text }>
type Line = { key: string; label: string; max: number; optional?: boolean; list?: { one: string; name: (i: number) => string } }

const KINDS: PaperKind[] = ['declaration', 'general']
/** Each paper's parts, in the order they are printed, with the longest the server keeps. */
const LINES: Record<PaperKind, Line[]> = {
  declaration: [
    { key: 'title', label: 'Heading', max: 150 },
    { key: 'insurance', label: 'Line 1 · insurance', max: 1000 },
    { key: 'undertaking', label: 'Line 2 · if the TPA does not pay', max: 1000 },
    { key: 'company', label: 'Line 3 · company credit', max: 1000 },
    { key: 'direct', label: 'Line 4 · paying directly', max: 1000 },
    { key: 'note', label: 'Note', max: 500, optional: true },
    { key: 'closing', label: 'Closing', max: 500 },
  ],
  general: [
    { key: 'title', label: 'Heading', max: 150 },
    { key: 'intro', label: 'Clause 1 · opening', max: 1000 },
    { key: 'items', label: 'Clause 1 · what is consented to', max: 1000, list: { one: 'item', name: (i) => `Item ${'abcdefghij'.charAt(i)}` } },
    { key: 'clauses', label: 'Clauses 2 onwards', max: 1000, list: { one: 'clause', name: (i) => `Clause ${i + 2}` } },
    { key: 'closing', label: 'Closing', max: 1000 },
  ],
}
/** No more items or clauses than the server keeps. */
const MOST = 10
/** What the system writes in place of each blank when a paper is issued. */
const BLANKS: Record<string, string> = {
  insurer: 'the insurance company or TPA, as typed on the declaration',
  company: 'the company the patient is on credit with, as typed on the declaration',
  hospital: 'the hospital’s name, from Clinic details',
  explained_by: 'the person who explained the consent, as typed when it is issued',
}

const copy = (t: Text): Text => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]))
const isBlank = (t: Text) => Object.values(t).every((v) => (Array.isArray(v) ? v.every((x) => !x.trim()) : !v.trim()))
/** Telugu left wholly empty is sent as empty, without the rows shown beside the English. */
const sendable = (kind: PaperKind, t: Text): Text => (isBlank(t) ? Object.fromEntries(LINES[kind].map((l) => [l.key, l.list ? [] : ''])) : t)
const listOf = (t: Text, key: string): string[] => (Array.isArray(t[key]) ? (t[key] as string[]) : [])
const textOf = (t: Text, key: string): string => (typeof t[key] === 'string' ? (t[key] as string) : '')

/** The boxes for one paper: English and Telugu side by side, the lists of the same length on both sides. */
function draftOf(set: ConsentWordingSet, kind: PaperKind): { en: Text; te: Text } {
  const en = copy(set[kind].en as unknown as Text)
  const te = copy(set[kind].te as unknown as Text)
  for (const line of LINES[kind]) {
    if (!line.list) continue
    const rows = Math.max(listOf(en, line.key).length, listOf(te, line.key).length, 1)
    for (const side of [en, te]) side[line.key] = [...listOf(side, line.key), ...Array(rows - listOf(side, line.key).length).fill('')]
  }
  return { en, te }
}
const sameAs = (kind: PaperKind, a: { en: Text; te: Text }, b: { en: Text; te: Text }) =>
  JSON.stringify([a.en, sendable(kind, a.te)]) === JSON.stringify([b.en, sendable(kind, b.te)])
const rowsFor = (text: string) => Math.min(6, Math.max(2, Math.ceil(text.length / 70)))

/**
 * Setup → Consent wording: the words printed on the payment declaration and the general consent. The English comes
 * from the hospital's booklet and is marked "Check before first use" until someone has read it and saved it. The
 * Telugu is entered by the hospital itself and starts empty; until all of it is in, papers are issued in English.
 * A paper keeps the wording it was issued with, so a change here never alters a paper already signed.
 */
export function ConsentWordingSetup() {
  const [set, setSet] = useState<ConsentWordingSet | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<Partial<Record<PaperKind, FieldErrors>>>({})
  const [notice, setNotice] = useState<Partial<Record<PaperKind, string>>>({})
  const [saving, setSaving] = useState<PaperKind | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    api
      .get<ConsentWordingSet>('/consent-wording')
      .then((res) => {
        setSet(res.data)
        setDraft({ declaration: draftOf(res.data, 'declaration'), general: draftOf(res.data, 'general') })
      })
      .catch(() => setFailed(true))
  }, [])

  const changed = (kind: PaperKind) => Boolean(set && draft && !sameAs(kind, draft[kind], draftOf(set, kind)))
  useUnsaved(Boolean(set && draft && KINDS.some(changed)), 'The consent wording is not saved yet. Leave without saving it?')

  if (failed) return <p className="form-error">The consent wording could not be loaded. Check the connection and open this tab again.</p>
  if (!set || !draft) return <p className="loading">Loading…</p>

  const write = (kind: PaperKind, side: 'en' | 'te', key: string, value: string | string[]) =>
    setDraft((d) => (d ? { ...d, [kind]: { ...d[kind], [side]: { ...d[kind][side], [key]: value } } } : d))
  const writeRow = (kind: PaperKind, side: 'en' | 'te', key: string, i: number, value: string) => write(kind, side, key, listOf(draft[kind][side], key).map((x, j) => (j === i ? value : x)))
  const addRow = (kind: PaperKind, key: string) =>
    setDraft((d) => (d ? { ...d, [kind]: { en: { ...d[kind].en, [key]: [...listOf(d[kind].en, key), ''] }, te: { ...d[kind].te, [key]: [...listOf(d[kind].te, key), ''] } } } : d))
  const removeRow = (kind: PaperKind, key: string, i: number) =>
    setDraft((d) =>
      d ? { ...d, [kind]: { en: { ...d[kind].en, [key]: listOf(d[kind].en, key).filter((_, j) => j !== i) }, te: { ...d[kind].te, [key]: listOf(d[kind].te, key).filter((_, j) => j !== i) } } } : d,
    )

  const undo = (kind: PaperKind) => {
    setDraft((d) => (d ? { ...d, [kind]: draftOf(set, kind) } : d))
    setErrors((e) => ({ ...e, [kind]: {} }))
    setNotice((n) => ({ ...n, [kind]: '' }))
  }

  const save = async (kind: PaperKind) => {
    setSaving(kind)
    setErrors((e) => ({ ...e, [kind]: {} }))
    setNotice((n) => ({ ...n, [kind]: '' }))
    try {
      const res = await api.put<ConsentWordingSet>(`/consent-wording/${kind}`, { en: draft[kind].en, te: sendable(kind, draft[kind].te) })
      const next = { ...set, ...res.data }
      setSet(next)
      setDraft((d) => (d ? { ...d, [kind]: draftOf(next, kind) } : d))
      setNotice((n) => ({ ...n, [kind]: 'Saved and marked as checked. Papers issued from now on use this wording; papers already issued keep theirs.' }))
    } catch (err) {
      setErrors((e) => ({ ...e, [kind]: fieldErrors(err) }))
    } finally {
      setSaving(null)
    }
  }

  return (
    <div className="consent-wording">
      <p className="muted small">
        The words printed on the admission pages. The English is the hospital’s own booklet, typed in: read it through and press Save and mark as checked before the first patient signs. The Telugu is entered by the hospital;
        until every part of it is filled in, papers are issued in English. A paper keeps the wording it was issued with, so a change here never alters one already signed.
      </p>
      {KINDS.map((kind) => {
        const w = set[kind]
        const e = errors[kind] ?? {}
        const d = draft[kind]
        const box = (side: 'en' | 'te', line: Line, value: string, onChange: (v: string) => void, key: string, name: string) => (
          <label className="field">
            <span className="wording-lang">{side === 'en' ? 'English' : 'Telugu'}</span>
            <textarea
              lang={side}
              rows={rowsFor(value)}
              maxLength={line.max}
              placeholder={side === 'te' ? 'Entered by the hospital' : line.optional ? 'May be left empty' : undefined}
              value={value}
              onChange={(ev) => onChange(ev.target.value)}
              aria-label={`${name}, ${side === 'en' ? 'English' : 'Telugu'}`}
              aria-invalid={Boolean(e[`${side}.${key}`])}
            />
            {e[`${side}.${key}`] && <span className="field-error">{e[`${side}.${key}`]}</span>}
          </label>
        )
        return (
          <section key={kind} className="wording-kind">
            <div className="toolbar">
              <h2 className="grow">{w.label}</h2>
              {w.checked_at ? (
                <span className="pill ok">
                  Checked{w.checked_by ? ` by ${w.checked_by}` : ''}, {longDate(w.checked_at)}
                </span>
              ) : (
                <span className="pill warn">Check before first use</span>
              )}
              <span className={`pill ${w.te_ready ? 'ok' : 'status-booked'}`}>{w.te_ready ? 'Telugu entered' : 'Telugu not entered'}</span>
            </div>
            {notice[kind] && <p className="notice">{notice[kind]}</p>}
            {w.blanks.length > 0 && (
              <ul className="wording-blanks">
                {w.blanks.map((b) => (
                  <li key={b}>
                    <code>{`{${b}}`}</code> is filled in with {BLANKS[b] ?? 'what the paper is issued with'}.
                  </li>
                ))}
              </ul>
            )}
            {e.te && <p className="form-error">{e.te}</p>}
            {LINES[kind].map((line) =>
              line.list ? (
                <div key={line.key} className="wording-field">
                  <span className="field-label">{line.label}</span>
                  {listOf(d.en, line.key).map((_, i) => (
                    <div key={i} className="wording-item">
                      <span className="wording-item-name">
                        {line.list!.name(i)}
                        {listOf(d.en, line.key).length > 1 && (
                          <button type="button" className="link danger" onClick={() => removeRow(kind, line.key, i)}>
                            Remove
                          </button>
                        )}
                      </span>
                      <div className="wording-pair">
                        {box('en', line, listOf(d.en, line.key)[i] ?? '', (v) => writeRow(kind, 'en', line.key, i, v), `${line.key}.${i}`, line.list!.name(i))}
                        {box('te', line, listOf(d.te, line.key)[i] ?? '', (v) => writeRow(kind, 'te', line.key, i, v), `${line.key}.${i}`, line.list!.name(i))}
                      </div>
                    </div>
                  ))}
                  {e[`en.${line.key}`] && <span className="field-error block">{e[`en.${line.key}`]}</span>}
                  {e[`te.${line.key}`] && <span className="field-error block">{e[`te.${line.key}`]}</span>}
                  {listOf(d.en, line.key).length < MOST && (
                    <button type="button" className="link add-medicine" onClick={() => addRow(kind, line.key)}>
                      + Add {line.list.one}
                    </button>
                  )}
                </div>
              ) : (
                <div key={line.key} className="wording-field">
                  <span className="field-label">{line.label}</span>
                  <div className="wording-pair">
                    {box('en', line, textOf(d.en, line.key), (v) => write(kind, 'en', line.key, v), line.key, line.label)}
                    {box('te', line, textOf(d.te, line.key), (v) => write(kind, 'te', line.key, v), line.key, line.label)}
                  </div>
                </div>
              ),
            )}
            {e._ && <p className="form-error">{e._}</p>}
            <div className="panel-foot row end wrap">
              <button type="button" className="btn ghost" disabled={!changed(kind) || saving === kind} onClick={() => undo(kind)}>
                Undo changes
              </button>
              <button type="button" className="btn primary" disabled={saving !== null} onClick={() => void save(kind)}>
                {saving === kind ? 'Saving…' : 'Save and mark as checked'}
              </button>
            </div>
          </section>
        )
      })}
    </div>
  )
}
