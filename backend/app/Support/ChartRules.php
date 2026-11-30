<?php

namespace App\Support;

use App\Http\Controllers\Api\IpdChartController;
use App\Models\Admission;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * The bedside chart's house rules, written once for every controller that writes on it (the chart, rounds, infusions,
 * sugar rounds, fall-risk scores, handovers): who may write, while the patient is admitted, a time no later than now
 * and no earlier than the admission, and an entry made by mistake removed only by the person who made it, the same
 * day. Moved here from IpdChartController as they were.
 */
final class ChartRules
{
    /**
     * The time something happened at the bedside: not in the future, and not before the patient came in.
     *
     * @return list<string>
     */
    public static function when(Admission $admission): array
    {
        return ['required', 'date', 'before_or_equal:'.now()->addMinutes(5)->format('Y-m-d H:i:s'), 'after_or_equal:'.$admission->admitted_at->format('Y-m-d H:i:s')];
    }

    /**
     * @return array<string, string>
     */
    public static function whenMessages(string $field = 'recorded_at'): array
    {
        return ["{$field}.before_or_equal" => 'The time cannot be in the future.', "{$field}.after_or_equal" => 'The time cannot be before the patient was admitted.'];
    }

    /** A GET for those who may read the chart (IpdChartController::mayRead), anything else for those who chart. */
    public static function mustChart(Request $request): void
    {
        // Reading the chart is open to those allowed to see clinical records; writing on it is for those who chart.
        $user = $request->user();
        abort_unless($user->chartsIpd() || ($request->isMethodSafe() && IpdChartController::mayRead($user)), 403, 'Only doctors and nurses can write the bedside chart.');
    }

    public static function mustBeAdmitted(Admission $admission): void
    {
        if ($admission->status !== 'admitted') {
            throw ValidationException::withMessages(['admission' => 'This patient is no longer admitted, so the chart is closed.']);
        }
    }

    /** The house rule "own entry, made today", read from the entry's created_at. */
    public static function mustBeOwnAndRecent(Request $request, Model $entry, ?int $madeBy): void
    {
        if ($madeBy !== $request->user()->id || $entry->created_at->lt(today())) {
            throw ValidationException::withMessages(['entry' => 'An entry can be removed only on the day it was made, by the person who made it.']);
        }
    }

    /** The same rule read from a given time: an infusion's end, by when the end was entered (ended_entered_at). */
    public static function mustBeOwnAndRecentAt(Request $request, ?CarbonInterface $madeAt, ?int $madeBy): void
    {
        if ($madeBy !== $request->user()->id || $madeAt === null || $madeAt->lt(today())) {
            throw ValidationException::withMessages(['entry' => 'An entry can be removed only on the day it was made, by the person who made it.']);
        }
    }

    /**
     * An entry the screen offers to remove: the patient still admitted, and the entry the person's own, made today. The
     * printed case sheet then matches what the chart shows. The older removals keep mustBeOwnAndRecent() until their
     * part moves them here.
     */
    public static function mustBeRemovable(Request $request, Admission $admission, Model $entry, ?int $madeBy): void
    {
        if ($admission->status !== 'admitted') {
            throw ValidationException::withMessages(['entry' => 'This patient is no longer admitted, so nothing on the chart can be removed.']);
        }
        self::mustBeOwnAndRecent($request, $entry, $madeBy);
    }
}
