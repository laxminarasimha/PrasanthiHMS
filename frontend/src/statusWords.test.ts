/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// A status is called the same everywhere, in a filter's tab and on a row's badge alike (audit 2026-11-30: "terminology
// matches between filters and row badges"). Each entry: a spelling that crept in, and the one used instead.
const OTHER_SPELLINGS: [RegExp, string][] = [[/\bOn-going\b/, 'Ongoing']]

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('the words for a status', () => {
  it('are spelt one way across the app', () => {
    const found = files(__dirname).flatMap((path) => {
      const text = readFileSync(path, 'utf8')
      return OTHER_SPELLINGS.filter(([pattern]) => pattern.test(text)).map(([, instead]) => `${path.replace(__dirname, 'src')}: write ${instead}`)
    })
    expect(found).toEqual([])
  })

  it('give every kind of badge a shape as well as a colour', () => {
    const css = readFileSync(join(__dirname, 'index.css'), 'utf8')
    for (const kind of ['ok', 'status-reviewed', 'status-ongoing', 'status-arrived', 'warn', 'status-booked', 'status-cancelled', 'off', 'owed']) {
      expect(css).toMatch(new RegExp(`\\.pill\\.${kind}::before[^{]*\\{[^}]*content:`))
    }
  })
})
