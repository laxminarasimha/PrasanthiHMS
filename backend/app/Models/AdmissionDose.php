<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;

/**
 * One entry on the medicine chart: a dose given, held back, or refused. One recorded on the medicine chart says which
 * time it was for (slot: "HH:mm", PRN or STAT, on the chart day slot_on), and the amount given when the dose is
 * decided at each time, as the nurse wrote it. Entries from before the chart have neither: they are filed in a time
 * when the chart is read, and never written back.
 *
 * A given dose of an order given as an infusion is a bottle (or a run of a medicine): started at given_at, at the rate
 * written then, running until ended_at is recorded, with the volume that went in, and its later rate changes as
 * entries of their own. An insulin dose recorded at a sugar round names the reading it was decided on.
 */
#[Fillable([
    'admission_order_id', 'given_at', 'status', 'remarks', 'given_by', 'slot', 'slot_on', 'dose_given',
    'rate', 'ended_at', 'ended_by', 'ended_entered_at', 'volume_ml', 'admission_vital_id',
])]
class AdmissionDose extends Model
{
    public const STATUSES = ['given', 'held', 'refused'];

    /**
     * A bottle of an order with no set times recorded as running this long is asked about: "No end recorded since
     * 28 Nov 10:30 AM (26 h): check it" on the Ward card and in To do, from running_since plus these hours (the untimed
     * Ward item's check_from), so both turn at the same minute.
     */
    public const UNENDED_CHECK_HOURS = 24;

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'given_at' => 'datetime:Y-m-d H:i', 'slot_on' => 'date:Y-m-d',
            'ended_at' => 'datetime:Y-m-d H:i', 'ended_entered_at' => 'datetime:Y-m-d H:i', 'ended_by' => 'integer', 'volume_ml' => 'integer', 'admission_vital_id' => 'integer',
        ];
    }

    public function order(): BelongsTo
    {
        return $this->belongsTo(AdmissionOrder::class, 'admission_order_id');
    }

    public function giver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'given_by');
    }

    /** Who recorded a bottle's end. */
    public function ender(): BelongsTo
    {
        return $this->belongsTo(User::class, 'ended_by');
    }

    /** The intake entry a finished bottle was added to, if it was (one at most). */
    public function intake(): HasOne
    {
        return $this->hasOne(AdmissionFluid::class, 'admission_dose_id');
    }

    /** A running bottle's rate changes, oldest first. The bottle's own rate is the one it was started at. */
    public function rates(): HasMany
    {
        return $this->hasMany(AdmissionDoseRate::class)->orderBy('changed_at')->orderBy('id');
    }

    /** The sugar reading an insulin dose was decided on. A link to a row that is gone is read as none. */
    public function vital(): BelongsTo
    {
        return $this->belongsTo(AdmissionVital::class, 'admission_vital_id');
    }

    /**
     * The bottles started: given doses of the orders of the IV chart (AdmissionOrder::scopeInfusions).
     *
     * @param  Builder<AdmissionDose>  $query
     */
    public function scopeInfusionStarts(Builder $query): void
    {
        $query->where('status', 'given')->whereIn('admission_order_id', AdmissionOrder::query()->infusions()->select('id'));
    }

    /**
     * A running bottle: started, and no end recorded. The one rule for "a bottle of this stay is running", whatever
     * reads it (the medicine chart, the fall-risk hint, the day's intake left out); how long ago it started is never
     * a reason to leave it out.
     *
     * @param  Builder<AdmissionDose>  $query
     */
    public function scopeRunning(Builder $query): void
    {
        $query->infusionStarts()->whereNull('ended_at');
    }

    /**
     * The entries of one stay, or of several, through their orders.
     *
     * @param  Builder<AdmissionDose>  $query
     * @param  int|iterable<int>  $admissionIds
     */
    public function scopeOfStay(Builder $query, int|iterable $admissionIds): void
    {
        $ids = is_int($admissionIds) ? [$admissionIds] : collect($admissionIds)->map(fn ($id) => (int) $id)->all();
        $query->whereIn('admission_order_id', AdmissionOrder::query()->whereIn('admission_id', $ids)->select('id'));
    }
}
