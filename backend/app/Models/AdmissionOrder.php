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
 */
#[Fillable([
    'admission_id', 'kind', 'title', 'dose', 'route', 'frequency', 'instructions', 'started_at', 'stopped_at', 'ordered_by', 'stopped_by',
    'slots', 'prn', 'stat', 'planned_stop_on', 'dose_each_time', 'telephone_doctor_id', 'confirmed_at', 'confirmed_by',
])]
class AdmissionOrder extends Model
{
    public const KINDS = ['medicine', 'instruction'];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'started_at' => 'datetime:Y-m-d H:i', 'stopped_at' => 'datetime:Y-m-d H:i',
            'slots' => 'array', 'prn' => 'boolean', 'stat' => 'boolean', 'planned_stop_on' => 'date:Y-m-d', 'dose_each_time' => 'boolean',
            'telephone_doctor_id' => 'integer', 'confirmed_at' => 'datetime:Y-m-d H:i', 'confirmed_by' => 'integer',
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

    /** Whether this person confirms the telephone orders that name them: approving IPD work, on the chart. */
    private static function confirms(User $user): bool
    {
        return $user->allows('canApproveIpd') && $user->chartsIpd();
    }
}
