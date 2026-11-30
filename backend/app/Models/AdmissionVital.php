<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * One set of bedside observations for an inpatient. From the nursing chart on, a round may also carry its pain scale
 * and FLACC items, urine sugar and ketones read from a strip, and a sugar meter's HI or LO (the number then empty).
 * One row may hold TPR, sugar, urine and pain together: each reader takes the rows it needs by its own named set.
 */
#[Fillable([
    'admission_id', 'recorded_at', 'temperature_f', 'pulse', 'bp_systolic', 'bp_diastolic', 'resp_rate', 'spo2', 'blood_sugar', 'pain_score', 'notes', 'recorded_by',
    'pain_scale', 'pain_detail', 'urine_sugar', 'urine_ketones', 'blood_sugar_mark',
])]
class AdmissionVital extends Model
{
    public const READINGS = ['temperature_f', 'pulse', 'bp_systolic', 'bp_diastolic', 'resp_rate', 'spo2', 'blood_sugar', 'pain_score'];

    /** The readings of a TPR round: a row with any of them is a row of the TPR chart, and only these ask "record this too?". */
    public const TPR_READINGS = ['temperature_f', 'pulse', 'bp_systolic', 'bp_diastolic', 'resp_rate', 'spo2'];

    /**
     * What a round must hold to count as the vitals taken, restarting the hours until the next are due: temperature,
     * pulse and respiration together. A BP or SpO₂ spot check alone does not (the owner, 30 Nov).
     */
    public const ROUND_NEEDS = ['temperature_f', 'pulse', 'resp_rate'];

    /** The readings of the diabetic chart: a meter's number or its HI/LO, and a urine strip's sugar and ketones. */
    public const SUGAR_READINGS = ['blood_sugar', 'blood_sugar_mark', 'urine_sugar', 'urine_ketones'];

    /** A urine strip as it reads; empty means not tested. */
    public const URINE_SUGAR = ['Nil', 'Trace', '+', '++', '+++', '++++'];

    public const URINE_KETONES = ['Nil', 'Trace', '+', '++', '+++'];

    /** A sugar meter's word for a reading beyond its range, kept as the meter shows it, never as a number. */
    public const SUGAR_MARKS = ['HI', 'LO'];

    /** nrs: the 0-10 numeric rating; flacc: the five FLACC items, whose sum is the score. Empty: an older score. */
    public const PAIN_SCALES = ['nrs', 'flacc'];

    public const FLACC_ITEMS = ['face', 'legs', 'activity', 'cry', 'consolability'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['recorded_at' => 'datetime:Y-m-d H:i', 'temperature_f' => 'float', 'pain_detail' => 'array'];
    }

    public function recorder(): BelongsTo
    {
        return $this->belongsTo(User::class, 'recorded_by');
    }

    /**
     * The rows of the TPR chart: those with any TPR reading. A row holding only sugar, urine or pain is not one.
     *
     * @param  Builder<AdmissionVital>  $query
     */
    public function scopeTprRows(Builder $query): void
    {
        $query->where(fn (Builder $q) => self::anyOf($q, self::TPR_READINGS));
    }

    /**
     * The rows of the diabetic chart: those with a sugar reading, a meter's HI or LO, or a urine check.
     *
     * @param  Builder<AdmissionVital>  $query
     */
    public function scopeSugarRows(Builder $query): void
    {
        $query->where(fn (Builder $q) => self::anyOf($q, self::SUGAR_READINGS));
    }

    /**
     * The rows of the pain page: those with a pain score, on any scale or none said.
     *
     * @param  Builder<AdmissionVital>  $query
     */
    public function scopePainRows(Builder $query): void
    {
        $query->whereNotNull('pain_score');
    }

    /**
     * Which of these readings a dose was decided on (an insulin dose of a sugar round links its reading): such a
     * reading is not removed until the dose is. One query, whatever the number of rows.
     *
     * @param  iterable<int>  $vitalIds
     * @return list<int>
     */
    public static function linkedToDoses(iterable $vitalIds): array
    {
        $ids = collect($vitalIds)->filter()->map(fn ($id) => (int) $id)->unique()->values();
        if ($ids->isEmpty()) {
            return [];
        }

        return AdmissionDose::query()->whereIn('admission_vital_id', $ids)->distinct()->pluck('admission_vital_id')->map(fn ($id) => (int) $id)->sort()->values()->all();
    }

    /**
     * @param  Builder<AdmissionVital>  $query
     * @param  list<string>  $columns
     */
    private static function anyOf(Builder $query, array $columns): void
    {
        foreach ($columns as $column) {
            $query->orWhereNotNull($column);
        }
    }
}
