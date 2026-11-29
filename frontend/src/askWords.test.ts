/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The button that goes ahead in the app's question box (questions.ts) says what it does: "Remove charge",
// "Cancel bill and refund ₹300". A word that could answer any question lets a person press it without reading.
const VAGUE = /^(ok|okay|yes|confirm|continue|proceed|sure|done|go ahead|do it|remove it|delete it|take it off|take it back|take it out|close it|replace them)$/i

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('the words on a question’s buttons', () => {
  it('say what the button does, never just OK or Yes', () => {
    const found = files(__dirname).flatMap((path) => {
      const text = readFileSync(path, 'utf8')
      return [...text.matchAll(/\byes:\s*(['"`])([^'"`]*)\1/g)].filter(([, , words]) => VAGUE.test(words.trim())).map(([, , words]) => `${path.replace(__dirname, 'src')}: yes: '${words}'`)
    })
    expect(found).toEqual([])
  })
})
