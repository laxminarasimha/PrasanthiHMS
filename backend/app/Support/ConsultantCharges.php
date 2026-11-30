<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionCharge;
use App\Models\ConsultantVisit;
use App\Models\DayClose;
use App\Models\Setting;
use Illuminate\Validation\ValidationException;

/**
 * What the patient is charged when a consultant comes to see them in the ward, and the line for it on the IPD bill.
 *
 * Not to be confused with ConsultantFees, which is what the hospital pays the consultant for the same visit: the two
 * are set apart, though the hospital began with the same figures for both. When the ward writes a visit down, its line
 * goes on the patient's IPD bill by itself (the owner's word, 2026-11-30); taking the visit off takes the line off.
 * The first visit of a consultant to a patient is one amount, each later day another, following ConsultantFees::settle.
 */
final class ConsultantCharges
{
    /** How a line on the IPD bill says it stands for a consultant's visit (`source_id` is the visit). */
    public const SOURCE = 'consultant_visit';

    /** Until the hospital sets its own: put on the bill, at the figures the owner gave. */
    public const DEFAULTS = ['on_bill' => true, 'first_charge' => 1000.0, 'later_charge' => 500.0];

    /** @return array{on_bill: bool, first_charge: float, later_charge: float} */
    public static function settings(): array
    {
        $saved = Setting::find('consultants')?->value ?? [];

        return [
            'on_bill' => (bool) ($saved['on_bill'] ?? self::DEFAULTS['on_bill']),
            'first_charge' => (float) ($saved['first_charge'] ?? self::DEFAULTS['first_charge']),
            'later_charge' => (float) ($saved['later_charge'] ?? self::DEFAULTS['later_charge']),
        ];
    }

    /** What this visit is charged at today's figures: the first visit's amount, or a later day's. */
    public static function amountFor(ConsultantVisit $visit): float
    {
        $set = self::settings();

        return $visit->kind === 'first' ? $set['first_charge'] : $set['later_charge'];
    }

    /** The visit's line on the IPD bill, if it has one. */
    public static function lineOf(ConsultantVisit $visit): ?AdmissionCharge
    {
        return AdmissionCharge::where('admission_id', $visit->admission_id)->where('source_type', self::SOURCE)->where('source_id', $visit->id)->latest('id')->first();
    }

    /** Why this case's bill cannot take a visit's line now; null when it can. */
    public static function refusal(Admission $admission): ?string
    {
        return $admission->bill_approved_at ? 'the IPD bill has been approved' : null;
    }

    /** What the line says: whose visit, and whether the first or a later one. */
    private static function words(ConsultantVisit $visit): string
    {
        return 'Consultant visit · '.($visit->doctor?->name ?? 'Doctor').' ('.($visit->kind === 'first' ? 'first visit' : 'later visit').')';
    }

    /**
     * Puts the visit on its case's IPD bill, dated the day of the visit (today, when that day's accounts are closed).
     * The case must be held first (Admission::hold). Returns the line, or null when a visit is charged nothing.
     */
    public static function put(Admission $admission, ConsultantVisit $visit, int $userId): ?AdmissionCharge
    {
        if ($line = self::lineOf($visit)) {
            return $line;
        }
        $amount = self::amountFor($visit);
        if ($amount <= 0) {
            return null;
        }
        if ($why = self::refusal($admission)) {
            throw ValidationException::withMessages(['bill' => "This visit cannot go on the patient’s bill: {$why}. Withdraw the approval first."]);
        }
        $on = $visit->visited_on->format('Y-m-d');
        $closed = DayClose::isClosed($on);
        $line = $admission->charges()->create([
            'description' => self::words($visit), 'category' => 'Consultant visit', 'charged_on' => $closed ? today()->toDateString() : $on,
            'quantity' => 1, 'unit_price' => $amount, 'amount' => $amount,
            'remarks' => $closed ? 'Visit of '.$visit->visited_on->format('j M Y') : null,
            'created_by' => $userId, 'source_type' => self::SOURCE, 'source_id' => $visit->id,
        ]);
        $admission->recalculate();

        return $line;
    }

    /**
     * Takes the visit's line off the IPD bill, when the visit itself is taken off. The case must be held first.
     * Refused where a line on that bill could not be removed by hand either: an approved bill, or a numbered bill.
     */
    public static function take(Admission $admission, ConsultantVisit $visit, int $userId): void
    {
        $line = self::lineOf($visit);
        if (! $line) {
            return;
        }
        if ($admission->bill_approved_at) {
            throw ValidationException::withMessages(['visit' => 'This visit is on the patient’s IPD bill, which has been approved. Withdraw the approval, then take the visit off.']);
        }
        if ($line->admission_bill_id && ($bill = $line->bill)) {
            throw ValidationException::withMessages(['visit' => "This visit is on bill {$bill->bill_no}. Cancel that bill, then take the visit off."]);
        }
        if ($admission->total - $line->amount < $admission->discount) {
            throw ValidationException::withMessages(['visit' => 'Reduce the discount on the IPD bill first; it would be more than the remaining charges.']);
        }
        // Kept on record as a deleted line, with who removed it.
        $line->update(['deleted_by' => $userId]);
        $line->delete();
        $admission->recalculate();
    }

    /**
     * After one consultant's visits to one patient have been settled again (which is the first, which are later), the
     * lines follow: one whose visit changed kind takes that kind's amount. A line that can no longer be changed (an
     * approved or numbered bill, a closed day) stays as it was printed. The case must be held first.
     */
    public static function follow(Admission $admission, int $doctorId): void
    {
        $changed = false;
        foreach (ConsultantVisit::standing()->where(['admission_id' => $admission->id, 'doctor_id' => $doctorId])->with('doctor:id,name')->get() as $visit) {
            $line = self::lineOf($visit);
            if (! $line || $line->description === self::words($visit)) {
                continue;
            }
            if ($admission->bill_approved_at || $line->admission_bill_id || DayClose::isClosed($line->charged_on)) {
                continue;
            }
            $amount = self::amountFor($visit);
            $line->update(['description' => self::words($visit), 'unit_price' => $amount, 'amount' => max(0, round($amount - (float) $line->discount, 2))]);
            $changed = true;
        }
        if ($changed) {
            $admission->recalculate();
        }
    }
}
