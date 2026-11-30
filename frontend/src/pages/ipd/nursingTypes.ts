/**
 * The nursing chart (stage 3 of the case sheet) as the server sends it: the contract between the backend and every
 * screen and print of rounds (TPR, intake and output, pain), the IV and diabetic charts, the fall-risk score, the
 * nursing notes and handovers, and the Ward view's nursing lines. Times are the server's local time as
 * "YYYY-MM-DD HH:mm", dates "YYYY-MM-DD", clock times "HH:mm"; every one is parsed by hand, never by the device's
 * clock. Read only for every part: what one needs that is missing is asked of the lead, never added beside it.
 *
 * Every field a server one release behind may not send is optional. Nothing here works out what is due, or any dose,
 * rate or volume: the server does, and screens only show it and move it forward by the clock at the times it gave.
 */

import type { Admission, AdmissionNote, HandoverKind } from '../../types'
import type { BedsideChart, Sent } from './marGrid'
import type { MarWho } from './marTypes'

/** Who wrote or recorded something: the same shape everywhere on the chart. */
export type Who = MarWho

/** The booklet's intake and output columns: IV (IV fluid, blood, finished bottles), Oral/RT, Output (urine), Others. */
export type IoColumn = 'iv' | 'oral_rt' | 'output' | 'others'
export const IO_COLUMNS: IoColumn[] = ['iv', 'oral_rt', 'output', 'others']

/** nrs: the 0-10 numeric rating; flacc: the five FLACC items, whose sum the server works out. */
export type PainScale = 'nrs' | 'flacc'
export type FlaccItem = 'face' | 'legs' | 'activity' | 'cry' | 'consolability'
export type FlaccPoints = 0 | 1 | 2
export type Flacc = Record<FlaccItem, FlaccPoints>

/** A urine strip as it reads (the owner, 30 Nov): blank means not tested, never "Nil". */
export type UrineSugar = 'Nil' | 'Trace' | '+' | '++' | '+++' | '++++'
export type UrineKetones = 'Nil' | 'Trace' | '+' | '++' | '+++'
export const URINE_SUGAR: UrineSugar[] = ['Nil', 'Trace', '+', '++', '+++', '++++']
export const URINE_KETONES: UrineKetones[] = ['Nil', 'Trace', '+', '++', '+++']

/** A sugar meter's word for a reading beyond its range, kept as the meter shows it: never a number, never graphed. */
export type SugarMark = 'HI' | 'LO'

/** What GET …/chart, …/chart/rounds, …/chart/iv, …/chart/sugar and …/chart/scores answer about a read: refused, or not reached. */
export type Look = 'ok' | 'denied' | 'failed'

// ---- Rounds: TPR, intake and output, pain (Part A) ----

/**
 * POST …/chart/round → BedsideChart (201). A round's readings, its pain and its intake and output in one entry, saved
 * together or not at all. `recorded_at` left out: the server's now. Refusals come back keyed as the body is
 * (`pulse`, `pain_detail.face`), a fluid's as `fluids.N.amount_ml` in the order sent, and a repeat of the same
 * readings or the same entry within 15 minutes as `confirm_repeat` (sent again with `confirm_repeat: true`). A typed
 * 0 is taken only on output, as Nil.
 */
export type RoundBody = {
  recorded_at?: string
  temperature_f?: number | null
  pulse?: number | null
  bp_systolic?: number | null
  bp_diastolic?: number | null
  resp_rate?: number | null
  spo2?: number | null
  pain_scale?: PainScale | null
  /** nrs only: FLACC's total is the server's. */
  pain_score?: number | null
  /** flacc only, all five. */
  pain_detail?: Flacc | null
  notes?: string | null
  /** At most 10. */
  fluids?: RoundFluid[]
  confirm_repeat?: boolean
}
export type RoundFluid = { direction: 'in' | 'out'; kind: string; amount_ml: number; notes?: string | null }

/** DELETE …/chart/rounds with the row's own entries → BedsideChart: all of them removed, or none (each own, made today, the stay open). */
export type RoundRemoval = { vital_id: number | null; fluid_ids: number[] }

/** One line of a column on the round form, as it is typed: its amount, its kind, and Nil (only by its chip; output only). */
export type RoundDraftLine = { amount_ml: string; kind: string; nil?: boolean }

/** A round's figures as they are typed (RoundFields.tsx, Part A; Part D draws them on a nursing note, without intake and output). */
export type RoundDraft = {
  temperature_f: string
  pulse: string
  bp_systolic: string
  bp_diastolic: string
  resp_rate: string
  spo2: string
  /** Each column's lines, "+ another" adding one: two drains and urine in one round. The body still sends at most 10. */
  io: Partial<Record<IoColumn, RoundDraftLine[]>>
  pain_scale: PainScale | ''
  pain_score: string
  pain_detail: Partial<Flacc>
}

export type RoundFieldsProps = {
  value: RoundDraft
  onChange: (next: RoundDraft) => void
  /** Read as `${prefix}pulse`, `${prefix}fluids.0.amount_ml` and so on. */
  errors: Record<string, string>
  prefix?: '' | 'round.'
  /** No time box here: the host draws RoundTime. A nursing note shows no intake or output. */
  show: { io: boolean; pain: boolean }
  /** The scale offered first: the one last used on the stay, else the age's (the chart's pain_scale_for_age). */
  painScale: PainScale | null
  disabled?: boolean
}

/** "Now" (the server stamps it at save) or "Taken at another time…" ("YYYY-MM-DD HH:mm"). */
export type RoundTimeValue = { now: true } | { now: false; at: string }
export type RoundTimeProps = {
  value: RoundTimeValue
  onChange: (next: RoundTimeValue) => void
  error?: string
  /**
   * In the first hour of a fluid day, its start ("YYYY-MM-DD 08:00"), offered as a chip "8:00 AM (closes the day
   * ending now)" beside Now and never chosen for the nurse. Left out on a nursing note.
   */
  closesDayAt?: string | null
}
// roundForm.ts (Part A, read only for Part D): roundBody(d: RoundDraft): Omit<RoundBody, 'recorded_at' | 'notes'>;
// hasReading(d): boolean (a note's figures need at least one reading); timeOf(t: RoundTimeValue): string | undefined.

/** An intake or output entry of a TPR row. `column` null: "Other" intake or an older kind, counted on its side, shown by name. */
export type TprFluid = { id: number; direction: 'in' | 'out'; kind: string; column: IoColumn | null; amount_ml: number; notes: string | null; dose_id: number | null }

/** One row of the TPR and intake / output chart: a round (a vitals row with any of T, P, BP, RR, SpO₂, and what was written with it). */
export type TprRow = {
  at: string
  vital_id: number | null
  bp: string | null
  pulse: number | null
  resp_rate: number | null
  temperature_f: number | null
  spo2: number | null
  io: Partial<Record<IoColumn, number>>
  other_in: number
  fluids: TprFluid[]
  pain: { scale: PainScale | null; score: number } | null
  notes: string | null
  by: Who[]
  /** Entered more than an hour after its time: shown and printed "entered 10:40". */
  late: boolean
  entered_at: string
  /** After the case's discharge time: shown and printed "after the discharge time". */
  after_discharge: boolean
  /** This login may remove the row's own entries now: its own, made today, the stay open, nothing linked to them. */
  removable: boolean
}

/** A finished or running bottle that a fluid day's intake leaves out, said under the day's total. */
export type NotCounted = {
  dose_id: number
  order_id: number
  title: string
  /** not_added: finished, not added to the intake (offered "Add"); no_volume: finished with no volume; running: still running at the day's end. */
  why: 'not_added' | 'no_volume' | 'running'
  /** When it finished, or (running) when it started. */
  at: string
  volume_ml: number | null
  /** Running at the day's end only: when it finished since (null while it still runs), and whether it went on the intake. */
  ended_at?: string | null
  added?: boolean
}

/** A fluid day, 8 AM to 8 AM: (start, next start], the first from admission. Two may share a date: key by `from`. */
export type TprDay = {
  date: string
  from: string
  /** A label only: the next start, the discharge, or the last entry's time so far. */
  to: string
  whole: boolean
  rows: TprRow[]
  totals: { iv: number; oral_rt: number; other_in: number; intake: number; output: number; others: number; out: number; balance: number }
  not_counted: NotCounted[]
}

export type PainRow = { vital_id: number; at: string; scale: PainScale | null; detail: Flacc | null; score: number; by: Who; removable: boolean }

/** GET …/chart/rounds?from&to: fluid-day dates, the whole stay when left out; uncapped. Writes nothing. */
export type Rounds = {
  day_starts: string
  columns: { key: IoColumn; label: string }[]
  /** Only the days that hold an entry, oldest first. */
  days: TprDay[]
  pain: PainRow[]
  open: boolean
  now: string
  /** How many TPR rows the answer holds. */
  count: number
}

/** A day of the chart's own fluid list (`fluid_days`): the whole stay by fluid day once the server works them so. */
export type FluidDay = {
  date: string
  in: number
  out: number
  balance: number
  from?: string
  to?: string
  whole?: boolean
  iv?: number
  oral_rt?: number
  other_in?: number
  output?: number
  others?: number
  not_counted?: NotCounted[]
}

// ---- The IV chart (Part B) ----

/** How an infusion is given: fluid, a bottle of IV fluid; drug, a medicine run in. */
export type InfusionSide = 'fluid' | 'drug'

// storeDose body += { rate?: string | null; ended_at?: string | null } (marTypes DoseBody);
// storeOrder body += { infusion?: InfusionSide | null; insulin?: boolean | null } (marTypes OrderBody).

/** POST …/chart/doses/{dose}/end → BedsideChart. Refusals on ended_at, volume_ml, kind, to_intake. */
export type EndBody = { ended_at?: string; volume_ml?: number | null; to_intake?: boolean; kind?: 'IV fluid' | 'Blood' }
/** POST …/chart/doses/{dose}/intake → BedsideChart: a finished bottle added to the intake later, once. DELETE …/end takes an end back. */
export type IntakeBody = { volume_ml: number; kind?: 'IV fluid' | 'Blood' }
/** POST …/chart/doses/{dose}/rate → BedsideChart; DELETE …/chart/doses/{dose}/rates/{rate}. Refusals on rate, changed_at. */
export type RateBody = { rate: string; changed_at?: string }
/** A running bottle's rate as it was changed. Nothing is ever worked out from a rate. */
export type RateEntry = { id: number; at: string; rate: string; by: Who; removable: boolean }

export type InfusionRow = {
  dose_id: number
  order_id: number
  title: string
  dose: string | null
  route: string | null
  instructions: string | null
  side: InfusionSide
  /** Marked insulin too: an insulin drip, its rate in ml/hr, never turned into units. */
  insulin?: boolean
  started_at: string
  started_by: Who
  /** The rate it was started at. */
  rate: string | null
  rates: RateEntry[]
  ended_at: string | null
  ended_by: Who
  volume_ml: number | null
  intake_id: number | null
  remarks: string | null
  /** The order was stopped while this ran: "Order stopped 3:10 PM by Dr Sample". */
  order_stopped?: { at: string; by: Who } | null
  /** This login may remove the start now. */
  removable: boolean
  /** By the ender, on the day the end was entered, with no intake row, or one the ender made that day (end_takes_intake). */
  end_removable: boolean
  /** Taking the end back takes its intake entry too (DELETE …/end with with_intake): asked first. */
  end_takes_intake?: boolean
  /** Ended, not linked, the case open or the bottle ended by the discharge. */
  intake_addable: boolean
}

/** GET …/chart/iv?from&to: calendar days, the whole stay when left out; uncapped. */
export type IvSheet = { rows: InfusionRow[]; open: boolean; now: string }

/** A bottle of a stopped order still running, on a Ward bed (present only when the bed has one). */
export type StoppedBottle = { dose_id: number; order_id: number; title: string; started_at: string; rate: string | null; stopped_at: string; stopped_by: string | null }

// ---- The diabetic chart (Part B) ----

/** The insulin given at a sugar round: the same rules as any dose, keyed under insulin. (insulin.dose_given …). */
export type SugarInsulinBody = {
  order_id: number
  status: 'given' | 'held' | 'refused'
  slot?: string | null
  slot_on?: string | null
  given_at?: string | null
  dose_given?: string | null
  remarks?: string | null
}

/** POST …/chart/sugar → BedsideChart (201). At least one of GRBS, its mark, urine sugar, urine ketones. `confirm_repeat` at the top level. */
export type SugarBody = {
  recorded_at?: string
  blood_sugar?: number | null
  blood_sugar_mark?: SugarMark | null
  urine_sugar?: UrineSugar | null
  urine_ketones?: UrineKetones | null
  notes?: string | null
  insulin?: SugarInsulinBody | null
  confirm_repeat?: boolean
}

/**
 * An insulin dose of a sugar reading. `group`: marked insulin by the doctor; an older dose decided at each time "not
 * marked insulin" (not_marked); or another medicine chosen at a sugar round (other), not marked insulin, its dose not
 * decided at each time.
 */
export type SugarInsulin = {
  dose_id: number
  order_id: number
  title: string
  group: 'insulin' | 'not_marked' | 'other'
  dose_given: string | null
  dose: string | null
  route: string | null
  status: 'given' | 'held' | 'refused'
  remarks: string | null
  given_by: Who
  at: string
  removable: boolean
}

/** An insulin drip running at a reading's time: "Insulin infusion running · 5 ml/hr since 10:00 PM, Sample Nurse A". */
export type SugarDrip = { dose_id: number; title: string; rate: string | null; since: string; by: Who }

/**
 * A bottle of an insulin drip (an order given as an infusion and marked insulin) running now: the rate it runs at now
 * (its last change, else the rate it was started at), since when and who set it, when it was started, and, when its
 * order was stopped while it runs, when and by whom ("take it down").
 */
export type SugarRunning = SugarDrip & { order_id: number; started_at: string; stopped_at: string | null; stopped_by: Who }

export type SugarRow = {
  at: string
  vital_id: number | null
  grbs: number | null
  grbs_mark: SugarMark | null
  urine_sugar: UrineSugar | null
  urine_ketones: UrineKetones | null
  notes?: string | null
  by: Who
  insulin: SugarInsulin[]
  drips?: SugarDrip[]
  late?: boolean
  entered_at?: string
  /** False while an insulin dose links the reading. */
  removable: boolean
}

/** Read live from the health summary, labelled with where it comes from; never stored on the stay. */
export type DmBlock = {
  /** The condition someone chose with "Use" (a pointer to it), read live; null when none is chosen or it is gone. */
  since: { item_id: number | null; title: string; since: string | null; changed_at?: string | null; changed_by?: string | null } | null
  /** Every active regular medicine of the health summary, as written. */
  home: { title: string; detail: string | null; since: string | null; changed_at?: string | null; changed_by?: string | null }[]
  /** Offered for "Use": the stay's active conditions, those naming diabetes first. */
  conditions?: { id: number; title: string; since: string | null; names_diabetes: boolean }[]
}

/** GET …/chart/sugar?from&to: calendar days, the whole stay when left out. PUT …/chart/sugar/dm { item_id } → SugarSheet. */
export type SugarSheet = {
  /** Null: this login may not read the health summary. */
  dm: DmBlock | null
  rows: SugarRow[]
  /** The insulin drips running now, read with the rows (a server one release behind sends none). */
  running?: SugarRunning[]
  open: boolean
  now: string
}

// ---- The fall-risk score, Morse (Part E) ----

export type MorseItemKey = 'falls' | 'secondary' | 'aid' | 'iv' | 'gait' | 'mental'
export type MorseBand = 'low' | 'moderate' | 'high'
/** What made a score due, filled in by the server, never asked. */
export type MorseOccasion = 'admission' | 'daily' | 'moved' | 'fall' | 'operation' | 'reopened' | 'other'

export type MorseScale = {
  items: { key: MorseItemKey; label: string; answers: { key: string; label: string; points: number }[] }[]
  bands: { key: MorseBand; from: number; to: number | null; label: string }[]
}
export type MorseScore = {
  id: number
  scored_at: string
  items: { key: MorseItemKey; answer: string; points: number }[]
  total: number
  band: MorseBand
  occasion: MorseOccasion | null
  remarks: string | null
  by: Who
  removable: boolean
}
/** GET, POST …/chart/scores; DELETE …/chart/scores/{score}. Refusals on answers.{key}, scored_at, remarks. */
export type Scores = {
  scale: MorseScale
  scores: MorseScore[]
  /** Shown under their items, never ticked. */
  hints: Partial<Record<MorseItemKey, string>>
  /** Asked once when No is chosen, the answer staying the nurse's: "A fall was recorded at 2:40 AM on 30 Nov. Answer No?" */
  confirm_no?: Partial<Record<MorseItemKey, string>>
  /** Why one is due now, "Due: moved to ICU bed 2 at 3:10 PM", or null. */
  due: { why: string; occasion: MorseOccasion } | null
  open: boolean
  now: string
}
/** All six answers, none defaulted. The occasion is the server's. */
export type ScoreBody = { scored_at?: string; answers: Record<MorseItemKey, string>; remarks?: string | null }

/** The case header's fall risk: the stay's latest Morse. */
export type FallRisk = NonNullable<Admission['fall_risk']>

// ---- Nursing notes and handovers (Part D) ----

/**
 * POST …/notes body += handover (mark it; for a shift handover, or `handover_kind` move when the bed changed in that
 * hour), fell with fell_at (asked, never filled in), and a round of figures taken now (no intake or output; errors
 * keyed round.pulse, round.confirm_repeat). With `round` and "Now", noted_at is left out and the server stamps both;
 * `round` counts as the note's content. `fell` left out means unchanged.
 */
export type NoteExtras = {
  handover?: boolean
  handover_kind?: Exclude<HandoverKind, 'other'> | null
  fell?: boolean
  fell_at?: string | null
  round?: Omit<RoundBody, 'recorded_at' | 'notes' | 'fluids'>
}
/** POST …/notes/{note}/taken: the fingerprint the screen showed (AdmissionNote.mark). A changed note answers 422 on `mark`. */
export type TakenBody = { mark: string }
/** What a handover answer may let this login do now (AdmissionNote.handover_actions), worked out by the server. */
export type HandoverAction = 'give' | 'take_back' | 'take' | 'untake'

export type NoteFigures = NonNullable<AdmissionNote['figures']>
// Deep links read by IpdNotes: ?tab=notes&note={id}, ?tab=notes&write=handover. And ?tab=charts&part=morse&assess=1.

// ---- The Ward view and To do (Part E) ----

/** The vitals line: base = the last round with T, P and R, the admission, or the reopening; N hours from settings. */
export type WardVitals = {
  /** The last round with T, P and R since the stay began or was reopened; null when there is none. */
  last_at: string | null
  /** With no round since a reopening, when the case was reopened ("since the case was reopened at 9:00 AM"). */
  reopened_at?: string | null
  by: string | null
  /** base + N: the pill "Vitals 10:10" from an hour before. */
  due_at: string
  /** base + N + 1 h: the line, and the To do row. */
  late_from: string
  /** base + 2N: urgent. */
  urgent_from: string
  /** What of T, P and R ("temperature_f") no round since the last full round (or the start) has charted, said with the latest round. */
  missing: string[]
  /** Nothing is missing, but T, P and R were never taken together since then: "not taken together since …". */
  apart?: boolean
  latest_partial?: { at: string; readings: string[] } | null
}
export type WardFallRisk = {
  band: MorseBand | null
  total: number | null
  scored_at: string | null
  by?: string | null
  due_from: string | null
  urgent_from: string | null
  occasion?: MorseOccasion | null
  /** "Not assessed since admission at 9:00 AM" / "Due again: moved to ICU bed 2 at 3:10 PM". */
  why: string | null
}
export type WardHandoverNote = {
  id: number
  kind: HandoverKind
  /** The handover it is for, or (another time, a move) the minute it was marked. */
  for: string
  given_by: Who
  given_at: string
  taken_by: Who
  taken_at: string | null
  /** Changed after it was taken. */
  changed: boolean
  /** Taken is offered from then (half an hour before, or the marking), until `until`. */
  take_from: string
  urgent_from: string
  until: string
}
/** The handover whose line is open now. */
export type WardHandover = { for: string; opens_at: string; write_until: string; urgent_from: string; until: string; written: WardHandoverNote[] }
export type WardNursing = {
  vitals: WardVitals
  fall_risk: WardFallRisk
  /** Null outside every window. */
  handover: WardHandover | null
  /**
   * This login's handover notes to take on this bed (by NursingTimes::toTake at the line's first moment, never a shift
   * note of a handover this login gave), each listed from its `for` until its `until`.
   */
  to_take: WardHandoverNote[]
  /** A fact that could not be worked out: "check by hand", never "nothing due". */
  failed: { vitals: boolean; fall_risk: boolean; handover: boolean }
}
/**
 * What GET /ipd/ward adds beside the beds for the login reading it: the shift handovers ("YYYY-MM-DD HH:mm") of which it
 * took any note, on any stay (one gone home since included). Left out when it could not be worked out.
 */
export type WardForViewer = { took?: string[] }

/** GET /ipd/nursing-times; PUT the same (fluid_day_starts may only be sent as it is: fixed in this release). */
export type NursingTimes = {
  handover_times: string[]
  handover_opens_minutes: number
  handover_write_minutes: number
  handover_take_urgent_minutes: number
  vitals_hours: number
  fall_risk_hours: number
  fall_risk_first_hours: number
  fluid_day_starts: string
}

// ---- What the chart host gives its parts ----

/** The props the chart host (IpdCharts) gives its parts: IpdIv and IpdSugar as IpdMar, and the TPR part. */
export type ChartPartProps = {
  admissionId: number
  chart: BedsideChart
  url: string
  /** How far the server's clock is from this device's: what is due goes by the server. */
  offset: number
  /** The login charts and the stay is open. */
  write: boolean
  /** The login charts, whether or not the stay is open: a bottle running at discharge can still be ended. */
  canChart: boolean
  userId?: number
  canOrder: boolean
  canTelephone: boolean
  caseDoctor: { id: number; name: string } | null
  /** Every chart write: one at a time on the host's tickets, the chart read again after a refusal. */
  send: (request: () => Promise<{ data: BedsideChart }>) => Promise<Sent>
  reload: () => Promise<Look>
  refreshMar: () => Promise<Look>
  /** The TPR part's look at …/chart/rounds, on the host's tickets (no list's answer undoes a write). */
  refreshRounds: () => Promise<Look>
  /** Resolves once no chart write is on its way: a part's own read waits for it. */
  quiet: () => Promise<void>
  /** The address named this part when the chart was opened: the part brings its form into view once (never for a tap). */
  fromLink: boolean
  /** The case header's fall risk, told after every read and write of the scores. */
  onFallRisk?: (risk: FallRisk | null) => void
}

/** The fall-risk part takes only these: its writes answer the scores, not the chart. */
export type MorsePartProps = Pick<ChartPartProps, 'admissionId' | 'url' | 'write' | 'userId' | 'fromLink' | 'onFallRisk'>
