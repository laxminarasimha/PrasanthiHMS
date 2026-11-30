<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\PatientHealthItem;
use App\Support\BedsideChart;
use App\Support\ChartRules;
use App\Support\DoseSlots;
use App\Support\DoseWriter;
use App\Support\SugarChart;
use App\Support\VitalRules;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * The diabetic chart: a sugar round (the meter's reading or its HI or LO, urine sugar and ketones) with, when one is
 * chosen, the insulin given for it, and the stay's diabetes as the health summary has it.
 *
 * The reading and its insulin are saved together or not at all: a refused insulin (a second dose too close, a time out
 * of its window) saves nothing, so a reading is never kept while its insulin silently is not. The insulin is recorded by
 * the same writer as any dose, with every check, holding its order rows first and never the case. The system never
 * works out an insulin dose: the amount is what the nurse wrote. A drip is never started from a sugar round.
 */
class IpdSugarController extends Controller
{
    /** GET …/chart/sugar?from&to: the sugar rounds and their insulin, the whole stay when no days are asked for. */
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
        $sheet = DoseSlots::safely(fn () => SugarChart::sheet($admission, $request->user(), $data['from'] ?? null, $data['to'] ?? null), null);
        if ($sheet === null) {
            return response()->json(['message' => 'The diabetic chart could not be worked out.'], 500);
        }

        return response()->json($sheet);
    }

    /**
     * POST …/chart/sugar: a reading, and the insulin given for it if any, saved together or not at all. The reading's
     * time is the server's now unless one is sent. The step holds the insulin's order rows first, then makes the checks,
     * then writes the reading and the dose that names it.
     */
    public function store(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        $withInsulin = $request->has('insulin') && $request->input('insulin') !== null;
        $when = ChartRules::when($admission);
        $when[0] = 'nullable';
        $rules = [
            'recorded_at' => $when,
            'blood_sugar' => VitalRules::rules()['blood_sugar'],
            'blood_sugar_mark' => ['nullable', Rule::in(AdmissionVital::SUGAR_MARKS)],
            'urine_sugar' => ['nullable', Rule::in(AdmissionVital::URINE_SUGAR)],
            'urine_ketones' => ['nullable', Rule::in(AdmissionVital::URINE_KETONES)],
            'notes' => ['nullable', 'string', 'max:255'],
            'confirm_repeat' => ['nullable', 'boolean'],
        ];
        if ($withInsulin) {
            $rules += ['insulin' => ['array'], 'insulin.order_id' => ['required', 'integer']] + IpdChartController::doseRules($admission, 'insulin.');
        }
        $data = $request->validate($rules, [
            'blood_sugar_mark.in' => 'Choose HI or LO, as the meter shows it.',
            'urine_sugar.in' => 'Choose the urine sugar as the strip reads.',
            'urine_ketones.in' => 'Choose the ketones as the strip reads.',
            'insulin.order_id.required' => 'Choose the insulin given, or save the reading on its own.',
        ] + ($withInsulin ? IpdChartController::doseMessages('insulin.') : []) + ChartRules::whenMessages(), VitalRules::attributes());

        if (isset($data['blood_sugar']) && isset($data['blood_sugar_mark'])) {
            throw ValidationException::withMessages(['blood_sugar_mark' => 'Enter the number, or HI or LO as the meter shows it: not both.']);
        }
        $reading = array_filter([
            'blood_sugar' => $data['blood_sugar'] ?? null, 'blood_sugar_mark' => $data['blood_sugar_mark'] ?? null,
            'urine_sugar' => $data['urine_sugar'] ?? null, 'urine_ketones' => $data['urine_ketones'] ?? null,
        ], fn ($value) => $value !== null && $value !== '');
        if ($reading === []) {
            throw ValidationException::withMessages(['blood_sugar' => 'Enter the sugar reading (or HI or LO), or a urine check.']);
        }

        $user = $request->user();
        $at = isset($data['recorded_at']) ? Carbon::parse($data['recorded_at']) : now()->startOfMinute();
        $write = fn (): int => AdmissionVital::create($reading + [
            'admission_id' => $admission->id, 'recorded_at' => $at, 'notes' => $data['notes'] ?? null, 'recorded_by' => $user->id,
        ])->id;

        if (! $withInsulin) {
            DB::transaction(fn () => $write());

            return response()->json(BedsideChart::present($admission, $user), 201);
        }

        $order = AdmissionOrder::query()->whereKey((int) $data['insulin']['order_id'])->where('admission_id', $admission->id)->first();
        if (! $order) {
            throw ValidationException::withMessages(['insulin.order_id' => 'Choose one of this patient’s medicines.']);
        }
        if ($order->kind !== 'medicine') {
            throw ValidationException::withMessages(['insulin.order_id' => 'Only a medicine order has doses to record.']);
        }
        if (in_array($order->infusion, AdmissionOrder::INFUSIONS, true)) {
            throw ValidationException::withMessages(['insulin.order_id' => 'A drip is started, and its rate changed, on the IV chart: never from a sugar round.']);
        }
        $dose = $data['insulin'] + ['confirm_repeat' => $request->boolean('confirm_repeat')];
        // Read before the step, so that the step reads nothing before it holds the orders.
        $settings = DoseSlots::settings();
        $same = IpdChartController::sameMedicineIds($admission, $order);
        DB::transaction(fn () => DoseWriter::recordAfter($admission, $order, $user, $dose, $same, $settings, $write, 'insulin.'));

        return response()->json(BedsideChart::present($admission, $user), 201);
    }

    /**
     * PUT …/chart/sugar/dm {item_id}: the health-summary condition that is the diabetes, chosen with "Use" by someone who
     * charts and may read the health summary; null lets it go. The stay keeps only a pointer to it, read live. One plain
     * write of the case's row, outside any step, never holding the case.
     */
    public function dm(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        $user = $request->user();
        abort_unless($user->seesClinical(), 403, 'The diabetes is chosen by those who may read the health summary.');
        ChartRules::mustBeAdmitted($admission);
        $data = $request->validate(['item_id' => ['present', 'nullable', 'integer']], [
            'item_id.present' => 'Choose the condition that is the diabetes.',
            'item_id.integer' => 'Choose the condition that is the diabetes.',
        ]);
        $item = null;
        if ($data['item_id'] !== null) {
            $item = PatientHealthItem::query()->whereKey((int) $data['item_id'])->where('patient_id', $admission->patient_id)->where('kind', 'condition')->where('is_active', true)->first();
            if (! $item) {
                throw ValidationException::withMessages(['item_id' => 'Choose one of the patient’s ongoing conditions on the health summary.']);
            }
        }
        Admission::query()->whereKey($admission->id)->toBase()->update(['dm_item_id' => $item?->id]);
        $admission->forceFill(['dm_item_id' => $item?->id])->syncOriginal();

        return response()->json(SugarChart::sheet($admission, $user, null, null));
    }
}
