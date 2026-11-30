<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * Something the doctor ordered for an inpatient: a medicine, or an instruction such as diet or nursing care.
 *
 * A medicine order written on the medicine chart also carries the times the doctor ticked (slots), whether it is given
 * as needed (prn) or once now (stat), the last day of a course, and whether the dose is decided at each time. Each is
 * empty on an order written before the chart had them: App\Support\DoseSlots then reads its times from the word.
 * An order a doctor gave by telephone names that doctor, and stays "not yet confirmed" until that doctor confirms it.
 *
 * From the nursing chart on, a medicine order may be given as an infusion (infusion: fluid, a bottle of IV fluid; drug,
 * a medicine run in), whose doses are its bottles, and may be marked insulin by the doctor. Neither is ever worked out
 * from the order's name, route or the pharmacy's type: empty is an order written before, never "no".
 */
#[Fillable([
    'admission_id', 'kind', 'title', 'dose', 'route', 'frequency', 'instructions', 'started_at', 'stopped_at', 'ordered_by', 'stopped_by',
    'slots', 'prn', 'stat', 'planned_stop_on', 'dose_each_time', 'telephone_doctor_id', 'confirmed_at', 'confirmed_by',
    'infusion', 'insulin',
])]
class AdmissionOrder extends Model
{
    public const KINDS = ['medicine', 'instruction'];

    /** How an infusion is given: fluid, a bottle of IV fluid; drug, a medicine run in. */
    public const INFUSIONS = ['fluid', 'drug'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'started_at' => 'datetime:Y-m-d H:i', 'stopped_at' => 'datetime:Y-m-d H:i',
            'slots' => 'array', 'prn' => 'boolean', 'stat' => 'boolean', 'planned_stop_on' => 'date:Y-m-d', 'dose_each_time' => 'boolean',
            'telephone_doctor_id' => 'integer', 'confirmed_at' => 'datetime:Y-m-d H:i', 'confirmed_by' => 'integer',
            'insulin' => 'boolean',
        ];
    }

    public function admission(): BelongsTo
    {
        return $this->belongsTo(Admission::class);
    }

    public function doses(): HasMany
    {
        return $this->hasMany(AdmissionDose::class)->orderByDesc('given_at')->orderByDesc('id');
    }

    public function orderer(): BelongsTo
    {
        return $this->belongsTo(User::class, 'ordered_by');
    }

    public function stopper(): BelongsTo
    {
        return $this->belongsTo(User::class, 'stopped_by');
    }

    /** The doctor who gave this order by telephone. */
    public function telephoneDoctor(): BelongsTo
    {
        return $this->belongsTo(User::class, 'telephone_doctor_id');
    }

    public function confirmer(): BelongsTo
    {
        return $this->belongsTo(User::class, 'confirmed_by');
    }

    /** Whether a doctor gave this order by telephone (T.O.), for someone else to write down. */
    public function isTelephone(): bool
    {
        return $this->telephone_doctor_id !== null;
    }

    /**
     * Whether this person may confirm this telephone order now: only the doctor who gave it, while they may approve IPD
     * work and have the bedside chart (Confirm is on the medicine chart), and only once. The confirm button and the
     * doctor's To do line both ask this, so the line reaches exactly who may confirm.
     */
    public function mayConfirm(User $user): bool
    {
        return $this->isTelephone() && $this->confirmed_at === null && $user->id === (int) $this->telephone_doctor_id && self::confirms($user);
    }

    /**
     * The telephone orders this person is still to confirm: the same rule as mayConfirm(), as a query. Nothing for
     * someone who may not approve IPD work, or does not have the bedside chart, whoever the orders name.
     *
     * @param  Builder<AdmissionOrder>  $query
     */
    public function scopeToConfirmBy(Builder $query, User $user): void
    {
        $query->whereNotNull('telephone_doctor_id')->where('telephone_doctor_id', $user->id)->whereNull('confirmed_at');
        if (! self::confirms($user)) {
            $query->whereRaw('1 = 0');
        }
    }

    /**
     * The orders of the IV chart: medicines the doctor marked as given as an infusion (an IV fluid, or a medicine run
     * in). Nothing else is one, whatever its route says.
     *
     * @param  Builder<AdmissionOrder>  $query
     */
    public function scopeInfusions(Builder $query): void
    {
        $query->where('kind', 'medicine')->whereIn('infusion', self::INFUSIONS);
    }

    /**
     * The orders whose doses are rows of the diabetic chart: those the doctor marked insulin, and, from before the
     * mark, those whose dose is decided at each time with the mark left empty, which the chart lists in a group of
     * their own, "not marked insulin" (the owner, 30 Nov). An order marked "not insulin" is never one. Nor is an
     * insulin drip (an infusion marked insulin): its bottles are on the IV chart, and the diabetic chart shows it
     * running beside each reading, read from the bottle.
     *
     * @param  Builder<AdmissionOrder>  $query
     */
    public function scopeOnDiabeticChart(Builder $query): void
    {
        $query->where('kind', 'medicine')->whereNull('infusion')
            ->where(fn (Builder $q) => $q->where('insulin', true)->orWhere(fn (Builder $older) => $older->whereNull('insulin')->where('dose_each_time', true)));
    }

    /**
     * Which group of the diabetic chart this order's doses are in, by the same rule as scopeOnDiabeticChart():
     * insulin (marked so by the doctor), not_marked (an older dose decided at each time, the mark left empty), or null
     * when they are not on that chart.
     */
    public function insulinGroup(): ?string
    {
        if ($this->kind !== 'medicine' || $this->infusion !== null) {
            return null;
        }

        return match (true) {
            $this->insulin === true => 'insulin',
            $this->insulin === null && $this->dose_each_time === true => 'not_marked',
            default => null,
        };
    }

    /** Whether this person confirms the telephone orders that name them: approving IPD work, on the chart. */
    private static function confirms(User $user): bool
    {
        return $user->allows('canApproveIpd') && $user->chartsIpd();
    }
}
