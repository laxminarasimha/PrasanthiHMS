<?php

namespace App\Support;

use App\Enums\Role;
use App\Http\Controllers\Api\IpdChartController;
use App\Models\Admission;
use App\Models\AdmissionFluid;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\Setting;
use App\Models\User;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Carbon;

/**
 * The bedside chart as it is read and as every write to it answers: observations, every order with its doses, fluids
 * in and out with a line a fluid day, the medicine chart of the last two days, and the rounds of the TPR and intake /
 * output chart of the last two fluid days. Moved here from IpdChartController, so every controller that writes on
 * the chart answers with the same.
 *
 * The lists of observations and fluids stay capped (the newest 300 and 500): what is counted or totalled is never
 * worked out from them, but read for the whole stay on its own. Each reading the nursing chart added is guarded, and
 * left out (or, for the day totals, given as before) when it cannot be worked out, so a database one sync behind, or
 * an odd row, never fails a chart that is read, nor the answer of a dose already saved.
 */
final class BedsideChart
{
    /**
     * @return array<string, mixed>
     */
    public static function present(Admission $admission, User $viewer): array
    {
        $now = now();
        $fluids = AdmissionFluid::where('admission_id', $admission->id)->with('recorder:id,name')->orderByDesc('recorded_at')->orderByDesc('id')->limit(500)->get();
        $orders = self::ordersOf($admission, false);
        $days = DoseSlots::safely(fn () => FluidDays::of($admission, $now), null);
        $bottles = $days !== null ? FluidDays::bottles($admission) : [];

        $chart = [
            'open' => $admission->status === 'admitted',
            'vitals' => AdmissionVital::where('admission_id', $admission->id)->with('recorder:id,name')->orderByDesc('recorded_at')->orderByDesc('id')->limit(300)->get(),
            // Running orders first, then stopped ones.
            'orders' => $orders,
            'fluids' => $fluids,
            // One line a fluid day (8 AM to 8 AM), newest first, for the whole stay: taken in, passed out, and the
            // difference, by the booklet's columns, with what each day's intake leaves out. Calendar days from the list
            // above, as before, when they cannot be worked out.
            'fluid_days' => $days !== null
                ? DoseSlots::safely(fn () => FluidDays::lines($admission, $now, $days, $bottles), self::calendarDays($fluids))
                : self::calendarDays($fluids),
            'fluid_kinds' => AdmissionFluid::KINDS,
            // The ward's round times, so the chart can say when the next dose of an OD, BD, TDS or QID medicine falls.
            'round_times' => Setting::group('ipd_rounds', Setting::ROUND_DEFAULTS),
            // The medicine chart of yesterday and today (for a closed case, its last two days). Null when it could not
            // be worked out: the rest of the chart is still sent.
            'mar' => DoseSlots::safely(fn () => self::marOf($admission, $orders, null, null, $viewer, true), null),
            // The server's clock as it answered: the screen's clock offset when the medicine chart could not be worked out.
            'now' => $now->format('Y-m-d H:i'),
        ];
        // The stay's entries, uncapped: the sub-tabs and the phone app's "sets recorded".
        $counts = DoseSlots::safely(fn () => [
            'vitals' => AdmissionVital::where('admission_id', $admission->id)->count(),
            'fluids' => AdmissionFluid::where('admission_id', $admission->id)->count(),
        ], null);
        if ($counts !== null) {
            $chart['counts'] = $counts;
        }
        // The rounds of the last two fluid days, as the TPR part's look reads them.
        $rounds = $days !== null ? DoseSlots::safely(fn () => TprRows::rounds($admission, $viewer, $now, $days->lastTwoFrom(), null, $days, $bottles), null) : null;
        if ($rounds !== null) {
            $chart['rounds'] = $rounds;
        }
        // The pain scale for the patient's age now (FLACC until the 6th birthday); none when there is no birth date.
        $scale = DoseSlots::safely(fn () => PainScale::forStay($admission, $now), null);
        if ($scale !== null) {
            $chart['pain_scale_for_age'] = $scale;
        }

        return $chart;
    }

    /**
     * Intake and output a line a calendar day, from the newest entries the chart lists: the chart's day totals as they
     * were before fluid days, kept for when those cannot be worked out.
     *
     * @param  Collection<int, AdmissionFluid>  $fluids
     * @return list<array{date: string, in: int, out: int, balance: int}>
     */
    private static function calendarDays(Collection $fluids): array
    {
        return $fluids->groupBy(fn (AdmissionFluid $f) => $f->recorded_at->toDateString())->map(function ($day, $date) {
            $in = (int) $day->where('direction', 'in')->sum('amount_ml');
            $out = (int) $day->where('direction', 'out')->sum('amount_ml');

            return ['date' => (string) $date, 'in' => $in, 'out' => $out, 'balance' => $in - $out];
        })->values()->all();
    }

    /**
     * Every order of the stay with what the chart shows of it: who wrote, stopped, gave by telephone and confirmed it,
     * and its doses with who recorded each. Running orders first, then stopped ones; a medicine chart's own reading
     * may ask for medicines only, in the order they were written.
     *
     * Each dose also brings, when it has them, who recorded a bottle's end, the intake it was added to and its rate
     * changes, each read once for all the doses. Each of these is read on its own, guarded: a database not yet given
     * the nursing chart's columns loses only that, never the chart (and so never a dose's answer).
     *
     * @return Collection<int, AdmissionOrder>
     */
    public static function ordersOf(Admission $admission, bool $medicinesOnly): Collection
    {
        $query = AdmissionOrder::where('admission_id', $admission->id)
            ->with(['orderer:id,name', 'stopper:id,name', 'telephoneDoctor:id,name', 'confirmer:id,name', 'doses.giver:id,name']);

        $orders = $medicinesOnly
            ? $query->where('kind', 'medicine')->orderBy('id')->get()
            : $query->orderByRaw('stopped_at is not null')->orderBy('kind', 'desc')->orderBy('id')->get();

        $doses = new Collection($orders->flatMap(fn (AdmissionOrder $order) => $order->doses->all())->all());
        foreach (['ender:id,name', 'intake:id,admission_dose_id,recorded_by,created_at', 'rates.changer:id,name'] as $relation) {
            DoseSlots::safely(fn () => $doses->load($relation), null);
        }

        return $orders;
    }

    /**
     * The medicine chart for some days of the stay, each kept inside it: the two last days (yesterday and today, or a
     * closed case's last two) or from..to, the whole stay when they are left out. With the doctors who may be named
     * on a telephone order.
     *
     * @param  Collection<int, AdmissionOrder>  $orders
     * @return array<string, mixed>
     */
    public static function marOf(Admission $admission, Collection $orders, ?string $from, ?string $to, User $viewer, bool $lastTwoDays): array
    {
        $now = now();
        $stay = DoseSlots::stayOf($admission, $now);
        $within = fn (string $day) => min(max($day, $stay['from']), $stay['to']);
        if ($lastTwoDays) {
            $to = $stay['to'];
            $from = $within(Carbon::parse($to)->subDay()->toDateString());
        } else {
            $from = $within($from ?? $stay['from']);
            $to = $within($to ?? $stay['to']);
        }

        $mar = DoseSlots::grid($admission, $orders->where('kind', 'medicine')->values(), $from, $to, $now, DoseSlots::settings(), $viewer->id);
        $mar['doctors'] = User::query()->where('role', Role::Doctor->value)->where('is_active', true)->orderBy('name')->get()
            ->filter(fn (User $doctor) => $doctor->id !== $viewer->id && IpdChartController::mayBeNamed($doctor))
            // The case's own doctor first.
            ->sortBy(fn (User $doctor) => $doctor->id === (int) $admission->doctor_id ? 0 : 1)
            ->map(fn (User $doctor) => ['id' => $doctor->id, 'name' => $doctor->name])->values()->all();

        return $mar;
    }
}
