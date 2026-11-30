<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * A running bottle's rate as it was changed ("60 ml/hr" from 11:00 AM), written by the nurse as she set it. Nothing is
 * ever worked out from a rate: not a volume, not a dose.
 */
#[Fillable(['admission_dose_id', 'changed_at', 'rate', 'changed_by'])]
class AdmissionDoseRate extends Model
{
    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return ['changed_at' => 'datetime:Y-m-d H:i'];
    }

    public function dose(): BelongsTo
    {
        return $this->belongsTo(AdmissionDose::class, 'admission_dose_id');
    }

    public function changer(): BelongsTo
    {
        return $this->belongsTo(User::class, 'changed_by');
    }
}
