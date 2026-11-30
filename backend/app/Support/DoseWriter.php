<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
use App\Models\User;
use LogicException;

/**
 * Records one dose, written once for the medicine chart (storeDose) and the sugar round's insulin: the body of
 * storeDose's database step. The caller reads the settings and the ids of the other orders of the same medicine before
 * its step, and passes them in; inside the step the first statement is the lock of those order rows, in id order
 * (never the case), so nothing is read before it: on the live database the first plain read of a step fixes what its
 * later plain reads see, and a dose saved by another nurse while this one waited on the lock would otherwise be unseen.
 * A refusal is keyed under $prefix ("insulin." on the sugar round), confirm_repeat at the top level.
 *
 * Its signature is the contract the parts share; the IV and diabetic charts' part fills it in and moves storeDose's
 * step into it. Until then nothing calls it.
 */
final class DoseWriter
{
    /**
     * @param  array<string, mixed>  $data  as storeDose validates it
     * @param  list<int>  $sameIds  the other orders of the same medicine in this stay, read before the step
     * @param  array<string, mixed>  $settings  DoseSlots::settings(), read before the step
     * @param  ?int  $vitalId  the sugar reading an insulin dose was decided on
     */
    public static function record(Admission $admission, AdmissionOrder $order, User $by, array $data, array $sameIds, array $settings, ?int $vitalId = null, string $prefix = ''): AdmissionDose
    {
        throw new LogicException('Not built yet: doses are recorded by storeDose until the IV and diabetic charts move its step here.');
    }
}
