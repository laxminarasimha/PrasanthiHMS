<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\LabOrder;
use Illuminate\Database\Eloquent\Builder;

/**
 * The lab orders of a stay: the patient's orders made from the day of admission to the day they left (or today, while
 * they are still in). The one rule the investigations chart and the case sheet both read, so the two never disagree.
 */
final class StayLabOrders
{
    /** @return Builder<LabOrder> */
    public static function query(Admission $admission): Builder
    {
        return LabOrder::where('patient_id', $admission->patient_id)
            ->whereBetween('ordered_at', [$admission->admitted_at->copy()->startOfDay(), ($admission->discharged_at ?? now())->copy()->endOfDay()]);
    }
}
