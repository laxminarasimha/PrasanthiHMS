<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Support\BedsideChart;
use App\Support\ChartRound;
use App\Support\ChartRules;
use App\Support\DoseSlots;
use App\Support\TprRows;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * A round at the bedside: observations, intake and output, and pain, written in one entry and read back by fluid day
 * (the TPR and intake / output chart). Those who chart write it, while the patient is admitted, at the server's time
 * unless another time is given; it holds nothing while it writes. A round entered by mistake is taken off by the
 * person who entered it, the same day, while the patient is still admitted: all of its entries, or none.
 */
class IpdRoundController extends Controller
{
    /** GET …/chart/rounds?from&to: the rounds of the stay by fluid day, the whole stay when no days are asked for. */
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

        return response()->json(TprRows::rounds($admission, $request->user(), now(), $data['from'] ?? null, $data['to'] ?? null));
    }

    /** POST …/chart/round: one round, its observations and its intake and output, all saved or none. */
    public function store(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        // Left out, the time is the server's now: never the time the form was opened, nor the phone's clock.
        $when = array_values(array_diff(ChartRules::when($admission), ['required']));
        $data = $request->validate(
            ['recorded_at' => ['nullable', ...$when]] + ChartRound::rules($admission),
            ChartRound::messages() + ChartRules::whenMessages(),
            ChartRound::attributes(),
        );
        $at = isset($data['recorded_at']) ? Carbon::parse($data['recorded_at']) : now();
        DB::transaction(fn () => ChartRound::write($admission, $request->user(), $data, $at));

        return response()->json(BedsideChart::present($admission, $request->user()), 201);
    }

    /**
     * DELETE …/chart/rounds with the row's own entries, {vital_id, fluid_ids}: all removed, or none. Each must be this
     * case's, the person's own, made today, while the patient is admitted. A reading an insulin dose was decided on,
     * or one a nursing note with no words charted, stays until that is removed; the notes that charted it are held
     * while it goes, never the case. Intake and output written with the reading and not named stay, no longer linked;
     * a note that charted it keeps its words, no longer linked. A second removal of the same round (two tabs, or a
     * reply lost and the press sent again) is answered calmly.
     */
    public function destroy(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        $data = $request->validate([
            'vital_id' => ['nullable', 'integer'],
            'fluid_ids' => ['present', 'array', 'max:50'],
            'fluid_ids.*' => ['integer', 'distinct'],
        ], ['fluid_ids.present' => 'Choose the entries to remove.', 'fluid_ids.*.distinct' => 'Each entry is named once.']);
        $vitalId = isset($data['vital_id']) ? (int) $data['vital_id'] : null;
        $fluidIds = array_map('intval', $data['fluid_ids']);
        if ($vitalId === null && $fluidIds === []) {
            throw ValidationException::withMessages(['entry' => 'Choose the entries to remove.']);
        }

        $vital = $vitalId !== null ? AdmissionVital::find($vitalId) : null;
        $fluids = AdmissionFluid::whereIn('id', $fluidIds)->orderBy('id')->get();
        foreach ([$vital, ...$fluids->all()] as $entry) {
            abort_if($entry !== null && $entry->admission_id !== $admission->id, 404);
        }
        if (($vitalId !== null && $vital === null) || $fluids->count() !== count($fluidIds)) {
            throw ValidationException::withMessages(['entry' => 'This round was already removed. The chart has been read again.']);
        }
        foreach ([$vital, ...$fluids->all()] as $entry) {
            if ($entry !== null) {
                ChartRules::mustBeRemovable($request, $admission, $entry, $entry->recorded_by);
            }
        }
        // A database not yet given the links has nothing linked to the reading.
        if ($vital !== null && DoseSlots::safely(fn () => AdmissionVital::linkedToDoses([$vital->id]), []) !== []) {
            throw ValidationException::withMessages(['entry' => 'An insulin dose was recorded for this reading: remove the insulin entry first.']);
        }
        if ($vital !== null && DoseSlots::safely(fn () => AdmissionNote::wordlessLinking([$vital->id]), []) !== []) {
            throw ValidationException::withMessages(['entry' => 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.']);
        }

        $what = "IPD {$admission->ipd_no}: Removed a round · ".ChartRound::words($vital, $fluids);
        DB::transaction(function () use ($vital, $fluidIds) {
            // First the notes that charted the reading are held and read again: one whose words were cleared a moment
            // ago (its round spoke for it) would be left saying nothing. A change of such a note waits until this step
            // is done. These are the rows the step lets go of below, held sooner; a database not yet given the links
            // has none.
            if ($vital !== null) {
                $linking = DoseSlots::safely(fn () => AdmissionNote::where('admission_vital_id', $vital->id)->lockForUpdate()->get(['id', 'body', 'details']), collect());
                if ($linking->contains(fn (AdmissionNote $note) => ! AdmissionNote::hasWords($note->body, is_array($note->details) ? $note->details : null))) {
                    throw ValidationException::withMessages(['entry' => 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.']);
                }
            }
            // Each entry removed once: the same removal sent at the same moment from another tab finds them gone, and
            // takes nothing (nor writes a second record of it).
            $gone = $fluidIds === [] ? 0 : AdmissionFluid::whereIn('id', $fluidIds)->delete();
            $goneVital = $vital === null ? 0 : AdmissionVital::whereKey($vital->id)->delete();
            if ($gone !== count($fluidIds) || $goneVital !== ($vital === null ? 0 : 1)) {
                throw ValidationException::withMessages(['entry' => 'This round was already removed. The chart has been read again.']);
            }
            if ($vital !== null) {
                // What pointed at it is let go of in the same step; a database not yet given the links has none.
                DoseSlots::safely(fn () => AdmissionFluid::where('admission_vital_id', $vital->id)->toBase()->update(['admission_vital_id' => null]), null);
                DoseSlots::safely(fn () => AdmissionNote::where('admission_vital_id', $vital->id)->toBase()->update(['admission_vital_id' => null]), null);
            }
        });
        AuditLog::record('ipd.round_removed', $admission->patient_id, $admission, $what);

        return response()->json(BedsideChart::present($admission, $request->user()));
    }
}
