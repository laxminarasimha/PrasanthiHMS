<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionOrder;
use App\Models\AuditLog;
use App\Models\Setting;
use App\Support\DoseSlots;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\ValidationException;

/**
 * The ward as a whole: each admitted patient with the medicines due now, overdue, or a STAT still to be given, for
 * those who give them; and the times on the medicine chart that the words follow, set in Setup by a doctor. Nothing
 * of the money of a case is read or sent here, and reading writes nothing.
 */
class IpdWardController extends Controller
{
    /** The seven times as the record of a change names them. */
    private const NAMES = ['od' => 'OD', 'bd' => 'BD', 'tds' => 'TDS', 'qid' => 'QID', 'morning' => 'Morning', 'afternoon' => 'Afternoon', 'night' => 'Night'];

    /** How each of the four words is said when its times are refused. */
    private const LISTS = ['od' => [1, 'OD needs one time from the chart’s columns.'], 'bd' => [2, 'BD needs two different times from the chart’s columns.'], 'tds' => [3, 'TDS needs three different times from the chart’s columns.'], 'qid' => [4, 'QID needs four different times from the chart’s columns.']];

    /** Every admitted patient, in bed order, with what is due now. A patient with no bed comes last. */
    public function show(Request $request): JsonResponse
    {
        abort_unless(IpdChartController::mayRead($request->user()), 403, 'The ward’s medicines are for doctors and nurses.');
        $now = now();
        $settings = DoseSlots::settings();
        $cases = Admission::query()->where('status', 'admitted')
            ->with(['patient:id,title,name,date_of_birth,gender,allergies', 'bed:id,ward,bed_no,room', 'doctor:id,name'])
            ->get();
        $due = DoseSlots::ward($cases, $now, $settings);
        $toConfirm = $cases->isEmpty() ? collect() : AdmissionOrder::query()->whereIn('admission_id', $cases->pluck('id'))->where('kind', 'medicine')
            ->whereNotNull('telephone_doctor_id')->whereNull('confirmed_at')
            ->groupBy('admission_id')->selectRaw('admission_id, COUNT(*) as orders')->pluck('orders', 'admission_id');
        $empty = ['stat' => [], 'overdue' => [], 'due' => [], 'untimed' => [], 'next' => null, 'failed' => true];

        $beds = $cases->sort(function (Admission $x, Admission $y) {
            // As the bed board lists them: ward, then bed number by length and value. No bed yet: last, oldest first.
            if (! $x->bed || ! $y->bed) {
                return $x->bed ? -1 : ($y->bed ? 1 : [$x->admitted_at, $x->id] <=> [$y->admitted_at, $y->id]);
            }

            return [mb_strtolower((string) $x->bed->ward), strlen((string) $x->bed->bed_no), (string) $x->bed->bed_no, $x->id]
                <=> [mb_strtolower((string) $y->bed->ward), strlen((string) $y->bed->bed_no), (string) $y->bed->bed_no, $y->id];
        })->map(fn (Admission $a) => [
            'admission_id' => $a->id,
            'ipd_no' => (string) $a->ipd_no,
            'admitted_at' => $a->admitted_at?->format('Y-m-d H:i'),
            'bed' => $a->bed ? ['ward' => $a->bed->ward, 'room' => $a->bed->room, 'bed_no' => $a->bed->bed_no] : null,
            'patient' => [
                'id' => $a->patient?->id, 'title' => $a->patient?->title, 'name' => (string) $a->patient?->name,
                'age_label' => $a->patient?->age_label, 'gender' => $a->patient?->gender, 'allergies' => $a->patient?->allergies,
            ],
            'doctor' => $a->doctor ? ['id' => $a->doctor->id, 'name' => $a->doctor->name] : null,
        ] + ($due[$a->id] ?? $empty) + ['to_confirm' => (int) ($toConfirm[$a->id] ?? 0)])->values();

        return response()->json(['now' => $now->format('Y-m-d H:i'), 'columns' => $settings['columns'], 'beds' => $beds]);
    }

    /** The times on the medicine chart: what each word follows, and a change waiting to take hold. Open to all staff. */
    public function times(): JsonResponse
    {
        return response()->json($this->timesAnswer(DoseSlots::settings()));
    }

    /**
     * Changes when the words fall due. Only a doctor: the times decide when every older order is asked for. Orders
     * written with their own times keep them, and doses already recorded stay where they are; older orders take the
     * new times from the next chart day, so today's chart does not move under the nurses, and no earlier day ever does.
     */
    public function saveTimes(Request $request): JsonResponse
    {
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'Only a doctor can change when medicines fall due.');
        $settings = DoseSlots::settings();
        $columns = $settings['columns'];
        $times = [];
        $errors = [];
        foreach (self::LISTS as $key => [$size, $words]) {
            $list = $request->input($key);
            $good = is_array($list) && count($list) === $size && array_filter($list, fn ($t) => ! is_string($t) || ! in_array($t, $columns, true)) === [] && count(array_unique($list)) === $size;
            if ($good) {
                $list = array_values($list);
                sort($list);
                $times[$key] = $list;
            } else {
                $errors[$key] = $words;
            }
        }
        foreach (['morning', 'afternoon', 'night'] as $part) {
            $time = $request->input($part);
            if (is_string($time) && in_array($time, $columns, true)) {
                $times[$part] = $time;
            } else {
                $errors[$part] = 'Choose the '.$part.' time from the chart’s columns.';
            }
        }
        if (isset($times['morning'], $times['afternoon'], $times['night']) && ! ($times['morning'] < $times['afternoon'] && $times['afternoon'] < $times['night'])) {
            $errors['morning'] = 'Morning, afternoon and night must be three different times, in that order.';
        }
        if ($errors !== []) {
            throw ValidationException::withMessages($errors);
        }

        $newest = DoseSlots::seven($settings);
        $today = today()->toDateString();
        $changes = [];
        foreach (self::NAMES as $key => $name) {
            if ($newest[$key] !== $times[$key]) {
                $changes[] = $name.' '.$this->listed($newest[$key]).' → '.$this->listed($times[$key]);
            }
        }
        if ($changes === []) {
            AuditLog::record('setup.medicine_times', null, null, 'Saved the medicine chart times with no change');

            return response()->json($this->timesAnswer($settings));
        }

        // Every change is kept, each from its own day, so the days before it keep the times they had however many
        // changes follow. A change waiting for tomorrow is replaced and still waits for the same day, or is taken away
        // when the times are put back as they are now; any other takes hold from the next chart day.
        $periods = DoseSlots::periods($settings);
        $last = count($periods) - 1;
        $waiting = $periods[$last]['from'] !== null && $periods[$last]['from'] > $today;
        $putBack = $waiting && DoseSlots::seven($periods[$last - 1]) === $times;
        if ($waiting) {
            $from = $periods[$last]['from'];
            $periods = $putBack ? array_slice($periods, 0, $last) : [...array_slice($periods, 0, $last), ['from' => $from] + $times];
        } else {
            $from = Carbon::parse($today)->addDay()->toDateString();
            $periods[] = ['from' => $from] + $times;
        }
        // The newest times on top as well, as they were saved before every change was kept.
        Setting::updateOrCreate(['key' => 'ipd_mar'], ['value' => $times + ['periods' => $periods]]);
        AuditLog::record('setup.medicine_times', null, null, ($putBack ? 'Put the medicine chart times back as they are now, before the change took hold' : 'Changed the medicine chart times from '.Carbon::parse($from)->format('j M Y')).': '.implode('; ', $changes));

        return response()->json($this->timesAnswer(DoseSlots::settings()));
    }

    // ---- The nursing times (each answers "Not built yet" until its part of the nursing chart is built) ----

    /** GET /ipd/nursing-times: the handover times and the nursing reminders' hours, as App\Support\NursingTimes reads them. */
    public function nursingTimes(Request $request): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** PUT /ipd/nursing-times: the handover times and the reminders' hours changed, by those who change the medicine times. */
    public function saveNursingTimes(Request $request): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /**
     * What Setup shows: the newest times, and, while a change waits for its day, that day and the times in force
     * until then.
     *
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    private function timesAnswer(array $settings): array
    {
        $periods = DoseSlots::periods($settings);
        $last = count($periods) - 1;
        $waiting = $periods[$last]['from'] !== null && $periods[$last]['from'] > today()->toDateString();
        // Running medicines of admitted patients whose times come from their word, which these times move.
        $older = AdmissionOrder::query()->where('kind', 'medicine')->whereNull('stopped_at')->whereNull('slots')
            ->whereHas('admission', fn ($q) => $q->where('status', 'admitted'))
            ->get(['id', 'admission_id', 'kind', 'frequency', 'prn', 'stat', 'slots'])
            ->filter(fn (AdmissionOrder $o) => DoseSlots::timing($o, $settings)['from'] === 'word')->count();

        return DoseSlots::seven($settings) + [
            'columns' => $settings['columns'],
            'due_before_minutes' => $settings['due_before_minutes'],
            'late_after_minutes' => $settings['late_after_minutes'],
            'stat_late_after_minutes' => $settings['stat_late_after_minutes'],
            'follows' => DoseSlots::FOLLOWS,
            'from' => $waiting ? $periods[$last]['from'] : null,
            'before' => $waiting ? DoseSlots::seven($periods[$last - 1]) : null,
            'older_running' => $older,
        ];
    }

    /** @param list<string>|string $times */
    private function listed(array|string $times): string
    {
        return implode(', ', (array) $times);
    }
}
