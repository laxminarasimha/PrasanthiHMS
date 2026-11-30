<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use App\Models\AdmissionFluid;
use App\Models\AdmissionOrder;
use App\Models\AuditLog;
use App\Support\BedsideChart;
use App\Support\ChartRules;
use App\Support\DoseSlots;
use App\Support\DoseWriter;
use App\Support\InfusionChart;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * The IV chart: a bottle (or a medicine run in) is a dose of an order given as an infusion, started on the medicine
 * chart, its rate changed while it runs, finished with the volume that went in, and that volume offered to the intake.
 *
 * Every step that writes a bottle's end, its intake, a rate or takes one back holds the bottle's order row, then the
 * bottle, before it reads anything, as recording a dose holds the order rows: one order everywhere, so no two steps wait
 * on each other, and what each checks (ended or not, on the intake or not) is as it is now. Never the case: no money is
 * written here. The volume and the intake are offered, never written by themselves, and nothing is worked out from a
 * rate. A bottle running when the patient went home can still be finished, up to the discharge.
 */
class IpdInfusionController extends Controller
{
    /** The intake a finished bottle goes on as: IV fluid, or blood for a transfusion. */
    private const KINDS = ['IV fluid', 'Blood'];

    /** GET …/chart/iv?from&to: every bottle of the stay by start day, the whole stay when no days are asked for. */
    public function index(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        $data = $request->validate(
            ['from' => ['nullable', 'date_format:Y-m-d'], 'to' => ['nullable', 'date_format:Y-m-d']],
            ['from.date_format' => 'Choose the first day as a date.', 'to.date_format' => 'Choose the last day as a date.'],
        );
        if (isset($data['from'], $data['to']) && $data['to'] < $data['from']) {
            throw ValidationException::withMessages(['from' => 'Choose a first day on or before the last.']);
        }
        $sheet = DoseSlots::safely(fn () => InfusionChart::sheet($admission, $request->user(), $data['from'] ?? null, $data['to'] ?? null), null);
        if ($sheet === null) {
            return response()->json(['message' => 'The IV chart could not be worked out.'], 500);
        }

        return response()->json($sheet);
    }

    /**
     * POST …/chart/doses/{dose}/end: the bottle finished (or taken down), at the server's now unless a time is sent,
     * with the volume that went in when it is known, and that volume added to the intake only when asked. Once the
     * patient has gone home, up to the discharge; a bottle whose rate was changed after the discharge time waits for a
     * doctor to correct that time, and is told so.
     */
    public function end(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        ChartRules::mustChart($request);
        $order = $this->bottleOf($admission, $dose);
        $closed = $admission->status !== 'admitted';
        $data = $request->validate([
            'ended_at' => ['nullable', 'date', 'before_or_equal:'.now()->addMinutes(5)->format('Y-m-d H:i:s')],
            'volume_ml' => ['nullable', 'integer', 'between:1,10000'],
            'to_intake' => ['nullable', 'boolean'],
            'kind' => ['nullable', Rule::in(self::KINDS)],
        ], [
            'ended_at.before_or_equal' => 'The time cannot be in the future.',
            'volume_ml.between' => 'Enter the volume in millilitres, from 1 to 10,000.',
            'volume_ml.integer' => 'Enter the volume in millilitres, as a whole number.',
            'kind.in' => 'Add it to the intake as IV fluid, or as blood.',
        ]);
        $toIntake = $request->boolean('to_intake');
        if ($toIntake && ! isset($data['volume_ml'])) {
            throw ValidationException::withMessages(['volume_ml' => 'Enter the volume that went in, to add it to the intake.']);
        }
        $at = isset($data['ended_at']) ? Carbon::parse($data['ended_at']) : now()->startOfMinute();
        $user = $request->user();

        try {
            DB::transaction(function () use ($order, $dose, $at, $data, $toIntake, $user, $admission, $closed) {
                $locked = $this->hold($dose);
                if ($locked->ended_at !== null) {
                    throw ValidationException::withMessages(['ended_at' => 'This bottle’s end was already recorded at '.$locked->ended_at->format('g:i A').($locked->ender ? " by {$locked->ender->name}" : '').'.']);
                }
                $last = AdmissionDoseRate::where('admission_dose_id', $locked->id)->orderByDesc('changed_at')->orderByDesc('id')->first();
                if ($closed) {
                    // Gone home: only a bottle that was still running then, finished by the discharge. One whose rate was
                    // changed after the discharge time has no such time, whatever is entered: the way out is said.
                    $home = $admission->discharged_at;
                    if ($home !== null && $last && $last->changed_at->gt($home)) {
                        throw ValidationException::withMessages(['ended_at' => 'The rate was changed at '.$last->changed_at->format('g:i A').', after the discharge time ('.$home->format('g:i A').'): a doctor corrects the discharge time first, then record Finished.']);
                    }
                    if ($home === null || $at->gt($home)) {
                        $went = $home ? ' at '.$home->format('j M g:i A') : '';
                        throw ValidationException::withMessages(['ended_at' => "The patient went home{$went}: enter the time the bottle finished, up to then."]);
                    }
                }
                if ($at->lt($locked->given_at)) {
                    throw ValidationException::withMessages(['ended_at' => 'It cannot have finished before it was started at '.$locked->given_at->format('g:i A').'.']);
                }
                // Nor before a rate change already recorded on it: the IV sheet would show a rate after the end.
                if ($last && $at->lt($last->changed_at)) {
                    throw ValidationException::withMessages(['ended_at' => 'The rate was changed at '.$last->changed_at->format('g:i A').': it cannot have finished before that.']);
                }
                $locked->update(['ended_at' => $at, 'ended_by' => $user->id, 'ended_entered_at' => now(), 'volume_ml' => $data['volume_ml'] ?? null]);
                if ($toIntake) {
                    $this->intakeOf($admission, $order, $locked, (int) $data['volume_ml'], $data['kind'] ?? 'IV fluid', $user->id);
                }
            });
        } catch (UniqueConstraintViolationException) {
            throw ValidationException::withMessages(['to_intake' => 'Already on the intake.']);
        }

        return response()->json(BedsideChart::present($admission, $user));
    }

    /**
     * DELETE …/chart/doses/{dose}/end: an end recorded by mistake taken back, by who recorded it, on the day it was
     * entered (a bottle that ended at 11:50 PM, entered at 12:20 AM, is taken back that day), while nothing of it is on
     * the intake. As Finished, it may be done once the patient has gone home. The volume typed with it goes with it.
     * Sent with with_intake, it also takes off the intake entry made from the bottle, when that person made it on the
     * day the end was entered (asked first on the screen): the one slip put right together, also after discharge.
     */
    public function undo(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        ChartRules::mustChart($request);
        $order = $this->bottleOf($admission, $dose);
        $withIntake = $request->boolean('with_intake');
        $what = null;
        DB::transaction(function () use ($request, $order, $dose, $admission, $withIntake, &$what) {
            $locked = $this->hold($dose);
            if ($locked->ended_at === null) {
                throw ValidationException::withMessages(['entry' => 'This bottle has no end recorded.']);
            }
            ChartRules::mustBeOwnAndRecentAt($request, $locked->ended_entered_at, $locked->ended_by);
            $intake = AdmissionFluid::where('admission_dose_id', $locked->id)->first();
            if ($intake && ! ($withIntake && InfusionChart::intakeGoesWithEnd($intake->recorded_by, $intake->created_at, $locked->ended_by, $locked->ended_entered_at))) {
                throw ValidationException::withMessages(['entry' => 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.']);
            }
            // The intake entry's own words are never written here: its kind and amount only.
            $gone = $intake ? AdmissionFluid::whereKey($intake->id)->delete() : 0;
            $what = "IPD {$admission->ipd_no}: Took back a bottle’s end · {$order->title} · started {$locked->given_at->format('j M g:i A')} · end {$locked->ended_at->format('j M g:i A')}"
                .($locked->volume_ml !== null ? " · {$locked->volume_ml} ml" : '')
                .($gone > 0 ? " · with its intake entry, {$intake->kind} {$intake->amount_ml} ml" : '');
            $locked->update(['ended_at' => null, 'ended_by' => null, 'ended_entered_at' => null, 'volume_ml' => null]);
        });
        AuditLog::record('ipd.infusion_end_removed', $admission->patient_id, $admission, $what);

        return response()->json(BedsideChart::present($admission, $request->user()));
    }

    /**
     * POST …/chart/doses/{dose}/intake: a finished bottle added to the intake later, once, at the time it finished. Its
     * volume is the one Finished recorded, when it did (another figure is refused, so the IV chart and the intake never
     * give one bottle two volumes); otherwise the one sent, kept on the bottle too. On a closed case, only a bottle that
     * ended by the discharge.
     */
    public function intake(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        ChartRules::mustChart($request);
        $order = $this->bottleOf($admission, $dose);
        $data = $request->validate([
            'volume_ml' => ['nullable', 'integer', 'between:1,10000'],
            'kind' => ['nullable', Rule::in(self::KINDS)],
        ], [
            'volume_ml.between' => 'Enter the volume in millilitres, from 1 to 10,000.',
            'volume_ml.integer' => 'Enter the volume in millilitres, as a whole number.',
            'kind.in' => 'Add it to the intake as IV fluid, or as blood.',
        ]);
        $user = $request->user();

        try {
            DB::transaction(function () use ($order, $dose, $data, $user, $admission) {
                $locked = $this->hold($dose);
                if ($locked->ended_at === null) {
                    throw ValidationException::withMessages(['to_intake' => 'Record Finished first: a bottle goes on the intake once it has finished.']);
                }
                if ($admission->status !== 'admitted' && ($admission->discharged_at === null || $locked->ended_at->gt($admission->discharged_at))) {
                    throw ValidationException::withMessages(['to_intake' => 'This patient has gone home, and this bottle finished after that: it is not added to the intake here.']);
                }
                if (AdmissionFluid::where('admission_dose_id', $locked->id)->exists()) {
                    throw ValidationException::withMessages(['to_intake' => 'Already on the intake.']);
                }
                $sent = isset($data['volume_ml']) ? (int) $data['volume_ml'] : null;
                if ($locked->volume_ml !== null) {
                    if ($sent !== null && $sent !== $locked->volume_ml) {
                        throw ValidationException::withMessages(['volume_ml' => "Finished recorded {$locked->volume_ml} ml for this bottle: add that, or take the end back and record it again."]);
                    }
                    $volume = $locked->volume_ml;
                } else {
                    if ($sent === null) {
                        throw ValidationException::withMessages(['volume_ml' => 'Enter the volume that went in.']);
                    }
                    $volume = $sent;
                    $locked->update(['volume_ml' => $volume]);
                }
                $this->intakeOf($admission, $order, $locked, $volume, $data['kind'] ?? 'IV fluid', $user->id);
            });
        } catch (UniqueConstraintViolationException) {
            throw ValidationException::withMessages(['to_intake' => 'Already on the intake.']);
        }

        return response()->json(BedsideChart::present($admission, $user));
    }

    /**
     * POST …/chart/doses/{dose}/rate: a running bottle's rate changed, at the server's now unless a time is sent: never
     * before the bottle started or its last change, never once it has ended, and never after its order was stopped (that
     * bottle is taken down and finished; a change made before the stop may still be entered). Written as the nurse set it.
     */
    public function rate(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        $this->bottleOf($admission, $dose);
        $data = $request->validate([
            'rate' => ['required', 'string', 'max:30', 'regex:'.DoseWriter::RATE],
            'changed_at' => ['nullable', 'date', 'before_or_equal:'.now()->addMinutes(5)->format('Y-m-d H:i:s')],
        ], [
            'rate.required' => 'Write the new rate.',
            'rate.regex' => DoseWriter::RATE_WORDS,
            'changed_at.before_or_equal' => 'The time cannot be in the future.',
        ]);
        $at = isset($data['changed_at']) ? Carbon::parse($data['changed_at']) : now()->startOfMinute();
        $user = $request->user();

        DB::transaction(function () use ($dose, $data, $at, $user) {
            $held = null;
            $locked = $this->hold($dose, $held);
            if ($locked->ended_at !== null) {
                throw ValidationException::withMessages(['rate' => 'This bottle has finished, so its rate stays as recorded. Start a new bottle at the new rate.']);
            }
            // The order as held: a stop written meanwhile is seen. To the minute, as the stop is shown and doses read it.
            $stopped = $held?->stopped_at?->copy()->startOfMinute();
            if ($stopped && $at->gt($stopped)) {
                throw ValidationException::withMessages(['rate' => 'This order was stopped at '.$stopped->format('g:i A').': take the bottle down and record Finished.']);
            }
            if ($at->lt($locked->given_at)) {
                throw ValidationException::withMessages(['changed_at' => 'The rate cannot have changed before the bottle was started at '.$locked->given_at->format('g:i A').'.']);
            }
            $last = AdmissionDoseRate::where('admission_dose_id', $locked->id)->orderByDesc('changed_at')->orderByDesc('id')->first();
            if ($last && $at->lt($last->changed_at)) {
                throw ValidationException::withMessages(['changed_at' => 'The rate was last changed at '.$last->changed_at->format('g:i A').': enter a time after that.']);
            }
            AdmissionDoseRate::create(['admission_dose_id' => $locked->id, 'changed_at' => $at, 'rate' => $data['rate'], 'changed_by' => $user->id]);
        });

        return response()->json(BedsideChart::present($admission, $user));
    }

    /**
     * DELETE …/chart/doses/{dose}/rates/{rate}: a rate change recorded by mistake removed, by who recorded it, the same
     * day, while the patient is admitted and the bottle runs. Asked again after it is gone, it says so.
     */
    public function destroyRate(Request $request, Admission $admission, AdmissionDose $dose, string $rate): JsonResponse
    {
        ChartRules::mustChart($request);
        $order = $this->bottleOf($admission, $dose);
        $entry = AdmissionDoseRate::where('admission_dose_id', $dose->id)->whereKey((int) $rate)->first();
        if (! $entry) {
            throw ValidationException::withMessages(['entry' => 'This rate change was already removed.']);
        }
        ChartRules::mustBeRemovable($request, $admission, $entry, $entry->changed_by);
        $what = "IPD {$admission->ipd_no}: Removed an infusion rate change · {$order->title} · {$entry->rate} from {$entry->changed_at->format('j M g:i A')}";
        DB::transaction(function () use ($dose, $entry) {
            $locked = $this->hold($dose);
            if ($locked->ended_at !== null) {
                throw ValidationException::withMessages(['entry' => 'This bottle has finished, so its rate changes stay as recorded.']);
            }
            if (AdmissionDoseRate::whereKey($entry->id)->delete() === 0) {
                throw ValidationException::withMessages(['entry' => 'This rate change was already removed.']);
            }
        });
        AuditLog::record('ipd.rate_removed', $admission->patient_id, $admission, $what);

        return response()->json(BedsideChart::present($admission, $request->user()));
    }

    /**
     * The order of a bottle of this case: a dose given, of an order the doctor marked as given as an infusion. Neither
     * ever changes, so they are read before the step; what does (its end, its intake) is read after the hold.
     */
    private function bottleOf(Admission $admission, AdmissionDose $dose): AdmissionOrder
    {
        $order = $dose->order;
        abort_unless($order !== null && $order->admission_id === $admission->id, 404);
        if (! in_array($order->infusion, AdmissionOrder::INFUSIONS, true) || $dose->status !== 'given') {
            throw ValidationException::withMessages(['entry' => 'Only a bottle started of an order given as an infusion has an end, a rate or an intake.']);
        }

        return $order;
    }

    /**
     * The first statements of every bottle's step: its order row held, then the bottle itself, as it is now. The order
     * row as held is handed back in $order, for what may have changed on it meanwhile (a stop).
     */
    private function hold(AdmissionDose $dose, ?AdmissionOrder &$order = null): AdmissionDose
    {
        $order = AdmissionOrder::whereKey($dose->admission_order_id)->lockForUpdate()->first();
        $locked = AdmissionDose::whereKey($dose->id)->lockForUpdate()->first();
        if (! $locked) {
            throw ValidationException::withMessages(['entry' => 'This bottle was removed from the chart meanwhile.']);
        }

        return $locked;
    }

    /** The intake entry made from a finished bottle: at the time it finished, its volume, linked to it (once: the unique key). */
    private function intakeOf(Admission $admission, AdmissionOrder $order, AdmissionDose $bottle, int $volume, string $kind, int $by): void
    {
        AdmissionFluid::create([
            'admission_id' => $admission->id, 'recorded_at' => $bottle->ended_at, 'direction' => 'in', 'kind' => $kind, 'amount_ml' => $volume,
            'notes' => Str::limit((string) $order->title, 240), 'recorded_by' => $by, 'admission_dose_id' => $bottle->id,
        ]);
    }
}
