import type { NoteKind } from '../../types'

/** The kinds of note written during a stay, as the Notes tab and the printed case sheet name them. */
export const NOTE_KINDS: { key: NoteKind; label: string; add: string; tag: string }[] = [
  { key: 'clinical', label: 'Clinical notes', add: 'Clinical note', tag: 'Clinical' },
  { key: 'nursing', label: 'Nursing notes', add: 'Nursing note', tag: 'Nursing' },
  { key: 'ot', label: 'OT notes', add: 'OT note', tag: 'OT' },
]

/** The extra boxes each kind of note has besides its main text. */
export const NOTE_DETAILS: Record<NoteKind, { key: string; label: string; wide?: boolean }[]> = {
  clinical: [],
  nursing: [
    { key: 'bp', label: 'BP' }, { key: 'pulse', label: 'Pulse (/min)' }, { key: 'temperature', label: 'Temp (°F)' }, { key: 'spo2', label: 'SpO₂ (%)' },
    { key: 'resp_rate', label: 'Resp. rate' }, { key: 'intake', label: 'Intake (ml)' }, { key: 'output', label: 'Output (ml)' },
  ],
  ot: [
    { key: 'procedure', label: 'Procedure', wide: true }, { key: 'surgeon', label: 'Surgeon' }, { key: 'assistant', label: 'Assistant' },
    { key: 'anaesthetist', label: 'Anaesthetist' }, { key: 'anaesthesia', label: 'Anaesthesia' },
    { key: 'findings', label: 'Findings', wide: true }, { key: 'post_op', label: 'Post-operative instructions', wide: true },
  ],
}
