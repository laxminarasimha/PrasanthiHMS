<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AuditLog;
use App\Models\ConsultantPayment;
use App\Models\ConsultantVisit;
use App\Models\Expense;
use App\Models\Setting;
use App\Models\User;
use App\Support\ConsultantCharges;
use App\Support\ConsultantFees;
use App\Support\DoctorMoney;
use App\Workforce\Support\ExpenseBook;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Consultants: the visits they make to other doctors' inpatients, what the hospital owes them for a month, and what
 * it has paid them. Writing down a visit is for whoever works on the wards; the money is only for those allowed to
 * see consultants' fees.
 */
class ConsultantController extends Controller
{
    /** The heading these payments are written under in the cash book. Kept by the system; nobody types into it by hand. */
    public const HEADING = 'Consultants’ fees';

    private function seesMoney(Request $request): bool
    {
        return $request->user()->allows('canPayConsultants');
    }

    /** @return array<string, mixed> */
    private function visit(ConsultantVisit $v, Request $request): array
    {
        $user = $request->user();

        return [
            'id' => $v->id, 'doctor' => ['id' => $v->doctor_id, 'name' => $v->doctor?->name], 'visited_on' => $v->visited_on->format('Y-m-d'), 'kind' => $v->kind, 'note' => $v->note,
            'patient' => $v->relationLoaded('patient') && $v->patient ? ['id' => $v->patient->id, 'name' => $v->patient->name, 'uhid' => $v->patient->uhid] : null, 'admission_id' => $v->admission_id,
            'ipd_no' => $v->relationLoaded('admission') ? $v->admission?->ipd_no : null,
            // An entry made by mistake is taken back by whoever made it, on the day; after that by someone who sees the fees.
            'can_cancel' => $this->seesMoney($request) || ((int) $v->created_by === (int) $user->id && $v->created_at?->isToday()),
        ] + ($this->seesMoney($request) ? ['fee' => $v->fee] : []);
    }

    /**
     * A visit as the inpatient's page shows it: with what the patient is charged for it, and whether that is on the IPD
     * bill. A line on the patient's bill is no secret of the consultant's pay, so everyone on the ward sees it.
     *
     * @return array<string, mixed>
     */
    private function onWard(ConsultantVisit $v, Request $request, Admission $admission): array
    {
        $line = ConsultantCharges::lineOf($v);

        return $this->visit($v, $request) + ['charge' => [
            'on_bill' => $line !== null, 'amount' => $line ? (float) $line->amount : ConsultantCharges::amountFor($v),
            // Why it cannot be put on the bill now, when it is not on it.
            'blocked' => $line ? null : ConsultantCharges::refusal($admission),
        ]];
    }

    // ---- On an inpatient's page

    public function visits(Request $request, Admission $admission): JsonResponse
    {
        $visits = ConsultantVisit::standing()->where('admission_id', $admission->id)->with('doctor:id,name')->orderBy('visited_on')->orderBy('id')->get();

        return response()->json(['admitted_under' => $admission->doctor_id, 'charges' => ConsultantCharges::settings(), 'visits' => $visits->map(fn (ConsultantVisit $v) => $this->onWard($v, $request, $admission))]);
    }

    public function addVisit(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'doctor_id' => ['required', 'integer', Rule::exists('users', 'id')->where('role', 'doctor')], 'visited_on' => ['required', 'date_format:Y-m-d', 'before_or_equal:today'], 'note' => ['nullable', 'string', 'max:255'],
        ], ['doctor_id.required' => 'Choose the consultant who came.', 'visited_on.before_or_equal' => 'A visit cannot be written down for a day still to come.']);
        $doctor = User::findOrFail($data['doctor_id']);
        [$visit, $held] = DB::transaction(function () use ($admission, $doctor, $data, $request) {
            // The visit puts a line on the patient's IPD bill, so the case is held first, as for any charge.
            $held = Admission::hold($admission->id);
            $visit = ConsultantFees::visit($held, $doctor, $data['visited_on'], $data['note'] ?? null, $request->user())->load('doctor:id,name');
            // Onto the bill by itself, where the bill can still take it; an approved bill leaves the visit off it, and says so.
            if (ConsultantCharges::settings()['on_bill'] && ! ConsultantCharges::refusal($held)) {
                ConsultantCharges::put($held, $visit, $request->user()->id);
            }
            // A visit written for an earlier day than the others becomes the first: the others' lines follow.
            ConsultantCharges::follow($held, $doctor->id);

            return [$visit, $held];
        });
        $line = ConsultantCharges::lineOf($visit);
        AuditLog::record('consultant.visit', $admission->patient_id, $visit, "{$doctor->name} · {$visit->visited_on->format('d M Y')} · ".($visit->kind === 'first' ? 'first visit' : 'later visit')
            .($line ? ' · ₹'.number_format((float) $line->amount, 2).' on the IPD bill' : ''));

        return response()->json($this->onWard($visit, $request, $held), 201);
    }

    /** Puts a visit that is not on the patient's IPD bill onto it: one written before visits were charged, or taken off the bill by hand. */
    public function putOnBill(Request $request, ConsultantVisit $visit): JsonResponse
    {
        abort_if($visit->cancelled_at !== null, 422, 'This visit was taken off.');
        [$line, $held] = DB::transaction(function () use ($visit, $request) {
            $held = Admission::hold($visit->admission_id);

            return [ConsultantCharges::put($held, $visit->load('doctor:id,name'), $request->user()->id), $held];
        });
        if (! $line) {
            throw ValidationException::withMessages(['bill' => 'No charge is set for a consultant’s visit, so there is nothing to put on the bill.']);
        }
        AuditLog::record('consultant.visit_billed', $visit->patient_id, $visit, "{$visit->doctor?->name} · {$visit->visited_on->format('d M Y')} · ₹".number_format((float) $line->amount, 2).' put on the IPD bill');

        return response()->json($this->onWard($visit, $request, $held));
    }

    public function cancelVisit(Request $request, ConsultantVisit $visit): JsonResponse
    {
        abort_if($visit->cancelled_at !== null, 422, 'This visit was already taken off.');
        abort_unless($this->visit($visit, $request)['can_cancel'], 403, 'Only whoever wrote it down today, or someone who looks after consultants’ fees, can take it off.');
        $reason = $request->validate(['reason' => ['required', 'string', 'min:3', 'max:255']], ['reason.required' => 'Say why this visit is taken off.'])['reason'];
        DB::transaction(function () use ($visit, $request, $reason) {
            // Its line comes off the patient's IPD bill with it, so the case is held first, as for any charge.
            $held = Admission::hold($visit->admission_id);
            ConsultantCharges::take($held, $visit, $request->user()->id);
            $visit->update(['cancelled_at' => now(), 'cancelled_by' => $request->user()->id, 'cancel_reason' => $reason]);
            // If the first visit goes, the next one becomes the first, and its line on the bill follows.
            ConsultantFees::settle($visit->admission_id, $visit->doctor_id);
            ConsultantCharges::follow($held, (int) $visit->doctor_id);
        });
        AuditLog::record('consultant.visit_cancelled', $visit->patient_id, $visit, "{$visit->doctor?->name} · {$visit->visited_on->format('d M Y')} · Reason: {$reason}");

        return response()->json(['ok' => true]);
    }

    // ---- What is owed and what was paid

    private function monthOf(Request $request): string
    {
        return $request->validate(['month' => ['nullable', 'date_format:Y-m']])['month'] ?? now()->format('Y-m');
    }

    public function month(Request $request): JsonResponse
    {
        $month = $this->monthOf($request);
        $rows = ConsultantFees::month($month);

        return response()->json([
            'month' => $month, 'month_name' => Carbon::parse($month.'-01')->format('F Y'), 'rates' => ConsultantFees::rates(), 'charges' => ConsultantCharges::settings(), 'rows' => $rows,
            'totals' => ['earned' => round($rows->sum('earned'), 2), 'paid' => round($rows->sum('paid'), 2), 'due' => round($rows->sum('due'), 2)],
        ]);
    }

    /** One consultant's month in full: where each rupee earned comes from, and each payment made. */
    public function statement(Request $request, User $doctor): JsonResponse
    {
        $month = $this->monthOf($request);
        [$from, $to] = ConsultantFees::span($month);
        $row = ConsultantFees::month($month)->firstWhere('doctor_id', $doctor->id)
            ?? ['doctor_id' => $doctor->id, 'doctor' => $doctor->name, 'department' => $doctor->department, 'shares' => [], 'share' => 0.0, 'visits' => 0, 'first_visits' => 0, 'visit_fees' => 0.0, 'earned' => 0.0, 'paid' => 0.0, 'due' => 0.0];
        $names = User::query()->pluck('name', 'id');

        return response()->json($row + [
            'month' => $month, 'month_name' => $from->format('F Y'), 'phone' => $doctor->phone,
            'visit_list' => ConsultantVisit::standing()->where('doctor_id', $doctor->id)->whereBetween('visited_on', [$from->toDateString(), $to->toDateString()])
                ->with(['doctor:id,name', 'patient:id,name,uhid', 'admission:id,ipd_no'])->orderBy('visited_on')->orderBy('id')->get()->map(fn (ConsultantVisit $v) => $this->visit($v, $request)),
            'payments' => ConsultantPayment::query()->where(['doctor_id' => $doctor->id, 'for_month' => $month])->orderBy('paid_on')->orderBy('id')->get()->map(fn (ConsultantPayment $p) => [
                'id' => $p->id, 'paid_on' => $p->paid_on->format('Y-m-d'), 'amount' => $p->amount, 'mode' => $p->mode, 'reference' => $p->reference, 'note' => $p->note,
                'by' => $names[$p->created_by] ?? null, 'cancelled' => $p->cancelled_at !== null, 'cancel_reason' => $p->cancel_reason,
            ]),
        ]);
    }

    /**
     * The payments behind one counter's "collected" in a consultant's month: one line for each entry, a refund as its
     * own minus line, money from a deposit on the day it was used. The total and the money by how it was paid are
     * added up from these lines, so they come to the figure on the statement.
     */
    public function collected(Request $request, User $doctor): JsonResponse
    {
        $month = $this->monthOf($request);
        $counter = $request->validate(['counter' => ['required', Rule::in(array_keys(DoctorMoney::COUNTERS))]], ['counter.required' => 'Say which counter: front desk, lab or IPD.'])['counter'];
        [$from, $to] = ConsultantFees::span($month);
        $lines = DoctorMoney::collectedLines($doctor->id, $counter, $from, $to);

        return response()->json([
            'doctor_id' => $doctor->id, 'month' => $month, 'month_name' => $from->format('F Y'), 'counter' => $counter, 'label' => DoctorMoney::COUNTERS[$counter],
            'lines' => $lines->values(), 'collected' => round((float) $lines->sum('amount'), 2),
            'by_mode' => collect(DoctorMoney::money())->mapWithKeys(fn (string $mode) => [$mode => round((float) $lines->where('mode', $mode)->sum('amount'), 2)]),
        ]);
    }

    /**
     * Writes down a payment to a consultant for a month. It also goes into the cash book as a paid expense, so the
     * day's cash count sees it; a payment cannot be dated into a day whose accounts are closed.
     */
    public function pay(Request $request, User $doctor): JsonResponse
    {
        $data = $request->validate([
            'month' => ['required', 'date_format:Y-m'], 'paid_on' => ['required', 'date_format:Y-m-d', 'before_or_equal:today'], 'amount' => ['required', 'numeric', 'gt:0', 'max:99999999'],
            'mode' => ['required', Rule::in(ConsultantPayment::MODES)], 'reference' => ['nullable', 'string', 'max:120'], 'note' => ['nullable', 'string', 'max:255'],
        ], ['paid_on.before_or_equal' => 'A payment cannot be dated in the future.', 'amount.gt' => 'Enter the amount paid.']);
        $forMonth = Carbon::parse($data['month'].'-01')->format('F Y');

        $payment = DB::transaction(function () use ($data, $doctor, $request, $forMonth) {
            $payment = ConsultantPayment::create([
                'branch_id' => $request->user()->branch_id, 'doctor_id' => $doctor->id, 'for_month' => $data['month'], 'paid_on' => $data['paid_on'], 'amount' => round((float) $data['amount'], 2),
                'mode' => $data['mode'], 'reference' => $data['reference'] ?? null, 'note' => $data['note'] ?? null, 'created_by' => $request->user()->id,
            ]);
            $expense = ExpenseBook::post('consultant_payment', $payment->id, self::HEADING, $payment->amount, $data['paid_on'], $data['mode'], $data['reference'] ?? null, $doctor->name, "Consultant's fees to {$doctor->name} for {$forMonth}".(filled($data['note'] ?? null) ? ': '.$data['note'] : ''));
            $payment->update(['expense_id' => $expense->id]);

            return $payment;
        });
        AuditLog::record('consultant.paid', null, $payment, "{$doctor->name} · ₹".number_format($payment->amount, 2)." for {$forMonth} · {$payment->mode}");

        return response()->json(['id' => $payment->id], 201);
    }

    /** Takes back a payment written down by mistake, with the reason. Its line in the cash book is cancelled with it. */
    public function cancelPayment(Request $request, ConsultantPayment $payment): JsonResponse
    {
        abort_if($payment->cancelled_at !== null, 422, 'This payment was already cancelled.');
        $reason = $request->validate(['reason' => ['required', 'string', 'min:3', 'max:255']], ['reason.required' => 'Say why this payment is cancelled.'])['reason'];
        DB::transaction(function () use ($payment, $request, $reason) {
            $stamp = ['cancelled_at' => now(), 'cancelled_by' => $request->user()->id, 'cancel_reason' => $reason];
            $payment->update($stamp);
            // The day lock applies here as to any expense: money of a closed day is not changed.
            Expense::query()->find($payment->expense_id)?->update($stamp);
        });
        AuditLog::record('consultant.payment_cancelled', null, $payment, "{$payment->doctor?->name} · ₹".number_format($payment->amount, 2)." · Reason: {$reason}");

        return response()->json(['ok' => true]);
    }

    public function saveRates(Request $request): JsonResponse
    {
        $data = $request->validate([
            'first_visit' => ['required', 'numeric', 'min:0', 'max:1000000'], 'later_visit' => ['required', 'numeric', 'min:0', 'max:1000000'],
            // What the patient is charged for the same visit, and whether it goes on the IPD bill by itself. Left out, they stay.
            'on_bill' => ['sometimes', 'boolean'], 'first_charge' => ['sometimes', 'numeric', 'min:0', 'max:1000000'], 'later_charge' => ['sometimes', 'numeric', 'min:0', 'max:1000000'],
        ]);
        $was = ConsultantFees::rates();
        $charged = ConsultantCharges::settings();
        $now = ['on_bill' => (bool) ($data['on_bill'] ?? $charged['on_bill']), 'first_charge' => (float) ($data['first_charge'] ?? $charged['first_charge']), 'later_charge' => (float) ($data['later_charge'] ?? $charged['later_charge'])];
        Setting::updateOrCreate(['key' => 'consultants'], ['value' => ['first_visit' => (float) $data['first_visit'], 'later_visit' => (float) $data['later_visit']] + $now]);
        AuditLog::record('consultant.rates', null, null, "First visit ₹{$was['first_visit']} → ₹{$data['first_visit']} · later visit ₹{$was['later_visit']} → ₹{$data['later_visit']}"
            .($now != $charged ? " · charged to the patient: first ₹{$now['first_charge']}, later ₹{$now['later_charge']}, ".($now['on_bill'] ? 'put on the IPD bill' : 'not put on the IPD bill') : ''));

        return response()->json(ConsultantFees::rates() + ['charges' => ConsultantCharges::settings()]);
    }
}
