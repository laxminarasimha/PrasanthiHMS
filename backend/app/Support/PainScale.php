<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionVital;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Validation\ValidationException;

/**
 * The booklet's two pain scales, as the server keeps them: FLACC (five items, 0 to 2 each, offered until the 6th
 * birthday) and the numeric rating 0 to 10 (from the 6th birthday). Whoever charts scores pain at any round, and
 * either scale may be chosen for one score (the owner, 30 Nov). The FLACC total is worked out here from the five
 * items, never taken from the page. The words of both scales live once, on the screen (painScales.ts).
 */
final class PainScale
{
    /** FLACC is offered until this birthday; the numeric rating from it. */
    public const FLACC_UNTIL_YEARS = 6;

    /** The scale for someone born then, at a time: FLACC before the 6th birthday, the numeric rating from it; null with no birth date. */
    public static function forAge(?CarbonInterface $born, CarbonInterface $at): ?string
    {
        if ($born === null) {
            return null;
        }

        return CarbonImmutable::instance($born)->startOfDay()->addYearsNoOverflow(self::FLACC_UNTIL_YEARS)->gt($at) ? 'flacc' : 'nrs';
    }

    /** The scale for this stay's patient now: what the round form offers when nothing was used on the stay yet. */
    public static function forStay(Admission $admission, CarbonInterface $now): ?string
    {
        $born = $admission->patient()->value('date_of_birth');

        return self::forAge($born ? CarbonImmutable::parse((string) $born) : null, $now);
    }

    /**
     * The FLACC total of the five items, each 0, 1 or 2. Each one missing or not one of those is refused, under its own
     * name ("{$prefix}pain_detail.face"), so the form can say which.
     *
     * @param  array<string, mixed>  $detail
     */
    public static function flaccTotal(array $detail, string $prefix = ''): int
    {
        $total = 0;
        $missing = [];
        foreach (AdmissionVital::FLACC_ITEMS as $item) {
            $points = $detail[$item] ?? null;
            if (! is_int($points) && ! (is_string($points) && ctype_digit($points))) {
                $missing["{$prefix}pain_detail.{$item}"] = 'Choose 0, 1 or 2 for '.self::itemName($item).'.';

                continue;
            }
            $points = (int) $points;
            if ($points < 0 || $points > 2) {
                $missing["{$prefix}pain_detail.{$item}"] = 'Choose 0, 1 or 2 for '.self::itemName($item).'.';

                continue;
            }
            $total += $points;
        }
        if ($missing !== []) {
            throw ValidationException::withMessages($missing);
        }

        return $total;
    }

    /**
     * The five items as they are stored: each item's points as a whole number, in the booklet's order.
     *
     * @param  array<string, mixed>  $detail
     * @return array<string, int>
     */
    public static function flaccDetail(array $detail): array
    {
        $out = [];
        foreach (AdmissionVital::FLACC_ITEMS as $item) {
            $out[$item] = (int) ($detail[$item] ?? 0);
        }

        return $out;
    }

    /** A FLACC item as the booklet names it: Face, Legs, Activity, Cry, Consolability. */
    public static function itemName(string $item): string
    {
        return ucfirst($item);
    }
}
