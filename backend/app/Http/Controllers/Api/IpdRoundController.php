<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

/**
 * A round at the bedside: observations, intake and output, and pain, written in one entry and read back by fluid day
 * (the TPR and intake / output chart). Each answers "Not built yet" until its part of the nursing chart is built.
 */
class IpdRoundController extends Controller
{
    /** GET …/chart/rounds?from&to: the rounds of the stay by fluid day, the whole stay when no days are asked for. */
    public function index(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/chart/round: one round, its observations and its intake and output, all saved or none. */
    public function store(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** DELETE …/chart/rounds with the row's own entries, {vital_id, fluid_ids}: all removed, or none. */
    public function destroy(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }
}
