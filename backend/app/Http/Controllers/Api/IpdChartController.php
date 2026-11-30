<?php

namespace App\Http\Controllers\Api;

use App\Enums\Role;
use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\User;
use App\Support\BedsideChart;
use App\Support\ChartRules;
use App\Support\DoseSlots;
use App\Support\DoseWriter;
use App\Support\PhoneNotice;
use App\Support\VitalRules;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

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
    public function show(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);

        return response()->json(BedsideChart::present($admission, $request->user()));
    }

    /**
     * The medication administration record for any days of the stay, the whole stay when none are given (the case
     * sheet prints from it). Days outside the stay are left out. Writes nothing.
     */
    public function mar(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        $data = $request->validate(
            ['from' => ['nullable', 'date_format:Y-m-d'], 'to' => ['nullable', 'date_format:Y-m-d']],
            ['from.date_format' => 'Choose the first day as a date.', 'to.date_format' => 'Choose the last day as a date.'],
        );
        if (isset($data['from'], $data['to']) && $data['to'] < $data['from']) {
            throw ValidationException::withMessages(['from' => 'Choose a first day on or before the last.']);
        }

        $mar = DoseSlots::safely(fn () => BedsideChart::marOf($admission, BedsideChart::ordersOf($admission, true), $data['from'] ?? null, $data['to'] ?? null, $request->user(), false), null);
        if ($mar === null) {
            return response()->json(['message' => 'The medicine chart could not be worked out.'], 500);
        }

        return response()->json($mar);
    }

    // ---- Observations ----

    public function storeVitals(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        $data = $request->validate(
            ['recorded_at' => ChartRules::when($admission)] + VitalRules::rules() + ['notes' => ['nullable', 'string', 'max:255']],
            VitalRules::messages() + ChartRules::whenMessages(),
            VitalRules::attributes(),
        );
        if (! collect($data)->only(AdmissionVital::READINGS)->filter(fn ($v) => $v !== null && $v !== '')->count()) {
            throw ValidationException::withMessages(['recorded_at' => 'Enter at least one reading.']);
        }

        AdmissionVital::create($data + ['admission_id' => $admission->id, 'recorded_by' => $request->user()->id]);

        return response()->json(BedsideChart::present($admission, $request->user()), 201);
    }

    /**
     * Removes an observations entry made by mistake, while the patient is admitted. Intake, output and a note written
     * with it stay, no longer linked to it (never removed with it). A reading an insulin dose was decided on is not
     * removed until the dose is; nor one saved with a nursing note that has no words of its own, which would be left
     * saying nothing. The record keeps what was removed, since the entry itself is gone.
     */
    public function destroyVitals(Request $request, Admission $admission, AdmissionVital $vital): JsonResponse
    {
        ChartRules::mustChart($request);
        abort_unless($vital->admission_id === $admission->id, 404);
        ChartRules::mustBeRemovable($request, $admission, $vital, $vital->recorded_by);
        // A database not yet given these links has none.
        if (DoseSlots::safely(fn () => AdmissionVital::linkedToDoses([$vital->id]), []) !== []) {
            throw ValidationException::withMessages(['entry' => 'An insulin dose was recorded for this reading: remove the insulin entry first.']);
        }
        if (DoseSlots::safely(fn () => AdmissionNote::wordlessLinking([$vital->id]), []) !== []) {
            throw ValidationException::withMessages(['entry' => 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.']);
        }
        $what = "IPD {$admission->ipd_no}: Removed an observations entry · {$vital->recorded_at->format('j M g:i A')} · ".self::readingWords($vital);
        DB::transaction(function () use ($vital) {
            // First the notes that charted it are held and read again, as the round's removal does: one whose words
            // were cleared a moment ago would be left saying nothing. A database not yet given the links has none.
            $linking = DoseSlots::safely(fn () => AdmissionNote::where('admission_vital_id', $vital->id)->lockForUpdate()->get(['id', 'body', 'details']), collect());
            if ($linking->contains(fn (AdmissionNote $note) => ! AdmissionNote::hasWords($note->body, is_array($note->details) ? $note->details : null))) {
                throw ValidationException::withMessages(['entry' => 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.']);
            }
            // The links that pointed at it are let go of in the same step. A database not yet given them has none.
            DoseSlots::safely(fn () => AdmissionFluid::where('admission_vital_id', $vital->id)->toBase()->update(['admission_vital_id' => null]), null);
            DoseSlots::safely(fn () => AdmissionNote::where('admission_vital_id', $vital->id)->toBase()->update(['admission_vital_id' => null]), null);
            $vital->delete();
        });
        AuditLog::record('ipd.vitals_removed', $admission->patient_id, $admission, $what);

        return response()->json(BedsideChart::present($admission, $request->user()));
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
        ChartRules::mustBeAdmitted($admission);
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
            'infusion' => ['nullable', Rule::in(AdmissionOrder::INFUSIONS)],
            'insulin' => ['nullable', 'boolean'],
        ], [
            'title.required' => 'Write the medicine or the instruction.',
            'slots.array' => 'Choose times from the chart’s columns.',
            'planned_stop_on.date_format' => 'Choose the last day of the course as a date.',
            'telephone_doctor_id.integer' => 'Choose the doctor who gave this order.',
            'infusion.in' => 'Choose IV fluid, or a medicine run in.',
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

        return response()->json(BedsideChart::present($admission, $user), 201);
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

        return response()->json(BedsideChart::present($admission, $request->user()));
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

        return response()->json(BedsideChart::present($admission, $user));
    }

    /**
     * Records one dose of a medicine: given, held back, or refused. A dose recorded for a time on the medicine chart
     * names that time (or PRN, or the STAT), and its time must fall in that time's window; a dose given without a
     * time sent is given now, by the server's clock. A second dose too close to one already given, of this order or
     * of the same medicine under another, is refused until it is confirmed as a real second dose. A bottle of an order
     * given as an infusion may carry its rate, and a medicine run in when it finished. The step is DoseWriter's.
     */
    public function storeDose(Request $request, Admission $admission, AdmissionOrder $order): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        abort_unless($order->admission_id === $admission->id, 404);
        if ($order->kind !== 'medicine') {
            throw ValidationException::withMessages(['order' => 'Only a medicine order has doses to record.']);
        }
        $data = $request->validate(self::doseRules($admission), self::doseMessages());
        $data['confirm_repeat'] = $request->boolean('confirm_repeat');

        $user = $request->user();
        // Read before the step, so that the step reads nothing before it holds the orders.
        $settings = DoseSlots::settings();
        $same = self::sameMedicineIds($admission, $order);
        DB::transaction(fn () => DoseWriter::record($admission, $order, $user, $data, $same, $settings));

        return response()->json(BedsideChart::present($admission, $user), 201);
    }

    /**
     * The rules of a dose's fields, under a prefix ('insulin.' on the sugar round); confirm_repeat is always at the top.
     *
     * @return array<string, list<mixed>>
     */
    public static function doseRules(Admission $admission, string $prefix = ''): array
    {
        $soon = now()->addMinutes(5)->format('Y-m-d H:i:s');

        return [
            "{$prefix}status" => ['required', Rule::in(AdmissionDose::STATUSES)],
            "{$prefix}remarks" => ['nullable', 'string', 'max:255', Rule::requiredIf(fn () => in_array(request()->input("{$prefix}status"), ['held', 'refused'], true))],
            "{$prefix}slot" => ['nullable', 'string', 'regex:/^(([01]\d|2[0-3]):[0-5]\d|PRN|STAT)$/'],
            "{$prefix}slot_on" => ['nullable', 'string'],
            "{$prefix}given_at" => ['nullable', 'date', 'before_or_equal:'.$soon, 'after_or_equal:'.$admission->admitted_at->format('Y-m-d H:i:s')],
            "{$prefix}dose_given" => ['nullable', 'string', 'max:30'],
            "{$prefix}rate" => ['nullable', 'string', 'max:30'],
            "{$prefix}ended_at" => ['nullable', 'date', 'before_or_equal:'.$soon],
            'confirm_repeat' => ['nullable', 'boolean'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public static function doseMessages(string $prefix = ''): array
    {
        return [
            "{$prefix}remarks.required" => 'Say why the dose was not given.',
            "{$prefix}slot.regex" => 'Choose one of the times on the medicine chart.',
            "{$prefix}ended_at.before_or_equal" => 'The time cannot be in the future.',
        ] + ChartRules::whenMessages("{$prefix}given_at");
    }

    /**
     * The other orders of the same medicine in this stay: a dose given under one is checked against the others. Read
     * before a dose's step, which then holds them.
     *
     * @return list<int>
     */
    public static function sameMedicineIds(Admission $admission, AdmissionOrder $order): array
    {
        return AdmissionOrder::where('admission_id', $admission->id)->where('kind', 'medicine')->get(['id', 'admission_id', 'kind', 'title'])
            ->filter(fn (AdmissionOrder $other) => DoseSlots::sameMedicine($order, $other))->pluck('id')->values()->all();
    }

    /**
     * Removes an entry made by mistake, while the patient is admitted. A bottle whose volume was added to the intake is
     * not removed until that intake entry is: the order row, then the entry, are held while that is checked, as every
     * writer of a bottle holds them, so a Finished saved meanwhile is seen. The record keeps what was removed.
     */
    public function destroyDose(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        ChartRules::mustChart($request);
        abort_unless($dose->order->admission_id === $admission->id, 404);
        ChartRules::mustBeRemovable($request, $admission, $dose, $dose->given_by);
        $what = "IPD {$admission->ipd_no}: Removed a medicine entry · {$dose->order->title} · {$this->entryWords($dose)} · {$dose->status}";
        DB::transaction(function () use ($dose) {
            AdmissionOrder::whereKey($dose->admission_order_id)->lockForUpdate()->first();
            $locked = AdmissionDose::whereKey($dose->id)->lockForUpdate()->first();
            if (! $locked) {
                throw ValidationException::withMessages(['entry' => 'This entry was already removed.']);
            }
            if (DoseSlots::safely(fn () => AdmissionFluid::where('admission_dose_id', $locked->id)->exists(), false)) {
                throw ValidationException::withMessages(['entry' => 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.']);
            }
            $locked->delete();
        });
        AuditLog::record('ipd.dose_removed', $admission->patient_id, $admission, $what);

        return response()->json(BedsideChart::present($admission, $request->user()));
    }

    // ---- Fluids in and out ----

    public function storeFluid(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        $data = $request->validate([
            'recorded_at' => ChartRules::when($admission),
            'direction' => ['required', Rule::in(['in', 'out'])],
            'kind' => ['required', 'string', 'max:30'],
            'amount_ml' => ['required', 'integer', 'between:1,10000'],
            'notes' => ['nullable', 'string', 'max:255'],
        ], ['amount_ml.between' => 'Enter the amount in millilitres, from 1 to 10,000.'] + ChartRules::whenMessages());

        AdmissionFluid::create($data + ['admission_id' => $admission->id, 'recorded_by' => $request->user()->id]);

        return response()->json(BedsideChart::present($admission, $request->user()), 201);
    }

    /**
     * Removes an intake or output entry made by mistake, while the patient is admitted. An intake made from a finished
     * bottle frees the bottle, which may be added again. The record keeps what was removed, since the entry is gone.
     */
    public function destroyFluid(Request $request, Admission $admission, AdmissionFluid $fluid): JsonResponse
    {
        ChartRules::mustChart($request);
        abort_unless($fluid->admission_id === $admission->id, 404);
        ChartRules::mustBeRemovable($request, $admission, $fluid, $fluid->recorded_by);
        $side = $fluid->direction === 'out' ? 'output' : 'intake';
        $what = "IPD {$admission->ipd_no}: Removed an intake / output entry · {$fluid->recorded_at->format('j M g:i A')} · {$side} · {$fluid->kind} {$fluid->amount_ml} ml";
        $fluid->delete();
        AuditLog::record('ipd.fluid_removed', $admission->patient_id, $admission, $what);

        return response()->json(BedsideChart::present($admission, $request->user()));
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
        $infusion = $data['infusion'] ?? null;
        $insulin = $flag('insulin');

        if ($data['kind'] !== 'medicine') {
            $marked = ['slots' => is_array($slots) && $slots !== [], 'prn' => $prn === true, 'stat' => $stat === true, 'planned_stop_on' => filled($data['planned_stop_on'] ?? null), 'dose_each_time' => $eachTime === true];
            foreach ($marked as $key => $isMarked) {
                if ($isMarked) {
                    throw ValidationException::withMessages([$key => 'Only a medicine order has times, STAT or a course.']);
                }
            }
            if ($infusion !== null) {
                throw ValidationException::withMessages(['infusion' => 'Only a medicine is given as an infusion.']);
            }
            if ($insulin === true) {
                throw ValidationException::withMessages(['insulin' => 'Only a medicine is marked insulin.']);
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
        // A bottle or a drip runs at a rate written when each is started; what goes in is never decided at each time.
        if ($infusion !== null && $eachTime === true) {
            throw ValidationException::withMessages(['infusion' => 'An infusion’s dose is not decided at each time: untick that, write its strength in Dose (for example 50 units in 50 ml), and its rate when each bottle is started.']);
        }
        // An insulin drip is a medicine run in, its strength in Dose and its rate in ml/hr, never turned into units.
        if ($infusion === 'fluid' && $insulin === true) {
            throw ValidationException::withMessages(['insulin' => 'An insulin drip is given as a medicine run in: choose that, with its strength in Dose (for example 50 units in 50 ml).']);
        }
        $lastDay = $data['planned_stop_on'] ?? null;
        if ($lastDay !== null && $lastDay < today()->toDateString()) {
            throw ValidationException::withMessages(['planned_stop_on' => 'The last day of the course cannot be before today.']);
        }

        // The doctor's marks, kept only as sent: an order from a page that never asked them leaves them empty ("from
        // before"), never "no".
        $marks = array_filter(['infusion' => $infusion, 'insulin' => $insulin], fn ($mark) => $mark !== null);
        // Code uploaded before the database was given the marks (insulin is added after infusion): an order with none
        // set saves as such a page's; a set mark is refused, never dropped without a word.
        if ($marks !== [] && ! Schema::hasColumn('admission_orders', 'insulin')) {
            $set = array_keys(array_filter($marks, fn ($mark) => $mark !== false));
            if ($set !== []) {
                throw ValidationException::withMessages(array_fill_keys($set, 'The chart is being updated: save this order again in a few minutes.'));
            }
            $marks = [];
        }

        return ['frequency' => $frequency !== '' ? $frequency : null, 'slots' => $ticks, 'prn' => $prn, 'stat' => $stat, 'planned_stop_on' => $lastDay, 'dose_each_time' => $eachTime] + $marks;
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

    /**
     * What an observations entry held, as the record of its removal names it: "BP 120/80 · P 84 · T 98.6°F". Never the
     * note written with it.
     */
    private static function readingWords(AdmissionVital $vital): string
    {
        $words = array_filter([
            $vital->bp_systolic !== null ? 'BP '.$vital->bp_systolic.'/'.($vital->bp_diastolic ?? '–') : null,
            $vital->pulse !== null ? "P {$vital->pulse}" : null,
            $vital->resp_rate !== null ? "RR {$vital->resp_rate}" : null,
            $vital->temperature_f !== null ? 'T '.rtrim(rtrim(number_format((float) $vital->temperature_f, 1, '.', ''), '0'), '.').'°F' : null,
            $vital->spo2 !== null ? "SpO₂ {$vital->spo2}%" : null,
            $vital->blood_sugar !== null ? "GRBS {$vital->blood_sugar}" : null,
            $vital->blood_sugar_mark !== null ? "GRBS {$vital->blood_sugar_mark}" : null,
            $vital->urine_sugar !== null ? "urine sugar {$vital->urine_sugar}" : null,
            $vital->urine_ketones !== null ? "ketones {$vital->urine_ketones}" : null,
            $vital->pain_score !== null ? "pain {$vital->pain_score}".($vital->pain_scale === 'flacc' ? ' (FLACC)' : '') : null,
        ]);

        return $words === [] ? 'no readings' : implode(' · ', $words);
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

    /** Who may read the bedside chart: those who write on it, and those allowed to see clinical records. The case sheet and the Ward view ask this too. */
    public static function mayRead(User $user): bool
    {
        return $user->chartsIpd() || $user->allows('canViewClinical');
    }

    /** Orders are written and stopped by those who approve IPD work; an order given by telephone may be written down by whoever charts. */
    private function mustOrder(Request $request, bool $telephone = false): void
    {
        $user = $request->user();
        abort_unless($user->allows('canApproveIpd') || ($telephone && $user->chartsIpd()), 403, 'Only a doctor can write or stop an order.');
    }
}
