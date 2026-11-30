<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionVital;
use App\Models\User;
use Carbon\CarbonInterface;
use LogicException;

/**
 * A round at the bedside, written once for the round form (POST …/chart/round) and for a nursing note that charts its
 * figures (POST …/notes with round): the rules of its fields under a prefix, and the writing of its vitals row and the
 * intake and output written with it, inside the caller's database step. It locks nothing and never holds the case.
 *
 * Its two methods are the contract the parts share; the round's own part of the nursing chart fills them in. Until
 * then nothing calls them.
 */
final class ChartRound
{
    /**
     * Validation rules for a round's fields under a prefix ('' or 'round.'), for this stay.
     *
     * @return array<string, mixed>
     */
    public static function rules(Admission $admission, string $prefix = ''): array
    {
        throw new LogicException('Not built yet: the round is written by its own part of the nursing chart.');
    }

    /**
     * Writes the round inside the caller's step: the vitals row (when any reading is given) and its intake and output
     * rows, linked to it only when it carries a TPR reading. Throws a ValidationException keyed under $prefix: nothing
     * entered, a repeat to confirm, a wrong kind.
     *
     * @param  array<string, mixed>  $data
     */
    public static function write(Admission $admission, User $by, array $data, CarbonInterface $at, string $prefix = ''): ?AdmissionVital
    {
        throw new LogicException('Not built yet: the round is written by its own part of the nursing chart.');
    }
}
