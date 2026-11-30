<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionScore;
use App\Models\AdmissionVital;
use App\Models\DischargeSummary;
use App\Models\FormRecord;
use App\Models\PatientDocument;
use App\Support\AdmissionPapers;
use App\Support\DoseSlots;
use App\Support\StayLabOrders;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The case sheet of a stay, printed in the booklet's order: what it holds and which parts this login may print. Each
 * part is then read from its own place, under its own rule, as its single print is today; nothing is gathered here
 * twice. Reading this writes nothing, not even the day's bed charges, and a part this login may not read gives no
 * count and no numbers.
 *
 * The nursing pages (pain, fall risk, the diabetic chart, TPR and intake / output, the IV chart) are read under the
 * chart's own rule, as the chart and the medicine record are; the nurse notes are open to every login, as the notes
 * are. Their counts read the nursing chart's tables and columns, so each is worked out on its own and reads 0 when it
 * cannot be (a database not yet given the nursing chart): the case sheet still opens with every other part.
 */
class IpdBookletController extends Controller
{
    public function show(Request $request, Admission $admission): JsonResponse
    {
        $user = $request->user();
        $chartReadable = IpdChartController::mayRead($user);
        $papersReadable = PatientDocumentController::mayRead($user);
        $stay = $admission->id;

        $notes = AdmissionNote::where('admission_id', $stay)->count();
        $orders = StayLabOrders::query($admission)->orderBy('ordered_at')->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();
        $chart = $chartReadable
            ? AdmissionVital::where('admission_id', $stay)->count() + AdmissionOrder::where('admission_id', $stay)->count() + AdmissionFluid::where('admission_id', $stay)->count()
            : 0;
        // The medication administration record: every medicine ordered in the stay, stopped or not, under the chart's own rule.
        $medicines = $chartReadable ? AdmissionOrder::where('admission_id', $stay)->where('kind', 'medicine')->count() : 0;
        $summary = DischargeSummary::where('admission_id', $stay)->first(['id', 'approved_at']);
        // The stay's certificates and letters; the admission papers are printed with the admission pages, not here.
        $documents = $papersReadable
            ? PatientDocument::where('admission_id', $stay)->whereNotIn('kind', PatientDocument::PAPER_KINDS)->whereNull('cancelled_at')->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all()
            : [];
        $forms = FormRecord::where('admission_id', $stay)->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();

        // The nursing pages, each by its own set of rows (the models' scopes, which the sheets' readers share).
        $nursingCount = fn (callable $count): int => (int) DoseSlots::safely($count, 0);
        // The pain page: every score, on any scale or none said.
        $pain = $chartReadable ? $nursingCount(fn () => AdmissionVital::where('admission_id', $stay)->painRows()->count()) : 0;
        // The fall-risk page: every Morse score of the stay.
        $morse = $chartReadable ? $nursingCount(fn () => AdmissionScore::where('admission_id', $stay)->where('scale', 'morse')->count()) : 0;
        // The diabetic chart: each sugar or urine reading, and each dose of an order on that chart (insulin, or an older
        // dose decided at each time), linked to a reading or not.
        $diabetic = $chartReadable ? $nursingCount(fn () => AdmissionVital::where('admission_id', $stay)->sugarRows()->count()
            + AdmissionDose::whereIn('admission_order_id', AdmissionOrder::where('admission_id', $stay)->onDiabeticChart()->select('id'))->count()) : 0;
        // The TPR and intake / output chart: each reading of a round and each intake or output entry.
        $tpr = $chartReadable ? $nursingCount(fn () => AdmissionVital::where('admission_id', $stay)->tprRows()->count() + AdmissionFluid::where('admission_id', $stay)->count()) : 0;
        // The IV chart: each bottle or run started.
        $iv = $chartReadable ? $nursingCount(fn () => AdmissionDose::query()->ofStay($stay)->infusionStarts()->count()) : 0;
        // The nurse notes: every nursing note, open to every login as the notes are.
        $nursing = AdmissionNote::where('admission_id', $stay)->where('kind', 'nursing')->count();

        return response()->json([
            'parts' => [
                'admission' => ['ready' => true, 'readable' => AdmissionPapers::readable($user)],
                // The booklet's pain scale and Morse score share the page after the admission pages.
                'pain' => ['ready' => $pain > 0, 'readable' => $chartReadable, 'count' => $pain],
                'morse' => ['ready' => $morse > 0, 'readable' => $chartReadable, 'count' => $morse],
                'notes' => ['ready' => $notes > 0, 'readable' => true, 'count' => $notes],
                'lab' => ['ready' => $orders !== [], 'readable' => true, 'orders' => $orders],
                'chart' => ['ready' => $chart > 0, 'readable' => $chartReadable, 'count' => $chart],
                // Then the nurse's pages, in the booklet's order: diabetic, TPR and intake / output, IV, nurse notes.
                'diabetic' => ['ready' => $diabetic > 0, 'readable' => $chartReadable, 'count' => $diabetic],
                'tpr' => ['ready' => $tpr > 0, 'readable' => $chartReadable, 'count' => $tpr],
                'iv' => ['ready' => $iv > 0, 'readable' => $chartReadable, 'count' => $iv],
                'nursing' => ['ready' => $nursing > 0, 'readable' => true, 'count' => $nursing],
                'summary' => ['ready' => $summary !== null, 'readable' => true, 'approved' => $summary?->approved_at !== null],
                // The booklet's medicine record follows the discharge summary; the hospital's own papers still come last.
                'mar' => ['ready' => $medicines > 0, 'readable' => $chartReadable, 'count' => $medicines],
                'papers' => ['ready' => $documents !== [] || $forms !== [], 'readable' => $papersReadable, 'documents' => $documents, 'forms' => $forms],
            ],
            'stay' => ['from' => $admission->admitted_at->toDateString(), 'to' => ($admission->discharged_at ?? now())->toDateString()],
        ]);
    }
}
