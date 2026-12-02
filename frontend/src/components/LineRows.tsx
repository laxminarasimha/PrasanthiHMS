import { useRef, type KeyboardEvent } from 'react'

type Props = {
  /** The whole text, one line a row. */
  value: string
  onChange: (value: string) => void
  /** What a row is, for a screen reader: "Complaint" gives "Complaint 1", "Complaint 2"… */
  label: string
  placeholder?: string
  /**
   * A second, narrow box on each row (how long a complaint has lasted, say), with what it is called. The two are kept as
   * one line of the text, "Fever × 3 days", which is how it is read on the prescription.
   */
  second?: { label: string; placeholder: string; /** What stands between the two in the text, in place of " × ": " — by " for a test and when it is wanted by. */ between?: string }
  invalid?: boolean
}

/** Between a row's two boxes in the text, as doctors write it: "Fever × 3 days". */
const TIMES = ' × '

const split = (line: string, between: string): [string, string] => {
  const at = line.lastIndexOf(between)
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + between.length)]
}
const join = (first: string, second: string, between: string) => (second.trim() ? `${first}${between}${second}` : first)

/**
 * A part of the visit written a line at a time (complaints, diagnoses), as rows: there is always one empty row at the
 * foot, so the next one is typed without pressing anything (the owner, 2026-12-02, as in HealthPlix). The text is kept
 * as it always was, one line a row, so what is saved, printed and brought over from an earlier visit is unchanged.
 * Enter goes to the next row; Backspace in an empty row takes it away.
 */
export function LineRows({ value, onChange, label, placeholder, second, invalid }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const lines = value === '' ? [] : value.split('\n')
  // The rows shown: every line, and an empty one at the foot unless the last line is already empty.
  const rows = lines.length === 0 || lines[lines.length - 1].trim() !== '' ? [...lines, ''] : lines
  const focus = (row: number, part = 0) => window.setTimeout(() => box.current?.querySelector<HTMLInputElement>(`[data-line="${row}-${part}"]`)?.focus(), 0)
  /** The text with one row changed. Empty rows at the foot are not kept: the empty row shown is not part of the text. */
  const write = (next: string[]) => {
    const kept = [...next]
    while (kept.length && kept[kept.length - 1].trim() === '') kept.pop()
    onChange(kept.join('\n'))
  }
  const set = (row: number, text: string) => write(rows.map((line, i) => (i === row ? text : line)))
  const key = (row: number, part: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      // Enter never sends the pad: it goes on to the row's next box, or to the next row.
      e.preventDefault()
      if (second && part === 0) focus(row, 1)
      else if (rows[row].trim()) focus(row + 1)
    } else if (e.key === 'Backspace' && rows[row] === '' && row > 0) {
      e.preventDefault()
      write(rows.filter((_, i) => i !== row))
      focus(row - 1, 0)
    }
  }

  return (
    <div className={`pad-lines${second ? ' two' : ''}`} ref={box}>
      {rows.map((line, i) => {
        const between = second?.between ?? TIMES
        const [first, more] = second ? split(line, between) : [line, '']
        return (
          <div className="pad-line" key={i}>
            <span className="pad-line-no" aria-hidden="true">
              {i + 1}.
            </span>
            <input
              data-line={`${i}-0`}
              value={first}
              placeholder={i === lines.length || lines.length === 0 ? placeholder : undefined}
              onChange={(e) => set(i, second ? join(e.target.value, more, between) : e.target.value)}
              onKeyDown={(e) => key(i, 0, e)}
              aria-label={`${label} ${i + 1}`}
              aria-invalid={invalid || undefined}
              autoComplete="off"
            />
            {second && (
              <input
                data-line={`${i}-1`}
                className="pad-line-more"
                value={more}
                placeholder={second.placeholder}
                onChange={(e) => set(i, join(first, e.target.value, between))}
                onKeyDown={(e) => key(i, 1, e)}
                aria-label={`${second.label} of ${label.toLowerCase()} ${i + 1}`}
                autoComplete="off"
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
