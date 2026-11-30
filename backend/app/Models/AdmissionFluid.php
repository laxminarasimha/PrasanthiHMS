<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Fluid taken in or passed out by an inpatient, in millilitres. From the nursing chart on, an entry may say which round
 * (vitals row) it was written with, and an intake which finished bottle it came from (one intake per bottle). Entries
 * from before have neither, and are never linked afterwards.
 */
#[Fillable(['admission_id', 'recorded_at', 'direction', 'kind', 'amount_ml', 'notes', 'recorded_by', 'admission_vital_id', 'admission_dose_id'])]
class AdmissionFluid extends Model
{
    public const KINDS = ['in' => ['Oral', 'IV fluid', 'Blood', 'Tube feed', 'Other'], 'out' => ['Urine', 'Drain', 'Vomit', 'Stool', 'Ryles tube', 'Other']];

    /**
     * The booklet's intake and output columns, and the kinds each holds (the owner, 30 Nov): IV = IV fluid and blood
     * (and finished bottles added to the intake); Oral/RT = oral and tube feed; Output = urine; Others = every other
     * output. "Other" intake, and any kind an older page wrote that is not listed, falls in no column: it still
     * counts in its side's total, and is shown and printed by its name.
     */
    public const IO_COLUMNS = [
        'iv' => ['direction' => 'in', 'kinds' => ['IV fluid', 'Blood']],
        'oral_rt' => ['direction' => 'in', 'kinds' => ['Oral', 'Tube feed']],
        'output' => ['direction' => 'out', 'kinds' => ['Urine']],
        'others' => ['direction' => 'out', 'kinds' => ['Drain', 'Vomit', 'Stool', 'Ryles tube', 'Other']],
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['recorded_at' => 'datetime:Y-m-d H:i'];
    }

    public function recorder(): BelongsTo
    {
        return $this->belongsTo(User::class, 'recorded_by');
    }

    /** The round this entry was written with. A link to a row that is gone is read as none. */
    public function vital(): BelongsTo
    {
        return $this->belongsTo(AdmissionVital::class, 'admission_vital_id');
    }

    /** The finished bottle this intake came from. */
    public function dose(): BelongsTo
    {
        return $this->belongsTo(AdmissionDose::class, 'admission_dose_id');
    }

    /** The column of the booklet's chart an entry falls in: iv, oral_rt, output or others; null for none (see IO_COLUMNS). */
    public static function columnOf(string $direction, string $kind): ?string
    {
        $kind = trim($kind);
        foreach (self::IO_COLUMNS as $column => $holds) {
            if ($holds['direction'] === $direction && in_array($kind, $holds['kinds'], true)) {
                return $column;
            }
        }

        return null;
    }
}
