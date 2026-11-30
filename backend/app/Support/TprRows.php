<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionVital;
use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Support\Collection;

/**
 * The rows of the TPR and intake / output chart, worked out on the server so the screen and the printed sheet agree
 * by construction: one row per round. A round is a vitals row with any of T, P, BP, RR or SpO₂, with the intake and
 * output written with it. An older entry, written before rounds were linked, joins a round only at the same minute and
 * by the same person, never by a nearby time; intake and output that join none are a row of their own, as on paper,
 * and so is each finished bottle added to the intake ("from the 9:00 AM bottle"). A link to a vitals row that holds no
 * TPR reading, or to one that is gone, is read as none. Rows holding only sugar, urine or pain are not TPR rows: they
 * are the diabetic and pain pages'. Every intake and output entry of the days asked for is on exactly one row.
 */
final class TprRows
{
    /** A row entered more than this long after its time is marked "entered 10:40". */
    public const LATE_MINUTES = 60;

    /**
     * GET …/chart/rounds: the rounds of the stay by fluid day, the days from..to by their dates (the whole stay when
     * they are left out), each with its 24-hour totals and what its intake leaves out; the pain scores of those days;
     * and how many TPR rows that is. Uncapped. Who is looking decides only which rows may be removed now.
     *
     * The chart's own answer passes the fluid days and the bottles it has already read.
     *
     * @param  list<array<string, mixed>>|null  $bottles  FluidDays::bottles()
     * @return array<string, mixed>
     */
    public static function rounds(Admission $admission, User $viewer, CarbonInterface $now, ?string $from = null, ?string $to = null, ?FluidDays $days = null, ?array $bottles = null): array
    {
        $days ??= FluidDays::of($admission, $now);
        [$low, $high] = $days->window($from, $to);
        $timed = function ($query) use ($low, $high) {
            if ($low !== null) {
                $query->where('recorded_at', '>=', $low);
            }
            if ($high !== null) {
                $query->where('recorded_at', '<', $high);
            }

            return $query;
        };
        $kept = fn ($entry) => $days->within($days->keyOf($entry->recorded_at), $from, $to);

        // The rounds and the pain scores by the row sets the model names once (the print counts by the same).
        $vitals = fn () => $timed(AdmissionVital::query()->where('admission_vitals.admission_id', $admission->id))
            ->with('recorder:id,name')->orderBy('recorded_at')->orderBy('id');
        $tpr = $vitals()->tprRows()->get()->filter($kept)->values();
        $pains = $vitals()->painRows()->get()->filter($kept)->values();
        // The links are named with their table, so a database not yet given them fails here (the chart's answer then
        // leaves the rounds out) rather than reading every entry as unlinked.
        $fluids = $timed(AdmissionFluid::query()->where('admission_fluids.admission_id', $admission->id)->select('admission_fluids.*')
            ->addSelect(['admission_fluids.admission_vital_id', 'admission_fluids.admission_dose_id']))
            ->with('recorder:id,name')->orderBy('recorded_at')->orderBy('id')->get()->filter($kept)->values();
        $bottles ??= FluidDays::bottles($admission);
        // What holds a reading in place (an insulin dose decided on it; a nursing note with no words that charted it),
        // each read once for every row.
        $ids = $tpr->pluck('id')->merge($pains->pluck('id'))->unique()->values()->all();
        $held = array_flip(AdmissionVital::linkedToDoses($ids));
        $wordless = array_flip(AdmissionNote::wordlessLinking($ids));
        $context = [
            'viewer' => $viewer->id, 'open' => $admission->status === 'admitted', 'today' => CarbonImmutable::instance($now)->startOfDay(),
            'days' => $days, 'held' => $held, 'wordless' => $wordless,
        ];

        // Each row on its fluid day; the days that hold one, or a finished bottle left out of the intake.
        $byDay = [];
        foreach (self::rows($tpr, $fluids, $context) as $row) {
            $byDay[$days->keyOf($row['at'])][] = $row;
        }
        $fluidsByDay = $fluids->groupBy(fn (AdmissionFluid $f) => $days->keyOf($f->recorded_at));
        foreach ($days->keysLeftOut($bottles) as $key) {
            if ($days->within($key, $from, $to)) {
                $byDay[$key] ??= [];
            }
        }
        ksort($byDay, SORT_STRING);

        $list = [];
        $count = 0;
        foreach ($byDay as $key => $rows) {
            $key = (string) $key;
            $latest = $rows === [] ? null : max(array_column($rows, 'at'));
            $frame = $days->frame($key, $latest);
            $count += count($rows);
            $list[] = $frame + [
                'rows' => $rows,
                'totals' => FluidDays::totals($fluidsByDay->get($key, collect())->all()),
                'not_counted' => $days->notCounted($key, $bottles),
            ];
        }

        return [
            'day_starts' => $days->start(),
            'columns' => FluidDays::COLUMNS,
            'days' => $list,
            'pain' => $pains->map(fn (AdmissionVital $v) => self::painRow($v, $context))->values()->all(),
            'open' => $admission->status === 'admitted',
            'now' => FluidDays::minute($now),
            'count' => $count,
        ];
    }

    /** A vitals row that is a round of the TPR chart: it holds any of T, P, BP, RR or SpO₂ (AdmissionVital::scopeTprRows, read from a row). */
    public static function isTpr(AdmissionVital $vital): bool
    {
        foreach (AdmissionVital::TPR_READINGS as $reading) {
            if ($vital->getAttribute($reading) !== null) {
                return true;
            }
        }

        return false;
    }

    /**
     * The rows of some TPR vitals rows and some intake and output entries, oldest first.
     *
     * @param  Collection<int, AdmissionVital>  $tpr  vitals rows that are rounds (isTpr)
     * @param  Collection<int, AdmissionFluid>  $fluids
     * @param  array<string, mixed>  $context
     * @return list<array<string, mixed>>
     */
    private static function rows(Collection $tpr, Collection $fluids, array $context): array
    {
        $rounds = $tpr->keyBy('id');
        // The first round at each minute by each person, which older entries of that minute and person join.
        $anchors = [];
        foreach ($tpr as $vital) {
            $anchors[self::minuteOf($vital).'|'.(int) $vital->recorded_by] ??= $vital->id;
        }
        $with = [];
        $loose = [];
        $bottles = [];
        foreach ($fluids as $fluid) {
            if ($fluid->admission_dose_id !== null) {
                $bottles[] = [$fluid];

                continue;
            }
            $link = $fluid->admission_vital_id;
            if ($link !== null && $rounds->has($link)) {
                $with[$link][] = $fluid;

                continue;
            }
            $place = self::minuteOf($fluid).'|'.(int) $fluid->recorded_by;
            if (isset($anchors[$place])) {
                $with[$anchors[$place]][] = $fluid;
            } else {
                $loose[$place][] = $fluid;
            }
        }

        $rows = [];
        foreach ($tpr as $vital) {
            $rows[] = self::row($vital, $with[$vital->id] ?? [], $context);
        }
        foreach ([...array_values($loose), ...$bottles] as $group) {
            $rows[] = self::row(null, $group, $context);
        }
        usort($rows, fn (array $a, array $b) => [$a['at'], $a['_first']] <=> [$b['at'], $b['_first']]);

        return array_map(function (array $row) {
            unset($row['_first']);

            return $row;
        }, $rows);
    }

    /**
     * @param  list<AdmissionFluid>  $fluids
     * @param  array<string, mixed>  $context
     * @return array<string, mixed>
     */
    private static function row(?AdmissionVital $vital, array $fluids, array $context): array
    {
        $at = $vital !== null ? self::minuteOf($vital) : self::minuteOf($fluids[0]);
        $io = [];
        $otherIn = 0;
        $lines = [];
        foreach ($fluids as $fluid) {
            $column = AdmissionFluid::columnOf((string) $fluid->direction, (string) $fluid->kind);
            if ($column !== null) {
                $io[$column] = ($io[$column] ?? 0) + (int) $fluid->amount_ml;
            } elseif ($fluid->direction === 'in') {
                $otherIn += (int) $fluid->amount_ml;
            }
            $lines[] = [
                'id' => (int) $fluid->id, 'direction' => $fluid->direction, 'kind' => (string) $fluid->kind, 'column' => $column,
                'amount_ml' => (int) $fluid->amount_ml, 'notes' => $fluid->notes, 'dose_id' => $fluid->admission_dose_id === null ? null : (int) $fluid->admission_dose_id,
            ];
        }

        $entries = array_values(array_filter([$vital, ...$fluids]));
        $by = [];
        $entered = null;
        foreach ($entries as $entry) {
            $who = $entry->recorder;
            if ($who !== null && ! isset($by[$who->id])) {
                $by[$who->id] = ['id' => (int) $who->id, 'name' => $who->name];
            }
            $made = $entry->created_at ? FluidDays::minute($entry->created_at) : null;
            if ($made !== null && ($entered === null || $made > $entered)) {
                $entered = $made;
            }
        }
        $entered ??= $at;
        $notes = collect([$vital?->notes, ...array_map(fn (AdmissionFluid $f) => $f->notes, $fluids)])->filter(fn ($n) => filled($n))->unique()->values()->all();
        /** @var FluidDays $days */
        $days = $context['days'];

        return [
            'at' => $at,
            'vital_id' => $vital?->id,
            'bp' => $vital !== null && ($vital->bp_systolic !== null || $vital->bp_diastolic !== null) ? ($vital->bp_systolic ?? '–').'/'.($vital->bp_diastolic ?? '–') : null,
            'pulse' => $vital?->pulse,
            'resp_rate' => $vital?->resp_rate,
            'temperature_f' => $vital?->temperature_f,
            'spo2' => $vital?->spo2,
            'io' => (object) $io,
            'other_in' => $otherIn,
            'fluids' => $lines,
            'pain' => $vital !== null && $vital->pain_score !== null ? ['scale' => $vital->pain_scale, 'score' => (int) $vital->pain_score] : null,
            'notes' => $notes === [] ? null : implode(' · ', $notes),
            'by' => array_values($by),
            'late' => self::minutesBetween($at, $entered) > self::LATE_MINUTES,
            'entered_at' => $entered,
            'after_discharge' => $days->afterDischarge($at),
            'removable' => self::removable($entries, $vital, $context),
            // At one minute, a round before intake or output alone, each in the order it was written.
            '_first' => $vital !== null ? '0'.str_pad((string) $vital->id, 12, '0', STR_PAD_LEFT) : '1'.str_pad((string) $fluids[0]->id, 12, '0', STR_PAD_LEFT),
        ];
    }

    /**
     * @param  array<string, mixed>  $context
     * @return array<string, mixed>
     */
    private static function painRow(AdmissionVital $vital, array $context): array
    {
        $only = ! self::isTpr($vital) && collect(AdmissionVital::SUGAR_READINGS)->every(fn (string $r) => $vital->getAttribute($r) === null);

        return [
            'vital_id' => (int) $vital->id,
            'at' => self::minuteOf($vital),
            'scale' => $vital->pain_scale,
            'detail' => $vital->pain_scale === 'flacc' && is_array($vital->pain_detail) ? PainScale::flaccDetail($vital->pain_detail) : null,
            'score' => (int) $vital->pain_score,
            'by' => $vital->recorder ? ['id' => (int) $vital->recorder->id, 'name' => $vital->recorder->name] : null,
            // Removed from the pain list only when it holds nothing but the pain: a round is removed from its row.
            'removable' => $only && self::removable([$vital], $vital, $context),
        ];
    }

    /**
     * Whether this login may remove these entries now, as the removal itself checks: the stay open, each entry this
     * person's own and made today, and nothing holding the reading in place (an insulin dose decided on it, or a
     * nursing note with no words that charted it).
     *
     * @param  list<AdmissionVital|AdmissionFluid>  $entries
     * @param  array<string, mixed>  $context
     */
    private static function removable(array $entries, ?AdmissionVital $vital, array $context): bool
    {
        if (! $context['open'] || $entries === []) {
            return false;
        }
        if ($vital !== null && (isset($context['held'][$vital->id]) || isset($context['wordless'][$vital->id]))) {
            return false;
        }
        foreach ($entries as $entry) {
            if ((int) $entry->recorded_by !== $context['viewer'] || $entry->created_at === null || $entry->created_at->lt($context['today'])) {
                return false;
            }
        }

        return true;
    }

    private static function minuteOf(AdmissionVital|AdmissionFluid $entry): string
    {
        return FluidDays::minute($entry->getAttributes()['recorded_at'] ?? $entry->recorded_at);
    }

    private static function minutesBetween(string $from, string $to): int
    {
        return (int) floor((CarbonImmutable::createFromFormat('Y-m-d H:i', $to)->getTimestamp() - CarbonImmutable::createFromFormat('Y-m-d H:i', $from)->getTimestamp()) / 60);
    }
}
