import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { api } from '../../api'
import type { IcdCode } from '../IcdPicker'

type Props = {
  /** The diagnoses as text, one a line. */
  value: string
  onChange: (value: string) => void
  /** The ICD-10 codes of the visit. A code belongs to the row that says its name. */
  codes: IcdCode[]
  onCodes: (codes: IcdCode[]) => void
  disabled?: boolean
  invalid?: boolean
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/**
 * The diagnoses and their ICD-10 codes in one place (the owner, 2026-12-02): a diagnosis is typed in a row, the
 * ICD-10 list is searched as it is typed, and choosing from it writes the diagnosis and adds its code, shown beside
 * the row. A diagnosis in the doctor's own words has no code, and that is allowed. One empty row is always at the
 * foot. The text and the codes are saved as they always were; a code from an earlier visit whose name is on no row is
 * listed under the rows, so none is lost.
 */
export function DiagnosisRows({ value, onChange, codes, onCodes, disabled, invalid }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const lines = value === '' ? [] : value.split('\n')
  const rows = lines.length === 0 || lines[lines.length - 1].trim() !== '' ? [...lines, ''] : lines
  // The row being typed in, what the list found for its words, and which of those the arrows are on.
  const [at, setAt] = useState<number | null>(null)
  const [found, setFound] = useState<{ query: string; codes: IcdCode[] } | null>(null)
  const [pick, setPick] = useState(-1)
  const term = at === null ? '' : (rows[at] ?? '').trim()
  const coded = (line: string) => codes.find((c) => same(c.name, line))

  useEffect(() => {
    if (term.length < 2) return
    let current = true
    const timer = window.setTimeout(() => {
      api.get<IcdCode[]>('/icd-codes', { params: { q: term } }).then((res) => current && setFound({ query: term, codes: res.data }), () => undefined)
    }, 250)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [term])

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setAt(null)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const focus = (row: number) => window.setTimeout(() => box.current?.querySelector<HTMLInputElement>(`[data-dx="${row}"]`)?.focus(), 0)
  const write = (next: string[]) => {
    const kept = [...next]
    while (kept.length && kept[kept.length - 1].trim() === '') kept.pop()
    onChange(kept.join('\n'))
  }
  /** A row's words changed: a code that belonged to what it said before no longer does. */
  const set = (row: number, text: string) => {
    const was = coded(rows[row])
    if (was && !same(was.name, text) && !rows.some((line, i) => i !== row && same(line, was.name))) onCodes(codes.filter((c) => c.code !== was.code))
    write(rows.map((line, i) => (i === row ? text : line)))
    setPick(-1)
  }
  const offered = at !== null && term.length >= 2 && found?.query === term && !coded(rows[at]) ? found.codes.filter((c) => !codes.some((mine) => mine.code === c.code)).slice(0, 12) : []
  const choose = (row: number, code: IcdCode) => {
    const was = coded(rows[row])
    onCodes([...codes.filter((c) => c.code !== code.code && c.code !== was?.code), code])
    write(rows.map((line, i) => (i === row ? code.name : line)))
    setPick(-1)
    setAt(null)
    focus(row + 1)
  }
  const key = (row: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && offered.length) {
      e.preventDefault()
      setPick((i) => Math.min(i + 1, offered.length - 1))
    } else if (e.key === 'ArrowUp' && offered.length) {
      e.preventDefault()
      setPick((i) => Math.max(i - 1, -1))
    } else if (e.key === 'Enter') {
      // Enter never sends the pad: it takes the diagnosis the arrows are on, or goes to the next row.
      e.preventDefault()
      if (pick >= 0 && offered[pick]) choose(row, offered[pick])
      else if (rows[row].trim()) focus(row + 1)
    } else if (e.key === 'Escape') {
      setAt(null)
    } else if (e.key === 'Backspace' && rows[row] === '' && row > 0) {
      e.preventDefault()
      write(rows.filter((_, i) => i !== row))
      focus(row - 1)
    }
  }
  const loose = codes.filter((c) => !rows.some((line) => same(line, c.name)))

  return (
    <div className="dx-rows" ref={box}>
      {rows.map((line, i) => {
        const code = coded(line)
        return (
          <div className="dx-row" key={i}>
            <span className="pad-line-no" aria-hidden="true">
              {i + 1}.
            </span>
            <input
              data-dx={i}
              value={line}
              placeholder={i === rows.length - 1 ? 'Type a diagnosis: the ICD-10 list is searched as you type' : undefined}
              onFocus={() => setAt(i)}
              onChange={(e) => {
                setAt(i)
                set(i, e.target.value)
              }}
              onKeyDown={(e) => key(i, e)}
              aria-label={`Diagnosis ${i + 1}`}
              aria-invalid={invalid || undefined}
              autoComplete="off"
              role="combobox"
              aria-expanded={at === i && offered.length > 0}
              aria-controls="dx-pick"
            />
            {code ? (
              <span className="dx-code" title={`ICD-10 ${code.code}: ${code.name}`}>
                {code.code}
                {!disabled && (
                  <button type="button" className="link danger" onClick={() => onCodes(codes.filter((c) => c.code !== code.code))} aria-label={`Take the code ${code.code} off diagnosis ${i + 1}`} title="Keep the diagnosis, without the code">
                    ×
                  </button>
                )}
              </span>
            ) : (
              <span />
            )}
            {at === i && offered.length > 0 && (
              <ul className="picker" id="dx-pick" role="listbox">
                {offered.map((c, n) => (
                  <li key={c.code} role="option" aria-selected={n === pick}>
                    {/* Chosen on mouse-down, before the box loses the cursor. */}
                    <button type="button" className={n === pick ? 'on' : ''} onMouseDown={(e) => (e.preventDefault(), choose(i, c))} onMouseEnter={() => setPick(n)}>
                      <strong>{c.code}</strong>
                      <span>{c.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )
      })}
      {loose.length > 0 && (
        <ul className="icd-chosen" aria-label="ICD-10 codes of this visit on no row">
          {loose.map((c) => (
            <li key={c.code}>
              <b>{c.code}</b> {c.name}
              {!disabled && (
                <button type="button" className="link danger" onClick={() => onCodes(codes.filter((mine) => mine.code !== c.code))} aria-label={`Remove ${c.code}`}>
                  ×
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
