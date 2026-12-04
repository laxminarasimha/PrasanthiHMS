import { FrontDeskTabs } from '../components/FrontDeskTabs'
import { PageBar } from '../components/PageBar'
import { BarTool } from '../components/BarTool'
import { DoctorTabs } from '../components/DoctorTabs'
import { useAuth } from '../auth'
import { patientsSection } from '../nav'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useLoadOnChange } from '../loading'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { PatientDetailsForm } from '../components/PatientDetailsForm'
import { downloadCsv, fullName, longDate, stampDate, today } from '../format'
import type { Patient } from '../types'
import { ask, tell } from '../questions'

type Page = { data: Patient[]; current_page: number; last_page: number; total: number }

export function Patients() {
  // The list is one of the doctor's pages, or the front desk's for someone who does not see patients.
  const { user } = useAuth()
  const section = user ? patientsSection(user) : 'patients'
  const [page, setPage] = useState<Page | null>(null)
  const [query, setQuery] = useState('')
  const [pageNo, setPageNo] = useState(1)
  const [exporting, setExporting] = useState(false)
  /** The whole patient list as a spreadsheet file. It holds everyone's contact details, so it asks first and is written in the activity log. */
  const exportAll = async () => {
    if (!(await ask({ title: 'Download the whole patient list as a file?', body: 'It holds every patient’s name, mobile number and address. The download is recorded in the activity log.', yes: 'Download the list' }))) return
    setExporting(true)
    try {
      const res = await api.get<{ columns: string[]; rows: (string | number | null)[][] }>('/patients/export')
      downloadCsv(`patients-${today()}.csv`, res.data.columns, res.data.rows)
    } catch {
      void tell({ title: 'The list could not be prepared', body: 'Please try again.' })
    } finally {
      setExporting(false)
    }
  }
  const [editing, setEditing] = useState<Patient | 'new' | null>(null)
  const [notice, setNotice] = useState('')

  // Which search and page the rows on screen are the answer to. While that is not what is in the box now, the rows
  // are greyed and cannot be clicked, so nobody opens a patient from the previous search by mistake.
  const [shownFor, setShownFor] = useState('')
  const wanted = `${query}\n${pageNo}`
  const lastAsked = useRef('')
  const load = useCallback(() => {
    const asked = `${query}\n${pageNo}`
    lastAsked.current = asked
    api.get<Page>('/patients', { params: { q: query || undefined, page: pageNo } }).then((res) => {
      // An answer to an earlier search that arrives late is dropped.
      if (lastAsked.current !== asked) return
      setPage(res.data)
      setShownFor(asked)
    })
  }, [query, pageNo])
  const searching = page !== null && shownFor !== wanted

  // At once when the screen opens; after a short pause when a search or filter changes.
  useLoadOnChange(load)

  const open = (target: Patient | 'new') => {
    setEditing(target)
    setNotice('')
  }

  // An address with ?edit=<id> (an older link or bookmark) opens that patient's form here. The patient's own page now
  // changes the details in place.
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const editId = params.get('edit')
  useEffect(() => {
    if (!editId) return
    api.get<Patient>(`/patients/${editId}`).then((res) => setEditing(res.data))
    setParams({}, { replace: true })
  }, [editId, setParams])

  // "/" jumps to the search box, as on the other lists.
  const searchBox = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]')
      if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        searchBox.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const saved = (p: Patient) => {
    setNotice(editing === 'new' ? `${p.name} registered. Patient ID ${p.uhid}.` : `${p.name}'s details were updated.`)
    setEditing(null)
    load()
  }

  return (
    <>
    {section === 'doctor' ? <DoctorTabs /> : section === 'front-desk' ? <FrontDeskTabs /> : null}
    <div className="split">
      <section className="card patient-list">
        <PageBar>
          <h1>Patients</h1>
          <input
            ref={searchBox}
            className="search"
            type="search"
            placeholder="Search by name, mobile or patient ID — press /"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPageNo(1)
            }}
          />
          {searching && <span className="searching muted">Searching…</span>}
          {user?.can_export && (
            <BarTool icon="download" label="Export all" disabled={exporting} onClick={exportAll} title="Every patient with their contact details, as a spreadsheet file">
              {exporting ? 'Preparing…' : 'Export all'}
            </BarTool>
          )}
          <BarTool icon="plus" label="New patient" primary onClick={() => open('new')} />
        </PageBar>

        {notice && <p className="notice">{notice}</p>}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Patient</th>
                <th>Age / Sex</th>
                <th>Mobile</th>
                <th>City</th>
                <th>Last seen</th>
                <th />
              </tr>
            </thead>
            <tbody className={searching ? 'stale' : ''} aria-busy={searching}>
              {page?.data.map((p) => (
                <tr key={p.id} onClick={() => navigate(`/patients/${p.id}`)} className={editing !== 'new' && editing?.id === p.id ? 'selected' : ''} title="Open the patient's page">
                  <td className="fit-wrap">
                    <strong>{fullName(p)}</strong>
                    {p.is_temporary && <span className="pill status-arrived"> Temporary</span>}
                    <small className="muted block mono">{p.uhid}</small>
                  </td>
                  <td>
                    {p.age_label} / {p.gender.charAt(0).toUpperCase()}
                  </td>
                  <td className="mono">{p.mobile}</td>
                  <td className="wrap">{p.city ?? '—'}</td>
                  <td>
                    {p.last_visit_at ? longDate(p.last_visit_at) : <span className="muted">Not yet seen</span>}
                    <small className="muted block">Registered {stampDate(p.created_at)}</small>
                  </td>
                  <td className="num" onClick={(e) => e.stopPropagation()}>
                    <button className="btn small-btn" onClick={() => open(p)}>
                      {p.is_temporary ? 'Complete' : 'Edit'}
                    </button>
                  </td>
                </tr>
              ))}
              {page && page.data.length === 0 && (
                <tr className="empty">
                  <td colSpan={6}>{query ? 'No patients match this search.' : 'No patients registered yet.'}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {page && page.last_page > 1 && (
          <div className="pager">
            <button className="btn ghost" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>
              Previous
            </button>
            <span>
              Page {page.current_page} of {page.last_page} · {page.total} patients
            </span>
            <button className="btn ghost" disabled={pageNo >= page.last_page} onClick={() => setPageNo(pageNo + 1)}>
              Next
            </button>
          </div>
        )}
      </section>

      {editing && (
        <PatientDetailsForm
          key={editing === 'new' ? 'new' : editing.id}
          patient={editing}
          as="panel"
          onClose={() => setEditing(null)}
          onSaved={saved}
          onUseExisting={open}
        />
      )}
    </div>
    </>
  )
}
