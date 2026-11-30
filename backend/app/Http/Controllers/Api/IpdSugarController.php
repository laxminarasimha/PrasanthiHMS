<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The diabetic chart: a sugar round (the meter's reading or its HI or LO, urine sugar and ketones) with, when one is
 * chosen, the insulin given for it, and the stay's diabetes as the health summary has it. Each answers "Not built yet"
 * until its part of the nursing chart is built.
 */
class IpdSugarController extends Controller
{
    /** GET …/chart/sugar?from&to: the sugar rounds and their insulin, the whole stay when no days are asked for. */
    public function index(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/chart/sugar: a reading, and the insulin given for it if any, saved together or not at all. */
    public function store(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** PUT …/chart/sugar/dm {item_id}: the health-summary condition that is the diabetes, chosen with "Use". */
    public function dm(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }
}
