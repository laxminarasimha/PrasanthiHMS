/**
 * The visit pad's tables, kept as the plain text they always were. A complaint with its frequency, severity, duration
 * and date is one line of the complaints; a history or an examination written a heading at a time is one line a
 * heading ("CVS: S1 S2 heard"). So what is saved, printed, kept in templates and read in past visits stays text that
 * reads well, and anything written before these tables (or typed any other way) is never lost: a line that fits no
 * heading is kept as it is.
 */

/** Between the pieces of one complaint. */
const DOT = ' · '
/** Between a complaint and how long it has lasted, as doctors write it: "Cough × 5 days". */
const TIMES = ' × '

export type Complaint = { name: string; frequency: string; severity: string; duration: string; since: string }
export const noComplaint = (): Complaint => ({ name: '', frequency: '', severity: '', duration: '', since: '' })

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "2026-11-27" as "27 Nov 2026", the way it is read on the prescription. */
export const dayInWords = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return m && MONTHS[Number(m[2]) - 1] ? `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : iso
}
/** And back, for the date box. What is not such a date gives ''. */
export const dayFromWords = (words: string) => {
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(words.trim())
  const month = m ? MONTHS.findIndex((name) => name.toLowerCase() === m[2].toLowerCase()) : -1
  return m && month >= 0 ? `${m[3]}-${String(month + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''
}

const PIECES: [keyof Complaint, string][] = [
  ['frequency', 'Frequency: '],
  ['severity', 'Severity: '],
  ['since', 'Since: '],
]

export function parseComplaint(line: string): Complaint {
  const c = noComplaint()
  const [first, ...more] = line.split(DOT)
  const unknown: string[] = []
  for (const piece of more) {
    const known = PIECES.find(([, word]) => piece.startsWith(word))
    if (known && !c[known[0]]) c[known[0]] = known[0] === 'since' ? dayFromWords(piece.slice(known[1].length)) || piece.slice(known[1].length) : piece.slice(known[1].length)
    else unknown.push(piece)
  }
  // A piece that is none of ours is part of the complaint's own words.
  const head = [first, ...unknown].join(DOT)
  const at = head.lastIndexOf(TIMES)
  c.name = at < 0 ? head : head.slice(0, at)
  c.duration = at < 0 ? '' : head.slice(at + TIMES.length)
  return c
}

export function formatComplaint(c: Complaint): string {
  const since = c.since.trim() ? (/^\d{4}-\d{2}-\d{2}$/.test(c.since) ? dayInWords(c.since) : c.since.trim()) : ''
  return [
    `${c.name}${c.duration.trim() ? `${TIMES}${c.duration}` : ''}`,
    c.frequency.trim() ? `Frequency: ${c.frequency}` : '',
    c.severity.trim() ? `Severity: ${c.severity}` : '',
    since ? `Since: ${since}` : '',
  ]
    .filter((piece, i) => i === 0 || piece)
    .join(DOT)
}

export const parseComplaints = (text: string): Complaint[] => (text === '' ? [] : text.split('\n').map(parseComplaint))
/** The complaints as text. Rows with nothing in them at the foot are not kept. */
export function formatComplaints(rows: Complaint[]): string {
  const lines = rows.map(formatComplaint)
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  return lines.join('\n')
}
/** What each complaint is called, for the history that goes with it. */
export const complaintNames = (text: string) => parseComplaints(text).map((c) => c.name.trim()).filter(Boolean)

export type Headed = { known: Record<string, string>; rest: string }

/**
 * Text read a heading at a time: a line "CVS: S1 S2 heard" belongs to the heading CVS. Headings are matched whatever
 * their capitals. Lines under no heading are kept together, in their order, as "the rest".
 */
export function parseHeaded(text: string, headings: string[]): Headed {
  const known: Record<string, string> = {}
  const rest: string[] = []
  for (const line of text === '' ? [] : text.split('\n')) {
    const heading = headings.find((h) => line.toLowerCase().startsWith(`${h.toLowerCase()}: `) || line.toLowerCase() === `${h.toLowerCase()}:`)
    if (!heading) rest.push(line)
    else {
      // What is said is kept as typed, its last space too: it is read back on every key.
      const said = line.slice(heading.length + 2)
      known[heading] = known[heading] ? `${known[heading]}; ${said}` : said
    }
  }
  return { known, rest: rest.join('\n') }
}

/** And written back: each heading that has something, in the order given, then the rest. */
export function formatHeaded(headings: string[], known: Record<string, string>, rest: string): string {
  const lines = headings.filter((h) => (known[h] ?? '').trim()).map((h) => `${h}: ${known[h].replace(/^\s+/, '').replace(/\n+/g, '; ')}`)
  const others = rest.replace(/\s+$/, '')
  return [...lines, ...(others ? [others] : [])].join('\n')
}

/** The headings of the past history, each a small box on the pad. */
export const PAST = ['Past illnesses', 'Past surgeries', 'Personal history', 'Family history'] as const
/** The systems of the systemic examination. */
export const SYSTEMS = ['General', 'CVS', 'RS', 'CNS', 'P/A', 'ENT'] as const
export const SYSTEM_NAMES: Record<string, string> = { General: 'General', CVS: 'Cardiovascular', RS: 'Respiratory', CNS: 'Nervous system', 'P/A': 'Per abdomen', ENT: 'Ear, nose, throat' }
/** "No abnormality detected", as it is written. */
export const NAD = 'NAD'

type Prompt = { when: RegExp; ask: string; say: string[] }
/**
 * What to ask about a complaint, and the usual answers to press: the history of the present illness. Matched on the
 * complaint's own words; the last one is for any complaint.
 */
export const PROMPTS: Prompt[] = [
  { when: /cough/i, ask: 'Dry or productive? Colour of the sputum? Worse when? Relieved by?', say: ['dry', 'productive', 'sputum white', 'sputum yellow', 'sputum green', 'blood in sputum', 'worse at night', 'worse on lying down', 'worse with cold or dust', 'with wheeze', 'relieved by steam', 'nothing relieves it'] },
  { when: /pain|ache|colic/i, ask: 'Where? What kind? Does it go anywhere? What brings it on? What relieves it?', say: ['dull', 'sharp', 'burning', 'colicky', 'throbbing', 'radiates', 'does not radiate', 'worse on movement', 'worse after food', 'worse on exertion', 'relieved by rest', 'relieved by medicine', 'relieved by food'] },
  { when: /fever|temperature|pyrexia/i, ask: 'High or low grade? Continuous or on and off? Chills? Any time of day?', say: ['low grade', 'high grade', 'continuous', 'on and off', 'with chills and rigors', 'evening rise', 'with sweating', 'relieved by paracetamol', 'with rash', 'with body pains'] },
  { when: /vomit|nausea/i, ask: 'How many times? What comes up? Related to food? Blood or bile?', say: ['after food', 'not related to food', 'contains food', 'bilious', 'blood-stained', 'projectile', 'with abdominal pain', 'relieved after vomiting'] },
  { when: /loose|diarrh|motion|stool/i, ask: 'How many times a day? Watery? Blood or mucus? Pain or fever with it?', say: ['watery', 'with mucus', 'with blood', 'large volume', 'small volume', 'with abdominal cramps', 'with fever', 'after outside food', 'passing less urine'] },
  { when: /breath|dyspn|sob\b|wheez/i, ask: 'On exertion or at rest? On lying down? Wakes at night? What relieves it?', say: ['on exertion', 'at rest', 'on lying down', 'wakes from sleep', 'with wheeze', 'with chest pain', 'with swelling of feet', 'relieved by rest', 'relieved by inhaler'] },
  { when: /giddi|dizz|vertigo/i, ask: 'Spinning or light-headed? On getting up? With vomiting, hearing loss or ringing?', say: ['spinning', 'light-headed', 'on getting up', 'on turning the head', 'with vomiting', 'with ringing in the ear', 'with hearing loss', 'with a fall', 'no loss of consciousness'] },
  { when: /urin|mictur|dysuria/i, ask: 'Burning? How often? Colour? Fever or loin pain with it?', say: ['burning', 'frequent', 'urgency', 'at night', 'dark coloured', 'blood in urine', 'poor stream', 'with fever', 'with loin pain'] },
  { when: /./, ask: 'How did it start? Getting better or worse? What brings it on? What relieves it?', say: ['sudden onset', 'gradual onset', 'getting worse', 'improving', 'comes and goes', 'first time', 'has had it before', 'no aggravating factor', 'no relieving factor'] },
]
export const promptFor = (complaint: string) => PROMPTS.find((p) => p.when.test(complaint)) ?? PROMPTS[PROMPTS.length - 1]

/** A usual answer added to what is written: after a comma, and not twice. */
export const addSaying = (text: string, saying: string) => (text.toLowerCase().includes(saying.toLowerCase()) ? text : text.trim() ? `${text.trim().replace(/[,;]$/, '')}, ${saying}` : saying)
