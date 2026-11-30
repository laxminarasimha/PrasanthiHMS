<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/*
 * The handover marks (handover_for, handover_kind, handover_at, taken_by, taken_at, taken_mark), the fall a nursing
 * note records (fell_at) and the round it charted (admission_vital_id) are not fillable: each is set only by its own
 * code, never by a note's save, so a change of the text from a page opened before them can neither set nor clear one.
 */

/**
 * A clinical, nursing or operation note written during a stay. A nursing note may be marked as a handover (for the
 * 8 AM or 8 PM handover, at another time, or for a bed move) and taken by the next nurse, may record that the patient
 * fell and when, and may name the round of observations it charted. Who may write, change or delete a note is as it
 * always was: the marks follow the note.
 */
#[Fillable(['admission_id', 'kind', 'noted_at', 'body', 'details', 'created_by', 'updated_by'])]
class AdmissionNote extends Model
{
    public const KINDS = ['clinical', 'nursing', 'ot'];

    /** The extra fields each kind of note carries besides its text. */
    public const DETAILS = [
        'clinical' => [],
        'nursing' => ['bp', 'pulse', 'temperature', 'spo2', 'resp_rate', 'intake', 'output'],
        'ot' => ['procedure', 'surgeon', 'assistant', 'anaesthetist', 'anaesthesia', 'findings', 'post_op'],
    ];

    /**
     * What a handover is for: shift, the 8 AM or 8 PM handover (handover_for is then that time); other, a handover at
     * another time, and move, one for a bed move (handover_for is then the minute it was marked). Only a shift handover
     * counts as the 8 AM or 8 PM one.
     */
    public const HANDOVER_KINDS = ['shift', 'other', 'move'];

    /** What the note said when it was taken is compared on the server only. */
    protected $hidden = ['taken_mark'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'noted_at' => 'datetime:Y-m-d H:i', 'details' => 'array',
            'handover_for' => 'datetime:Y-m-d H:i', 'handover_at' => 'datetime:Y-m-d H:i', 'taken_at' => 'datetime:Y-m-d H:i', 'fell_at' => 'datetime:Y-m-d H:i',
            'taken_by' => 'integer', 'admission_vital_id' => 'integer',
        ];
    }

    public function author(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    /** Who last changed the note. */
    public function editor(): BelongsTo
    {
        return $this->belongsTo(User::class, 'updated_by');
    }

    /** Who took the handover. */
    public function taker(): BelongsTo
    {
        return $this->belongsTo(User::class, 'taken_by');
    }

    /** The round of observations the note charted. A link to a row that is gone is read as none. */
    public function vital(): BelongsTo
    {
        return $this->belongsTo(AdmissionVital::class, 'admission_vital_id');
    }

    /**
     * What the note says now, as a short fingerprint: its kind, time, text (trimmed), boxes (sorted by name, empty
     * ones left out, each as text) and the fall it records. Never the round it charted, which is corrected on the
     * chart. The same note always gives the same fingerprint, however its boxes were ordered when saved or read back.
     */
    public function fingerprint(): string
    {
        $details = [];
        foreach (is_array($this->details) ? $this->details : [] as $key => $value) {
            if ($value === null) {
                continue;
            }
            $text = is_scalar($value) ? (string) $value : (string) json_encode($value);
            if (trim($text) !== '') {
                $details[(string) $key] = $text;
            }
        }
        ksort($details, SORT_STRING);

        return hash('sha256', (string) json_encode([
            'kind' => (string) $this->kind,
            'noted_at' => $this->noted_at?->format('Y-m-d H:i'),
            'body' => trim((string) $this->body),
            'details' => (object) $details,
            'fell_at' => $this->fell_at?->format('Y-m-d H:i'),
        ]));
    }
}
