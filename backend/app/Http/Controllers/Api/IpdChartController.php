<?php

namespace App\Http\Controllers\Api;

use App\Enums\Role;
use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Setting;
use App\Models\User;
use App\Support\DoseSlots;
use App\Support\PhoneNotice;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Throwable;

/**
 * The bedside chart of an inpatient: observations, the doctor's orders, the record of medicines
 * given, and fluids in and out. Doctors order; doctors and nurses chart. A doctor's order given by
 * telephone may be written down by whoever charts, marked T.O. with that doctor's name, for the
 * doctor to confirm. Nothing here is edited afterwards: an entry made by mistake can be removed the
 * same day by the person who made it.
 *
 * The medicine chart (when each medicine falls due, and which time each dose was for) is worked out by
 * App\Support\DoseSlots. Recording a dose holds the medicine's orders, never the case: money writes hold
 * the case and never touch orders, so the two never wait on each other.
 */
class IpdChartController extends Controller
{
    /** The amount of a dose decided at each time, as it is written: a number and a unit ("8 units", "2.5 ml"). */
    private const AMOUNT = '/^(?!0+(\.0+)? )\d{1,5}(\.\d{1,2})? (units|ml|mg|mcg|g)$/';

    public function show(Request $request, Admission $admission): JsonResponse
    {
        $this->mustChart($request);

        return response()->json($this->present($admission, $request->user()));
    }

    /**
     * The medication administration record for any days of the stay, the whole stay when none are given (the case
     * sheet prints from it). Days outside the stay are left out. Writes nothing.
     */
    public function mar(Request $request, Admission $admission): JsonResponse
    {
        $this->mustChart($request);
        $data = $request->validate(
            ['from' => ['nullable', 'date_format:Y-m-d'], 'to' => ['nullable', 'date_format:Y-m-d']],
            ['from.date_format' => 'Choose the first day as a date.', 'to.date_format' => 'Choose the last day as a date.'],
        );
        if (isset($data['from'], $data['to']) && $data['to'] < $data['from']) {
            throw ValidationException::withMessages(['from' => 'Choose a first day on or before the last.']);
        }

        $mar = DoseSlots::safely(fn () => $this->marOf($admission, $this->ordersOf($admission, true), $data['from'] ?? null, $data['to'] ?? null, $request->user(), false), null);
        if ($mar === null) {
            return response()->json(['message' => 'The medicine chart could not be worked out.'], 500);
        }

        return response()->json($mar);
    }

    // ---- Observations ----

    public function storeVitals(Request $request, Admission $admission): JsonResponse
    {
        $this->mustChart($request);
        $this->mustBeAdmitted($admission);
        $data = $request->validate([
            'recorded_at' => $this->when($admission),
            'temperature_f' => ['nullable', 'numeric', 'between:85,112'],
            'pulse' => ['nullable', 'integer', 'between:20,250'],
            'bp_systolic' => ['nullable', 'integer', 'between:40,300', 'required_with:bp_diastolic'],
            'bp_diastolic' => ['nullable', 'integer', 'between:20,200', 'required_with:bp_systolic'],
            'resp_rate' => ['nullable', 'integer', 'between:4,80'],
            'spo2' => ['nullable', 'integer', 'between:40,100'],
            'blood_sugar' => ['nullable', 'integer', 'between:10,1500'],
            'pain_score' => ['nullable', 'integer', 'between:0,10'],
            'notes' => ['nullable', 'string', 'max:255'],
        ], ['bp_systolic.required_with' => 'Enter both blood pressure values.', 'bp_diastolic.required_with' => 'Enter both blood pressure values.'] + $this->whenMessages(), [
            'temperature_f' => 'temperature', 'spo2' => 'SpO₂', 'resp_rate' => 'respiratory rate', 'blood_sugar' => 'blood sugar', 'pain_score' => 'pain score',
        ]);
        if (! collect($data)->only(AdmissionVital::READINGS)->filter(fn ($v) => $v !== null && $v !== '')->count()) {
            throw ValidationException::withMessages(['recorded_at' => 'Enter at least one reading.']);
        }

        AdmissionVital::create($data + ['admission_id' => $admission->id, 'recorded_by' => $request->user()->id]);

        return response()->json($this->present($admission, $request->user()), 201);
    }

    public function destroyVitals(Request $request, Admission $admission, AdmissionVital $vital): JsonResponse
    {
        $this->mustChart($request);
        abort_unless($vital->admission_id === $admission->id, 404);
        $this->mustBeOwnAndRecent($request, $vital, $vital->recorded_by);
        $vital->delete();

        return response()->json($this->present($admission, $request->user()));
    }

    // ---- Doctor's orders and the medicine chart ----

    /**
     * Writes an order. A medicine's How often and its marks must agree: a STAT is given once, now; an as-needed
     * medicine has no set times; a word with set times (BD) needs as many ticks. An order sent without the new marks,
     * from a page not refreshed, is saved as before, except that a plain "Stat" becomes a real STAT. A STAT tells the
     * ward's phones. An order given by telephone names the doctor who gave it, who must sign in and approve IPD work.
     */
    public function storeOrder(Request $request, Admission $admission): JsonResponse
    {
        // A plain order is the doctor's to write; one a doctor gave by telephone, anyone who charts may write down.
        $telephone = $request->filled('telephone_doctor_id');
        $this->mustOrder($request, $telephone);
        $this->mustBeAdmitted($admission);
        $data = $request->validate([
            'kind' => ['required', Rule::in(AdmissionOrder::KINDS)],
            'title' => ['required', 'string', 'max:255'],
            'dose' => ['nullable', 'string', 'max:60'],
            'route' => ['nullable', 'string', 'max:30'],
            'frequency' => ['nullable', 'string', 'max:60'],
            'instructions' => ['nullable', 'string', 'max:500'],
            'slots' => ['nullable', 'array'],
            'prn' => ['nullable', 'boolean'],
            'stat' => ['nullable', 'boolean'],
            'planned_stop_on' => ['nullable', 'date_format:Y-m-d'],
            'dose_each_time' => ['nullable', 'boolean'],
            'telephone_doctor_id' => ['nullable', 'integer'],
        ], [
            'title.required' => 'Write the medicine or the instruction.',
            'slots.array' => 'Choose times from the chart’s columns.',
            'planned_stop_on.date_format' => 'Choose the last day of the course as a date.',
            'telephone_doctor_id.integer' => 'Choose the doctor who gave this order.',
        ]);
        $user = $request->user();
        $chart = $this->chartColumns($request, $data, DoseSlots::settings());
        $doctor = $telephone ? $this->telephoneDoctor($user, (int) $data['telephone_doctor_id']) : null;

        $order = AdmissionOrder::create($chart + [
            'kind' => $data['kind'], 'title' => $data['title'], 'dose' => $data['dose'] ?? null, 'route' => $data['route'] ?? null,
            'instructions' => $data['instructions'] ?? null, 'admission_id' => $admission->id, 'started_at' => now(), 'ordered_by' => $user->id,
            'telephone_doctor_id' => $doctor?->id,
        ]);
        if ($doctor) {
            AuditLog::record('ipd.telephone_order', $admission->patient_id, $admission, "IPD {$admission->ipd_no}: Wrote an inpatient order by telephone from {$doctor->name} · {$order->title}");
        }
        PhoneNotice::statOrdered($order, $admission, $user);

        return response()->json($this->present($admission, $user), 201);
    }

    /** Stops an order. It stays on the chart, with who stopped it and when. */
    public function stopOrder(Request $request, Admission $admission, AdmissionOrder $order): JsonResponse
    {
        $this->mustOrder($request);
        abort_unless($order->admission_id === $admission->id, 404);
        if ($order->stopped_at) {
            throw ValidationException::withMessages(['order' => 'This order was already stopped.']);
        }
        $order->update(['stopped_at' => now(), 'stopped_by' => $request->user()->id]);

        return response()->json($this->present($admission, $request->user()));
    }

    /**
     * The doctor who gave an order by telephone confirms it: only that doctor, while they may approve IPD work and have
     * the IPD bedside chart (where Confirm is), and once. Anyone else is refused as not that doctor; that doctor, once
     * either was taken from their login, is told which. It can still be confirmed after the order was stopped or the
     * patient went home: the countersign is owed.
     */
    public function confirmOrder(Request $request, Admission $admission, AdmissionOrder $order): JsonResponse
    {
        abort_unless($order->admission_id === $admission->id, 404);
        $user = $request->user();
        DB::transaction(function () use ($order, $user, $admission) {
            $locked = AdmissionOrder::whereKey($order->id)->with('orderer:id,name')->lockForUpdate()->first();
            if (! $locked || ! $locked->isTelephone()) {
                throw ValidationException::withMessages(['order' => 'This order was not given by telephone, so there is nothing to confirm.']);
            }
            if ($locked->confirmed_at !== null) {
                throw ValidationException::withMessages(['order' => 'This telephone order was already confirmed.']);
            }
            if (! $locked->mayConfirm($user)) {
                abort(403, self::whyNotConfirm($locked, $user));
            }
            $locked->update(['confirmed_at' => now(), 'confirmed_by' => $user->id]);
            $taken = trim(($locked->orderer?->name ?? 'someone').' '.$locked->started_at?->format('j M g:i A'));
            AuditLog::record('ipd.order_confirmed', $admission->patient_id, $admission, "IPD {$admission->ipd_no}: Confirmed a telephone order · {$locked->title}, taken by {$taken}");
        });

        return response()->json($this->present($admission, $user));
    }

    /**
     * Records one dose of a medicine: given, held back, or refused. A dose recorded for a time on the medicine chart
     * names that time (or PRN, or the STAT), and its time must fall in that time's window; a dose given without a
     * time sent is given now, by the server's clock. A second dose too close to one already given, of this order or
     * of the same medicine under another, is refused until it is confirmed as a real second dose.
     */
    public function storeDose(Request $request, Admission $admission, AdmissionOrder $order): JsonResponse
    {
        $this->mustChart($request);
        $this->mustBeAdmitted($admission);
        abort_unless($order->admission_id === $admission->id, 404);
        if ($order->kind !== 'medicine') {
            throw ValidationException::withMessages(['order' => 'Only a medicine order has doses to record.']);
        }
        $data = $request->validate([
            'status' => ['required', Rule::in(AdmissionDose::STATUSES)],
            'remarks' => ['nullable', 'string', 'max:255', Rule::requiredIf(fn () => in_array($request->input('status'), ['held', 'refused'], true))],
            'slot' => ['nullable', 'string', 'regex:/^(([01]\d|2[0-3]):[0-5]\d|PRN|STAT)$/'],
            'slot_on' => ['nullable', 'string'],
            'given_at' => ['nullable', 'date', 'before_or_equal:'.now()->addMinutes(5)->format('Y-m-d H:i:s'), 'after_or_equal:'.$admission->admitted_at->format('Y-m-d H:i:s')],
            'dose_given' => ['nullable', 'string', 'max:30'],
            'confirm_repeat' => ['nullable', 'boolean'],
        ], [
            'remarks.required' => 'Say why the dose was not given.',
            'slot.regex' => 'Choose one of the times on the medicine chart.',
        ] + $this->whenMessages('given_at'));

        $user = $request->user();
        $settings = DoseSlots::settings();
        $now = now()->startOfMinute();
        $sent = isset($data['given_at']) ? Carbon::parse($data['given_at']) : null;
        // The other orders of the same medicine in this stay: a dose given under one is checked against the others.
        $same = AdmissionOrder::where('admission_id', $admission->id)->where('kind', 'medicine')->get(['id', 'admission_id', 'kind', 'title'])
            ->filter(fn (AdmissionOrder $other) => DoseSlots::sameMedicine($order, $other))->pluck('id')->all();

        DB::transaction(function () use ($admission, $order, $same, $data, $request, $user, $settings, $now, $sent) {
            // Held while the checks are made, in order, so two taps on one cell cannot both pass them. Order rows only.
            $locked = AdmissionOrder::whereIn('id', [$order->id, ...$same])->orderBy('id')->lockForUpdate()->get();
            $o = $locked->firstWhere('id', $order->id);
            abort_unless($o !== null && $o->admission_id === $admission->id, 404);
            if ($o->kind !== 'medicine') {
                throw ValidationException::withMessages(['order' => 'Only a medicine order has doses to record.']);
            }
            $locked->load('doses.giver:id,name');
            $others = $locked->filter(fn (AdmissionOrder $other) => DoseSlots::sameMedicine($o, $other))->values();

            $amount = $this->amountGiven($o, $data);
            if ($data['status'] === 'given' && DoseSlots::needsReason($o) && blank($data['remarks'] ?? null)) {
                throw ValidationException::withMessages(['remarks' => 'Say why it was given.']);
            }
            [$slot, $slotOn, $cell, $at] = $this->doseCell($o, $data, $sent, $now, $admission, $settings, $others);
            if ($data['status'] === 'given' && ! $request->boolean('confirm_repeat')) {
                $this->mustNotRepeat($o, $slot, $slotOn, $cell, $at, $now, $admission, $settings, $others);
            }

            $o->doses()->create([
                'given_at' => $at, 'status' => $data['status'], 'remarks' => $data['remarks'] ?? null,
                'slot' => $slot, 'slot_on' => $slotOn, 'dose_given' => $amount, 'given_by' => $user->id,
            ]);
        });

        return response()->json($this->present($admission, $user), 201);
    }

    /** Removes an entry made by mistake. The record keeps what was removed, since the entry itself is gone. */
    public function destroyDose(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        $this->mustChart($request);
        abort_unless($dose->order->admission_id === $admission->id, 404);
        $this->mustBeOwnAndRecent($request, $dose, $dose->given_by);
        $what = "IPD {$admission->ipd_no}: Removed a medicine entry · {$dose->order->title} · {$this->entryWords($dose)} · {$dose->status}";
        $dose->delete();
        AuditLog::record('ipd.dose_removed', $admission->patient_id, $admission, $what);

        return response()->json($this->present($admission, $request->user()));
    }

    // ---- Fluids in and out ----

    public function storeFluid(Request $request, Admission $admission): JsonResponse
    {
        $this->mustChart($request);
        $this->mustBeAdmitted($admission);
        $data = $request->validate([
            'recorded_at' => $this->when($admission),
            'direction' => ['required', Rule::in(['in', 'out'])],
            'kind' => ['required', 'string', 'max:30'],
            'amount_ml' => ['required', 'integer', 'between:1,10000'],
            'notes' => ['nullable', 'string', 'max:255'],
        ], ['amount_ml.between' => 'Enter the amount in millilitres, from 1 to 10,000.'] + $this->whenMessages());

        AdmissionFluid::create($data + ['admission_id' => $admission->id, 'recorded_by' => $request->user()->id]);

        return response()->json($this->present($admission, $request->user()), 201);
    }

    public function destroyFluid(Request $request, Admission $admission, AdmissionFluid $fluid): JsonResponse
    {
        $this->mustChart($request);
        abort_unless($fluid->admission_id === $admission->id, 404);
        $this->mustBeOwnAndRecent($request, $fluid, $fluid->recorded_by);
        $fluid->delete();

        return response()->json($this->present($admission, $request->user()));
    }

    // ---- Who may be named on a telephone order ----

    /**
     * A doctor who may be named on a telephone order: one who signs in, works in the IPD, may approve its work and has
     * the bedside chart, where the order is confirmed, so the confirmation reaches them and they can make it.
     */
    public static function mayBeNamed(User $doctor): bool
    {
        return $doctor->role === Role::Doctor && (bool) $doctor->is_active && $doctor->signsIn() && $doctor->allows('canApproveIpd') && $doctor->allows('canWorkIpd') && $doctor->chartsIpd();
    }

    // ---- Helpers ----

    /**
     * @return array<string, mixed>
     */
    private function present(Admission $admission, User $viewer): array
    {
        $fluids = AdmissionFluid::where('admission_id', $admission->id)->with('recorder:id,name')->orderByDesc('recorded_at')->orderByDesc('id')->limit(500)->get();
        $orders = $this->ordersOf($admission, false);

        return [
            'open' => $admission->status === 'admitted',
            'vitals' => AdmissionVital::where('admission_id', $admission->id)->with('recorder:id,name')->orderByDesc('recorded_at')->orderByDesc('id')->limit(300)->get(),
            // Running orders first, then stopped ones.
            'orders' => $orders,
            'fluids' => $fluids,
            // One line a day: taken in, passed out, and the difference.
            'fluid_days' => $fluids->groupBy(fn (AdmissionFluid $f) => $f->recorded_at->toDateString())->map(function ($day, $date) {
                $in = (int) $day->where('direction', 'in')->sum('amount_ml');
                $out = (int) $day->where('direction', 'out')->sum('amount_ml');

                return ['date' => $date, 'in' => $in, 'out' => $out, 'balance' => $in - $out];
            })->values(),
            'fluid_kinds' => AdmissionFluid::KINDS,
            // The ward's round times, so the chart can say when the next dose of an OD, BD, TDS or QID medicine falls.
            'round_times' => Setting::group('ipd_rounds', Setting::ROUND_DEFAULTS),
            // The medicine chart of yesterday and today (for a closed case, its last two days). Null when it could not
            // be worked out: the rest of the chart is still sent.
            'mar' => DoseSlots::safely(fn () => $this->marOf($admission, $orders, null, null, $viewer, true), null),
        ];
    }

    /**
     * Every order of the stay with what the chart shows of it: who wrote, stopped, gave by telephone and confirmed it,
     * and its doses with who recorded each. Running orders first, then stopped ones; a medicine chart's own reading
     * may ask for medicines only, in the order they were written.
     *
     * @return Collection<int, AdmissionOrder>
     */
    private function ordersOf(Admission $admission, bool $medicinesOnly): Collection
    {
        $query = AdmissionOrder::where('admission_id', $admission->id)
            ->with(['orderer:id,name', 'stopper:id,name', 'telephoneDoctor:id,name', 'confirmer:id,name', 'doses.giver:id,name']);

        return $medicinesOnly
            ? $query->where('kind', 'medicine')->orderBy('id')->get()
            : $query->orderByRaw('stopped_at is not null')->orderBy('kind', 'desc')->orderBy('id')->get();
    }

    /**
     * The medicine chart for some days of the stay, each kept inside it: the two last days (yesterday and today, or a
     * closed case's last two) or from..to, the whole stay when they are left out. With the doctors who may be named
     * on a telephone order.
     *
     * @param  Collection<int, AdmissionOrder>  $orders
     * @return array<string, mixed>
     */
    private function marOf(Admission $admission, Collection $orders, ?string $from, ?string $to, User $viewer, bool $lastTwoDays): array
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
            ->filter(fn (User $doctor) => $doctor->id !== $viewer->id && self::mayBeNamed($doctor))
            // The case's own doctor first.
            ->sortBy(fn (User $doctor) => $doctor->id === (int) $admission->doctor_id ? 0 : 1)
            ->map(fn (User $doctor) => ['id' => $doctor->id, 'name' => $doctor->name])->values()->all();

        return $mar;
    }

    /**
     * The medicine chart's columns of a new order, from what was sent. Nothing is dropped without a word: a mark sent
     * on an instruction is refused, and so is a medicine whose How often and marks disagree.
     *
     * @param  array<string, mixed>  $data
     * @param  array<string, mixed>  $settings
     * @return array<string, mixed>
     */
    private function chartColumns(Request $request, array $data, array $settings): array
    {
        $flag = fn (string $key) => array_key_exists($key, $data) && $data[$key] !== null ? (bool) $data[$key] : null;
        $slots = $data['slots'] ?? null;
        $prn = $flag('prn');
        $stat = $flag('stat');
        $eachTime = $flag('dose_each_time');
        $frequency = trim((string) ($data['frequency'] ?? ''));

        if ($data['kind'] !== 'medicine') {
            $marked = ['slots' => is_array($slots) && $slots !== [], 'prn' => $prn === true, 'stat' => $stat === true, 'planned_stop_on' => filled($data['planned_stop_on'] ?? null), 'dose_each_time' => $eachTime === true];
            foreach ($marked as $key => $isMarked) {
                if ($isMarked) {
                    throw ValidationException::withMessages([$key => 'Only a medicine order has times, STAT or a course.']);
                }
            }
            if (filled($data['telephone_doctor_id'] ?? null)) {
                throw ValidationException::withMessages(['telephone_doctor_id' => 'A telephone order is for a medicine.']);
            }

            return ['frequency' => $frequency !== '' ? $frequency : null, 'slots' => null, 'prn' => null, 'stat' => null, 'planned_stop_on' => null, 'dose_each_time' => null];
        }

        // The ticks: each one of the chart's columns, once, kept in time order.
        $ticks = null;
        if (is_array($slots)) {
            $ticks = array_values($slots);
            if (array_filter($ticks, fn ($t) => ! is_string($t) || ! in_array($t, $settings['columns'], true)) !== []) {
                throw ValidationException::withMessages(['slots' => 'Choose times from the chart’s columns.']);
            }
            if (count(array_unique($ticks)) !== count($ticks)) {
                throw ValidationException::withMessages(['slots' => 'A time is ticked twice.']);
            }
            sort($ticks);
        }
        $ticked = $ticks !== null && $ticks !== [];
        $word = DoseSlots::tidy($frequency);

        // A plain "Stat", from any page, is a STAT: it is given once, now, and the ward is told.
        if (DoseSlots::isStatWord($word)) {
            if ($ticked) {
                throw ValidationException::withMessages(['slots' => 'A STAT is given once, now: untick the times.']);
            }
            if ($prn === true) {
                throw ValidationException::withMessages(['stat' => 'Choose STAT or as needed, not both.']);
            }
            if ($stat === false) {
                throw ValidationException::withMessages(['frequency' => 'Tap STAT to write a STAT order.']);
            }
            $stat = true;
        } elseif (preg_match('/\bstat\b/u', $word) === 1) {
            throw ValidationException::withMessages(['frequency' => 'Write the STAT dose as an order of its own (tap STAT), and the regular doses as another order.']);
        }

        // The new order form sends its marks; a page not refreshed sends none and is saved as before.
        $sent = $request->all();
        if (array_key_exists('slots', $sent) || array_key_exists('prn', $sent) || array_key_exists('stat', $sent)) {
            $count = DoseSlots::timesADay($word);
            if ($stat === true) {
                if ($ticked) {
                    throw ValidationException::withMessages(['slots' => 'A STAT is given once, now: untick the times.']);
                }
                if ($prn === true) {
                    throw ValidationException::withMessages(['stat' => 'Choose STAT or as needed, not both.']);
                }
                if ($word === '') {
                    $frequency = 'STAT';
                } elseif (! DoseSlots::isStatWord($word)) {
                    throw ValidationException::withMessages(['frequency' => 'A STAT order’s How often is STAT. Write the regular doses as an order of their own.']);
                }
            } elseif ($prn === true) {
                if ($ticked) {
                    throw ValidationException::withMessages(['slots' => 'An as-needed medicine has no set times: untick the times, or untick As needed.']);
                }
                if ($word === '') {
                    $frequency = 'SOS';
                } elseif ($count !== null) {
                    throw ValidationException::withMessages(['frequency' => "{$frequency} has set times: untick As needed, or write when it is given (for example SOS or if fever)."]);
                }
            } elseif ($word !== '' && DoseSlots::isPrnWord($word) && $ticked) {
                throw ValidationException::withMessages(['slots' => "{$frequency} is given only when needed: untick the times, or write another word."]);
            } elseif ($count !== null && count($ticks ?? []) !== $count) {
                $times = [1 => 'one time', 2 => 'two times', 3 => 'three times', 4 => 'four times'][$count] ?? "{$count} times";
                throw ValidationException::withMessages(['slots' => "{$frequency} is ".DoseSlots::howOften($count).": tick {$times}, or write another word."]);
            }
            if ($frequency === '') {
                throw ValidationException::withMessages(['frequency' => 'Write how often, or tap a word.']);
            }
            $ticks ??= [];
        }

        if ($eachTime === true && filled($data['dose'] ?? null)) {
            throw ValidationException::withMessages(['dose' => 'Leave Dose empty when the dose is decided at each time; put the doctor’s guidance in Note.']);
        }
        $lastDay = $data['planned_stop_on'] ?? null;
        if ($lastDay !== null && $lastDay < today()->toDateString()) {
            throw ValidationException::withMessages(['planned_stop_on' => 'The last day of the course cannot be before today.']);
        }

        return ['frequency' => $frequency !== '' ? $frequency : null, 'slots' => $ticks, 'prn' => $prn, 'stat' => $stat, 'planned_stop_on' => $lastDay, 'dose_each_time' => $eachTime];
    }

    /**
     * Why this person may not confirm this telephone order, which is still to be confirmed: anyone else is not the
     * doctor who gave it; that doctor is told what their login no longer has of the two Confirm needs.
     */
    private static function whyNotConfirm(AdmissionOrder $order, User $user): string
    {
        if ($user->id !== (int) $order->telephone_doctor_id) {
            return 'Only the doctor who gave this telephone order can confirm it.';
        }
        $missing = array_keys(array_filter(['IPD approval' => ! $user->allows('canApproveIpd'), 'the IPD bedside chart' => ! $user->chartsIpd()]));
        if ($missing === []) {
            return 'You cannot confirm this telephone order now. Ask an admin.';
        }

        return 'You can no longer confirm telephone orders: '.implode(' and ', $missing).(count($missing) === 1 ? ' was' : ' were').' taken away from your login. Ask an admin.';
    }

    /** The doctor named on a telephone order, if they may be: a doctor who can confirm it, and not whoever is writing it. */
    private function telephoneDoctor(User $writer, int $id): User
    {
        $doctor = User::find($id);
        if (! $doctor) {
            throw ValidationException::withMessages(['telephone_doctor_id' => 'Choose the doctor who gave this order.']);
        }
        if ($doctor->is($writer)) {
            throw ValidationException::withMessages(['telephone_doctor_id' => 'Name another doctor: this is your own login.']);
        }
        if (! self::mayBeNamed($doctor)) {
            throw ValidationException::withMessages(['telephone_doctor_id' => "{$doctor->name} cannot confirm telephone orders. Choose a doctor who signs in, approves IPD and has the IPD bedside chart."]);
        }

        return $doctor;
    }

    /**
     * The amount written for a dose decided at each time, which a given dose of such a medicine must have. Never for
     * any other dose.
     *
     * @param  array<string, mixed>  $data
     */
    private function amountGiven(AdmissionOrder $o, array $data): ?string
    {
        $amount = trim((string) ($data['dose_given'] ?? ''));
        if ($o->dose_each_time === true && $data['status'] === 'given') {
            if ($amount === '') {
                throw ValidationException::withMessages(['dose_given' => 'Enter the amount given. If this page has no box for it, refresh the page.']);
            }
            if (preg_match(self::AMOUNT, $amount) !== 1) {
                throw ValidationException::withMessages(['dose_given' => 'Write the amount as a number and one of: units, ml, mg, mcg, g.']);
            }

            return $amount;
        }
        if ($amount !== '') {
            throw ValidationException::withMessages(['dose_given' => 'An amount is written only when the dose is decided at each time and it was given.']);
        }

        return null;
    }

    /**
     * Where a dose is filed and the time it carries: the cell it was sent for, whose window the time must fall in, or,
     * sent without a time on the chart, any time of the stay as before. A stopped medicine takes only a dose given
     * before the stop, written with the time it was given in its cell: a time whose due hour had begun by the stop.
     *
     * @param  array<string, mixed>  $data
     * @param  array<string, mixed>  $settings
     * @param  \Illuminate\Support\Collection<int, AdmissionOrder>  $others
     * @return array{0: ?string, 1: ?string, 2: ?array<string, mixed>, 3: Carbon}
     */
    private function doseCell(AdmissionOrder $o, array $data, ?Carbon $sent, Carbon $now, Admission $admission, array $settings, $others): array
    {
        $slot = $data['slot'] ?? null;
        // To the minute, as DoseSlots reads it and every screen shows it.
        $stopped = $o->stopped_at?->copy()->startOfMinute();
        if ($slot === null) {
            if ($stopped) {
                throw ValidationException::withMessages(['order' => 'This medicine was stopped. It cannot be given.']);
            }

            return [null, null, null, $sent ?? $now];
        }
        if ($stopped) {
            if ($sent === null) {
                throw ValidationException::withMessages(['given_at' => 'This medicine was stopped at '.$stopped->format('g:i A').'. Enter the time the dose was given, before it was stopped.']);
            }
            if ($sent->gt($stopped)) {
                throw ValidationException::withMessages(['given_at' => 'This medicine was stopped at '.$stopped->format('g:i A').'; a dose after that cannot be recorded here.']);
            }
        }
        $at = $sent ?? $now;
        $day = match ($slot) {
            'PRN' => $at->toDateString(),
            'STAT' => $o->started_at?->toDateString() ?? $at->toDateString(),
            default => $data['slot_on'] ?? null,
        };
        // A time on the chart is a time on one day of it; the screens read the refusal on the slot.
        if (! is_string($day) || ! DoseSlots::isDay($day)) {
            throw ValidationException::withMessages(['slot' => 'Choose the day of this dose on the medicine chart.']);
        }

        try {
            $cell = DoseSlots::cell($o, $slot, $day, $admission, $now, $settings, $others);
        } catch (Throwable $e) {
            report($e);
            throw ValidationException::withMessages(['slot' => 'This dose could not be placed on the chart. Record it with the time it was given.']);
        }
        if ($cell === null) {
            throw ValidationException::withMessages(['slot' => match ($slot) {
                'PRN' => 'This medicine is not given as needed: record it at one of its times.',
                'STAT' => 'This medicine is not a STAT order: record it at one of its times.',
                default => 'This medicine is not charted at '.self::clock($slot).' on '.Carbon::parse($day)->format('j M').'.',
            }]);
        }
        if ($slot === 'PRN') {
            return ['PRN', $day, $cell, $at];
        }

        $label = self::cellLabel($cell);
        $reach = Carbon::parse($cell['reach_from']);
        $until = Carbon::parse($cell['window_to']);
        // A time whose due hour had begun when the medicine was stopped still takes the dose given for it before then.
        if ($stopped && Carbon::parse($cell['due_from'])->gte($stopped)) {
            throw ValidationException::withMessages(['slot' => 'This medicine was stopped at '.$stopped->format('g:i A').', before '.$label.'.']);
        }
        if ($sent === null) {
            if ($now->lt($reach)) {
                $when = self::clock($reach->format('H:i')).($reach->toDateString() === $now->toDateString() ? '' : ' on '.$reach->format('j M'));
                throw ValidationException::withMessages(['slot' => ucfirst(self::cellLabel($cell, $cell['day'] !== $now->toDateString())).' can be recorded from '.$when.'.']);
            }
            if ($now->gt($until)) {
                throw ValidationException::withMessages(['given_at' => ucfirst($label).' is past. If it was given, enter the time it was given.']);
            }
        } elseif ($sent->lt($reach) || $sent->gt($until)) {
            $time = $sent->toDateString() === $cell['day'] ? $sent->format('g:i A') : $sent->format('j M g:i A');
            throw ValidationException::withMessages(['given_at' => "{$time} is not near {$label}: record it under the dose it was given for."]);
        }

        return [$slot, $cell['day'], $cell, $at];
    }

    /**
     * Refuses a second dose given too close to another, unless it is said to be a real second dose: the cell already
     * holds a dose given, a dose of this order was given within half its interval, or the same medicine was given
     * under another order that close. A dose sent with a time on the chart is answered on confirm_repeat; one sent
     * without, as older pages do, also on given_at, in the words those pages know.
     *
     * @param  ?array<string, mixed>  $cell
     * @param  array<string, mixed>  $settings
     * @param  \Illuminate\Support\Collection<int, AdmissionOrder>  $others
     */
    private function mustNotRepeat(AdmissionOrder $o, ?string $slot, ?string $slotOn, ?array $cell, Carbon $at, Carbon $now, Admission $admission, array $settings, $others): void
    {
        if ($cell !== null && $slot !== 'PRN') {
            $given = collect($cell['doses'])->where('status', 'given')->last();
            if ($given) {
                $time = Carbon::parse($given['given_at']);
                $who = $given['giver']['name'] ?? 'someone';
                throw ValidationException::withMessages(['confirm_repeat' => ucfirst(self::cellLabel($cell))." was already recorded as given at {$time->format('g:i A')} by {$who}. Record another only if a second dose really was given."]);
            }
        }

        $day = $slotOn !== null && $slot !== 'PRN' ? $slotOn : $at->toDateString();
        try {
            $near = DoseSlots::closest($o, $at, $day, $admission, $now, $settings, $others);
        } catch (Throwable $e) {
            report($e);
            if ($slot !== null) {
                throw ValidationException::withMessages(['slot' => 'This dose could not be placed on the chart. Record it with the time it was given.']);
            }
            // Only the old check is left: a dose given less than 30 minutes from another.
            $close = $o->doses->first(fn (AdmissionDose $d) => $d->status === 'given' && abs($d->given_at->getTimestamp() - $at->getTimestamp()) < 1800);
            if ($close) {
                $words = 'This medicine was recorded as given at '.$close->given_at->format('g:i A').', less than 30 minutes from this time. Record it again only if a second dose really was given.';
                throw ValidationException::withMessages(['given_at' => $words, 'confirm_repeat' => $words]);
            }

            return;
        }

        $title = $o->title;
        if ($near['same'] !== null) {
            $found = $near['same'];
            $for = match (true) {
                $found['slot'] === 'STAT' => ' (the STAT dose)',
                is_string($found['slot']) && DoseSlots::isTime($found['slot']) => ' (for the '.self::clock($found['slot']).' dose'.($found['slot_on'] !== $day ? ' of '.Carbon::parse($found['slot_on'])->format('j M') : '').')',
                default => '',
            };
            $words = "{$title} was given at ".self::timeOn($found['at'], $at).$for.', '.self::span($found['minutes']).' from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.';
        } elseif ($near['other'] !== null) {
            $found = $near['other'];
            $stat = DoseSlots::isStat($found['order']) ? ' (STAT)' : '';
            $words = "{$title} was given at ".self::timeOn($found['at'], $at)." under {$found['order']->title}{$stat}, ".self::span($found['minutes']).' from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.';
        } else {
            return;
        }

        if ($slot !== null) {
            throw ValidationException::withMessages(['confirm_repeat' => $words]);
        }
        // Older pages offer to record again when they read "less than 30 minutes"; for a longer gap, they cannot.
        $close = $near['same'] ?? $near['other'];
        $older = $close['minutes'] < 30
            ? 'This medicine was recorded as given at '.$close['at']->format('g:i A').', less than 30 minutes from this time. Record it again only if a second dose really was given.'
            : $words.' If this page has no button for that, refresh it.';
        throw ValidationException::withMessages(['given_at' => $older, 'confirm_repeat' => $words]);
    }

    /** What an entry was for, as the record of its removal names it: the time on the chart, or when it was given. */
    private function entryWords(AdmissionDose $dose): string
    {
        $day = $dose->slot_on?->format('j M');

        return match (true) {
            $dose->slot === 'STAT' => 'STAT dose'.($day ? " of {$day}" : ''),
            $dose->slot === 'PRN' => 'as needed, '.$dose->given_at->format('j M g:i A'),
            is_string($dose->slot) && DoseSlots::isTime($dose->slot) && $day !== null => self::clock($dose->slot)." dose of {$day}",
            default => $dose->given_at->format('j M g:i A'),
        };
    }

    /** A chart time as it is said: "10 AM", "2:30 PM", "12 noon", "12 midnight". */
    private static function clock(string $time): string
    {
        [$hours, $minutes] = array_map('intval', explode(':', $time) + [1 => 0]);
        if ($minutes === 0 && $hours === 0) {
            return '12 midnight';
        }
        if ($minutes === 0 && $hours === 12) {
            return '12 noon';
        }

        return ($hours % 12 ?: 12).($minutes ? ':'.str_pad((string) $minutes, 2, '0', STR_PAD_LEFT) : '').($hours < 12 ? ' AM' : ' PM');
    }

    /**
     * A cell as a dose is spoken of: "the 10 PM dose of 28 Nov", or "the STAT dose".
     *
     * @param  array<string, mixed>  $cell
     */
    private static function cellLabel(array $cell, bool $withDay = true): string
    {
        if ($cell['slot'] === 'STAT') {
            return 'the STAT dose';
        }

        return 'the '.self::clock($cell['slot']).' dose'.($withDay ? ' of '.Carbon::parse($cell['day'])->format('j M') : '');
    }

    /** When a dose was given, with its day when that is not the day of the dose being recorded. */
    private static function timeOn(\DateTimeInterface $given, Carbon $at): string
    {
        $given = Carbon::instance($given);

        return $given->toDateString() === $at->toDateString() ? $given->format('g:i A') : $given->format('j M g:i A');
    }

    /** "45 minutes", "1 hour 10 minutes", "6 hours". */
    private static function span(int $minutes): string
    {
        if ($minutes < 1) {
            return 'less than a minute';
        }
        $hours = intdiv($minutes, 60);
        $rest = $minutes % 60;
        $words = array_filter([
            $hours ? $hours.($hours === 1 ? ' hour' : ' hours') : null,
            $rest ? $rest.($rest === 1 ? ' minute' : ' minutes') : null,
        ]);

        return implode(' ', $words);
    }

    /**
     * The time something happened at the bedside: not in the future, and not before the patient came in.
     *
     * @return list<string>
     */
    private function when(Admission $admission): array
    {
        return ['required', 'date', 'before_or_equal:'.now()->addMinutes(5)->format('Y-m-d H:i:s'), 'after_or_equal:'.$admission->admitted_at->format('Y-m-d H:i:s')];
    }

    /**
     * @return array<string, string>
     */
    private function whenMessages(string $field = 'recorded_at'): array
    {
        return ["{$field}.before_or_equal" => 'The time cannot be in the future.', "{$field}.after_or_equal" => 'The time cannot be before the patient was admitted.'];
    }

    /** Who may read the bedside chart: those who write on it, and those allowed to see clinical records. The case sheet and the Ward view ask this too. */
    public static function mayRead(User $user): bool
    {
        return $user->chartsIpd() || $user->allows('canViewClinical');
    }

    private function mustChart(Request $request): void
    {
        // Reading the chart is open to those allowed to see clinical records; writing on it is for those who chart.
        $user = $request->user();
        abort_unless($user->chartsIpd() || ($request->isMethodSafe() && self::mayRead($user)), 403, 'Only doctors and nurses can write the bedside chart.');
    }

    /** Orders are written and stopped by those who approve IPD work; an order given by telephone may be written down by whoever charts. */
    private function mustOrder(Request $request, bool $telephone = false): void
    {
        $user = $request->user();
        abort_unless($user->allows('canApproveIpd') || ($telephone && $user->chartsIpd()), 403, 'Only a doctor can write or stop an order.');
    }

    private function mustBeAdmitted(Admission $admission): void
    {
        if ($admission->status !== 'admitted') {
            throw ValidationException::withMessages(['admission' => 'This patient is no longer admitted, so the chart is closed.']);
        }
    }

    private function mustBeOwnAndRecent(Request $request, Model $entry, ?int $madeBy): void
    {
        if ($madeBy !== $request->user()->id || $entry->created_at->lt(today())) {
            throw ValidationException::withMessages(['entry' => 'An entry can be removed only on the day it was made, by the person who made it.']);
        }
    }
}
