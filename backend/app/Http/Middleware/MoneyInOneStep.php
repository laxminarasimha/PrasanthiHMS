<?php

namespace App\Http\Middleware;

use App\Models\Admission;
use App\Models\AdmissionCharge;
use App\Models\ConsultantVisit;
use App\Models\PharmacySale;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

/**
 * Runs every request that records or changes money as one step in the database: it is saved
 * whole or not at all. This is also what makes the day close airtight. A bill being saved while
 * the day is being closed either finishes first, and is counted in the closing, or is refused;
 * it can never land in the day after the closing has counted it (see DayClose::refuseIfClosed).
 *
 * A request that changes an inpatient's bill holds that IPD case before anything else is read in the step, so the
 * case's totals are worked out from every line saved before it, and two such requests on one case are taken one
 * after the other (see Admission::hold).
 */
class MoneyInOneStep
{
    /** Addresses under /api whose POST, PUT and DELETE requests carry money. */
    private const MONEY = '#^api/(consultants/|appointments$|bills(/|$)|front-desk/(charges|collect)$|patients/[^/]+/deposits$|lab/(orders|collect)$|pharmacy/sales(/|$)|pharmacy/collect$|pharmacy/purchases/[^/]+/payments$|pharmacy/stockists/[^/]+/payments$|expenses(/|$)|workforce/payroll/runs/[^/]+/pay$|workforce/advances/[^/]+/(issue|repay)$|ipd/admissions/[^/]+/(charges|payments|bills|transfer|templates|consultant-visits)(/|$)|consultant-visits/[^/]+/(cancel|bill)$)#';

    /** Where the request keeps the IPD case held at the start of its step. */
    public const HELD_CASE = 'money.held_case';

    public function handle(Request $request, Closure $next): Response
    {
        if ($request->isMethodSafe() || ! preg_match(self::MONEY, $request->path())) {
            return $next($request);
        }

        // Found before the step begins, so that finding it reads nothing inside the step.
        $case = self::caseOf($request);
        DB::beginTransaction();
        try {
            if ($case) {
                // The very first thing in the step.
                Admission::hold($case);
                $request->attributes->set(self::HELD_CASE, $case);
            }
            $response = $next($request);
        } catch (Throwable $e) {
            DB::rollBack();
            throw $e;
        }
        // A refusal or an error reaches here as an answer, not as an exception, so it is checked by its status.
        $response->getStatusCode() >= 400 ? DB::rollBack() : DB::commit();

        return $response;
    }

    /** The IPD case this request's step held at its start, if any. */
    public static function heldCase(Request $request): ?int
    {
        $case = $request->attributes->get(self::HELD_CASE);

        return $case === null ? null : (int) $case;
    }

    /**
     * The IPD case whose bill this request changes, if any: the case in the address (the IPD desk's charges, payments,
     * bills, moves and templates), the case a pharmacy bill or a lab order is being put on (`admission_id`), or the case
     * a pharmacy bill went onto, for anything done to that bill (medicines taken back come off the case's bill).
     * Only a case that exists: one that does not is left to the request to refuse.
     */
    private static function caseOf(Request $request): ?int
    {
        $route = $request->route();
        $case = $route?->parameter('admission');
        if ($case !== null) {
            return $case instanceof Admission ? $case->id : self::existing($case);
        }
        if ($request->has('admission_id')) {
            return self::existing($request->input('admission_id'));
        }
        // A consultant's visit puts a line on its case's bill, and takes it off again.
        $visit = $route?->parameter('visit');
        if ($visit !== null && str_contains($request->path(), 'consultant-visits/')) {
            return $visit instanceof ConsultantVisit ? self::existing($visit->admission_id) : self::existing(ConsultantVisit::whereKey(filter_var($visit, FILTER_VALIDATE_INT) ?: 0)->value('admission_id'));
        }
        $sale = $route?->parameter('sale');
        if ($sale !== null && ! $sale instanceof PharmacySale) {
            $sale = ($id = filter_var($sale, FILTER_VALIDATE_INT)) !== false ? PharmacySale::find($id) : null;
        }
        if ($sale && $sale->ipd_transfer > 0) {
            return AdmissionCharge::where('source_type', 'pharmacy')->where('source_id', $sale->id)->latest('id')->value('admission_id');
        }

        return null;
    }

    private static function existing(mixed $id): ?int
    {
        $id = filter_var($id, FILTER_VALIDATE_INT);

        return $id !== false ? Admission::whereKey($id)->value('id') : null;
    }
}
