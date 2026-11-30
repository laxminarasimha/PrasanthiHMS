/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Read from the folder the tests are run in, which is the app's own.
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')
const queriesOf = (css: string) => [...css.matchAll(/@media ([^{]+)\{/g)].map((m) => m[1].trim())
/** The app's own rules, and the case sheet's (printed sheets of the hospital's booklet), which live apart. */
const index = read('src/index.css')
const sheets = read('src/printSheets.css').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every class name a page's source gives its elements: className="…", and each quoted name inside className={…}. */
function classNamesIn(source: string): string[] {
  const names: string[] = []
  const add = (text: string) => names.push(...text.replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter(Boolean))
  for (const m of source.matchAll(/className="([^"]*)"/g)) add(m[1])
  for (const m of source.matchAll(/className=\{((?:[^{}]|\{[^{}]*\})*)\}/g))
    for (const q of m[1].matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)) add(q[1] || q[2] || q[3] || '')
  return [...new Set(names)].sort()
}
/**
 * Each selector of each rule, from any block of a stylesheet, since a rule for a screen size still shows before
 * printing. What ":not(…)" asks to be absent is taken out first, commas and all.
 */
const selectorsOf = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^{}]*\}/g)]
    .flatMap((m) => m[1].replace(/:not\([^)]*\)/g, '').split(','))
    .map((s) => s.trim())
    .filter((s) => s !== '' && s[0] !== '@')
/** The classes an element, or one around it, must have for a selector to match. */
const classesNeeded = (selector: string) => (selector.replace(/\[[^\]]*\]/g, '').match(/\.-?[_a-zA-Z][\w-]*/g) ?? []).map((c) => c.slice(1))

/**
 * A printed page has to match what is shown before printing. To the browser a sheet of paper is as narrow as a
 * phone (an A5 sheet is about 480px across), so a rule written for phones also applies on paper unless it says
 * "screen". One such rule once dropped the bill number and date under the patient's name on printed bills.
 */
describe('the rules that rearrange a screen for a phone', () => {
  it('never apply to a printed page', () => {
    const onPaperToo = [...queriesOf(index), ...queriesOf(sheets)].filter((q) => {
      const narrow = /^\(max-width: (\d+)px\)$/.exec(q)
      return narrow !== null && Number(narrow[1]) <= 768
    })
    expect(onPaperToo).toEqual([])
  })

  it('are still there for screens', () => {
    expect(queriesOf(index).filter((q) => /^screen and \(max-width: \d+px\)$/.test(q)).length).toBeGreaterThan(30)
  })
})

describe('the case sheet’s own rules', () => {
  // Each rule's selectors and its declarations, inside an @media block or not (the block itself never matches).
  const rules = [...sheets.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].trim(), body: m[2] }))

  it('are read by this test', () => {
    expect(rules.length).toBeGreaterThan(30)
    expect(rules.map((rule) => rule.selectors)).toContain('.booklet .new-sheet')
  })

  it('reach no other screen: the pages are fetched with the rest of the app, so every rule sits under .booklet', () => {
    const open = rules.flatMap((rule) => rule.selectors.split(',').map((s) => s.trim())).filter((selector) => !/^\.receipt\.booklet\b|^\.booklet\b/.test(selector))
    expect(open).toEqual([])
  })

  it('keep to what Chrome 73 can lay out', () => {
    expect(sheets).not.toMatch(/\binset\s*:|\b(min|max|clamp)\(|:(has|is|where)\(|aspect-ratio/)
    // gap on a flex row needs Chrome 84: only grids may use it.
    const flexGaps = rules.filter((rule) => /(^|[;\s])gap\s*:/.test(rule.body) && !/grid/.test(rule.body)).map((rule) => rule.selectors)
    expect(flexGaps).toEqual([])
  })
})

/**
 * The other way round: the medication administration record takes nothing from the app's own rules. Its tables are
 * drawn by printSheets.css alone. A rule index.css kept for the medicine chart screen (".mar-other", a lane of each
 * medicine's card) once turned every box of the PRN / other column into a flex box floating at the top of its row, on
 * paper and before printing, and jsdom loads no CSS, so only a test that reads the rules can see such a clash.
 */
describe('the medication administration record on paper', () => {
  const used = classNamesIn(read('src/pages/ipd/MarSheet.tsx'))
  // The heading of whose record it is, the block every printed page starts with: it keeps the receipt's own rules, so
  // it reads the same as on the sheets around it.
  const shared = ['receipt-meta', 'right']
  const own = used.filter((name) => !shared.includes(name))
  // The containers the case sheet prints it in (IpdBookletPrint.tsx): a rule kept under one of these reaches it too.
  const around = ['receipt', 'prescription', 'booklet', 'on-letterhead-paper', 'mar-sheet', 'new-sheet']
  const onPaper = [...used, ...around]
  /** Rules that reach the record: they name one of its own classes, and nothing it never has, such as a screen's container. */
  const reaching = (css: string) =>
    selectorsOf(css).filter((selector) => {
      const needs = classesNeeded(selector)
      return needs.some((name) => own.includes(name)) && needs.every((name) => onPaper.includes(name))
    })

  it('is read by this test', () => {
    expect(used).toEqual(expect.arrayContaining(['mar-log', 'mar-orders', 'mar-slot', 'mar-mark', 'receipt-meta', 'right']))
    expect(selectorsOf(index).length).toBeGreaterThan(1000)
    expect(selectorsOf(index)).toContain('.receipt-meta .right')
    // What would count: an open rule, one under the case sheet's containers, one for a screen size; not one under a
    // screen's own container.
    expect(reaching('.mar-log { display: flex; }\n.mar-row .mar-log > * { margin: 0; }\n@media screen and (max-width: 700px) { .booklet .mar-mark, .tabs .mar-mark { display: none; } }')).toEqual(['.mar-log', '.booklet .mar-mark'])
  })

  it('takes no rule from index.css: every one naming a class it uses is kept under a screen’s own container', () => {
    expect(reaching(index)).toEqual([])
  })

  it('names in printSheets.css only classes it uses, so a renamed box keeps its rule', () => {
    const named = selectorsOf(read('src/printSheets.css')).flatMap(classesNeeded).filter((name) => /^mar-/.test(name))
    expect(named.filter((name) => !onPaper.includes(name))).toEqual([])
  })

  it('leaves its tables a pixel at the right, or the paper loses the PRN / other column’s right edge', () => {
    // Half of a table's outer rule lies outside the table, and Chrome cut that half off at the right edge of the
    // printed area. Kept for paper and screen alike, outside any @media block.
    const everywhere = sheets.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
    expect(everywhere).toMatch(/\.booklet \.mar-wrap \{[^}]*padding-right: 1px/)
  })
})

/**
 * The nursing pages (case sheet stage 3) the same way: their ruled logs are drawn by printSheets.css alone, under
 * class names of their own that no screen may use, so a rule written for a nursing screen can never reach the paper.
 */
describe('the nursing pages on paper', () => {
  const files = ['TprSheet.tsx', 'PainSheet.tsx', 'MorseSheet.tsx', 'IvSheet.tsx', 'SugarSheet.tsx', 'NurseNotesSheet.tsx', 'CaseSheetMeta.tsx']
  const used = [...new Set(files.flatMap((file) => classNamesIn(read(`src/pages/ipd/${file}`))))].sort()
  const shared = ['receipt-meta', 'right']
  const own = used.filter((name) => !shared.includes(name))
  // The containers the case sheet prints them in (IpdBookletPrint.tsx).
  const around = ['receipt', 'prescription', 'booklet', 'on-letterhead-paper', 'new-sheet', 'log-sheet', 'tpr-sheet', 'pain-sheet', 'morse-sheet', 'iv-sheet', 'dm-sheet', 'nn-sheet']
  const onPaper = [...used, ...around]
  /** The class names kept for these pages on paper. */
  const PRINT_ONLY = /^(log|tpr|pain|morse|iv|dm|nn)-/
  const reaching = (css: string) =>
    selectorsOf(css).filter((selector) => {
      const needs = classesNeeded(selector)
      return needs.some((name) => own.includes(name)) && needs.every((name) => onPaper.includes(name))
    })

  it('is read by this test', () => {
    expect(used).toEqual(expect.arrayContaining(['log-table', 'log-whose', 'log-keep', 'tpr-log', 'pain-flacc', 'pain-nrs', 'morse-log', 'iv-fluids', 'iv-drugs', 'dm-log', 'nn-log', 'receipt-meta', 'right']))
    expect(own.every((name) => PRINT_ONLY.test(name))).toBe(true)
    expect(bookletSheetClasses()).toEqual(expect.arrayContaining(['log-sheet tpr-sheet', 'log-sheet pain-sheet morse-sheet', 'log-sheet nn-sheet']))
  })

  it('takes no rule from index.css', () => {
    expect(reaching(index)).toEqual([])
  })

  it('keeps their class names for paper: no rule of index.css names one, whatever screen it is for', () => {
    expect(selectorsOf(index).flatMap(classesNeeded).filter((name) => PRINT_ONLY.test(name))).toEqual([])
  })

  it('names in printSheets.css only classes the sheets use, so a renamed box keeps its rule', () => {
    const named = selectorsOf(read('src/printSheets.css')).flatMap(classesNeeded).filter((name) => PRINT_ONLY.test(name))
    expect(named.length).toBeGreaterThan(40)
    expect(named.filter((name) => !onPaper.includes(name))).toEqual([])
  })

  it('leaves their tables a pixel at the right, and on a phone scrolls each inside its own box', () => {
    const everywhere = sheets.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
    expect(everywhere).toMatch(/\.booklet \.log-wrap \{[^}]*padding-right: 1px/)
    expect(sheets).toMatch(/@media screen and \(max-width: 700px\) \{[^@]*\.booklet \.log-wrap \{ overflow-x: auto;/)
  })

  it('repeat whose sheet it is on every printed page, and keep a day of a log together where it fits', () => {
    expect(sheets).toMatch(/@media print \{[^@]*\.booklet \.log-sheet thead \{ display: table-header-group; \}/)
    expect(sheets).toMatch(/\.booklet \.log-sheet tbody\.log-keep \{ break-inside: avoid;/)
    // The nurse notes run on from page to page: only their rows are kept whole.
    expect(read('src/pages/ipd/NurseNotesSheet.tsx')).not.toMatch(/log-keep/)
  })
})

/** The classes IpdBookletPrint.tsx gives the sheets it prints. */
function bookletSheetClasses(): string[] {
  return [...read('src/pages/ipd/IpdBookletPrint.tsx').matchAll(/className: '([^']*)'/g)].map((m) => m[1])
}
