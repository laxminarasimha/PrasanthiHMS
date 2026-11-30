<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Validation\ValidationException;

/**
 * A score of a stay, kept as it was scored: each answer with its points, the total and the band, so the record and
 * the print never score it again. Only the Morse fall-risk scale so far. A wrong score is put right by a new one: the
 * latest counts.
 */
#[Fillable(['admission_id', 'scale', 'scored_at', 'items', 'total', 'band', 'occasion', 'remarks', 'scored_by'])]
class AdmissionScore extends Model
{
    /**
     * The booklet's Morse fall-risk scale ("Patient Fall Risk Assessment Scale (Morse)"), its words as it prints them:
     * each item, its answers and their points. Defined here alone: the screens and the print are sent it.
     */
    public const MORSE = [
        'falls' => ['label' => 'History of Falls', 'answers' => ['yes' => ['Yes', 25], 'no' => ['No', 0]]],
        'secondary' => ['label' => 'Secondary Diagnosis', 'answers' => ['yes' => ['Yes', 15], 'no' => ['No', 0]]],
        'aid' => ['label' => 'Ambulatory Aid', 'answers' => ['furniture' => ['Furniture', 30], 'crutches' => ['Crutches/Cane/Walker', 15], 'none' => ['None / Bedrest / Wheel Chair', 0]]],
        'iv' => ['label' => 'IV / Heparin Lock', 'answers' => ['yes' => ['Yes', 20], 'no' => ['No', 0]]],
        'gait' => ['label' => 'Gait / Transferring', 'answers' => ['impaired' => ['Impaired', 20], 'weak' => ['Weak', 10], 'normal' => ['Normal / Bedrest / Immobile', 0]]],
        'mental' => ['label' => 'Mental Status', 'answers' => ['forgets' => ['Forgets Limitations', 15], 'oriented' => ['Oriented to Own Ability', 0]]],
    ];

    /** The booklet's bands: Low Risk 0-24, Moderate Risk 25-44, High Risk 45 and over. */
    public const BANDS = [
        ['key' => 'low', 'from' => 0, 'to' => 24, 'label' => 'Low Risk'],
        ['key' => 'moderate', 'from' => 25, 'to' => 44, 'label' => 'Moderate Risk'],
        ['key' => 'high', 'from' => 45, 'to' => null, 'label' => 'High Risk'],
    ];

    /**
     * What made a score due, filled in by the server, never asked: the admission, the daily score, a bed move, a fall,
     * an operation (an OT note since the last score), the case reopened, or other when nothing was due.
     */
    public const OCCASIONS = ['admission', 'daily', 'moved', 'fall', 'operation', 'reopened', 'other'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['scored_at' => 'datetime:Y-m-d H:i', 'items' => 'array', 'total' => 'integer'];
    }

    public function admission(): BelongsTo
    {
        return $this->belongsTo(Admission::class);
    }

    public function scorer(): BelongsTo
    {
        return $this->belongsTo(User::class, 'scored_by');
    }

    /**
     * A Morse score from its six answers, each the key of one of its item's answers ("yes", "furniture" ...): every
     * item, in the scale's order, with its points, the total and the band. Nothing is taken as an answer that was not
     * given: an item left out, or an answer the item does not have, is refused under answers.{item}. Anything else in
     * $answers is not read.
     *
     * @param  array<string, mixed>  $answers
     * @return array{items: list<array{key: string, answer: string, points: int}>, total: int, band: string}
     */
    public static function morse(array $answers): array
    {
        $items = [];
        $wrong = [];
        foreach (self::MORSE as $key => $item) {
            $answer = $answers[$key] ?? null;
            if (! is_string($answer) || trim($answer) === '') {
                $wrong["answers.{$key}"] = "Answer {$item['label']}.";

                continue;
            }
            if (! array_key_exists($answer, $item['answers'])) {
                $wrong["answers.{$key}"] = 'Choose one of the answers for '.$item['label'].'.';

                continue;
            }
            $items[] = ['key' => $key, 'answer' => $answer, 'points' => $item['answers'][$answer][1]];
        }
        if ($wrong !== []) {
            throw ValidationException::withMessages($wrong);
        }
        $total = array_sum(array_column($items, 'points'));

        return ['items' => $items, 'total' => $total, 'band' => self::bandOf($total)];
    }

    /** The band a Morse total falls in: low, moderate or high. */
    public static function bandOf(int $total): string
    {
        foreach (self::BANDS as $band) {
            if ($total >= $band['from'] && ($band['to'] === null || $total <= $band['to'])) {
                return $band['key'];
            }
        }

        // Below 0 cannot be scored; read as the lowest band rather than as nothing.
        return 'low';
    }
}
