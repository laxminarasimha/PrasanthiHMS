<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The IV chart: a bottle (or a medicine run in) is a dose of an order given as an infusion, started on the medicine
 * chart, its rate changed while it runs, finished with the volume that went in, and that volume offered to the intake.
 * Each answers "Not built yet" until its part of the nursing chart is built.
 */
class IpdInfusionController extends Controller
{
    /** GET …/chart/iv?from&to: every bottle of the stay by start day, the whole stay when no days are asked for. */
    public function index(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/chart/doses/{dose}/end: the bottle finished (or taken down), with the volume that went in. */
    public function end(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** DELETE …/chart/doses/{dose}/end: an end recorded by mistake taken back, by who recorded it, the day it was entered. */
    public function undo(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/chart/doses/{dose}/intake: a finished bottle added to the intake later, once. */
    public function intake(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/chart/doses/{dose}/rate: a running bottle's rate changed. */
    public function rate(Request $request, Admission $admission, AdmissionDose $dose): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** DELETE …/chart/doses/{dose}/rates/{rate}: a rate change recorded by mistake removed. */
    public function destroyRate(Request $request, Admission $admission, AdmissionDose $dose, AdmissionDoseRate $rate): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }
}
