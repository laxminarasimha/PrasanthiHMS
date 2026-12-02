/**
 * Standard notes on how to read a few common tests, offered in the template editor for the lab to take, change or
 * ignore: the note printed is always the lab's own, saved with the test. The cut-offs are the widely used ones (the
 * American Diabetes Association's for sugars and HbA1c, the usual adult ranges for TSH and lipids); the doctor in
 * charge of the lab checks each before saving it. Matched by the test's name, a more particular name first.
 */
const NOTES: [RegExp, string][] = [
  [/hba1c|glycosylated|glycated/i, 'Below 5.7 %: normal\n5.7 – 6.4 %: prediabetes (increased risk of diabetes)\n6.5 % or above: diabetes\nIn a person known to have diabetes, below 7.0 % is the usual goal of treatment. HbA1c reflects the average blood sugar of the last 2 – 3 months; it can mislead in anaemia, recent blood loss or transfusion, and haemoglobin variants.'],
  [/post[\s-]*(prandial|lunch|meal)|\bp+l?bs\b|\b2\s*h(ou)?rs?\b.*(sugar|glucose)/i, 'Two hours after a meal or 75 g glucose:\nBelow 140 mg/dL: normal\n140 – 199 mg/dL: impaired glucose tolerance (prediabetes)\n200 mg/dL or above: diabetes\nA result in the diabetes range without symptoms should be confirmed by a repeat test on another day.'],
  [/random.*(sugar|glucose)|\brbs\b|\bgrbs\b/i, 'A random blood sugar of 200 mg/dL or above, with symptoms of diabetes (thirst, passing more urine, weight loss), suggests diabetes. Lower values do not rule it out: a fasting sugar or HbA1c is advised where diabetes is suspected.'],
  [/fasting.*(sugar|glucose)|\bfbs\b|\bfpg\b/i, 'After at least 8 hours without food:\nBelow 100 mg/dL: normal\n100 – 125 mg/dL: impaired fasting glucose (prediabetes)\n126 mg/dL or above: diabetes\nA result in the diabetes range without symptoms should be confirmed by a repeat test on another day.'],
  [/\btsh\b|thyroid stimulating/i, 'Adults: 0.4 – 4.0 µIU/mL is the usual reference interval.\nAbove the interval: suggests an underactive thyroid (hypothyroidism), or too little thyroxine in a person on treatment.\nBelow the interval: suggests an overactive thyroid (hyperthyroidism), or too much thyroxine in a person on treatment.\nIn pregnancy lower limits apply (first trimester about 0.1 – 2.5, second 0.2 – 3.0, third 0.3 – 3.0 µIU/mL). TSH varies through the day and with illness; a borderline result is repeated after 6 – 8 weeks with free T4.'],
  [/lipid profile/i, 'Desirable in adults:\nTotal cholesterol below 200 mg/dL (200 – 239 borderline high, 240 or above high)\nLDL cholesterol below 100 mg/dL (130 – 159 borderline high, 160 or above high)\nHDL cholesterol 40 mg/dL or above in men, 50 mg/dL or above in women\nTriglycerides below 150 mg/dL (150 – 199 borderline high, 200 or above high)\nThe goal for LDL is lower in people with diabetes or heart disease.'],
  [/uric acid/i, 'Usual reference interval: men 3.5 – 7.2 mg/dL, women 2.6 – 6.0 mg/dL. A raised uric acid alone is not gout; in a person treated for gout the usual goal is below 6.0 mg/dL.'],
  [/vitamin\s*d|25[\s-]*oh/i, 'Below 20 ng/mL: deficiency\n20 – 29 ng/mL: insufficiency\n30 – 100 ng/mL: sufficient\nAbove 100 ng/mL: possible excess.'],
  [/vitamin\s*b\s*12|cobalamin/i, 'Below 200 pg/mL: deficiency\n200 – 300 pg/mL: borderline; deficiency is possible\nAbove 300 pg/mL: deficiency unlikely.'],
  [/\bcrp\b|c[\s-]*reactive/i, 'Below 6 mg/L: within the usual limit. A raised CRP shows inflammation or infection somewhere in the body; it does not say where. It is read with the clinical findings.'],
]

/** Tests whose name holds one of the words above but which are another test: a urine or fluid sugar, a tolerance test, a ratio, a latex or high-sensitivity CRP, calcitriol. */
const NOT_THESE = /urine|fluid|csf|nasal|ratio|tolerance|gtt|ogct|monitoring|concentration|insulin|latex|high[\s-]*sensitiv|1,\s*25/i

/**
 * The standard note for a test of this name, or '' when there is none to offer. A test that is two in one
 * ("FBS + PPBS") gets the note of each.
 */
export function standardNote(testName: string): string {
  if (NOT_THESE.test(testName)) return ''
  const parts = testName.split(/\s\+\s|\s&\s|\sand\s/i)
  const found = (parts.length > 1 ? parts : [testName]).map((part) => NOTES.find(([name]) => name.test(part))?.[1] ?? '').filter(Boolean)
  return found.filter((note, i) => found.indexOf(note) === i).join('\n\n')
}
