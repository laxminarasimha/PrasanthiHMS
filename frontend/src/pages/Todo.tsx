import { useCallback, useContext, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { api, fieldErrors } from '../api'
import { useAuth } from '../auth'
import { longDate } from '../format'
import { useNotice } from '../notices'
import { todoChanged } from '../todoCount'
import { ask } from '../questions'
import { Popup } from '../components/Popup'
import { PageBar } from '../components/PageBar'
import { BarTool } from '../components/BarTool'
import { Icon, type IconName } from '../components/Icon'
import { BarSlot } from '../barSlot'

type Person = { id: number; name: string }
type Task = {
  id: number
  title: string
  notes: string | null
  assigned_to: number
  created_by: number | null
  due_on: string | null
  important: boolean
  repeats: 'none' | 'daily' | 'weekly' | 'monthly'
  done_at: string | null
  done_note: string | null
  assignee?: Person | null
  giver?: Person | null
  finisher?: Person | null
}
type Row = { text: string; detail: string | null; to: string | null }
/**
 * One line of waiting work. `count` is what the line counts (medicines, tests, orders), which is not always one per
 * row; `more` is how many rows the server left out, the only number "and N more" may say.
 */
type Item = { key: string; label: string; help: string; to: string; urgent: boolean; count: number; rows: Row[]; more?: number }
type Section = { key: string; label: string; items: Item[] }
type Screen = { today: string; can_give: boolean; waiting: Section[]; tasks: Task[]; done: Task[] }

const REPEATS = [
  { value: 'none', label: 'Once' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekly', label: 'Every week' },
  { value: 'monthly', label: 'Every month' },
] as const
const REPEAT_WORD = { none: '', daily: 'every day', weekly: 'every week', monthly: 'every month' } as const
/** Where the choice between rows and cards is kept. */
const LOOK_KEY = 'hms_todo_look'
/** How many cards of a section are shown before "Show all". Rows are short, so all of them are shown. */
const CARDS_FIRST = 8
/** In the bar on a computer each part of the list is a sign with its count; its name is in the hint. */
const PART_SIGN: Record<string, IconName> = { doctor: 'doctor', front_desk: 'screen', lab: 'flask', pharmacy: 'pill', ipd: 'bed', office: 'paper' }
const blank = { title: '', notes: '', due_on: '', important: false, repeats: 'none' as Task['repeats'] }

/** Whole days from one day to another, both as YYYY-MM-DD. */
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to + 'T00:00:00') - Date.parse(from + 'T00:00:00')) / 86400000)

/** When a task is due, in the words a person would use, and whether that is already past. */
function due(task: Task, today: string): { text: string; late: boolean } | null {
  if (!task.due_on) return null
  const days = daysBetween(today, task.due_on)
  if (days < 0) return { text: days === -1 ? 'Late since yesterday' : `Late by ${-days} days`, late: true }
  if (days === 0) return { text: 'Today', late: false }
  if (days === 1) return { text: 'Tomorrow', late: false }
  return { text: longDate(task.due_on), late: false }
}

const stamp = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit' })

/**
 * A person's own To do screen. One side is the work the system already knows is waiting for them: it is read from
 * the records, nobody writes it, and each line goes away by itself when the work is done. The other side is tasks:
 * what the person wrote for themself and what they were asked to do, ticked off as they go.
 */
export function Todo() {
  const { user } = useAuth()
  const [data, setData] = useState<Screen | null>(null)
  const [failed, setFailed] = useState('')
  const [view, setView] = useState<'mine' | 'given'>('mine')
  const [given, setGiven] = useState<Task[] | null>(null)
  const [people, setPeople] = useState<(Person & { role: string })[] | null>(null)
  const [draft, setDraft] = useState(blank)
  const [editing, setEditing] = useState<number | null>(null)
  const [forOthers, setForOthers] = useState(false)
  const [chosen, setChosen] = useState<number[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The task being written or changed, in a window over the lists.
  const [writing, setWriting] = useState(false)
  // Which part of the list is shown: everything, the person's own tasks, or one section of the waiting work.
  const [part, setPart] = useState('')
  // The waiting work as short rows (the usual, for a long list) or as cards; remembered on this computer.
  const signs = useContext(BarSlot) !== null
  const [look, setLook] = useState<'rows' | 'cards'>(() => {
    try {
      return localStorage.getItem(LOOK_KEY) === 'cards' ? 'cards' : 'rows'
    } catch {
      return 'rows'
    }
  })
  const chooseLook = (next: 'rows' | 'cards') => {
    setLook(next)
    try {
      localStorage.setItem(LOOK_KEY, next)
    } catch {
      // A blocked store only means the choice is not remembered.
    }
  }
  // Sections whose cards are all shown, where only the first few are to begin with.
  const [whole, setWhole] = useState<string[]>([])

  const load = useCallback(
    () =>
      api
        .get<Screen>('/todo')
        .then((res) => {
          setData(res.data)
          setFailed('')
        })
        .catch(() => setFailed('The list could not be loaded. Check the internet connection.')),
    [],
  )
  const loadGiven = useCallback(() => api.get<Task[]>('/tasks/given').then((res) => setGiven(res.data)).catch(() => undefined), [])

  // The waiting work changes as others work, so the screen looks again every two minutes while it is open.
  useEffect(() => {
    void load()
    const timer = window.setInterval(load, 2 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [load])
  // Every notice is about a task or about work listed here, so whatever arrives, the screen looks again at once.
  // Only the lists are read again: what is being typed, and the line opened, stay as they are.
  useNotice('any', load)
  useEffect(() => {
    if (view === 'given') void loadGiven()
  }, [view, loadGiven])
  useEffect(() => {
    if (forOthers && people === null) api.get<(Person & { role: string })[]>('/tasks/people').then((res) => setPeople(res.data)).catch(() => setPeople([]))
  }, [forOthers, people])

  const after = async () => {
    await load()
    if (view === 'given' || given) await loadGiven()
    todoChanged()
  }
  const run = async (request: Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await request
      await after()
      return true
    } catch (err) {
      setError(Object.values(fieldErrors(err))[0] ?? 'That was not saved. Please try again.')
      return false
    } finally {
      setBusy(false)
    }
  }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (forOthers && editing === null && chosen.length === 0) {
      setError('Choose who the task is for.')
      return
    }
    const body = { title: draft.title, notes: draft.notes || null, due_on: draft.due_on || null, important: draft.important, repeats: draft.repeats }
    const ok = await run(editing !== null ? api.put(`/tasks/${editing}`, body) : api.post('/tasks', { ...body, ...(forOthers ? { for: chosen } : {}) }))
    if (ok) {
      setDraft(blank)
      setEditing(null)
      setChosen([])
      setWriting(false)
    }
  }
  const edit = (t: Task) => {
    setEditing(t.id)
    setForOthers(false)
    setDraft({ title: t.title, notes: t.notes ?? '', due_on: t.due_on ?? '', important: t.important, repeats: t.repeats })
    setError('')
    setWriting(true)
  }
  const write = () => {
    setEditing(null)
    setDraft(blank)
    setForOthers(view === 'given')
    setChosen([])
    setError('')
    setWriting(true)
  }
  const stopWriting = () => {
    setWriting(false)
    setEditing(null)
    setDraft(blank)
    setChosen([])
  }

  if (!data) return <p className={failed ? 'form-error' : 'loading'}>{failed || 'Loading your list…'}</p>

  const mayChange = (t: Task) => t.created_by === user?.id || user?.role === 'admin'
  const late = data.tasks.filter((t) => t.due_on && t.due_on < data.today)
  const todays = data.tasks.filter((t) => t.due_on === data.today)
  const coming = data.tasks.filter((t) => t.due_on && t.due_on > data.today)
  const someday = data.tasks.filter((t) => !t.due_on)
  const waiting = data.waiting.reduce((sum, s) => sum + s.items.length, 0)
  /** How many cards a kind of waiting work makes: one for each record, one for the rest, or one for its screen. */
  const cardsIn = (item: Item) => (item.rows.length === 0 ? 1 : item.rows.length + ((item.more ?? 0) > 0 ? 1 : 0))
  const records = data.waiting.reduce((sum, s) => sum + s.items.reduce((n, item) => n + cardsIn(item), 0), 0)
  // A part that has since emptied (its work was done) shows everything again.
  const shownPart = part === 'tasks' ? (data.tasks.length > 0 ? part : '') : data.waiting.some((s) => s.key === part) ? part : ''

  const taskLine = (t: Task) => {
    const when = due(t, data.today)
    return (
      <li key={t.id} className={t.important ? 'important' : ''}>
        <button type="button" className="todo-tick" disabled={busy} onClick={() => void run(api.post(`/tasks/${t.id}/done`))} aria-label={`Mark "${t.title}" as done`} title="Mark as done" />
        <span className="todo-what">
          <strong>{t.title}</strong>
          {t.important && <span className="pill owed">Important</span>}
          {t.notes && <small className="todo-notes">{t.notes}</small>}
          <small className="muted">
            {when && <span className={when.late ? 'late' : ''}>{when.text}</span>}
            {t.repeats !== 'none' && <span>Repeats {REPEAT_WORD[t.repeats]}</span>}
            {t.giver && t.giver.id !== t.assigned_to && <span>From {t.giver.name}</span>}
          </small>
        </span>
        {mayChange(t) && (
          <span className="todo-acts">
            <button type="button" className="link" onClick={() => edit(t)}>
              Change
            </button>
            <button type="button" className="link danger" disabled={busy} onClick={async () => (await ask({ title: `Remove "${t.title}" from the list?`, body: t.repeats !== 'none' ? 'It will stop repeating.' : undefined, yes: 'Remove the task', no: 'Keep it', danger: true })) && void run(api.delete(`/tasks/${t.id}`))}>
              Remove
            </button>
          </span>
        )}
      </li>
    )
  }
  const group = (label: string, tasks: Task[], tone = '') =>
    tasks.length > 0 && (
      <>
        <h3 className={tone}>
          {label} <span className="todo-n">{tasks.length}</span>
        </h3>
        <ul className={look === 'rows' ? 'todo-list todo-lines' : 'todo-cards todo-list'}>{tasks.map(taskLine)}</ul>
      </>
    )

  /** One card for one record: pressing it opens that record, where the work is done. */
  const card = (item: Item, key: string, row: { text: string; detail: string | null; to: string | null }) => {
    const inside = (
      <>
        <span className="todo-card-kind">{item.label}</span>
        <strong>{row.text}</strong>
        {row.detail && <small className="muted">{row.detail}</small>}
        {row.to && <span className="todo-card-go">Open ›</span>}
      </>
    )
    return (
      <li key={key} className={`todo-card${item.urgent ? ' urgent' : ''}`}>
        {row.to ? <Link to={row.to}>{inside}</Link> : <div>{inside}</div>}
      </li>
    )
  }
  /**
   * The cards for one kind of waiting work: a card per record; a kind counted but not listed is one card for its screen.
   * The rows the server left out end in one card for the screen, saying how many: never the count less the rows, as one
   * row may hold several of what is counted (the medicines of one patient).
   */
  const cards = (item: Item) => {
    if (item.rows.length === 0) return [card(item, item.key, { text: `${item.count} waiting`, detail: item.help, to: item.to })]
    const more = item.more ?? 0
    return [
      ...item.rows.map((row, i) => card(item, `${item.key}.${i}`, row)),
      ...(more > 0 ? [card(item, `${item.key}.more`, { text: `and ${more} more`, detail: 'On the screen where this is done.', to: item.to })] : []),
    ]
  }

  return (
    <div className="todo">
      {/* The page's own bar, as on every screen: whose list, which part of it, rows or cards, and the one way to add. */}
      <PageBar>
        <h1>To do</h1>
        <span className="muted todo-day">{longDate(data.today)}</span>
        {data.can_give && (
          <div className="tabs flush">
            <button type="button" className={view === 'mine' ? 'active' : ''} onClick={() => setView('mine')}>
              My list <span>{data.tasks.length + waiting}</span>
            </button>
            <button type="button" className={view === 'given' ? 'active' : ''} onClick={() => setView('given')}>
              Given to others
            </button>
          </div>
        )}
        {view === 'mine' && (
          <>
            <div className={`tabs flush todo-parts${signs ? ' status-icons' : ''}`} role="group" aria-label="Part of the list">
              <button type="button" className={shownPart === '' ? 'active' : ''} onClick={() => setPart('')} aria-label={signs ? `All ${data.tasks.length + records}` : undefined} title={signs ? 'All' : undefined}>
                {signs ? <Icon name="list" size={16} /> : 'All'} <span>{data.tasks.length + records}</span>
              </button>
              {data.tasks.length > 0 && (
                <button type="button" className={shownPart === 'tasks' ? 'active' : ''} onClick={() => setPart('tasks')} aria-label={signs ? `My tasks ${data.tasks.length}` : undefined} title={signs ? 'My tasks' : undefined}>
                  {signs ? <Icon name="tasks" size={16} /> : 'My tasks'}{' '}
                  <span className={late.length + todays.length > 0 ? 'hot' : ''} title={late.length + todays.length > 0 ? `${late.length + todays.length} due today or late` : undefined}>
                    {data.tasks.length}
                  </span>
                </button>
              )}
              {data.waiting.map((section) => {
                const count = section.items.reduce((sum, item) => sum + cardsIn(item), 0)
                return (
                  <button key={section.key} type="button" className={shownPart === section.key ? 'active' : ''} onClick={() => setPart(section.key)} aria-label={signs ? `${section.label} ${count}` : undefined} title={signs ? section.label : undefined}>
                    {signs ? <Icon name={PART_SIGN[section.key] ?? 'paper'} size={16} /> : section.label} <span className={section.items.some((item) => item.urgent) ? 'hot' : ''}>{count}</span>
                  </button>
                )
              })}
            </div>
            <div className={`tabs flush todo-look${signs ? ' status-icons' : ''}`} role="group" aria-label="Show the waiting work as">
              <button type="button" className={look === 'rows' ? 'active' : ''} aria-pressed={look === 'rows'} onClick={() => chooseLook('rows')} aria-label={signs ? 'List' : undefined} title={signs ? 'List: one line each' : undefined}>
                {signs ? <Icon name="rows" size={16} /> : 'List'}
              </button>
              <button type="button" className={look === 'cards' ? 'active' : ''} aria-pressed={look === 'cards'} onClick={() => chooseLook('cards')} aria-label={signs ? 'Cards' : undefined} title={signs ? 'Cards' : undefined}>
                {signs ? <Icon name="cards" size={16} /> : 'Cards'}
              </button>
            </div>
          </>
        )}
        <span className="grow" />
        <BarTool icon="refresh" label="Refresh" title="look at the records again now (the list also looks again by itself every two minutes)" onClick={() => void load()} />
        <BarTool icon="plus" label="Add task" primary onClick={write} />
      </PageBar>
      {failed && <p className="form-error">{failed}</p>}

      <section className="card">
          {writing && (
            <Popup
              title={editing !== null ? 'Change the task' : 'New task'}
              noClose
              onClose={stopWriting}
              onSubmit={save}
              foot={
                <>
                  <button type="button" className="btn ghost" onClick={stopWriting}>
                    Cancel
                  </button>
                  <button className="btn primary" disabled={busy || draft.title.trim().length < 2}>
                    {editing !== null ? 'Save the change' : forOthers ? 'Give the task' : 'Add to my list'}
                  </button>
                </>
              }
            >
              <div className="todo-add">
                <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder={editing !== null ? 'The task' : 'Write a task: ring the oxygen supplier, check the crash cart…'} aria-label="Task" maxLength={255} required />
                <div className="todo-add-row">
                  <label className="field">
                    <span className="field-label">Due</span>
                    <input type="date" value={draft.due_on} onChange={(e) => setDraft({ ...draft, due_on: e.target.value })} />
                  </label>
                  <label className="field">
                    <span className="field-label">How often</span>
                    <select value={draft.repeats} onChange={(e) => setDraft({ ...draft, repeats: e.target.value as Task['repeats'] })}>
                      {REPEATS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="check flush">
                    <input type="checkbox" checked={draft.important} onChange={(e) => setDraft({ ...draft, important: e.target.checked })} />
                    Important
                  </label>
                </div>
                <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="A note, if it needs one (optional)" aria-label="Note" maxLength={2000} />
                {data.can_give && editing === null && (
                  <div className="todo-for">
                    <div className="tabs">
                      <button type="button" className={forOthers ? '' : 'active'} onClick={() => setForOthers(false)}>
                        For me
                      </button>
                      <button type="button" className={forOthers ? 'active' : ''} onClick={() => setForOthers(true)}>
                        For others
                      </button>
                    </div>
                    {forOthers && (
                      <div className="todo-people">
                        {people === null && <span className="muted">Loading the staff list…</span>}
                        {people?.map((p) => (
                          <label key={p.id} className={chosen.includes(p.id) ? 'on' : ''}>
                            <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.id] : chosen.filter((id) => id !== p.id))} />
                            {p.name} <small className="muted">{p.role}</small>
                          </label>
                        ))}
                      </div>
                    )}
                    {forOthers && <small className="muted">Each person chosen gets the task on their own list, and ticks off their own.</small>}
                  </div>
                )}
                {error && <p className="form-error">{error}</p>}
              </div>
            </Popup>
          )}

          {view === 'mine' && (
            <>
              {data.tasks.length > 0 && (shownPart === '' || shownPart === 'tasks') && (
                <div className="todo-section">
                  <h2 className="todo-part">Your tasks</h2>
                  {group('Late', late, 'late')}
                  {group('Today', todays)}
                  {group('Coming up', coming)}
                  {group('Any time', someday)}
                </div>
              )}

              {shownPart !== 'tasks' && (
                <div className="todo-section">
                  <h2 className="todo-part">Waiting for you</h2>
                  <p className="muted small">Read from the hospital’s records. Each line opens the record it is about, and goes away by itself once the work is done.</p>
                  {data.waiting.length === 0 && <p className="todo-clear">Nothing is waiting for you right now.</p>}
                  {data.waiting
                    .filter((section) => shownPart === '' || shownPart === section.key)
                    .map((section) => {
                      const all = section.items.flatMap(cards)
                      // Cards are tall: a long section starts with its first few. Rows are short and are all shown.
                      const cut = look === 'cards' && all.length > CARDS_FIRST && !whole.includes(section.key)
                      return (
                        <div key={section.key} className="todo-group">
                          <h3>
                            {section.label} <span className="todo-n">{all.length}</span>
                          </h3>
                          <ul className={look === 'rows' ? 'todo-cards as-rows' : 'todo-cards'}>{cut ? all.slice(0, CARDS_FIRST) : all}</ul>
                          {cut && (
                            <button type="button" className="link todo-all" onClick={() => setWhole([...whole, section.key])}>
                              Show all {all.length} in {section.label}
                            </button>
                          )}
                        </div>
                      )
                    })}
                </div>
              )}

              {data.done.length > 0 && (shownPart === '' || shownPart === 'tasks') && (
                <details className="todo-done">
                  <summary>Tasks done in the last 7 days ({data.done.length})</summary>
                  <ul className="todo-list done">
                    {data.done.map((t) => (
                      <li key={t.id}>
                        <span className="todo-tick on" aria-hidden="true" />
                        <span className="todo-what">
                          <strong>{t.title}</strong>
                          <small className="muted">
                            <span>Done {t.done_at ? stamp(t.done_at) : ''}</span>
                            {t.done_note && <span>{t.done_note}</span>}
                          </small>
                        </span>
                        <span className="todo-acts">
                          <button type="button" className="link" disabled={busy} onClick={() => void run(api.post(`/tasks/${t.id}/reopen`))}>
                            Not done
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
          {view === 'given' && (
            <>
              {given === null && <p className="loading">Loading…</p>}
              {given?.length === 0 && <p className="todo-clear">You have not given anyone a task yet. Press “+ Add task” and choose who it is for.</p>}
              {given && given.length > 0 && (
                <ul className="todo-cards todo-list given">
                  {given.map((t) => {
                    const when = due(t, data.today)
                    return (
                      <li key={t.id} className={t.done_at ? 'finished' : ''}>
                        <span className={t.done_at ? 'todo-tick on' : 'todo-tick idle'} aria-hidden="true" />
                        <span className="todo-what">
                          <strong>{t.title}</strong>
                          {t.important && !t.done_at && <span className="pill owed">Important</span>}
                          <small className="muted">
                            <span>For {t.assignee?.name ?? 'someone'}</span>
                            {t.done_at ? <span className="ok">Done {stamp(t.done_at)}{t.finisher && t.finisher.id !== t.assigned_to ? ` by ${t.finisher.name}` : ''}</span> : when && <span className={when.late ? 'late' : ''}>{when.text}</span>}
                            {!t.done_at && !when && <span>No day set</span>}
                            {t.repeats !== 'none' && <span>Repeats {REPEAT_WORD[t.repeats]}</span>}
                            {t.done_note && <span>{t.done_note}</span>}
                          </small>
                        </span>
                        {!t.done_at && (
                          <span className="todo-acts">
                            <button type="button" className="link" onClick={() => edit(t)}>
                              Change
                            </button>
                            <button type="button" className="link danger" disabled={busy} onClick={async () => (await ask({ title: `Withdraw "${t.title}" from ${t.assignee?.name ?? 'this person'}?`, yes: 'Withdraw the task', danger: true })) && void run(api.delete(`/tasks/${t.id}`))}>
                              Withdraw
                            </button>
                          </span>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          )}
      </section>
    </div>
  )
}
