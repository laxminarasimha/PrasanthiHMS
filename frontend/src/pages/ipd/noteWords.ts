import type { NoteKind } from '../../types'

/**
 * The kinds of note written during a stay, as the Notes tab and the printed case sheet name them: `label` for the
 * filter on a computer, `tag` for the filter on a phone and the pill on a card, `add` for the button that starts one.
 */
export const NOTE_KINDS: { key: NoteKind; label: string; add: string; tag: string }[] = [
  { key: 'clinical', label: 'Clinical notes', add: 'Clinical note', tag: 'Clinical' },
  { key: 'nursing', label: 'Nursing notes', add: 'Nursing note', tag: 'Nursing' },
  { key: 'ot', label: 'OT notes', add: 'OT note', tag: 'OT' },
]

/** A kind of note as the screen names it, for one the screen does not know (a kind added by a newer server): never a crash. */
export const kindOf = (kind: string) => NOTE_KINDS.find((k) => k.key === kind) ?? { key: kind as NoteKind, label: 'Other notes', add: 'Note', tag: 'Note' }

/** The extra boxes each kind of note has besides its main text. A new nursing note has none: its figures go on the chart. */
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

/**
 * Layouts a note's text may start from, never forced: SOAP on a clinical note (Subjective, Objective, Assessment,
 * Plan), and SBAR on a handover (Situation, Background, Assessment, Recommendation), as the owner chose on 30 Nov 2026.
 */
export const NOTE_LAYOUTS = {
  soap: { label: 'SOAP layout', title: 'Lays the note out as Subjective, Objective, Assessment, Plan', text: 'S: \nO: \nA: \nP: ' },
  sbar: { label: 'SBAR layout', title: 'Lays the handover out as Situation, Background, Assessment, Recommendation', text: 'Situation: \nBackground: \nAssessment: \nRecommendation: ' },
} as const

/** The filter of the notes given as handovers, beside the kinds. */
export const HANDOVER_FILTER = { label: 'Handovers', tag: 'Handovers' }
