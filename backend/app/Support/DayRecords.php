<?php

namespace App\Support;

use App\Models\Appointment;
use App\Models\Consultation;
use App\Models\LabOrder;
use App\Models\LabOrderItem;
use App\Models\PharmacySale;
use App\Models\PharmacySaleItem;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;

/**
 * What the lab and the pharmacy did for a patient on the day of a visit, joined to the visit by the patient and the
 * day. A doctor who writes the prescription on paper leaves the pad empty; the tests the desk or the lab booked and the
 * medicines the pharmacy billed are then what the HMS knows of that visit, today and at the next review.
 *
 * Read, never written: nothing is tied to the visit in the database, so a bill made later for that day, a bill
 * cancelled, or a patient seen by two doctors on one day is always shown as it stands. Tests and medicines of an
 * inpatient stay are on the case sheet and are left out here.
 */
class DayRecords
{
    /** How many earlier days are shown at a review, and how far back they are looked for. */
    public const EARLIER_DAYS = 3;

    public const LOOK_BACK_DAYS = 365;

    /**
     * @return array<string, mixed>
     */
    public static function forVisit(Appointment $appointment): array
    {
        $day = $appointment->scheduled_at->copy()->startOfDay();
        $from = $day->copy()->subDays(self::LOOK_BACK_DAYS);
        $orders = self::orders($appointment->patient_id, $from, $day->copy()->endOfDay());
        $sales = self::sales($appointment->patient_id, $from, $day->copy()->endOfDay());
        $on = fn (Collection $rows, string $date) => $rows->filter(fn (array $row) => substr($row['at'], 0, 10) === $date)->values();

        $today = $day->format('Y-m-d');
        $earlier = $orders->concat($sales)->map(fn (array $row) => substr($row['at'], 0, 10))->filter(fn (string $date) => $date < $today)
            ->unique()->sortDesc()->take(self::EARLIER_DAYS)->values();

        // Who the patient came to on those days, and whether anything was written on the pad then.
        $visits = $earlier->isEmpty() ? collect() : Appointment::where('patient_id', $appointment->patient_id)->where('status', '!=', 'cancelled')
            ->whereBetween('scheduled_at', [Carbon::parse($earlier->last())->startOfDay(), Carbon::parse($earlier->first())->endOfDay()])
            ->with('doctor:id,name')->get(['id', 'doctor_id', 'scheduled_at']);
        $written = $visits->isEmpty() ? collect() : Consultation::whereIn('appointment_id', $visits->pluck('id'))->whereNotNull('completed_at')->pluck('appointment_id');

        return [
            'day' => $today,
            'lab' => $on($orders, $today),
            'pharmacy' => $on($sales, $today),
            'earlier' => $earlier->map(function (string $date) use ($orders, $sales, $visits, $written, $on) {
                $came = $visits->filter(fn (Appointment $a) => $a->scheduled_at->format('Y-m-d') === $date);

                return [
                    'day' => $date,
                    'doctors' => $came->map(fn (Appointment $a) => $a->doctor?->name)->filter()->unique()->values(),
                    'written' => $came->contains(fn (Appointment $a) => $written->contains($a->id)),
                    'lab' => $on($orders, $date),
                    'pharmacy' => $on($sales, $date),
                ];
            })->values(),
        ];
    }

    /**
     * The outpatient lab orders and the pharmacy bills of a patient from a day on, oldest first: for the patient card
     * and the case history, which lay them beside the visits themselves.
     *
     * @return array{lab: Collection<int, array<string, mixed>>, pharmacy: Collection<int, array<string, mixed>>}
     */
    public static function forPatient(int $patientId, ?Carbon $from = null): array
    {
        $from ??= Carbon::create(2000);

        return ['lab' => self::orders($patientId, $from, now()->endOfDay()), 'pharmacy' => self::sales($patientId, $from, now()->endOfDay())];
    }

    /** The lab orders of the outpatient, each with its tests and how far each has got. */
    private static function orders(int $patientId, Carbon $from, Carbon $to): Collection
    {
        return LabOrder::where('patient_id', $patientId)->whereNull('admission_id')->where('status', '!=', 'cancelled')
            ->whereBetween('ordered_at', [$from, $to])
            ->with(['items' => fn ($q) => $q->select('id', 'lab_order_id', 'test_name', 'repeat_no', 'collected_at', 'reported_at', 'approved_at', 'outside_lab')->orderBy('id')->with('results:id,lab_order_item_id,flag,is_heading,value')])
            ->orderBy('ordered_at')->orderBy('id')->get()
            ->filter(fn (LabOrder $o) => $o->items->isNotEmpty())
            ->map(fn (LabOrder $o) => [
                'id' => $o->id,
                'order_no' => $o->order_no,
                'at' => $o->ordered_at->format('Y-m-d H:i'),
                // Ordered from a visit pad, or booked at the desk or the lab counter.
                'from_pad' => $o->appointment_id !== null,
                'tests' => $o->items->map(fn (LabOrderItem $i) => [
                    'name' => $i->label(),
                    'stage' => $i->stage,
                    'outside' => filled($i->outside_lab),
                    // Results outside the normal range, once reported: a number to look at, not the report itself.
                    'abnormal' => $i->reported_at ? $i->results->filter(fn ($r) => ! $r->is_heading && filled($r->value) && filled($r->flag) && $r->flag !== 'normal')->count() : 0,
                ])->values(),
            ])->values();
    }

    /** The pharmacy bills in the patient's name, each with the medicines that were kept (returned ones left out). */
    private static function sales(int $patientId, Carbon $from, Carbon $to): Collection
    {
        return PharmacySale::where('patient_id', $patientId)->whereNull('voided_at')->where('ipd_transfer', '<=', 0)
            ->whereBetween('sold_at', [$from, $to])
            ->with(['items' => fn ($q) => $q->select('id', 'pharmacy_sale_id', 'medicine_name', 'quantity', 'returned_quantity')->orderBy('id')])
            ->orderBy('sold_at')->orderBy('id')->get()
            ->map(function (PharmacySale $s) {
                // One medicine billed from two batches is one line here.
                $medicines = $s->items->groupBy(fn (PharmacySaleItem $i) => mb_strtolower(trim($i->medicine_name)))
                    ->map(fn (Collection $lines) => ['name' => trim($lines->first()->medicine_name), 'quantity' => (int) $lines->sum(fn (PharmacySaleItem $i) => $i->quantity - (int) $i->returned_quantity)])
                    ->filter(fn (array $m) => $m['quantity'] > 0)->values();

                return [
                    'id' => $s->id,
                    'bill_no' => $s->bill_no,
                    'at' => $s->sold_at->format('Y-m-d H:i'),
                    // Made at the counter from a prescription written on the pad.
                    'from_prescription' => $s->consultation_id !== null,
                    'medicines' => $medicines,
                ];
            })
            ->filter(fn (array $s) => $s['medicines']->isNotEmpty())->values();
    }
}
