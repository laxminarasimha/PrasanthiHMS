<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionScore;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * The fall-risk score (Morse): the stay's scores, the scale, and the hints shown beside its questions; a new score from
 * all six answers; a score made by mistake removed. Each answers "Not built yet" until its part of the nursing chart is
 * built.
 */
class IpdScoreController extends Controller
{
    /** GET …/chart/scores: the scale, the stay's scores newest first, the hints and whether one is due. */
    public function index(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/chart/scores: a score from its six answers, totalled and banded here. */
    public function store(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** DELETE …/chart/scores/{score}: a score made by mistake removed, by who made it, the same day. */
    public function destroy(Request $request, Admission $admission, AdmissionScore $score): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }
}
