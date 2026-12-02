import { useEffect, useState } from 'react'
import { api, fieldErrors, type FieldErrors } from '../api'
import { builtInComplaints, builtInWay, setHospitalComplaints, type HospitalComplaints } from '../complaintList'
import { ask as askYes } from '../questions'
import type { OwnComplaint } from '../types'

type Row = { name: string; system: string; builtIn: boolean; off: boolean; ours: OwnComplaint | null }
type Draft = { was: string | null; builtIn: boolean; name: string; system: string; ask: string; say: string }

const low = (name: string) => name.trim().toLowerCase()
const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean)
const same = (a: string[], b: string[]) => a.length === b.length && a.every((one, i) => one === b[i])

/** The list as the setup screen shows it: every built-in complaint (those taken off too), then the hospital's own. */
function rowsOf(list: HospitalComplaints): Row[] {
  const off = new Set(list.hidden.map(low))
  const ours = new Map(list.complaints.map((c) => [low(c.name), c] as [string, OwnComplaint]))
  const builtIn = builtInComplaints()
  const names = new Set(builtIn.map((c) => low(c.name)))
  return [
    ...builtIn.map((c) => ({ name: c.name, system: ours.get(low(c.name))?.system || c.system, builtIn: true, off: off.has(low(c.name)), ours: ours.get(low(c.name)) ?? null })),
    ...list.complaints.filter((c) => !names.has(low(c.name))).map((c) => ({ name: c.name, system: c.system, builtIn: false, off: false, ours: c })),
  ]
}

/**
 * Setup → Complaint list: the complaints the visit pad offers, by system, and for each one what to ask the patient and
 * the usual answers to press. The list is built into the pad; here the hospital adds complaints of its own, rewords
 * the questions and answers of any complaint, moves one to another system, or takes one off the list. Only the
 * changes are kept, so a complaint never changed follows the built-in list. A doctor's own complaints and questions
 * (made on the pad) still come on top of these, for that doctor alone.
 */
export function ComplaintListSetup() {
  const [list, setList] = useState<HospitalComplaints | null>(null)
  const [failed, setFailed] = useState(false)
  const [find, setFind] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let live = true
    api
      .get<HospitalComplaints>('/complaint-list')
      .then((res) => live && setList(res.data && Array.isArray(res.data.complaints) && Array.isArray(res.data.hidden) ? res.data : { complaints: [], hidden: [] }))
      .catch(() => live && setFailed(true))
    return () => {
      live = false
    }
  }, [])

  if (failed) return <p className="muted">The complaint list could not be loaded. Refresh the page to try again.</p>
  if (!list) return <p className="muted">Loading the complaint list…</p>

  const rows = rowsOf(list)
  const systems = rows.map((r) => r.system).filter((s, i, all) => all.indexOf(s) === i)
  const shown = rows.filter((r) => !find.trim() || low(r.name).includes(low(find)) || low(r.system).includes(low(find)))

  const keep = async (next: HospitalComplaints, said: string) => {
    setSaving(true)
    setErrors({})
    try {
      const res = await api.put<HospitalComplaints>('/complaint-list', next)
      setList(res.data)
      // A visit pad opened next in this window has the new list at once.
      setHospitalComplaints(res.data)
      setNotice(said)
      setDraft(null)
    } catch (err) {
      setErrors(fieldErrors(err))
    } finally {
      setSaving(false)
    }
  }
  const without = (name: string) => list.complaints.filter((c) => low(c.name) !== low(name))

  const edit = (row: Row) => {
    const usual = builtInWay(row.name)
    setErrors({})
    setNotice('')
    setDraft({ was: row.name, builtIn: row.builtIn, name: row.name, system: row.system, ask: row.ours?.ask || usual?.ask || '', say: (row.ours?.say.length ? row.ours.say : (usual?.say ?? [])).join('\n') })
  }
  const saveDraft = () => {
    if (!draft) return
    const name = draft.name.trim()
    const system = draft.system.trim()
    const problems: FieldErrors = {}
    if (!name) problems.name = 'Type the complaint.'
    if (!system) problems.system = 'Choose the system it is listed under.'
    if (!draft.was && rows.some((r) => low(r.name) === low(name))) problems.name = 'This complaint is already in the list. Edit that one.'
    if (Object.keys(problems).length) return setErrors(problems)
    const usual = draft.builtIn ? builtInWay(name) : null
    const builtInSystem = builtInComplaints().find((c) => low(c.name) === low(name))?.system
    const said = lines(draft.say)
    // Only what differs from the built-in list is kept, so the rest goes on following it.
    const mine: OwnComplaint = { name, system, ask: draft.ask.trim() && draft.ask.trim() !== usual?.ask ? draft.ask.trim() : null, say: usual && same(said, usual.say) ? [] : said }
    const unchanged = draft.builtIn && !mine.ask && mine.say.length === 0 && system === builtInSystem
    void keep({ complaints: unchanged ? without(name) : [...without(draft.was ?? name), mine], hidden: list.hidden }, `“${name}” saved. Every doctor's visit pad has it from the next time it is opened.`)
  }
  const takeOff = async (row: Row) => {
    if (row.builtIn) return keep({ complaints: list.complaints, hidden: [...list.hidden, row.name] }, `“${row.name}” is off the list. It can be put back at any time.`)
    if (await askYes({ title: `Remove “${row.name}” from the list?`, body: 'It was added by the hospital. Its questions and answers are removed with it. Visits already written are not changed.', yes: 'Remove the complaint' })) {
      await keep({ complaints: without(row.name), hidden: list.hidden }, `“${row.name}” removed.`)
    }
  }
  const putBack = (row: Row) => keep({ complaints: list.complaints, hidden: list.hidden.filter((n) => low(n) !== low(row.name)) }, `“${row.name}” is back on the list.`)
  const asBuiltIn = (row: Row) => keep({ complaints: without(row.name), hidden: list.hidden }, `“${row.name}” follows the built-in list again.`)

  const form = draft && (
    <div className="cl-form" role="group" aria-label={draft.was ? `Edit ${draft.was}` : 'Add a complaint'}>
      <div className="grid">
        <label className="field">
          <span className="field-label">Complaint</span>
          <input autoFocus={!draft.was} value={draft.name} disabled={draft.builtIn} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-invalid={Boolean(errors.name)} />
          {errors.name && <span className="field-error">{errors.name}</span>}
        </label>
        <label className="field">
          <span className="field-label">System it is listed under</span>
          <input list="cl-systems" value={draft.system} maxLength={40} onChange={(e) => setDraft({ ...draft, system: e.target.value })} aria-invalid={Boolean(errors.system)} />
          {errors.system && <span className="field-error">{errors.system}</span>}
        </label>
      </div>
      <label className="field">
        <span className="field-label">What to ask the patient</span>
        <input value={draft.ask} maxLength={300} placeholder="For example: Since when? Worse when? Relieved by?" onChange={(e) => setDraft({ ...draft, ask: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">
          Usual answers <small className="muted">one a line; the doctor presses them instead of typing</small>
        </span>
        <textarea rows={Math.min(12, Math.max(4, lines(draft.say).length + 1))} value={draft.say} onChange={(e) => setDraft({ ...draft, say: e.target.value })} />
      </label>
      {Object.keys(errors).some((key) => key !== 'name' && key !== 'system') && <p className="field-error">It could not be saved: an answer is longer than 80 letters, or there are more than 40 answers.</p>}
      <div className="row wrap">
        <button type="button" className="btn" disabled={saving} onClick={saveDraft}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className="btn ghost" disabled={saving} onClick={() => setDraft(null)}>
          Cancel
        </button>
      </div>
      <datalist id="cl-systems">
        {systems.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  )

  return (
    <section className="panel cl" aria-label="Complaint list">
      <h2>Complaint list</h2>
      <p className="muted">
        The complaints the visit pad offers, by system, and for each one what to ask and the usual answers. A change here is for every doctor. A doctor’s own questions, made on the pad with “Make these my own”, still come first for that doctor.
      </p>
      <div className="row wrap cl-tools">
        <input type="search" placeholder="Find a complaint or a system" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a complaint" />
        <button type="button" className="btn" disabled={Boolean(draft)} onClick={() => (setErrors({}), setNotice(''), setDraft({ was: null, builtIn: false, name: '', system: '', ask: '', say: '' }))}>
          + Add a complaint
        </button>
        <span className="muted small">
          {rows.filter((r) => !r.off).length} on the list · {list.complaints.length} added or reworded · {list.hidden.length} taken off
        </span>
      </div>
      {notice && (
        <p className="notice ok" role="status">
          {notice}
        </p>
      )}
      {draft && !draft.was && form}
      {systems.map((system) => {
        const mine = shown.filter((r) => r.system === system)
        if (mine.length === 0) return null
        return (
          <div key={system} className="cl-system">
            <h3>{system}</h3>
            <ul>
              {mine.map((row) => {
                const way = row.ours?.ask || builtInWay(row.name)?.ask || ''
                return (
                  <li key={row.name} className={row.off ? 'off' : ''}>
                    <div className="cl-row">
                      <span className="cl-name">
                        <b>{row.name}</b>
                        {row.off ? <span className="pill status-booked">Taken off</span> : !row.builtIn ? <span className="pill ok">Added by us</span> : row.ours ? <span className="pill status-ongoing">Reworded</span> : null}
                        {!row.off && way && <small className="muted block">Ask: {way}</small>}
                      </span>
                      <span className="cl-acts">
                        {row.off ? (
                          <button type="button" className="btn ghost small-btn" disabled={saving} onClick={() => void putBack(row)} aria-label={`Put ${row.name} back on the list`}>
                            Put back
                          </button>
                        ) : (
                          <>
                            <button type="button" className="btn ghost small-btn" disabled={saving || Boolean(draft)} onClick={() => edit(row)} aria-label={`Edit ${row.name}`}>
                              Edit
                            </button>
                            {row.builtIn && row.ours && (
                              <button type="button" className="link" disabled={saving || Boolean(draft)} onClick={() => void asBuiltIn(row)} aria-label={`Use the built-in wording for ${row.name}`}>
                                Built-in wording
                              </button>
                            )}
                            <button type="button" className="link danger" disabled={saving || Boolean(draft)} onClick={() => void takeOff(row)} aria-label={row.builtIn ? `Take ${row.name} off the list` : `Remove ${row.name}`}>
                              {row.builtIn ? 'Take off' : 'Remove'}
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                    {draft?.was === row.name && form}
                  </li>
                )
              })}
            </ul>
          </div>
        )
      })}
      {shown.length === 0 && <p className="muted">No complaint matches “{find}”.</p>}
    </section>
  )
}
