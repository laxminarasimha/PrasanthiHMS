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
