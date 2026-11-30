/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OTHER_MONEY_WORDS, PATIENT_MONEY_SCREENS } from './moneyWords'

describe('the words for a patient’s money', () => {
  it('are Billed, Paid, Refunded, Due and Advance on every screen that shows it, never another word for the same', () => {
    const found = PATIENT_MONEY_SCREENS.flatMap((path) => {
      const text = readFileSync(join(__dirname, path), 'utf8')
      // A heading, a tile's label or a summary's line: the words between > and <, or a data-label.
      const labels = [...text.matchAll(/>\s*([^<>{}\n]{2,40}?)\s*</g), ...text.matchAll(/data-label="([^"]+)"/g)].map((m) => m[1].trim())
      return labels.filter((label) => OTHER_MONEY_WORDS.includes(label)).map((label) => `${path}: "${label}"`)
    })
    expect(found).toEqual([])
  })
})
