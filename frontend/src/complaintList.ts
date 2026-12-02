/**
 * The complaints a patient comes with, by system, and how the history of each is taken: what to ask, and the usual
 * answers to press. The pad offers this list while a complaint is typed (the owner, 2026-12-02: the list, not what was
 * written before), and the history of the present illness shows the questions of the complaint written. A complaint
 * typed in other words is matched by its words; one that fits nothing gets the general questions.
 */

import type { OwnComplaint } from './types'

type Way = { ask: string; say: string[] }

/** The ways of taking a history, each used by one or more complaints. */
const WAYS: Record<string, Way> = {
  general: { ask: 'How did it start? Getting better or worse? What brings it on? What relieves it?', say: ['sudden onset', 'gradual onset', 'getting worse', 'improving', 'comes and goes', 'first time', 'has had it before', 'no aggravating factor', 'no relieving factor'] },
  fever: { ask: 'High or low grade? Continuous or on and off? Chills? Any time of day? What else with it?', say: ['low grade', 'high grade', 'continuous', 'on and off', 'with chills and rigors', 'evening rise', 'with sweating', 'with body pains', 'with rash', 'with cough', 'with burning urine', 'relieved by paracetamol'] },
  weakness: { ask: 'Since when? All day or after work? Appetite and sleep? Weight loss? Any bleeding?', say: ['whole day', 'after exertion', 'poor appetite', 'poor sleep', 'weight loss', 'breathless on exertion', 'giddiness on standing', 'heavy periods', 'low mood'] },
  weight: { ask: 'How much, over how long? Appetite? Fever, cough or loose stools? Thirst and urine?', say: ['over weeks', 'over months', 'appetite poor', 'appetite good', 'with fever', 'with cough', 'with loose stools', 'excess thirst', 'passing more urine'] },
  swellingFeet: { ask: 'One leg or both? Morning or evening? Breathless? Less urine? Face swelling?', say: ['both legs', 'one leg', 'worse by evening', 'present in the morning', 'pitting', 'with breathlessness', 'with facial puffiness', 'passing less urine', 'painful', 'painless'] },
  cough: { ask: 'Dry or productive? Colour of the sputum? Worse when? Relieved by?', say: ['dry', 'productive', 'sputum white', 'sputum yellow', 'sputum green', 'blood in sputum', 'worse at night', 'worse on lying down', 'worse with cold or dust', 'with wheeze', 'with fever', 'relieved by steam', 'nothing relieves it'] },
  breath: { ask: 'On exertion or at rest? On lying down? Wakes at night? What relieves it?', say: ['on exertion', 'at rest', 'on lying down', 'wakes from sleep', 'with wheeze', 'with cough', 'with chest pain', 'with swelling of feet', 'relieved by rest', 'relieved by inhaler'] },
  cold: { ask: 'Running or blocked? Colour of the discharge? Sneezing? Fever? Every season?', say: ['watery discharge', 'thick discharge', 'yellow discharge', 'nose block', 'sneezing', 'itching of nose and eyes', 'with fever', 'with headache', 'every season', 'with dust'] },
  chestPain: { ask: 'Where? What kind? Goes to arm, jaw or back? On exertion? With sweating or breathlessness?', say: ['central', 'left side', 'right side', 'tightness', 'burning', 'pricking', 'goes to left arm', 'goes to jaw', 'goes to back', 'on exertion', 'at rest', 'with sweating', 'with breathlessness', 'worse on breathing in', 'relieved by rest', 'relieved by antacid'] },
  palpitation: { ask: 'Sudden or gradual? Regular or irregular? How long does it last? Giddiness, chest pain or fainting?', say: ['sudden onset', 'gradual onset', 'regular', 'irregular', 'lasts minutes', 'lasts hours', 'on exertion', 'at rest', 'with giddiness', 'with chest pain', 'with breathlessness', 'with fainting', 'with anxiety', 'after coffee or tea'] },
  faint: { ask: 'What was the patient doing? Any warning? How long? Jerks, tongue bite or passing urine? Recovery?', say: ['on standing', 'on exertion', 'while passing urine', 'with warning', 'without warning', 'lasted seconds', 'lasted minutes', 'with jerks', 'tongue bite', 'passed urine', 'quick recovery', 'confused after', 'with palpitations', 'with chest pain'] },
  throat: { ask: 'Painful to swallow? Fever? Change of voice? Cough? Ear pain?', say: ['pain on swallowing', 'with fever', 'with cough', 'change of voice', 'with ear pain', 'difficulty swallowing', 'after cold drinks', 'recurrent'] },
  ear: { ask: 'Which ear? Discharge? Hearing loss? Ringing? Giddiness? After a cold or water entry?', say: ['right ear', 'left ear', 'both ears', 'with discharge', 'foul-smelling discharge', 'blood-stained discharge', 'with hearing loss', 'with ringing', 'with giddiness', 'with fever', 'after a cold', 'after water entry'] },
  nose: { ask: 'One side or both? Discharge? Bleeding? Smell? Headache?', say: ['right side', 'left side', 'both sides', 'with discharge', 'with bleeding', 'loss of smell', 'with headache', 'mouth breathing', 'snoring'] },
  bleed: { ask: 'How much? How many times? Fresh or dark? Any injury? On blood thinners? Giddiness?', say: ['small amount', 'large amount', 'fresh red', 'dark', 'with clots', 'once', 'many times', 'after injury', 'on blood thinners', 'with giddiness', 'with pain', 'painless'] },
  swallow: { ask: 'Solids or liquids? Getting worse? Painful? Weight loss? Food coming back?', say: ['to solids', 'to liquids', 'to both', 'getting worse', 'painful', 'with weight loss', 'food comes back', 'with cough on swallowing', 'with change of voice'] },
  abdPain: { ask: 'Where? What kind? Goes anywhere? Related to food? Vomiting, motions, urine, fever? Periods?', say: ['upper abdomen', 'around the navel', 'lower abdomen', 'right side', 'left side', 'loin', 'burning', 'colicky', 'dull', 'goes to back', 'goes to groin', 'worse after food', 'relieved by food', 'worse when hungry', 'with vomiting', 'with loose stools', 'with constipation', 'with fever', 'with burning urine'] },
  vomiting: { ask: 'How many times? What comes up? Related to food? Blood or bile? Pain, motions or fever?', say: ['after food', 'not related to food', 'contains food', 'bilious', 'blood-stained', 'projectile', 'with abdominal pain', 'with loose stools', 'with fever', 'with headache', 'relieved after vomiting'] },
  loose: { ask: 'How many times a day? Watery? Blood or mucus? Pain or fever with it? Passing urine?', say: ['watery', 'with mucus', 'with blood', 'large volume', 'small volume', 'with abdominal cramps', 'with vomiting', 'with fever', 'after outside food', 'passing less urine'] },
  constipation: { ask: 'How often are the motions? Hard? Pain or bleeding? Since when? Any new medicine?', say: ['once in two or three days', 'hard stools', 'straining', 'painful', 'with bleeding', 'with bloating', 'long-standing', 'recent', 'alternating with loose stools', 'with weight loss'] },
  acidity: { ask: 'Burning where? After food or when hungry? At night? Sour taste? Painkillers, alcohol, spicy food?', say: ['burning in the chest', 'burning in the upper abdomen', 'after food', 'when hungry', 'at night', 'sour taste in the mouth', 'with bloating', 'with belching', 'after spicy food', 'on painkillers', 'relieved by antacid'] },
  jaundice: { ask: 'Since when? Colour of urine and stools? Itching? Fever or pain? Alcohol? Medicines?', say: ['dark urine', 'pale stools', 'with itching', 'with fever', 'with abdominal pain', 'with loss of appetite', 'with vomiting', 'alcohol use', 'on medicines', 'painless'] },
  headache: { ask: 'Where? What kind? How long does it last? Vomiting, light or sound? Vision? Worse when?', say: ['one side', 'both sides', 'forehead', 'back of the head', 'throbbing', 'band-like', 'lasts hours', 'lasts days', 'with vomiting', 'with dislike of light', 'with blurred vision', 'worse in the morning', 'worse by evening', 'worse with stress', 'relieved by sleep', 'relieved by medicine'] },
  dizzy: { ask: 'Spinning or light-headed? On getting up or turning the head? Vomiting, hearing loss or ringing? Falls?', say: ['spinning', 'light-headed', 'on getting up', 'on turning the head', 'on lying down', 'lasts seconds', 'lasts hours', 'with vomiting', 'with ringing in the ear', 'with hearing loss', 'with a fall', 'with weakness of a limb', 'no loss of consciousness'] },
  fits: { ask: 'What happened? How long? Lost consciousness? Tongue bite or passing urine? After it? First time?', say: ['whole body jerks', 'one side jerks', 'blank spells', 'lasted under five minutes', 'lasted over five minutes', 'lost consciousness', 'tongue bite', 'passed urine', 'drowsy after', 'first time', 'known epilepsy', 'missed medicine', 'with fever'] },
  limbWeak: { ask: 'Which side or limb? Sudden or gradual? Speech, face, vision? Numbness? Bladder and bowel?', say: ['right side', 'left side', 'both legs', 'one limb', 'sudden onset', 'gradual onset', 'with slurred speech', 'with deviation of the face', 'with numbness', 'with headache', 'bladder not controlled', 'improving', 'getting worse'] },
  numb: { ask: 'Where? Both sides? Burning or tingling? Worse at night? Weakness? Diabetes? Neck or back pain?', say: ['feet', 'hands', 'both sides', 'one side', 'tingling', 'burning', 'worse at night', 'with weakness', 'with neck pain', 'with back pain', 'known diabetic'] },
  sleep: { ask: 'Difficulty falling asleep or waking early? How many hours? Worry or low mood? Snoring? Tea, coffee, phone?', say: ['difficulty falling asleep', 'wakes early', 'wakes often', 'sleeps few hours', 'with worry', 'with low mood', 'snoring', 'sleepy in the day', 'late-night phone use', 'tea or coffee at night'] },
  mood: { ask: 'Since when? What set it off? Sleep and appetite? Interest in work? Any thoughts of self-harm?', say: ['weeks', 'months', 'after a life event', 'poor sleep', 'poor appetite', 'lost interest', 'cannot concentrate', 'palpitations', 'sweating', 'fearfulness', 'no thoughts of self-harm'] },
  urine: { ask: 'Burning? How often? At night? Colour? Stream? Fever or loin pain? Discharge?', say: ['burning', 'frequent', 'urgency', 'at night', 'dark coloured', 'blood in urine', 'poor stream', 'dribbling', 'with fever', 'with loin pain', 'with lower abdominal pain', 'with discharge'] },
  lessUrine: { ask: 'How much in a day? Since when? Vomiting or loose stools? Swelling? Any new medicine?', say: ['very little', 'none since morning', 'after vomiting or loose stools', 'with swelling of feet', 'with facial puffiness', 'with breathlessness', 'on painkillers', 'drinking less water'] },
  joint: { ask: 'Which joints? Swelling? Morning stiffness? After injury? Worse with work or rest? Fever?', say: ['one joint', 'many joints', 'small joints of the hands', 'knees', 'with swelling', 'morning stiffness', 'after injury', 'worse with activity', 'worse with rest', 'with fever', 'relieved by painkillers'] },
  back: { ask: 'Where? Goes down the leg? After lifting or injury? Numbness or weakness? Urine or motions affected?', say: ['lower back', 'upper back', 'neck', 'goes down the leg', 'goes to the arm', 'after lifting weight', 'after injury', 'with numbness', 'with weakness of the leg', 'worse on bending', 'worse on sitting long', 'relieved by rest', 'urine and motions normal'] },
  rash: { ask: 'Where? Itching? Spreading? Fever? New medicine, food, soap or plant? Others at home?', say: ['all over', 'on the limbs', 'on the trunk', 'on the face', 'with itching', 'no itching', 'spreading', 'with fever', 'after a new medicine', 'after food', 'others at home have it', 'recurrent', 'worse at night'] },
  wound: { ask: 'How did it happen? Since when? Pain, discharge, fever? Diabetes? Tetanus injection?', say: ['after injury', 'by itself', 'painful', 'painless', 'with discharge', 'with foul smell', 'with fever', 'not healing', 'known diabetic', 'tetanus injection taken', 'tetanus injection not taken'] },
  lump: { ask: 'Where? Since when? Growing? Painful? Fever? Weight loss? Other lumps?', say: ['growing slowly', 'growing fast', 'same size', 'painful', 'painless', 'with fever', 'with weight loss', 'other lumps too', 'red and warm'] },
  eye: { ask: 'One eye or both? Redness, pain, discharge, watering? Vision? Injury or something in the eye?', say: ['right eye', 'left eye', 'both eyes', 'with redness', 'with pain', 'with discharge', 'with watering', 'with itching', 'blurred vision', 'after injury', 'something in the eye', 'with headache'] },
  thirst: { ask: 'How much water? Passing more urine, at night too? Weight loss? Tiredness? Family history of diabetes?', say: ['passing more urine', 'gets up at night for urine', 'weight loss', 'increased appetite', 'tiredness', 'family history of diabetes'] },
  periods: { ask: 'Last period? Cycle and days of flow? Heavy, clots, pain? Married, chance of pregnancy? Discharge?', say: ['regular cycles', 'irregular cycles', 'delayed', 'heavy flow', 'scanty flow', 'with clots', 'painful', 'bleeding between periods', 'missed period', 'with white discharge', 'with lower abdominal pain'] },
  discharge: { ask: 'Colour and smell? Itching? Burning urine? Lower abdominal pain? Relation to periods?', say: ['white', 'curdy', 'yellow', 'foul-smelling', 'with itching', 'with burning urine', 'with lower abdominal pain', 'before periods', 'recurrent'] },
}

export type Listed = { name: string; system: string; way: keyof typeof WAYS; words?: RegExp }

/** The complaints offered while one is typed, by system. `words` matches the same complaint typed in other words. */
const BUILT_IN: Listed[] = [
  { name: 'Fever', system: 'General', way: 'fever', words: /fever|pyrexia|temperature/i },
  { name: 'Weakness', system: 'General', way: 'weakness', words: /weakness$|^weak\b|generali[sz]ed weakness/i },
  { name: 'Tiredness', system: 'General', way: 'weakness', words: /tired|fatigue|lethargy/i },
  { name: 'Weight loss', system: 'General', way: 'weight', words: /weight/i },
  { name: 'Loss of appetite', system: 'General', way: 'weight', words: /appetite/i },
  { name: 'Body pains', system: 'General', way: 'general', words: /body ?(pain|ache)|myalgia/i },
  { name: 'Swelling of feet', system: 'General', way: 'swellingFeet', words: /swelling of (the )?(feet|foot|legs?)|pedal (o)?edema|leg swelling/i },
  { name: 'Excess thirst', system: 'General', way: 'thirst', words: /thirst/i },
  { name: 'Cough', system: 'Respiratory', way: 'cough', words: /cough/i },
  { name: 'Shortness of breath', system: 'Respiratory', way: 'breath', words: /breath|dyspn|\bsob\b/i },
  { name: 'Wheeze', system: 'Respiratory', way: 'breath', words: /wheez/i },
  { name: 'Blood in sputum', system: 'Respiratory', way: 'bleed', words: /h(a)?emoptysis|blood in (the )?sputum/i },
  { name: 'Cold / running nose', system: 'Respiratory', way: 'cold', words: /\bcold\b|running nose|runny nose|rhinitis|sneez/i },
  { name: 'Chest pain', system: 'Heart', way: 'chestPain', words: /chest (pain|tightness|discomfort)/i },
  { name: 'Palpitations', system: 'Heart', way: 'palpitation', words: /palpitation/i },
  { name: 'Fainting', system: 'Heart', way: 'faint', words: /faint|syncope|black ?out|loss of consciousness|unconscious/i },
  { name: 'Throat pain', system: 'ENT', way: 'throat', words: /throat/i },
  { name: 'Hoarseness of voice', system: 'ENT', way: 'throat', words: /hoarse|change of voice/i },
  { name: 'Difficulty swallowing', system: 'ENT', way: 'swallow', words: /swallow|dysphagia/i },
  { name: 'Ear pain', system: 'ENT', way: 'ear', words: /ear ?(pain|ache)|otalgia/i },
  { name: 'Ear discharge', system: 'ENT', way: 'ear', words: /ear discharge|otorrh/i },
  { name: 'Hearing loss', system: 'ENT', way: 'ear', words: /hearing|deaf|tinnitus|ringing in/i },
  { name: 'Nose block', system: 'ENT', way: 'nose', words: /nose block|nasal (block|obstruction)|blocked nose/i },
  { name: 'Nose bleed', system: 'ENT', way: 'bleed', words: /nose ?bleed|epistaxis/i },
  { name: 'Abdominal pain', system: 'Abdomen', way: 'abdPain', words: /abdom|stomach (pain|ache)|pain abd|tummy/i },
  { name: 'Vomiting', system: 'Abdomen', way: 'vomiting', words: /vomit/i },
  { name: 'Nausea', system: 'Abdomen', way: 'vomiting', words: /nausea/i },
  { name: 'Loose stools', system: 'Abdomen', way: 'loose', words: /loose|diarrh|motions/i },
  { name: 'Constipation', system: 'Abdomen', way: 'constipation', words: /constipat/i },
  { name: 'Acidity / heartburn', system: 'Abdomen', way: 'acidity', words: /acidity|heart ?burn|gastritis|reflux|belch/i },
  { name: 'Bloating', system: 'Abdomen', way: 'acidity', words: /bloat|gas\b|distension/i },
  { name: 'Blood in stools', system: 'Abdomen', way: 'bleed', words: /blood in (the )?(stool|motion)|bleeding per rect|mal(a)?ena|black stool/i },
  { name: 'Yellow eyes / jaundice', system: 'Abdomen', way: 'jaundice', words: /jaundice|yellow(ish)? (eyes|urine|discolou?ration)/i },
  { name: 'Headache', system: 'Nervous system', way: 'headache', words: /head ?(ache|pain)|migraine/i },
  { name: 'Dizziness', system: 'Nervous system', way: 'dizzy', words: /dizz|giddi|light.?headed/i },
  { name: 'Vertigo', system: 'Nervous system', way: 'dizzy', words: /vertigo|spinning/i },
  { name: 'Fits / seizures', system: 'Nervous system', way: 'fits', words: /fits?\b|seizure|convulsion/i },
  { name: 'Weakness of limbs', system: 'Nervous system', way: 'limbWeak', words: /weakness of|paraly|hemipar|unable to (move|lift|walk)/i },
  { name: 'Numbness / tingling', system: 'Nervous system', way: 'numb', words: /numb|tingl|pins and needles|burning (feet|soles)/i },
  { name: 'Sleeplessness', system: 'Nervous system', way: 'sleep', words: /sleep|insomnia/i },
  { name: 'Anxiety', system: 'Mind', way: 'mood', words: /anxi|worry|tension|panic|fear/i },
  { name: 'Low mood', system: 'Mind', way: 'mood', words: /low mood|depress|sadness/i },
  { name: 'Burning urination', system: 'Urinary', way: 'urine', words: /burning (urin|mictur)|dysuria/i },
  { name: 'Frequent urination', system: 'Urinary', way: 'urine', words: /frequen.*urin|urin.*frequen|polyuria|nocturia/i },
  { name: 'Blood in urine', system: 'Urinary', way: 'bleed', words: /h(a)?ematuria|blood in (the )?urine/i },
  { name: 'Reduced urine', system: 'Urinary', way: 'lessUrine', words: /(reduced|less|decreased|no) urine|oliguria|not passing urine/i },
  { name: 'Loin pain', system: 'Urinary', way: 'abdPain', words: /loin|flank/i },
  { name: 'Joint pain', system: 'Bones and joints', way: 'joint', words: /joint|arthr|knee|shoulder|ankle|wrist|elbow|hip pain/i },
  { name: 'Back pain', system: 'Bones and joints', way: 'back', words: /back ?(pain|ache)|lumbago|sciatica/i },
  { name: 'Neck pain', system: 'Bones and joints', way: 'back', words: /neck ?(pain|stiff)/i },
  { name: 'Rash', system: 'Skin', way: 'rash', words: /rash|eruption|hives|urticaria/i },
  { name: 'Itching', system: 'Skin', way: 'rash', words: /itch|pruritus/i },
  { name: 'Wound / ulcer', system: 'Skin', way: 'wound', words: /wound|ulcer|injury|cut\b|burns?\b|bite/i },
  { name: 'Swelling / lump', system: 'Skin', way: 'lump', words: /lump|swelling|boil|abscess|nodule/i },
  { name: 'Redness of eye', system: 'Eye', way: 'eye', words: /red(ness)? (of )?(the )?eye|eye (pain|discharge|redness|irritation)|watering of/i },
  { name: 'Blurred vision', system: 'Eye', way: 'eye', words: /vision|blurr|eyesight/i },
  { name: 'Irregular periods', system: 'Women', way: 'periods', words: /period|menstr|menses|bleeding per vagin|amenorrh/i },
  { name: 'White discharge', system: 'Women', way: 'discharge', words: /white discharge|vaginal discharge|leucorrh/i },
]

/** What the hospital has changed in the list: complaints added or reworded, and built-in ones taken off. */
export type HospitalComplaints = { complaints: OwnComplaint[]; hidden: string[] }
const NONE: HospitalComplaints = { complaints: [], hidden: [] }
let hospital: HospitalComplaints = NONE
const low = (name: string) => name.trim().toLowerCase()

/**
 * Tells the list what the hospital has changed (Setup → Complaint list). Called when the pad's library arrives, before
 * the pad is drawn with it; an answer without the list (a server a release behind) leaves the built-in list as it is.
 */
export function setHospitalComplaints(list: HospitalComplaints | null | undefined) {
  hospital = list && Array.isArray(list.complaints) && Array.isArray(list.hidden) ? list : NONE
}

/** How a built-in way of taking a history reads, for the setup screen. */
export const builtInWay = (name: string): Way | null => {
  const listed = BUILT_IN.find((c) => low(c.name) === low(name))
  return listed ? WAYS[listed.way] : null
}
/** The list as built in, before the hospital's changes: for the setup screen. */
export const builtInComplaints = (): { name: string; system: string }[] => BUILT_IN.map(({ name, system }) => ({ name, system }))

/** The hospital's list: the built-in complaints it has not taken off (under the system it has moved them to), then those it added. */
function hospitalList(): { name: string; system: string }[] {
  const off = new Set(hospital.hidden.map(low))
  const changed = new Map(hospital.complaints.map((c) => [low(c.name), c] as [string, OwnComplaint]))
  const builtIn = new Set(BUILT_IN.map((c) => low(c.name)))
  return [
    ...BUILT_IN.filter((c) => !off.has(low(c.name))).map((c) => ({ name: c.name, system: changed.get(low(c.name))?.system || c.system })),
    ...hospital.complaints.filter((c) => !builtIn.has(low(c.name)) && !off.has(low(c.name))).map((c) => ({ name: c.name, system: c.system || 'Other' })),
  ]
}

/**
 * How the history of a complaint is taken: the doctor's own way first, then the hospital's, then the built-in one by
 * its name in the list, else by its words (a more particular complaint before a wider one: "chest pain" before any
 * other pain), else the general questions. A question or the answers left empty fall back to the next.
 */
export function promptFor(complaint: string, own: OwnComplaint[] = []): Way {
  const said = low(complaint)
  const mine = own.find((c) => low(c.name) === said)
  if (mine) {
    const usual = promptFor(complaint)
    return { ask: mine.ask || usual.ask, say: mine.say.length ? mine.say : usual.say }
  }
  const ours = hospital.complaints.find((c) => low(c.name) === said)
  const usual = builtInPrompt(complaint)
  return ours ? { ask: ours.ask || usual.ask, say: ours.say.length ? ours.say : usual.say } : usual
}

function builtInPrompt(complaint: string): Way {
  const said = low(complaint)
  const listed = BUILT_IN.find((c) => low(c.name) === said) ?? BUILT_IN.find((c) => c.words?.test(complaint))
  if (listed) return WAYS[listed.way]
  // A pain somewhere not listed: where, what kind, what makes it worse and better.
  if (/pain|ache/i.test(complaint)) return { ask: 'Where? What kind? Does it go anywhere? What brings it on? What relieves it?', say: ['dull', 'sharp', 'burning', 'throbbing', 'radiates', 'does not radiate', 'after injury', 'worse on movement', 'worse on exertion', 'relieved by rest', 'relieved by medicine'] }
  return WAYS.general
}

/** The hospital's list with a doctor's own complaints added, each under its system; one of the hospital's is not repeated. */
export function complaintsWith(own: OwnComplaint[] = []): { name: string; system: string }[] {
  const ours = hospitalList()
  const listed = new Set(ours.map((c) => low(c.name)))
  return [...ours, ...own.filter((c) => !listed.has(low(c.name))).map((c) => ({ name: c.name, system: c.system || 'My complaints' }))]
}
/** The system a complaint is under: the hospital's for one in its list, else the doctor's own. */
export const systemOf = (complaint: string, own: OwnComplaint[] = []) => complaintsWith(own).find((c) => low(c.name) === low(complaint))?.system ?? 'My complaints'
