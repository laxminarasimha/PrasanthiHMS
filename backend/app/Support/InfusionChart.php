<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use App\Models\AdmissionOrder;
use App\Models\User;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Model;

/**
 * The IV fluid infusion chart of a stay, as the screen's log and the printed page read it: every bottle (a given dose of
 * an order the doctor marked as given as an infusion), oldest first, with who started it and at what rate, each rate
 * change, its end and who recorded it, the volume that went in, and whether that volume was added to the intake. Only
 * what was recorded: nothing is worked out from a rate, and a volume is never added up here. Read in a handful of
 * queries whatever the number of bottles; writes nothing.
 */
final class InfusionChart
{
    /**
     * @return array{rows: list<array<string, mixed>>, open: bool, now: string}
     */
    public static function sheet(Admission $admission, User $viewer, ?string $from, ?string $to): array
    {
        $now = now();
        $orders = AdmissionOrder::query()->where('admission_id', $admission->id)->infusions()->with('stopper:id,name')->orderBy('id')->get()->keyBy('id');
        $doses = $orders->isEmpty() ? collect() : AdmissionDose::query()->whereIn('admission_order_id', $orders->keys()->all())->where('status', 'given')
            ->with(['giver:id,name', 'ender:id,name', 'intake:id,admission_dose_id,recorded_by,created_at', 'rates.changer:id,name'])
            ->orderBy('given_at')->orderBy('id')->get();

        $rows = [];
        foreach ($doses as $dose) {
            $day = $dose->given_at?->toDateString();
            if ($day === null || ($from !== null && $day < $from) || ($to !== null && $day > $to)) {
                continue;
            }
            $rows[] = self::row($orders[$dose->admission_order_id], $dose, $admission, $viewer, $now);
        }

        return ['rows' => $rows, 'open' => $admission->status === 'admitted', 'now' => $now->format('Y-m-d H:i')];
    }

    /**
     * One bottle as the log shows it, with what this login may do with it now.
     *
     * @return array<string, mixed>
     */
    public static function row(AdmissionOrder $order, AdmissionDose $dose, Admission $admission, User $viewer, CarbonInterface $now): array
    {
        $open = $admission->status === 'admitted';
        $today = $now->copy()->startOfDay();
        $intake = $dose->intake;
        $ended = $dose->ended_at;
        $discharged = $admission->discharged_at;
        // The end, by who recorded it, on the day it was entered (it may be dated the day before), with nothing on the
        // intake, or only the intake entry that person made from it that day, which goes with it.
        $endRemovable = $ended !== null && (int) $dose->ended_by === $viewer->id && $dose->ended_entered_at !== null && $dose->ended_entered_at->gte($today)
            && ($intake === null || self::intakeGoesWithEnd($intake->recorded_by, $intake->created_at, $dose->ended_by, $dose->ended_entered_at));

        return [
            'dose_id' => $dose->id,
            'order_id' => $order->id,
            'title' => (string) $order->title,
            'dose' => $order->dose,
            'route' => $order->route,
            'instructions' => $order->instructions,
            'side' => $order->infusion,
            'insulin' => $order->insulin === true,
            'started_at' => $dose->given_at->format('Y-m-d H:i'),
            'started_by' => self::who($dose->giver),
            'rate' => $dose->rate,
            'rates' => $dose->rates->map(fn (AdmissionDoseRate $r) => [
                'id' => $r->id, 'at' => $r->changed_at->format('Y-m-d H:i'), 'rate' => $r->rate, 'by' => self::who($r->changer),
                'removable' => $open && $ended === null && (int) $r->changed_by === $viewer->id && $r->created_at !== null && $r->created_at->gte($today),
            ])->values()->all(),
            'ended_at' => $ended?->format('Y-m-d H:i'),
            'ended_by' => self::who($dose->ender),
            'volume_ml' => $dose->volume_ml,
            'intake_id' => $intake?->id,
            'remarks' => $dose->remarks,
            'order_stopped' => $order->stopped_at !== null ? ['at' => $order->stopped_at->format('Y-m-d H:i'), 'by' => self::who($order->stopper)] : null,
            // The start, as any entry: one's own, made today, while the patient is admitted, and nothing on the intake from it.
            'removable' => $open && $intake === null && (int) $dose->given_by === $viewer->id && $dose->created_at !== null && $dose->created_at->gte($today),
            'end_removable' => $endRemovable,
            // Taking it back takes that intake entry too: the screen asks first, then says so (with_intake).
            'end_takes_intake' => $endRemovable && $intake !== null,
            // Added later, once: the patient admitted, or a bottle that ended by the discharge.
            'intake_addable' => $ended !== null && $intake === null && $viewer->chartsIpd() && ($open || ($discharged !== null && $ended->lte($discharged))),
        ];
    }

    /**
     * Whether a bottle's intake entry goes with its end when the end is taken back: only the entry made by who entered
     * the end, on the day the end was entered (one slip, put right together, also once the patient has gone home). Any
     * other intake entry stays, and so does the end.
     */
    public static function intakeGoesWithEnd(mixed $intakeBy, ?CarbonInterface $intakeMade, mixed $endedBy, ?CarbonInterface $endEntered): bool
    {
        return $intakeBy !== null && $endedBy !== null && (int) $intakeBy === (int) $endedBy
            && $intakeMade !== null && $endEntered !== null && $intakeMade->isSameDay($endEntered);
    }

    /** @return array{id: int, name: string}|null */
    private static function who(?Model $person): ?array
    {
        return $person instanceof User ? ['id' => $person->id, 'name' => (string) $person->name] : null;
    }
}
