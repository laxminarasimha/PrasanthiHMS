<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\DischargeSummary;
use App\Models\FormRecord;
use App\Models\PatientDocument;
use App\Support\AdmissionPapers;
use App\Support\StayLabOrders;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The case sheet of a stay, printed in the booklet's order: what it holds and which parts this login may print. Each
 * part is then read from its own place, under its own rule, as its single print is today; nothing is gathered here
 * twice. Reading this writes nothing, not even the day's bed charges, and a part this login may not read gives no
 * count and no numbers.
 */
class IpdBookletController extends Controller
{
    public function show(Request $request, Admission $admission): JsonResponse
    {
        $user = $request->user();
        $chartReadable = IpdChartController::mayRead($user);
        $papersReadable = PatientDocumentController::mayRead($user);

        $notes = AdmissionNote::where('admission_id', $admission->id)->count();
        $orders = StayLabOrders::query($admission)->orderBy('ordered_at')->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();
        $chart = $chartReadable
            ? AdmissionVital::where('admission_id', $admission->id)->count() + AdmissionOrder::where('admission_id', $admission->id)->count() + AdmissionFluid::where('admission_id', $admission->id)->count()
            : 0;
        // The medication administration record: every medicine ordered in the stay, stopped or not, under the chart's own rule.
        $medicines = $chartReadable ? AdmissionOrder::where('admission_id', $admission->id)->where('kind', 'medicine')->count() : 0;
        $summary = DischargeSummary::where('admission_id', $admission->id)->first(['id', 'approved_at']);
        // The stay's certificates and letters; the admission papers are printed with the admission pages, not here.
        $documents = $papersReadable
            ? PatientDocument::where('admission_id', $admission->id)->whereNotIn('kind', PatientDocument::PAPER_KINDS)->whereNull('cancelled_at')->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all()
            : [];
        $forms = FormRecord::where('admission_id', $admission->id)->orderBy('id')->pluck('id')->map(fn ($id) => (int) $id)->all();

        return response()->json([
            'parts' => [
                'admission' => ['ready' => true, 'readable' => AdmissionPapers::readable($user)],
                'notes' => ['ready' => $notes > 0, 'readable' => true, 'count' => $notes],
                'lab' => ['ready' => $orders !== [], 'readable' => true, 'orders' => $orders],
                'chart' => ['ready' => $chart > 0, 'readable' => $chartReadable, 'count' => $chart],
                'summary' => ['ready' => $summary !== null, 'readable' => true, 'approved' => $summary?->approved_at !== null],
                // The booklet's medicine record follows the discharge summary; the hospital's own papers still come last.
                'mar' => ['ready' => $medicines > 0, 'readable' => $chartReadable, 'count' => $medicines],
                'papers' => ['ready' => $documents !== [] || $forms !== [], 'readable' => $papersReadable, 'documents' => $documents, 'forms' => $forms],
            ],
            'stay' => ['from' => $admission->admitted_at->toDateString(), 'to' => ($admission->discharged_at ?? now())->toDateString()],
        ]);
    }
}
