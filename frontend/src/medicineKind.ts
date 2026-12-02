/**
 * The form a medicine comes in (tablet, syrup, injection…), read from the type the pharmacy keeps for it, or from its
 * name where the pharmacy does not list it ("Amlodipine 5mg Tablet", "Syp. Ascoril"). It decides the short word shown
 * in the prescription table's Type column and which doses are offered for the line.
 */
export type MedicineKind = { short: string; doses: string[] }

const KINDS: [RegExp, MedicineKind][] = [
  [/\b(tab|tabs|tablet|tablets)\b/, { short: 'Tab', doses: ['1 tablet', '½ tablet', '2 tablets', '¼ tablet'] }],
  [/\b(cap|caps|capsule|capsules)\b/, { short: 'Cap', doses: ['1 capsule', '2 capsules'] }],
  [/\b(syp|syr|syrup|susp|suspension|liquid|elixir|solution|linctus)\b/, { short: 'Syr', doses: ['2.5 ml', '5 ml', '7.5 ml', '10 ml', '15 ml'] }],
  [/\b(inj|injection|vial|amp|ampoule|infusion)\b/, { short: 'Inj', doses: ['1 ampoule', '1 vial', '1 ml', '2 ml'] }],
  [/\b(drop|drops)\b/, { short: 'Drops', doses: ['1 drop', '2 drops', '3 drops', '5 drops'] }],
  [/\b(inhaler|rotacap|rotacaps|respule|respules|puff|nebuliser|nebulizer)\b/, { short: 'Inh', doses: ['1 puff', '2 puffs', '1 rotacap', '1 respule'] }],
  [/\b(cream|oint|ointment|gel|lotion|paste)\b/, { short: 'Cream', doses: ['Apply locally', 'Apply a thin layer'] }],
  [/\b(sachet|sachets|powder|granules)\b/, { short: 'Sachet', doses: ['1 sachet', '½ sachet', '1 scoop'] }],
  [/\b(spray)\b/, { short: 'Spray', doses: ['1 spray', '2 sprays'] }],
  [/\b(supp|suppository|suppositories|pessary)\b/, { short: 'Supp', doses: ['1 suppository'] }],
]

export function medicineKind(type: string | null | undefined, name = ''): MedicineKind | null {
  for (const words of [type ?? '', name]) {
    const said = words.toLowerCase().replace(/[.,/()-]/g, ' ')
    if (!said.trim()) continue
    const found = KINDS.find(([test]) => test.test(said))
    if (found) return found[1]
  }
  // A type the pharmacy wrote in its own words is still shown, shortened; the usual doses are offered for it.
  const own = (type ?? '').trim()
  return own ? { short: own.length > 6 ? `${own.slice(0, 5)}.` : own, doses: [] } : null
}
