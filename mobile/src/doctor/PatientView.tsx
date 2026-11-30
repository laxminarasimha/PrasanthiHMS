import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { api, ApiError, isoDate, niceDate, niceTime, onWard, type BedsideVital, type HandoverChoices, type HealthSummary, type PastVisit, type StaffUser, type Trends, type WardNote } from '../api'
import { colors, space } from '../theme'
import { Button, Card, Choice, Empty, Field, Loading, Notice, Screen, text } from '../ui'

export type PatientRef = { id: number; uhid: string; name: string; title?: string | null; gender: string; age_label: string }

/** What a doctor wants at a glance before seeing someone: lasting health facts, recent visits, recent results. */
const KINDS: [string, string][] = [['condition', 'Condition'], ['medication', 'Regular medicine'], ['surgery', 'Surgery'], ['family', 'Family history'], ['habit', 'Habit'], ['immunisation', 'Vaccine']]

const two = (n: number) => String(n).padStart(2, '0')
/** "2026-11-30 19:40" on the server's clock, from the time it gave and how long ago it gave it. */
const stampOf = (ms: number) => {
  const d = new Date(ms)
  return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
}
const msOf = (stamp: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(stamp)
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : NaN
}

/**
 * Each reading's latest, never only the newest row: a sugar round or a BP check alone must not hide the last
 * temperature, and a meter's HI or LO is the latest sugar (shown red), not an empty box.
 */
function latestReadings(vitals: BedsideVital[]): { label: string; value: string; at: string; alarm: boolean }[] {
  const newest = (has: (v: BedsideVital) => boolean) => vitals.find(has)
  const shown: { label: string; row: BedsideVital | undefined; value: (v: BedsideVital) => string; alarm?: (v: BedsideVital) => boolean }[] = [
    { label: 'Temp', row: newest((v) => v.temperature_f != null), value: (v) => `${v.temperature_f}°F` },
    { label: 'Pulse', row: newest((v) => v.pulse != null), value: (v) => String(v.pulse) },
    { label: 'BP', row: newest((v) => v.bp_systolic != null && v.bp_diastolic != null), value: (v) => `${v.bp_systolic}/${v.bp_diastolic}` },
    { label: 'SpO₂', row: newest((v) => v.spo2 != null), value: (v) => `${v.spo2}%` },
    { label: 'Resp', row: newest((v) => v.resp_rate != null), value: (v) => String(v.resp_rate) },
    { label: 'Sugar', row: newest((v) => v.blood_sugar != null || Boolean(v.blood_sugar_mark)), value: (v) => (v.blood_sugar_mark ? `${v.blood_sugar_mark} on the meter` : `${v.blood_sugar} mg/dL`), alarm: (v) => Boolean(v.blood_sugar_mark) },
    { label: 'Pain', row: newest((v) => v.pain_score != null), value: (v) => (v.pain_scale === 'flacc' ? `FLACC ${v.pain_score}` : `${v.pain_score} / 10`) },
  ]
  return shown.flatMap((r) => (r.row ? [{ label: r.label, value: r.value(r.row), at: r.row.recorded_at, alarm: r.alarm?.(r.row) ?? false }] : []))
}

/** A tick box: a nurse's "this is my handover" or "patient fell". Tall enough for a thumb. */
function Tick({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!on)} accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={styles.tick} hitSlop={6}>
      <View style={[styles.tickBox, on && styles.tickBoxOn]}>{on ? <Text style={styles.tickMark}>✓</Text> : null}</View>
      <Text style={text.body}>{label}</Text>
    </Pressable>
  )
}

/** What a handover note says it is, on the phone's short list. */
const noteTag = (n: WardNote) => {
  const kind = n.kind === 'clinical' ? 'Doctor' : n.kind === 'nursing' ? 'Nursing' : n.kind === 'ot' ? 'Theatre' : 'Note'
  if (!n.handover_for) return kind
  return `${kind} · handover${n.taken_at ? `, taken${n.taker ? ` by ${n.taker.name}` : ''}` : ', not taken yet'}`
}

export function PatientView({ patient, admissionId, subtitle, onBack, canWrite, onStartVisit, user }: { patient: PatientRef; admissionId?: number; subtitle?: string; onBack: () => void; /** May add to the health summary. */ canWrite?: boolean; /** Opens a visit pad for this patient today. */ onStartVisit?: (appointmentId: number) => void; /** Who is signed in: a nurse on the ward writes nursing notes and gives handovers. */ user?: StaffUser }) {
  const [health, setHealth] = useState<HealthSummary | null>(null)
  const [visits, setVisits] = useState<PastVisit[] | null>(null)
  const [trends, setTrends] = useState<Trends | null>(null)
  const [vitals, setVitals] = useState<BedsideVital[] | null>(null)
  // The server's clock, from the chart it sent and when it came: a fall "at the note's time" is the server's time.
  const [clock, setClock] = useState<{ now: string; at: number } | null>(null)
  const [notes, setNotes] = useState<WardNote[] | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const ward = onWard(user)
  const [handover, setHandover] = useState(false)
  const [choices, setChoices] = useState<HandoverChoices | null>(null)
  const [fell, setFell] = useState(false)
  const [fallWhen, setFallWhen] = useState<'note' | 'other' | ''>('')
  const [fallDay, setFallDay] = useState<'today' | 'yesterday'>('today')
  const [fallTime, setFallTime] = useState('')
  const [adding, setAdding] = useState(false)
  const [item, setItem] = useState({ kind: 'condition', title: '', since: '' })
  const [healthMessage, setHealthMessage] = useState('')
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState('')

  const addItem = async () => {
    setSaving(true)
    setHealthMessage('')
    try {
      await api.post(`/patients/${patient.id}/health`, { kind: item.kind, title: item.title.trim(), since: item.since.trim() || null })
      setHealth(await api.get<HealthSummary>(`/patients/${patient.id}/health`))
      setItem({ kind: item.kind, title: '', since: '' })
      setAdding(false)
    } catch (e) {
      setHealthMessage((e as ApiError).message)
    } finally {
      setSaving(false)
    }
  }

  const startVisit = async () => {
    setStarting(true)
    setStartError('')
    try {
      const made = await api.post<{ id: number }>('/doctor/visits', { patient_id: patient.id })
      onStartVisit?.(made.id)
    } catch (e) {
      setStartError((e as ApiError).message)
      setStarting(false)
    }
  }
  const [noteMessage, setNoteMessage] = useState<{ text: string; kind: 'ok' | 'error' }>({ text: '', kind: 'ok' })

  /** The server's time now, by the chart's clock; the phone's own clock only when the chart could not be read. */
  const serverNow = () => (clock ? stampOf(msOf(clock.now) + (Date.now() - clock.at)) : `${isoDate(new Date())} ${two(new Date().getHours())}:${two(new Date().getMinutes())}`)
  /** The fall's time as the nurse gave it: the note's own (the server's now), or a time today or yesterday; never guessed. */
  const fallAt = (): string | null => {
    if (fallWhen === 'note') return serverNow()
    const m = /^(\d{1,2})[:.](\d{2})$/.exec(fallTime.trim())
    if (fallWhen !== 'other' || !m || Number(m[1]) > 23 || Number(m[2]) > 59) return null
    const today = serverNow().slice(0, 10)
    const day = fallDay === 'today' ? today : stampOf(msOf(`${today} 00:00`) - 86400000).slice(0, 10)
    return `${day} ${two(Number(m[1]))}:${m[2]}`
  }

  /**
   * Saves the note: a nurse on the ward writes a nursing note, which may be her handover and may record a fall; anyone
   * else a doctor's note. No time is sent: the server stamps the note with its own clock, as a phone's may be wrong.
   */
  const saveNote = async (kind?: 'shift' | 'move') => {
    const body: Record<string, unknown> = { kind: ward ? 'nursing' : 'clinical', body: note.trim() }
    if (ward && handover) {
      body.handover = true
      if (kind) body.handover_kind = kind
    }
    if (ward && fell) {
      const at = fallAt()
      if (!at) {
        setNoteMessage({ text: 'Say when the patient fell: at the note’s time, or the time it happened (for example 02:40).', kind: 'error' })
        return
      }
      body.fell = true
      body.fell_at = at
    }
    setSaving(true)
    try {
      setNotes(await api.post<WardNote[]>(`/ipd/admissions/${admissionId}/notes`, body))
      setNote('')
      setHandover(false)
      setChoices(null)
      setFell(false)
      setFallWhen('')
      setFallTime('')
      setNoteMessage({ text: 'The note is saved to the case sheet.', kind: 'ok' })
    } catch (e) {
      const err = e as ApiError
      const offered = (err.body as { choices?: HandoverChoices } | null)?.choices
      if (err.status === 422 && offered) setChoices(offered)
      setNoteMessage({ text: err.message, kind: 'error' })
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    api.get<HealthSummary>(`/patients/${patient.id}/health`).then(setHealth).catch(() => setHealth({ allergies: null, sections: [] }))
    api.get<PastVisit[]>(`/patients/${patient.id}/consultations`).then(setVisits).catch(() => setVisits([]))
    api.get<Trends>(`/patients/${patient.id}/trends`).then(setTrends).catch(() => setTrends({ tests: [] }))
    if (admissionId) {
      api
        .get<{ vitals: BedsideVital[]; now?: string }>(`/ipd/admissions/${admissionId}/chart`)
        .then((c) => {
          setVitals(c.vitals)
          if (c.now) setClock({ now: c.now, at: Date.now() })
        })
        .catch(() => setVitals([]))
      api.get<WardNote[]>(`/ipd/admissions/${admissionId}/notes`).then(setNotes).catch(() => setNotes([]))
    }
  }, [patient.id, admissionId])

  const filled = health?.sections.filter((s) => s.items.some((i) => i.is_active)) ?? []
  const readings = vitals ? latestReadings(vitals) : []
  const sameTime = readings.length > 0 && readings.every((r) => r.at === readings[0].at)

  return (
    <Screen title={`${patient.title ? `${patient.title} ` : ''}${patient.name}`} subtitle={`${patient.age_label} / ${patient.gender.charAt(0).toUpperCase()} · ${patient.uhid}${subtitle ? ` · ${subtitle}` : ''}`} onBack={onBack}>
      {health?.allergies ? (
        <View style={styles.allergy} accessibilityRole="alert">
          <Text style={styles.allergyText}>Allergic to {health.allergies}</Text>
        </View>
      ) : null}

      {onStartVisit && !admissionId ? (
        <>
          <Button label="Start a visit now" onPress={startVisit} busy={starting} />
          <Notice text={startError} />
        </>
      ) : null}

      {admissionId ? (
        <Card>
          <Text style={text.h2}>Latest observations</Text>
          {!vitals && <Loading />}
          {vitals && readings.length === 0 && <Text style={text.muted}>None recorded yet.</Text>}
          {readings.length > 0 && (
            <>
              {/* Each reading's latest, with its time when they were not all taken together. */}
              {readings.map((r) => (
                <View key={r.label} style={styles.reading}>
                  <Text style={[text.body, { flex: 1 }]}>
                    {r.label} <Text style={[text.strong, r.alarm ? { color: colors.danger } : null]}>{r.value}</Text>
                  </Text>
                  {!sameTime && <Text style={text.muted}>{niceDate(r.at).split(', ')[1]} {niceTime(r.at)}</Text>}
                </View>
              ))}
              <Text style={text.muted}>
                {sameTime ? `${niceDate(readings[0].at)} at ${niceTime(readings[0].at)} · ` : ''}
                {vitals!.length} set{vitals!.length === 1 ? '' : 's'} recorded
              </Text>
            </>
          )}
        </Card>
      ) : null}

      {admissionId ? (
        <Card>
          <Text style={text.h2}>{ward ? 'Nursing notes' : 'Round notes'}</Text>
          <Field
            label={ward ? (handover ? 'Your handover note' : 'Add a nursing note') : 'Add a note from this round'}
            value={note}
            onChangeText={setNote}
            multiline
            placeholder={ward ? 'Condition, care given, what the next nurse must do' : 'Condition, plan, orders to follow'}
            style={{ minHeight: handover ? 140 : 88, paddingTop: 12, textAlignVertical: 'top' }}
          />
          {ward && (
            <View style={styles.ticks}>
              <Tick
                label="This is my handover"
                on={handover}
                onChange={(on) => {
                  setHandover(on)
                  setChoices(null)
                }}
              />
              <Tick label="Patient fell" on={fell} onChange={setFell} />
            </View>
          )}
          {ward && fell && (
            <>
              <Choice
                label="When the patient fell"
                value={fallWhen}
                onChange={setFallWhen}
                options={[
                  { value: 'note', label: 'At the note’s time' },
                  { value: 'other', label: 'Another time' },
                ]}
              />
              {fallWhen === 'other' && (
                <>
                  <Choice
                    value={fallDay}
                    onChange={setFallDay}
                    options={[
                      { value: 'today', label: 'Today' },
                      { value: 'yesterday', label: 'Yesterday' },
                    ]}
                  />
                  <Field label="Time of the fall (24-hour)" value={fallTime} onChangeText={setFallTime} placeholder="02:40" keyboardType="numbers-and-punctuation" />
                </>
              )}
            </>
          )}
          <Notice text={noteMessage.text} kind={noteMessage.kind} />
          {choices ? (
            <>
              <Button label={choices.shift} kind="ghost" onPress={() => void saveNote('shift')} busy={saving} />
              <Button label={choices.move} kind="ghost" onPress={() => void saveNote('move')} busy={saving} />
            </>
          ) : (
            <Button label={ward && handover ? 'Save my handover' : 'Save note'} onPress={() => void saveNote()} busy={saving} disabled={note.trim().length < 2} />
          )}
          {!notes && <Loading />}
          {/* The three latest, newest first, whichever order they arrive in. */}
          {[...(notes ?? [])]
            .filter((n) => n.body)
            .sort((a, b) => b.noted_at.localeCompare(a.noted_at))
            .slice(0, 3)
            .map((n) => (
              <View key={n.id} style={styles.visit}>
                <Text style={text.muted}>
                  {niceDate(n.noted_at)} {niceTime(n.noted_at)}
                  {n.author ? ` · ${n.author.name}` : ''} · {noteTag(n)}
                </Text>
                {n.fell_at ? <Text style={[text.muted, { color: colors.danger }]}>Patient fell at {niceTime(n.fell_at)}</Text> : null}
                <Text style={text.body}>{n.body}</Text>
              </View>
            ))}
        </Card>
      ) : null}

      <Card>
        <Text style={text.h2}>Health summary</Text>
        {!health && <Loading />}
        {health && filled.length === 0 && <Text style={text.muted}>Nothing recorded yet.</Text>}
        {filled.map((s) => (
          <View key={s.kind} style={{ gap: 2 }}>
            <Text style={styles.label}>{s.label}</Text>
            {s.items.filter((i) => i.is_active).map((i) => (
              <Text key={i.id} style={text.body}>
                {i.title}
                {i.since ? <Text style={text.muted}> · {i.since}</Text> : null}
                {i.detail ? <Text style={text.muted}> · {i.detail}</Text> : null}
              </Text>
            ))}
          </View>
        ))}
        {canWrite &&
          (adding ? (
            <>
              <Choice value={item.kind} onChange={(kind) => setItem({ ...item, kind })} options={KINDS.map(([value, label]) => ({ value, label }))} />
              <Field label="What to add" value={item.title} onChangeText={(title) => setItem({ ...item, title })} placeholder="Type 2 diabetes, Metformin 500, Appendicectomy" />
              <Field label="Since (optional)" value={item.since} onChangeText={(since) => setItem({ ...item, since })} placeholder="2019, or 5 years" />
              <Notice text={healthMessage} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <Button label="Cancel" kind="ghost" onPress={() => setAdding(false)} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button label="Add" onPress={addItem} busy={saving} disabled={item.title.trim().length < 2} />
                </View>
              </View>
            </>
          ) : (
            <Button label="+ Add to the health summary" kind="ghost" small onPress={() => setAdding(true)} />
          ))}
      </Card>

      <Card>
        <Text style={text.h2}>Recent visits</Text>
        {!visits && <Loading />}
        {visits?.length === 0 && <Text style={text.muted}>No finished visits yet.</Text>}
        {visits?.slice(0, 5).map((v) => (
          <View key={v.id} style={styles.visit}>
            <Text style={text.strong}>{v.completed_at ? niceDate(v.completed_at) : 'Visit'}</Text>
            <Text style={text.body}>{v.diagnosis?.split('\n')[0] || 'No diagnosis noted'}</Text>
            {v.medicines.length > 0 && <Text style={text.muted}>{v.medicines.map((m) => [m.medicine, m.frequency, m.duration].filter(Boolean).join(' ')).join('; ')}</Text>}
            {v.bp_systolic ? <Text style={text.muted}>BP {v.bp_systolic}/{v.bp_diastolic}{v.weight_kg ? ` · ${v.weight_kg} kg` : ''}</Text> : null}
          </View>
        ))}
      </Card>

      <Card>
        <Text style={text.h2}>Lab results</Text>
        {!trends && <Loading />}
        {trends?.tests.length === 0 && <Empty text="No lab results reported yet." />}
        {trends?.tests.map((t) => {
          const points = t.points.slice(-3)
          const last = points[points.length - 1]
          return (
            <View key={`${t.test}|${t.parameter}`} style={styles.result}>
              <View style={{ flex: 1 }}>
                <Text style={text.body}>{t.parameter}</Text>
                <Text style={text.muted}>
                  {points.length > 1 ? `${points.slice(0, -1).map((p) => p.value).join(' → ')} → ` : ''}
                  {niceDate(last.date)}
                </Text>
              </View>
              <Text style={[text.strong, last.flag ? { color: colors.danger } : null]}>
                {last.value} {t.unit ?? ''}
                {last.flag === 'high' ? ' ▲' : last.flag === 'low' ? ' ▼' : ''}
              </Text>
            </View>
          )
        })}
      </Card>
      <Text style={[text.muted, { textAlign: 'center' }]}>To write notes and prescribe, open the patient's visit pad from Today, or start a visit above.</Text>
    </Screen>
  )
}

const styles = StyleSheet.create({
  allergy: { backgroundColor: colors.dangerSoft, borderRadius: 10, padding: space.md, borderWidth: 1, borderColor: colors.danger },
  allergyText: { color: colors.danger, fontWeight: '700', fontSize: 15 },
  label: { fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.4, marginTop: 4 },
  visit: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm, gap: 2 },
  reading: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm },
  ticks: { gap: space.xs },
  tick: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 44 },
  tickBox: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: colors.brand, alignItems: 'center', justifyContent: 'center' },
  tickBoxOn: { backgroundColor: colors.brand },
  tickMark: { color: '#fff', fontSize: 15, fontWeight: '700' },
  result: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: space.sm },
})
