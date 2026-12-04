import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api, fieldErrors } from '../api'
import { useUnsaved } from '../unsaved'
import { useAuth } from '../auth'
import { clock, longDate, STAGE_CLASS, STAGE_LABEL } from '../format'
import type { LabOrder, LabOrderFile, LabOrderItem, LabSettings } from '../types'
import { flagFor } from './labFlag'
import { PatientLink } from './PatientLink'
import { testLabel } from '../labName'
import { LabTestPrint } from './LabTestPrint'
import { ask } from '../questions'
import { saved } from '../layers'
import { criticalFor } from '../criticalValues'
import { askText } from '../questions'
import { Popup } from './Popup'

type Props = {
  orderId: number
  onClose: () => void
  onChange: () => void
}

type Draft = { values: Record<number, string>; remarks: string; text: string }

const draftOf = (item: LabOrderItem): Draft => ({
  values: Object.fromEntries((item.results ?? []).map((r) => [r.id, r.value ?? ''])),
  remarks: item.remarks ?? '',
  text: item.report_text ?? '',
})

/** An arrow when the new value has gone up or down from the last one; nothing when either is not a plain number. */
const change = (now: string, before: string) => {
  const [a, b] = [Number(now), Number(before)]
  if (now.trim() === '' || before.trim() === '' || Number.isNaN(a) || Number.isNaN(b) || a === b) return null
  return (
    <span className="lab-change" title={a > b ? 'Higher than last time' : 'Lower than last time'}>
      {a > b ? ' ↑' : ' ↓'}
    </span>
  )
}

/** "2026-11-12" -> "12 Nov", with the year only when it is not this year. */
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(day.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) })

const stamp = (at: string) => `${longDate(at)} ${clock(at)}`

export function LabResults({ orderId, onClose, onChange }: Props) {
  const { user } = useAuth()
  const canEdit = Boolean(user?.can_run_lab)
  // Entering results and signing them off are separate permissions.
  const canApprove = Boolean(user?.can_approve_lab)
  const [order, setOrder] = useState<LabOrder | null>(null)
  const [settings, setSettings] = useState<LabSettings | null>(null)
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [letterhead, setLetterhead] = useState(false)
  const [skip, setSkip] = useState<number[]>([])
  // Follows the lab's preference until the box is ticked or unticked here.
  const [tabularChoice, setTabularChoice] = useState<boolean | null>(null)
  // The tests' interpretation notes go on the print unless left out of this one.
  const [notes, setNotes] = useState(true)
  const [fileFor, setFileFor] = useState('')
  const [fileTitle, setFileTitle] = useState('')
  const [fileError, setFileError] = useState('')
  // The test whose outside lab is being named or changed, with what is typed so far.
  const [outside, setOutside] = useState<{ itemId: number; lab: string; cost: string } | null>(null)
  const [outsideLabs, setOutsideLabs] = useState<string[]>([])

  /** Shows the saved order. Only the test that was just saved has its typed values replaced, so work on the others is kept. */
  const apply = (next: LabOrder, reset: number | 'all' | null) => {
    setOrder(next)
    // The window is told what was typed is kept, so closing it after a save asks nothing; work on other tests still does.
    if (reset !== null) saved(panel.current)
    setDrafts((current) => Object.fromEntries(next.items.map((item) => [item.id, reset === 'all' || reset === item.id || !current[item.id] ? draftOf(item) : current[item.id]])))
  }

  // Values typed but not yet sent. Opening another order, or leaving, would drop them, so that asks first.
  const typed = Boolean(order?.items.some((item) => drafts[item.id] && JSON.stringify(drafts[item.id]) !== JSON.stringify(draftOf(item))))
  useUnsaved(typed, 'Results typed for this order are not saved yet. Leave without saving them?')

  const panel = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.get<LabOrder>(`/lab/orders/${orderId}`).then((res) => {
      apply(res.data, 'all')
      // Ready to type: the first result still waiting for a value.
      setTimeout(() => [...(panel.current?.querySelectorAll<HTMLInputElement>('input.result:not(:disabled)') ?? [])].find((box) => box.value === '')?.focus({ preventScroll: false }), 0)
    })
    api.get<LabSettings>('/lab/settings').then((res) => setSettings(res.data))
  }, [orderId])

  if (!order)
    return (
      <Popup kind="lab-results" focus="window" title="Results" onClose={onClose}>
        <p className="muted">Loading results…</p>
      </Popup>
    )

  const toCollect = order.items.filter((item) => item.stage === 'booked').length
  const toApprove = order.items.filter((item) => item.stage === 'reported').length

  const send = async (url: string, body: object, reset: number | null = null) => {
    setSaving(true)
    setError('')
    try {
      apply((await api.put<LabOrder>(`/lab/orders/${order.id}/items/${url}`, body)).data, reset)
      onChange()
    } catch (err) {
      const why = fieldErrors(err)
      // A critical value: the server will not report it until the lab says whom it told. Asked here, then sent again.
      if (why.informed && !('informed' in body)) {
        setSaving(false)
        const told = await askText({ title: 'Critical value: tell the doctor now', body: why.informed.replace(/^Critical value: /, '').replace(/ Tell the doctor now.*$/, ''), label: 'Whom did you inform, and how?', placeholder: 'For example: Dr Sample Rao, by phone', min: 2, yes: 'Record and save the result' })
        if (told) return send(url, { ...body, informed: told }, reset)
        setError('Not saved: a critical value is reported only after the doctor is told.')
        return
      }
      setError(Object.values(why)[0])
    } finally {
      setSaving(false)
    }
  }

  /** One step for every test on the order that is ready for it. */
  const sendAll = async (step: 'collect' | 'approve') => {
    setSaving(true)
    setError('')
    try {
      apply((await api.put<LabOrder>(`/lab/orders/${order.id}/${step}`, { all: true })).data, null)
      onChange()
    } catch (err) {
      setError(Object.values(fieldErrors(err))[0])
    } finally {
      setSaving(false)
    }
  }

  /** Enter and the arrow keys move down and up the result boxes, so a whole sheet is typed without the mouse. */
  const onResultKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const by = e.key === 'Enter' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!by) return
    e.preventDefault()
    const boxes = [...(panel.current?.querySelectorAll<HTMLInputElement>('input.result:not(:disabled)') ?? [])]
    const next = boxes[boxes.indexOf(e.currentTarget) + by]
    if (next) {
      next.focus()
      next.select()
    }
  }

  const editOutside = (item: LabOrderItem) => {
    setOutside({ itemId: item.id, lab: item.outside_lab ?? '', cost: item.outside_cost == null ? '' : String(item.outside_cost) })
    if (outsideLabs.length === 0) api.get<string[]>('/lab/outside-labs').then((res) => setOutsideLabs(res.data)).catch(() => undefined)
  }
  const saveOutside = async () => {
    if (!outside) return
    await send(`${outside.itemId}/outside`, { outside_lab: outside.lab.trim() || null, outside_cost: outside.lab.trim() && outside.cost !== '' ? outside.cost : null })
    setOutside(null)
  }

  const save = (item: LabOrderItem, complete?: boolean) => {
    const draft = drafts[item.id]
    return send(String(item.id), {
      remarks: draft.remarks || null,
      ...(item.kind === 'text' ? { report_text: draft.text || null } : {}),
      ...(complete === undefined ? {} : { complete }),
      results: (item.results ?? [])
        .filter((r) => !r.is_heading)
        .map((r) => ({ id: r.id, value: draft.values[r.id] || null, flag: flagFor(draft.values[r.id] ?? '', r.reference_range, order.patient.gender) })),
    }, item.id)
  }

  const upload = async (file: File | undefined) => {
    if (!file) return
    const body = new FormData()
    body.append('file', file)
    if (fileTitle.trim()) body.append('title', fileTitle.trim())
    if (fileFor) body.append('lab_order_item_id', fileFor)
    setFileError('')
    try {
      setOrder((await api.post<LabOrder>(`/lab/orders/${order.id}/files`, body)).data)
      setFileTitle('')
    } catch (err) {
      setFileError(Object.values(fieldErrors(err))[0])
    }
  }
  const openFile = async (f: LabOrderFile) => {
    const res = await api.get<Blob>(`/lab/files/${f.id}/download`, { responseType: 'blob' })
    window.open(URL.createObjectURL(res.data), '_blank')
  }
  const removeFile = async (f: LabOrderFile) => {
    if (!(await ask({ title: `Remove "${f.title}" from this order?`, yes: 'Remove the file', danger: true }))) return
    setOrder((await api.delete<LabOrder>(`/lab/files/${f.id}`)).data)
  }
  const tabular = tabularChoice ?? Boolean(settings?.tabular_print)

  const setDraft = (itemId: number, change: Partial<Draft>) => setDrafts((d) => ({ ...d, [itemId]: { ...d[itemId], ...change } }))

  // What may go on the printed report: approved tests if the lab insists on approval, otherwise reported ones.
  const printable = order.items.filter((item) => (settings?.approval_required ? item.approved_at : item.reported_at))
  const chosen = printable.filter((item) => !skip.includes(item.id))
  const unpaid = Boolean(settings && !settings.allow_print_without_payment && order.bill && order.bill.due > 0)
  const hasNotes = settings?.print_interpretation !== false && chosen.some((item) => item.interpretation)
  const printQuery = new URLSearchParams({
    ...(letterhead ? { letterhead: '1' } : {}),
    ...(tabular ? { tabular: '1' } : {}),
    ...(hasNotes && !notes ? { notes: '0' } : {}),
    ...(chosen.length < printable.length ? { items: chosen.map((item) => item.id).join(',') } : {}),
  }).toString()
  const printUrl = `/lab/orders/${order.id}/print${printQuery ? `?${printQuery}` : ''}`

  return (
    // A window over the lab's list (the owner, 2026-12-03, as in HealthPlix): the whole width for the sheet of results,
    // and the list behind stays as it was. It opens at its top; the first empty result box takes the cursor by itself.
    <Popup
      kind="lab-results"
      focus="window"
      onClose={onClose}
      unsaved={typed}
      title={<>Results · {order.order_no}</>}
      sub={
        <>
          <PatientLink id={order.patient.id}>{order.patient.name}</PatientLink> · {order.patient.uhid} · {order.patient.age_label} / {order.patient.gender.charAt(0).toUpperCase()}
          {order.referred_by ? ` · Ref. ${order.referred_by}` : ''}
        </>
      }
      actions={
        <>
        <a className="btn ghost" href={`/lab/patients/${order.patient.id}/results`} target="_blank" rel="noreferrer" title="This patient’s reported results side by side, a column for each day: to read repeated tests across">
          By date
        </a>
        <a className="btn ghost" href={`/lab/orders/${order.id}/labels`} target="_blank" rel="noreferrer" title="A sticker for each sample tube: the patient, the order number and the tests">
          Sample labels
        </a>
        </>
      }
    >
      <div ref={panel} className="lab-results-body">
      <div className="print-bar">
        <label className="check flush">
          <input type="checkbox" checked={letterhead} onChange={(e) => setLetterhead(e.target.checked)} />
          Print on letterhead
        </label>
        <label className="check flush" title="All tests in one table, instead of a section for each test">
          <input type="checkbox" checked={tabular} onChange={(e) => setTabularChoice(e.target.checked)} />
          Tabular
        </label>
        {hasNotes && (
          <label className="check flush" title="The note on how to read the result, small under each test that has one (written on the test’s template)">
            <input type="checkbox" checked={notes} onChange={(e) => setNotes(e.target.checked)} />
            Interpretation
          </label>
        )}
        <span className="muted small grow">
          {unpaid
            ? 'The bill must be paid before this report can be printed.'
            : printable.length === 0
              ? settings?.approval_required
                ? 'Nothing to print until a result is approved.'
                : 'Nothing to print until a result is reported.'
              : `${chosen.length} of ${order.items.length} test${order.items.length === 1 ? '' : 's'} will be printed. Untick a test below to leave it out.`}
        </span>
        {unpaid || chosen.length === 0 ? (
          <button className="btn primary" disabled>
            Print report
          </button>
        ) : (
          <a className="btn primary" href={printUrl} target="_blank" rel="noreferrer">
            Print report
          </a>
        )}
      </div>

      {canEdit && (toCollect > 0 || (canApprove && toApprove > 1)) && (
        <div className="lab-bulk">
          {toCollect > 0 && (
            <button className="btn" disabled={saving} onClick={() => sendAll('collect')}>
              {order.items.length === 1 ? 'Sample collected' : `Sample collected for all ${toCollect === order.items.length ? order.items.length : `${toCollect} remaining`} tests`}
            </button>
          )}
          {canApprove && toApprove > 1 && (
            <button className="btn" disabled={saving} onClick={() => sendAll('approve')}>
              Approve all {toApprove} reported tests
            </button>
          )}
        </div>
      )}

      {error && <p className="form-error">{error}</p>}
      {!canEdit && <p className="muted">You can view results but not change them.</p>}

      {order.items.map((item) => {
        const draft = drafts[item.id]
        const reported = Boolean(item.reported_at)
        const locked = !canEdit || reported
        const boxes = (item.results ?? []).filter((r) => !r.is_heading)
        const entered = boxes.filter((r) => (draft.values[r.id] ?? '').trim() !== '').length
        const showLast = boxes.some((r) => r.previous)
        return (
          <section key={item.id} className="lab-test">
            <header>
              {printable.includes(item) && (
                <input
                  type="checkbox"
                  className="auto"
                  checked={!skip.includes(item.id)}
                  onChange={() => setSkip((ids) => (ids.includes(item.id) ? ids.filter((i) => i !== item.id) : [...ids, item.id]))}
                  aria-label={`Print ${testLabel(item)}`}
                  title="Include in the printed report"
                />
              )}
              <strong>{testLabel(item)}</strong>
              {printable.includes(item) && !unpaid && (
                <LabTestPrint orderId={order.id} item={item} query={{ ...(letterhead ? { letterhead: '1' } : {}), ...(tabular ? { tabular: '1' } : {}), ...(item.interpretation && !notes ? { notes: '0' } : {}) }} />
              )}
              {item.sample_type && <small className="muted"> · {item.sample_type}</small>}
              {item.package_name && <small className="muted"> · {item.package_name}</small>}
              {item.outside_lab && <small className="outside-lab"> · Done at {item.outside_lab}</small>}
              {canEdit && !reported && outside?.itemId !== item.id && (
                <button type="button" className="link small" disabled={saving} onClick={() => editOutside(item)} title="Name the outside lab this test is done at, or say it is done here">
                  {item.outside_lab ? 'Change' : 'Send to an outside lab'}
                </button>
              )}
              {item.template_version && (
                <small className="muted" title="The version of this test's template these fields come from. A report keeps the version it was made with, even when the template is changed later.">
                  {' '}
                  · Template v{item.template_version}
                </small>
              )}
              {item.kind !== 'text' && !reported && boxes.length > 1 && (
                <small className={entered === boxes.length ? 'settled' : 'muted'}>
                  {' '}
                  · {entered} of {boxes.length} entered
                </small>
              )}
              {/* How many of the values typed are outside their range: seen before the sheet is read line by line. */}
              {item.kind !== 'text' && (() => {
                const out = (item.results ?? []).filter((r) => !r.is_heading && flagFor(draft.values[r.id] ?? '', r.reference_range, order.patient.gender)).length
                return out > 0 ? (
                  <small className="due lab-out-count">
                    {' '}
                    · {out} outside the range
                  </small>
                ) : null
              })()}
              <span className={`pill ${STAGE_CLASS[item.stage]}`}>{STAGE_LABEL[item.stage]}</span>
            </header>

            {(item.collected_at || item.reported_at) && (
              <p className="muted small lab-trail">
                {item.collected_at && <>Sample collected {stamp(item.collected_at)}</>}
                {item.sent_at && <> · Sent to {item.outside_lab} {stamp(item.sent_at)}</>}
                {item.reported_at && <> · Reported {stamp(item.reported_at)}{item.reporter ? ` by ${item.reporter.name}` : ''}</>}
                {item.approved_at && <> · Approved {stamp(item.approved_at)}{item.approver ? ` by ${item.approver.name}` : ''}</>}
              </p>
            )}
            {item.critical_note && (
              <p className="lab-critical-note" role="note">
                <strong>Critical value:</strong> {item.critical_note}.{' '}
                {item.critical_informed ? `Informed: ${item.critical_informed}${item.critical_informed_at ? `, ${stamp(item.critical_informed_at)}` : ''}.` : 'Nobody is recorded as informed yet.'}
              </p>
            )}

            {item.kind === 'text' ? (
              <textarea
                rows={8}
                placeholder="Write the report here"
                value={draft.text}
                disabled={locked}
                onChange={(e) => setDraft(item.id, { text: e.target.value })}
                aria-label={`Report for ${testLabel(item)}`}
              />
            ) : (
              <table className="compact">
                <thead>
                  <tr>
                    <th>Parameter</th>
                    <th>Result</th>
                    <th className="col-unit">Unit</th>
                    <th>Reference range</th>
                    {showLast && <th>Last time</th>}
                  </tr>
                </thead>
                <tbody>
                  {(item.results ?? []).map((r) => {
                    if (r.is_heading) {
                      return (
                        <tr key={r.id} className="static lab-heading">
                          <td colSpan={showLast ? 5 : 4}>{r.parameter}</td>
                        </tr>
                      )
                    }
                    const flag = flagFor(draft.values[r.id] ?? '', r.reference_range, order.patient.gender)
                    const critical = criticalFor(r.parameter, draft.values[r.id], settings?.critical_values)
                    return (
                      <tr key={r.id} className="static">
                        <td>{r.parameter}</td>
                        <td>
                          <div className="row">
                            <input
                              className={`result ${flag ?? ''}`}
                              value={draft.values[r.id] ?? ''}
                              disabled={locked}
                              onChange={(e) => setDraft(item.id, { values: { ...draft.values, [r.id]: e.target.value } })}
                              onKeyDown={onResultKey}
                              inputMode="decimal"
                              aria-label={`Result for ${r.parameter}`}
                            />
                            {r.unit && <small className="muted unit-inline">{r.unit}</small>}
                            {critical ? <span className="pill lab-critical" title={`Critical: ${critical}. Tell the doctor now.`}>Critical · {critical}</span> : flag && <span className={`pill ${flag === 'high' ? 'off' : 'status-ongoing'}`}>{flag === 'high' ? 'High' : 'Low'}</span>}
                          </div>
                        </td>
                        <td className="col-unit">{r.unit ?? ''}</td>
                        <td>{r.reference_range ?? ''}</td>
                        {showLast && (
                          <td className="lab-last">
                            {r.previous && (
                              <>
                                <span className={r.previous.flag ?? ''}>{r.previous.value}</span>
                                {change(draft.values[r.id] ?? '', r.previous.value)}
                                <small className="muted block">{shortDay(r.previous.on)}</small>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
            <textarea
              className="gap-top"
              rows={draft.remarks.includes('\n') ? 3 : 1}
              placeholder="Comment printed under this test (optional)"
              value={draft.remarks}
              disabled={locked}
              onChange={(e) => setDraft(item.id, { remarks: e.target.value })}
              aria-label={`Comment for ${testLabel(item)}`}
            />
            {canEdit && outside?.itemId === item.id && (
              <div className="outside-edit">
                <label>
                  <span className="field-label">Outside lab</span>
                  <input autoFocus list="outside-lab-names" placeholder="Name, or empty if done here" value={outside.lab} onChange={(e) => setOutside({ ...outside, lab: e.target.value })} />
                </label>
                <label>
                  <span className="field-label">What it charges (₹)</span>
                  <input type="number" min={0} step="0.01" value={outside.cost} disabled={outside.lab.trim() === ''} onChange={(e) => setOutside({ ...outside, cost: e.target.value })} />
                </label>
                <button className="btn primary" disabled={saving} onClick={saveOutside}>
                  Save
                </button>
                <button className="btn ghost" onClick={() => setOutside(null)}>
                  Cancel
                </button>
                <datalist id="outside-lab-names">
                  {outsideLabs.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </div>
            )}
            {canEdit && (
              <div className="panel-foot row">
                {item.stage === 'booked' && (
                  <button className="btn ghost" disabled={saving} onClick={() => send(`${item.id}/collect`, { collected: true })}>
                    Sample collected
                  </button>
                )}
                {item.stage === 'collected' && (
                  <button className="link" disabled={saving} onClick={() => send(`${item.id}/collect`, { collected: false })}>
                    Undo collection
                  </button>
                )}
                {!reported && item.outside_lab && !item.sent_at && (
                  <button className="btn ghost" disabled={saving} onClick={() => send(`${item.id}/outside`, { sent: true })}>
                    Sample sent to {item.outside_lab}
                  </button>
                )}
                {!reported && item.sent_at && (
                  <button className="link" disabled={saving} onClick={() => send(`${item.id}/outside`, { sent: false })}>
                    Undo sent
                  </button>
                )}
                {!reported && (
                  <>
                    <button className="btn ghost" disabled={saving} onClick={() => save(item)}>
                      Save draft
                    </button>
                    <button className="btn primary" disabled={saving} onClick={() => save(item, true)}>
                      Mark reported
                    </button>
                  </>
                )}
                {reported && (
                  <button className="btn ghost" disabled={saving} onClick={() => save(item, false)}>
                    Reopen to correct
                  </button>
                )}
                {canApprove && item.stage === 'reported' && (
                  <button className="btn primary" disabled={saving} onClick={() => send(`${item.id}/approve`, { approved: true })}>
                    Approve
                  </button>
                )}
                {canApprove && item.stage === 'approved' && (
                  <button className="link" disabled={saving} onClick={() => send(`${item.id}/approve`, { approved: false })}>
                    Withdraw approval
                  </button>
                )}
              </div>
            )}
          </section>
        )
      })}

      <section className="lab-test">
        <header>
          <strong>Result files</strong>
          <small className="muted"> · an outside lab's report, an ECG strip, a scanned sheet</small>
        </header>
        <ul className="history">
          {(order.files ?? []).map((f) => (
            <li key={f.id}>
              <span>
                <button type="button" className="link" onClick={() => openFile(f)}>
                  {f.title}
                </button>
                <small className="muted">
                  {' '}
                  {((of) => (of ? testLabel(of) : 'Whole order'))(order.items.find((i) => i.id === f.lab_order_item_id))} · {Math.max(1, Math.round(f.size / 1024))} KB
                  {f.uploader ? ` · ${f.uploader.name}` : ''} · {longDate(f.created_at)}
                </small>
              </span>
              {canEdit && (
                <button type="button" className="link danger" onClick={() => removeFile(f)}>
                  Remove
                </button>
              )}
            </li>
          ))}
          {(order.files ?? []).length === 0 && <li className="muted">No files attached.</li>}
        </ul>
        {canEdit && (
          <div className="file-add">
            <input placeholder="Title (optional)" value={fileTitle} onChange={(e) => setFileTitle(e.target.value)} aria-label="File title" />
            <select value={fileFor} onChange={(e) => setFileFor(e.target.value)} aria-label="Which test the file is for">
              <option value="">Whole order</option>
              {order.items.map((i) => (
                <option key={i.id} value={i.id}>
                  {testLabel(i)}
                </option>
              ))}
            </select>
            <label className="btn ghost">
              + Attach file
              <input
                type="file"
                hidden
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) => {
                  upload(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </label>
          </div>
        )}
        {fileError && <p className="form-error">{fileError}</p>}
        <p className="muted small">PDF or image, up to 10 MB. Files are kept with the order and are not part of the printed report.</p>
      </section>
      </div>
    </Popup>
  )
}
