<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AuditLog;
use App\Models\Setting;
use App\Models\User;
use App\Support\DoseSlots;
use App\Support\NursingTimes;
use App\Support\WardNursing;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Validation\ValidationException;

/**
 * The ward as a whole: each admitted patient with the medicines due now, overdue, or a STAT still to be given, and the
 * nursing checks (vitals, fall risk, the handover), for those who give them; the times on the medicine chart that the
 * words follow, set in Setup by a doctor; and the nursing times (the handovers, how often the vitals and the fall risk
 * fall due), set there by those who set the medicine times. Nothing of the money of a case is read or sent here, and
 * reading writes nothing.
 */
class IpdWardController extends Controller
{
    /**
     * The nursing times' numbers: the range each may be saved in (as App\Support\NursingTimes reads them), and how a
     * refusal names it.
     */
    private const NURSING_NUMBERS = [
        'handover_opens_minutes' => [0, 240, 'The minutes before a handover that its reminder opens'],
        'handover_write_minutes' => [30, 360, 'The minutes after a handover that its note is still written'],
        'handover_take_urgent_minutes' => [0, 240, 'The minutes after a handover that a note not taken turns urgent'],
        'vitals_hours' => [1, 24, 'The hours between vitals'],
        'fall_risk_hours' => [1, 168, 'The hours between fall-risk scores'],
        'fall_risk_first_hours' => [1, 48, 'The hours after admission for the first fall-risk score'],
    ];

    /** How a change of each nursing time is named in the record of changes. */
    private const NURSING_WORDS = [
        'handover_times' => 'Handover times',
        'handover_opens_minutes' => 'Reminder opens (minutes before)',
        'handover_write_minutes' => 'Written until (minutes after)',
        'handover_take_urgent_minutes' => 'Not taken turns urgent (minutes after)',
        'vitals_hours' => 'Vitals every (hours)',
        'fall_risk_hours' => 'Fall risk every (hours)',
        'fall_risk_first_hours' => 'First fall-risk score within (hours)',
    ];

    /** The seven times as the record of a change names them. */
    private const NAMES = ['od' => 'OD', 'bd' => 'BD', 'tds' => 'TDS', 'qid' => 'QID', 'morning' => 'Morning', 'afternoon' => 'Afternoon', 'night' => 'Night'];

    /** How each of the four words is said when its times are refused. */
    private const LISTS = ['od' => [1, 'OD needs one time from the chart’s columns.'], 'bd' => [2, 'BD needs two different times from the chart’s columns.'], 'tds' => [3, 'TDS needs three different times from the chart’s columns.'], 'qid' => [4, 'QID needs four different times from the chart’s columns.']];

    /**
     * Every admitted patient, in bed order, with what is due now: the medicines (DoseSlots) and the nursing checks
     * (WardNursing, the reader To do uses too). A patient with no bed comes last. Each bed's handover notes still to be
     * taken are those this person may take, by the rule of the Taken button and of To do's line. Beside the beds, the
     * shift handovers this person took any note of (`took`, on any stay; left out when it could not be worked out): a
     * card asks this person to write no note for those handovers, and To do asks none.
     */
    public function show(Request $request): JsonResponse
    {
        abort_unless(IpdChartController::mayRead($request->user()), 403, 'The ward’s medicines are for doctors and nurses.');
        $now = now();
        $settings = DoseSlots::settings();
        $cases = Admission::query()->where('status', 'admitted')
            ->with(['patient:id,title,name,date_of_birth,gender,allergies', 'bed:id,ward,bed_no,room', 'doctor:id,name'])
            ->get();
        $due = DoseSlots::ward($cases, $now, $settings);
        // Each fact is guarded inside; should the reader itself fail, every bed says "check by hand".
        $times = NursingTimes::settings();
        $read = DoseSlots::safely(fn () => WardNursing::read($cases, $now, $times), null);
        $nursing = $read === null ? [] : DoseSlots::safely(fn () => self::forViewer($read, $request->user(), $now, $times), []);
        // The shift handovers this person took any note of, on any stay: no card asks them to write those handovers' notes.
        $took = $read === null ? null : DoseSlots::safely(fn () => self::tookBy($read, $request->user()), null);
        $unknown = WardNursing::unknown($now);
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
        ] + ($due[$a->id] ?? $empty) + ['to_confirm' => (int) ($toConfirm[$a->id] ?? 0), 'nursing' => $nursing[$a->id] ?? $unknown])->values();

        return response()->json(['now' => $now->format('Y-m-d H:i'), 'columns' => $settings['columns'], 'beds' => $beds] + ($took === null ? [] : ['took' => $took]));
    }

    /**
     * The shift handovers ("Y-m-d H:i") of which this person took any note, across every stay WardNursing read (one gone
     * home since included), as To do's "to write" line reckons them.
     *
     * @param  array{took: array<string, list<int>>}  $read
     * @return list<string>
     */
    private static function tookBy(array $read, User $viewer): array
    {
        $took = array_keys(array_filter($read['took'], fn (array $takers) => in_array((int) $viewer->id, $takers, true)));
        sort($took);

        return array_map('strval', $took);
    }

    /**
     * The beds' nursing facts as this person is to see them: a handover note is left among those still to be taken
     * only if this person may take it, by NursingTimes::toTake() (the Taken button's own rule: a ward login, never the
     * note's author, and once taken only its taker after a change), asked at the first moment the card lists it (the
     * handover's time, or now), and not if this person gave any note for that shift handover (with no duty list, the
     * nurse going off duty is not asked to take). When it is listed stays the screen's, moved by the clock as To do's
     * row is. So the card and To do never disagree.
     *
     * @param  array{beds: array<int, array<string, mixed>>, notes: Collection<int, AdmissionNote>, gave: array<string, list<int>>, took: array<string, list<int>>}  $read
     * @param  array<string, mixed>  $settings
     * @return array<int, array<string, mixed>>
     */
    private static function forViewer(array $read, User $viewer, CarbonInterface $now, array $settings): array
    {
        $beds = $read['beds'];
        $now = CarbonImmutable::instance($now);
        foreach ($beds as $id => $facts) {
            $beds[$id]['to_take'] = array_values(array_filter($facts['to_take'], function (array $n) use ($read, $viewer, $now, $settings) {
                $note = $read['notes']->get($n['id']);
                if (! $note instanceof AdmissionNote) {
                    return false;
                }
                $for = CarbonImmutable::parse($n['for']);

                return NursingTimes::toTake($note, $viewer, $for->gt($now) ? $for : $now, $settings)
                    && ($n['kind'] !== 'shift' || ! in_array((int) $viewer->id, $read['gave'][$n['for']] ?? [], true));
            }));
        }

        return $beds;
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

    // ---- The nursing times ----

    /** GET /ipd/nursing-times: the handover times and the nursing reminders' hours, as App\Support\NursingTimes reads them. Open to all staff. */
    public function nursingTimes(): JsonResponse
    {
        return response()->json(self::nursingAnswer(NursingTimes::settings()));
    }

    /**
     * PUT /ipd/nursing-times: the handover times and the reminders' hours changed, by those who change the medicine
     * times (a doctor or the admin). A change applies at once: each note keeps the handover it was marked for, and what
     * is still to be taken follows each note's own time, so nothing past moves. Anything left out stays as it is. The
     * fluid day is fixed in this release (a change would total every past day again): sent, it must be as it is.
     */
    public function saveNursingTimes(Request $request): JsonResponse
    {
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'Only a doctor or the admin can change the nursing times.');
        $before = NursingTimes::settings();
        $rules = ['handover_times' => ['sometimes', 'array'], 'fluid_day_starts' => ['sometimes', 'nullable', 'string']];
        $messages = ['handover_times.array' => 'Give the handover times as a list, for example 08:00 and 20:00.'];
        foreach (self::NURSING_NUMBERS as $key => [$least, $most, $words]) {
            $rules[$key] = ['sometimes', 'integer', "between:{$least},{$most}"];
            $messages["{$key}.integer"] = "{$words}: a whole number from {$least} to {$most}.";
            $messages["{$key}.between"] = "{$words}: from {$least} to {$most}.";
        }
        $data = $request->validate($rules, $messages);
        if (array_key_exists('fluid_day_starts', $data) && $data['fluid_day_starts'] !== NursingTimes::fluidDayStart($before)) {
            throw ValidationException::withMessages(['fluid_day_starts' => 'The fluid day is fixed in this release: it runs from 8 AM to 8 AM.']);
        }
        unset($data['fluid_day_starts']);
        $next = array_merge($before, $data);
        $problem = NursingTimes::timesProblem((array) $next['handover_times'], (int) $next['handover_opens_minutes'], (int) $next['handover_write_minutes']);
        if ($problem !== null) {
            throw ValidationException::withMessages(['handover_times' => $problem]);
        }
        $after = NursingTimes::settingsFrom($next);

        $changes = [];
        foreach (self::NURSING_WORDS as $key => $words) {
            if ($before[$key] !== $after[$key]) {
                $changes[] = $key === 'handover_times' ? $words.' '.implode(', ', $before[$key]).' → '.implode(', ', $after[$key]) : "{$words} {$before[$key]} → {$after[$key]}";
            }
        }
        if ($changes === []) {
            AuditLog::record('setup.nursing_times', null, null, 'Saved the nursing times with no change');

            return response()->json(self::nursingAnswer($before));
        }
        Setting::updateOrCreate(['key' => 'ipd_nursing'], ['value' => $after]);
        AuditLog::record('setup.nursing_times', null, null, 'Changed the nursing times: '.implode('; ', $changes));

        return response()->json(self::nursingAnswer(NursingTimes::settings()));
    }

    /**
     * The nursing times as Setup shows them (nursingTypes.ts NursingTimes).
     *
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    private static function nursingAnswer(array $settings): array
    {
        return [
            'handover_times' => array_values($settings['handover_times']),
            'handover_opens_minutes' => (int) $settings['handover_opens_minutes'],
            'handover_write_minutes' => (int) $settings['handover_write_minutes'],
            'handover_take_urgent_minutes' => (int) $settings['handover_take_urgent_minutes'],
            'vitals_hours' => (int) $settings['vitals_hours'],
            'fall_risk_hours' => (int) $settings['fall_risk_hours'],
            'fall_risk_first_hours' => (int) $settings['fall_risk_first_hours'],
            'fluid_day_starts' => NursingTimes::fluidDayStart($settings),
        ];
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
