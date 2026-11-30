<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\PatientHealthItem;
use App\Models\User;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Collection;

/**
 * The diabetic chart of a stay, as the screen's log and the printed page read it: each sugar reading (the meter's
 * number, or its HI or LO, and a urine strip's sugar and ketones) with the insulin recorded for it, paired only by the
 * link the sugar round stored, never by a nearby time; the doses of the insulin orders recorded on their own, as rows of
 * their own; the insulin drip running at each reading, as the bottle and its rate changes say, never turned into units;
 * and the diabetes and the regular medicines as the health summary has them, read live and labelled, never copied onto
 * the stay. Only an order the doctor marked insulin is insulin; an older one whose dose is decided at each time is in a
 * group of its own, "not marked insulin", and any other medicine recorded at a sugar round is in another ("other"),
 * never said to be decided at each time. Writes nothing.
 */
final class SugarChart
{
    /** How long after its time a reading is entered before it is marked "entered 10:40". */
    private const LATE_MINUTES = 60;

    /**
     * @return array{dm: ?array<string, mixed>, rows: list<array<string, mixed>>, running: list<array<string, mixed>>, open: bool, now: string}
     */
    public static function sheet(Admission $admission, User $viewer, ?string $from, ?string $to): array
    {
        $now = now();
        $open = $admission->status === 'admitted';
        $today = $now->copy()->startOfDay();
        $readings = AdmissionVital::query()->where('admission_id', $admission->id)->sugarRows()->with('recorder:id,name')->orderBy('recorded_at')->orderBy('id')->get();
        $orders = AdmissionOrder::query()->where('admission_id', $admission->id)->where('kind', 'medicine')->orderBy('id')->get()->keyBy('id');
        $onChart = $orders->filter(fn (AdmissionOrder $o) => $o->insulinGroup() !== null)->keys()->all();
        $doses = $orders->isEmpty() ? collect() : AdmissionDose::query()->whereIn('admission_order_id', $orders->keys()->all())
            ->where(fn ($q) => $q->whereNotNull('admission_vital_id')->orWhereIn('admission_order_id', $onChart === [] ? [0] : $onChart))
            ->with('giver:id,name')->orderBy('given_at')->orderBy('id')->get();
        $drips = self::dripsOf($orders);
        $wordless = AdmissionNote::wordlessLinking($readings->pluck('id'));

        $byReading = $doses->filter(fn (AdmissionDose $d) => $d->admission_vital_id !== null && $readings->contains('id', $d->admission_vital_id))->groupBy('admission_vital_id');
        $rows = [];
        foreach ($readings as $v) {
            $insulin = collect($byReading->get($v->id, []))->map(fn (AdmissionDose $d) => self::insulinOf($d, $orders[$d->admission_order_id], $viewer, $open, $today))->values()->all();
            $late = $v->created_at !== null && $v->created_at->diffInMinutes($v->recorded_at, true) > self::LATE_MINUTES && $v->created_at->gt($v->recorded_at);
            $row = [
                'at' => $v->recorded_at->format('Y-m-d H:i'),
                'vital_id' => $v->id,
                'grbs' => $v->blood_sugar !== null ? (int) $v->blood_sugar : null,
                'grbs_mark' => in_array($v->blood_sugar_mark, AdmissionVital::SUGAR_MARKS, true) ? $v->blood_sugar_mark : null,
                'urine_sugar' => in_array($v->urine_sugar, AdmissionVital::URINE_SUGAR, true) ? $v->urine_sugar : null,
                'urine_ketones' => in_array($v->urine_ketones, AdmissionVital::URINE_KETONES, true) ? $v->urine_ketones : null,
                'notes' => $v->notes,
                'by' => self::who($v->recorder),
                'insulin' => $insulin,
                'late' => $late,
                'entered_at' => ($v->created_at ?? $v->recorded_at)->format('Y-m-d H:i'),
                // One's own reading, made today, while the patient is admitted, and nothing recorded on it.
                'removable' => $open && $insulin === [] && ! in_array($v->id, $wordless, true) && $v->recorded_by !== null && (int) $v->recorded_by === $viewer->id && $v->created_at !== null && $v->created_at->gte($today),
            ];
            $running = self::runningAt($drips, $v->recorded_at);
            if ($running !== []) {
                $row['drips'] = $running;
            }
            $rows[] = $row;
        }
        // The insulin recorded on its own (on the medicine chart, or before the diabetic chart), as rows of its own; so is
        // one whose reading is gone (a link to a row that is gone is read as none).
        $attached = $byReading->flatMap(fn (Collection $ds) => $ds->pluck('id'))->flip();
        foreach ($doses as $d) {
            if ($attached->has($d->id)) {
                continue;
            }
            $order = $orders[$d->admission_order_id];
            if ($order->insulinGroup() === null && $d->admission_vital_id === null) {
                continue;
            }
            $rows[] = [
                'at' => $d->given_at->format('Y-m-d H:i'), 'vital_id' => null, 'grbs' => null, 'grbs_mark' => null, 'urine_sugar' => null, 'urine_ketones' => null,
                'notes' => null, 'by' => self::who($d->giver), 'insulin' => [self::insulinOf($d, $order, $viewer, $open, $today)],
                'late' => false, 'entered_at' => ($d->created_at ?? $d->given_at)->format('Y-m-d H:i'), 'removable' => false,
            ];
        }
        usort($rows, fn (array $x, array $y) => [$x['at'], $x['vital_id'] ?? PHP_INT_MAX] <=> [$y['at'], $y['vital_id'] ?? PHP_INT_MAX]);
        $rows = array_values(array_filter($rows, fn (array $r) => ($from === null || substr($r['at'], 0, 10) >= $from) && ($to === null || substr($r['at'], 0, 10) <= $to)));

        return [
            // Only for those who may read the health summary; a failure loses only this block.
            'dm' => $viewer->seesClinical() ? DoseSlots::safely(fn () => self::dm($admission), null) : null,
            'rows' => $rows,
            // The insulin drips running now, read with the log, so the lines above it are as new as it is.
            'running' => self::runningNow($drips, $orders),
            'open' => $open,
            'now' => $now->format('Y-m-d H:i'),
        ];
    }

    /**
     * The diabetes and the regular medicines, read live from the health summary: the condition someone chose with "Use"
     * (none when it is gone, no longer active or another patient's), every active regular medicine as written, and the
     * active conditions offered for "Use", those naming diabetes first. Each says where it comes from and when it was
     * last changed, by whom.
     *
     * @return array<string, mixed>
     */
    public static function dm(Admission $admission): array
    {
        $items = PatientHealthItem::query()->where('patient_id', $admission->patient_id)->whereIn('kind', ['condition', 'medication'])->where('is_active', true)
            ->with('editor:id,name')->orderBy('id')->get();
        $chosen = $admission->dm_item_id !== null ? $items->first(fn (PatientHealthItem $i) => $i->id === (int) $admission->dm_item_id && $i->kind === 'condition') : null;
        $changed = fn (PatientHealthItem $i) => ['changed_at' => $i->updated_at?->format('Y-m-d H:i'), 'changed_by' => $i->editor?->name];

        return [
            'since' => $chosen ? ['item_id' => $chosen->id, 'title' => (string) $chosen->title, 'since' => $chosen->since] + $changed($chosen) : null,
            'home' => $items->where('kind', 'medication')->map(fn (PatientHealthItem $i) => ['title' => (string) $i->title, 'detail' => $i->detail, 'since' => $i->since] + $changed($i))->values()->all(),
            'conditions' => $items->where('kind', 'condition')
                ->map(fn (PatientHealthItem $i) => ['id' => $i->id, 'title' => (string) $i->title, 'since' => $i->since, 'names_diabetes' => self::namesDiabetes((string) $i->title)])
                ->sortBy(fn (array $c) => [$c['names_diabetes'] ? 0 : 1, mb_strtolower($c['title'])])->values()->all(),
        ];
    }

    /** Whether a condition's title names diabetes: only to list it first for "Use", never to choose it. */
    public static function namesDiabetes(string $title): bool
    {
        return preg_match('/\b(diabet\w*|dm|t1dm|t2dm|iddm|niddm)\b/iu', $title) === 1;
    }

    /**
     * @return array<string, mixed>
     */
    private static function insulinOf(AdmissionDose $d, AdmissionOrder $order, User $viewer, bool $open, CarbonInterface $today): array
    {
        return [
            'dose_id' => $d->id,
            'order_id' => $order->id,
            'title' => (string) $order->title,
            // Marked insulin by the doctor; an older dose decided at each time, not marked (not_marked); or (other) a
            // medicine chosen under "Another medicine…": not marked insulin, and its dose not decided at each time.
            'group' => $order->insulinGroup() ?? 'other',
            'dose_given' => $d->dose_given,
            'dose' => $order->dose_each_time === true ? null : $order->dose,
            'route' => $order->route,
            'status' => $d->status,
            'remarks' => $d->remarks,
            'given_by' => self::who($d->giver),
            'at' => $d->given_at->format('Y-m-d H:i'),
            'removable' => $open && $d->given_by !== null && (int) $d->given_by === $viewer->id && $d->created_at !== null && $d->created_at->gte($today),
        ];
    }

    /**
     * The insulin drips of the stay (orders marked insulin and given as an infusion), their bottles with their rate
     * changes. One query, and none when there is no drip.
     *
     * @param  Collection<int, AdmissionOrder>  $orders
     * @return Collection<int, AdmissionDose>
     */
    private static function dripsOf(Collection $orders): Collection
    {
        $drips = $orders->filter(fn (AdmissionOrder $o) => $o->insulin === true && in_array($o->infusion, AdmissionOrder::INFUSIONS, true));
        if ($drips->isEmpty()) {
            return collect();
        }
        // Who stopped a drip's order, said beside its bottle while it still runs ("take it down").
        $drips->filter(fn (AdmissionOrder $o) => $o->stopped_at !== null)->load('stopper:id,name');

        return AdmissionDose::query()->whereIn('admission_order_id', $drips->keys()->all())->where('status', 'given')
            ->with(['giver:id,name', 'rates.changer:id,name', 'order:id,title'])->orderBy('given_at')->orderBy('id')->get();
    }

    /**
     * The insulin drips running now (each bottle of an insulin drip with no end): the rate it runs at now (its last
     * change, else the rate it was started at), since when and who set it, when it was started, and its order's stop,
     * with who stopped it, while a bottle of a stopped order still runs. Read from the bottles, never turned into units.
     *
     * @param  Collection<int, AdmissionDose>  $bottles
     * @param  Collection<int, AdmissionOrder>  $orders
     * @return list<array<string, mixed>>
     */
    private static function runningNow(Collection $bottles, Collection $orders): array
    {
        $running = [];
        foreach ($bottles as $b) {
            if ($b->ended_at !== null) {
                continue;
            }
            $order = $orders[$b->admission_order_id];
            $change = $b->rates->last();
            $running[] = [
                'dose_id' => $b->id,
                'order_id' => $order->id,
                'title' => (string) $order->title,
                'rate' => $change?->rate ?? $b->rate,
                'since' => ($change?->changed_at ?? $b->given_at)->format('Y-m-d H:i'),
                'by' => self::who($change ? $change->changer : $b->giver),
                'started_at' => $b->given_at->format('Y-m-d H:i'),
                'stopped_at' => $order->stopped_at?->format('Y-m-d H:i'),
                'stopped_by' => $order->stopped_at !== null ? self::who($order->stopper) : null,
            ];
        }

        return $running;
    }

    /**
     * The drips running at a reading's time, each with the rate it ran at then, since when, and who set it: "Insulin
     * infusion running · 5 ml/hr since 10:00 PM, Sample Nurse A".
     *
     * @param  Collection<int, AdmissionDose>  $bottles
     * @return list<array<string, mixed>>
     */
    private static function runningAt(Collection $bottles, CarbonInterface $at): array
    {
        $running = [];
        foreach ($bottles as $b) {
            if ($b->given_at->gt($at) || ($b->ended_at !== null && $b->ended_at->lte($at))) {
                continue;
            }
            $change = $b->rates->filter(fn (Model $r) => $r->changed_at->lte($at))->last();
            $running[] = [
                'dose_id' => $b->id,
                'title' => (string) $b->order?->title,
                'rate' => $change?->rate ?? $b->rate,
                'since' => ($change?->changed_at ?? $b->given_at)->format('Y-m-d H:i'),
                'by' => self::who($change ? $change->changer : $b->giver),
            ];
        }

        return $running;
    }

    /** @return array{id: int, name: string}|null */
    private static function who(?Model $person): ?array
    {
        return $person instanceof User ? ['id' => $person->id, 'name' => (string) $person->name] : null;
    }
}
