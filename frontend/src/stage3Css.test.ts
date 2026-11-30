/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// The ward's phones are not all up to date, and jsdom lays nothing out, so the nursing chart's screen rules are read as
// text here. Chrome before 84 ignores a flex gap (buttons then touch: "Diabetic Fall risk" read as one label), drops a
// whole rule for a selector it does not know (`.chip.on, .chip:focus-visible` would lose the chosen chip before 86), and
// cannot lay out inset, min(), max(), clamp(), :is, :where, :has or aspect-ratio. A sticky top read from --bar-h, whose
// phone value holds env(), is lost altogether before Chrome 69.

const index = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const BEGIN = '/* Stage 3 begins.'
const END = '/* Stage 3 ends. */'
const PARTS = ['0', 'A', 'B', 'C', 'D', 'E']

type Rule = { media: string; selectors: string[]; body: string }

/** Every rule of a stylesheet, with the media query it sits in ('' at the top), its comments taken out. */
function rulesOf(css: string, media = '', out: Rule[] = []): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '')
  let at = 0
  while (at < text.length) {
    const open = text.indexOf('{', at)
    if (open === -1) break
    let depth = 1
    let close = open + 1
    for (; close < text.length && depth > 0; close++) {
      if (text[close] === '{') depth++
      else if (text[close] === '}') depth--
    }
    const head = text.slice(at, open).trim()
    const inner = text.slice(open + 1, close - 1)
    if (head.indexOf('@') === 0) rulesOf(inner, head, out)
    else out.push({ media, selectors: head.split(',').map((s) => s.trim()), body: inner })
    at = close
  }
  return out
}

/** What in these rules an older phone cannot read, in words, one line for each. */
function faults(rules: Rule[]): string[] {
  const found: string[] = []
  for (const { media, selectors, body } of rules) {
    const where = `${media ? `${media} ` : ''}${selectors.join(', ')}`
    const all = `${selectors.join(',')}{${body}}`
    if (/(^|[;\s{])gap\s*:/.test(body)) found.push(`${where}: gap (space by margins; a grid takes grid-gap)`)
    if (/(^|[;\s{])(row|column)-gap\s*:(?!\s*0(px)?\s*(;|$))/.test(body)) found.push(`${where}: a row or column gap other than 0`)
    if (/(^|[;\s{])inset(-[a-z]+)*\s*:/.test(body)) found.push(`${where}: inset`)
    if (/\b(min|max|clamp)\(/.test(all)) found.push(`${where}: min(), max() or clamp()`)
    if (/:(is|where|has)\(/.test(all)) found.push(`${where}: :is, :where or :has`)
    if (/aspect-ratio/.test(all)) found.push(`${where}: aspect-ratio`)
    if (selectors.length > 1 && selectors.some((s) => s.indexOf(':focus-visible') !== -1)) found.push(`${where}: :focus-visible in a list of selectors`)
    if (/overflow-wrap\s*:\s*anywhere/.test(body) && !/word-break\s*:\s*break-word/.test(body)) found.push(`${where}: overflow-wrap: anywhere without word-break: break-word`)
    if (/(^|[;\s{])top\s*:[^;]*var\(--bar-h\)/.test(body)) found.push(`${where}: a top read from --bar-h`)
    if (/max-width/.test(media) && media.indexOf('@media screen and') !== 0) found.push(`${where}: a phone's rule that does not say "screen"`)
  }
  return found
}

describe('the nursing chart’s screen rules', () => {
  const begin = index.indexOf(BEGIN)
  const end = index.indexOf(END)
  const stage3 = index.slice(begin, end + END.length)

  it('are kept between their markers, with one block for each part, in order', () => {
    expect([index.split(BEGIN).length, index.split(END).length]).toEqual([2, 2])
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const marks = PARTS.flatMap((part) => [`/* Stage 3 · Part ${part}:`, `/* end of Part ${part} */`])
    const places = marks.map((mark) => stage3.indexOf(mark))
    expect(places.every((place) => place > 0)).toBe(true)
    expect([...places].sort((a, b) => a - b)).toEqual(places)
    // Each mark once, so no part's block is written twice.
    for (const mark of marks) expect(stage3.split(mark).length).toBe(2)
  })

  it('are read by this test, and the test finds each fault it is for', () => {
    expect(rulesOf(stage3).length).toBeGreaterThan(10)
    expect(rulesOf(stage3).map((rule) => rule.selectors.join(', '))).toContain('.note.asked')
    const sample = [
      '.a { display: flex; gap: 8px; }',
      '.b { column-gap: 4px; }',
      '.c { inset: 0; }',
      '.d { width: min(100%, 300px); }',
      '.e:is(.f) { color: red; }',
      '.g { aspect-ratio: 1; }',
      '.chip.on, .chip:focus-visible { outline: 0; }',
      '.h { overflow-wrap: anywhere; }',
      '.i { position: sticky; top: var(--bar-h); }',
      '@media (max-width: 700px) { .j { display: none; } }',
    ].join('\n')
    expect(faults(rulesOf(sample)).length).toBe(10)
    // What is allowed: margins, a grid's grid-gap, a gap taken away, focus-visible on its own, a break-word pair, a
    // sticky top of its own, and a phone's rule that says "screen".
    const allowed = [
      '.a > * + * { margin-left: 8px; }',
      '.b { display: grid; grid-gap: 4px; }',
      '.c { column-gap: 0; row-gap: 0; }',
      '.chip:focus-visible { outline: 2px solid; }',
      '.h { word-break: break-word; overflow-wrap: anywhere; }',
      '.i { position: sticky; top: 52px; top: calc(52px + env(safe-area-inset-top, 0px)); }',
      '@media screen and (max-width: 700px) { .j { min-height: 44px; } }',
    ].join('\n')
    expect(faults(rulesOf(allowed))).toEqual([])
  })

  it('keep to what Chrome 64-73 lays out', () => {
    expect(faults(rulesOf(stage3))).toEqual([])
  })
})
