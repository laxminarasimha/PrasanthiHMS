<?php

namespace Tests\Feature;

use App\Models\Appointment;
use App\Models\Consultation;
use App\Models\LabOrder;
use App\Models\Medicine;
use App\Models\Patient;
use App\Models\PharmacySale;
use App\Models\PurchaseInvoice;
use App\Models\StockBatch;
use App\Models\Stockist;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class DayRecordsTest extends TestCase
{
    use RefreshDatabase;

    private function sale(Patient $patient, string $at, array $medicines, array $more = []): PharmacySale
    {
        $sale = PharmacySale::create(['patient_id' => $patient->id, 'customer_name' => $patient->name, 'sold_at' => $at, 'subtotal' => 100, 'total' => 100, 'paid' => 100, 'payment_mode' => 'cash'] + $more);
        // One made-up medicine and batch stand behind every line: the lines keep their own names.
        $medicine = Medicine::firstOrCreate(['name' => 'Sample Stock'], ['gst_percent' => 0, 'units_per_pack' => 10]);
        $batch = StockBatch::first() ?? StockBatch::create(['medicine_id' => $medicine->id, 'purchase_invoice_id' => PurchaseInvoice::create(['stockist_id' => Stockist::create(['name' => 'Sample Distributors'])->id, 'invoice_no' => 'INV-1', 'invoice_date' => '2026-05-01', 'total' => 300])->id,
            'batch_no' => 'B1', 'expiry' => '2028-01-01', 'units_per_pack' => 10, 'packs' => 10, 'pack_price' => 30, 'pack_mrp' => 50, 'unit_mrp' => 5, 'gst_percent' => 0, 'units_received' => 100, 'units_in_stock' => 100]);
        foreach ($medicines as [$name, $quantity, $returned]) {
            $sale->items()->create(['medicine_id' => $medicine->id, 'stock_batch_id' => $batch->id, 'expiry' => '2028-01-01', 'medicine_name' => $name, 'batch_no' => 'B1', 'quantity' => $quantity, 'returned_quantity' => $returned, 'unit_price' => 10, 'amount' => $quantity * 10]);
        }

        return $sale;
    }

    public function test_a_visit_shows_the_tests_and_the_pharmacy_bills_of_its_day_and_of_the_days_before(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample One']);
        $patient = Patient::factory()->create();
        $visit = Appointment::create(['patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => '2026-06-10 10:00', 'status' => 'arrived']);
        // A week before: the doctor wrote on paper, so the pad was left empty.
        Appointment::create(['patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => '2026-06-03 10:00', 'status' => 'arrived']);
        // A month before: written on the pad.
        $written = Appointment::create(['patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => '2026-05-04 10:00', 'status' => 'completed']);
        Consultation::create(['appointment_id' => $written->id, 'patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'completed_at' => '2026-05-04 10:30']);

        // The day of the visit: booked at the lab counter, not from the pad.
        $order = LabOrder::create(['patient_id' => $patient->id, 'status' => 'partial', 'ordered_at' => '2026-06-10 09:10']);
        $cbp = $order->items()->create(['test_name' => 'CBP', 'price' => 300, 'reported_at' => '2026-06-10 11:00']);
        $cbp->results()->create(['parameter' => 'Haemoglobin', 'value' => '9.1', 'flag' => 'low']);
        $cbp->results()->create(['parameter' => 'Platelets', 'value' => '2.1']);
        $order->items()->create(['test_name' => 'Fasting Blood Sugar', 'price' => 80]);
        $this->sale($patient, '2026-06-10 11:30', [['Sample Tablet 500mg', 10, 0], ['Sample Tablet 500mg', 5, 0], ['Sample Syrup', 1, 1]]);

        // The paper visit's day.
        LabOrder::create(['patient_id' => $patient->id, 'status' => 'pending', 'ordered_at' => '2026-06-03 09:00'])->items()->create(['test_name' => 'Widal', 'price' => 150]);
        $this->sale($patient, '2026-06-03 12:00', [['Sample Capsule 20mg', 14, 4]]);
        $this->sale($patient, '2026-05-04 12:00', [['Sample Drops', 1, 0]]);

        // Left out: a cancelled bill, one moved to an inpatient bill, an inpatient's tests, a later day, another patient.
        $this->sale($patient, '2026-06-10 12:00', [['Sample Voided', 2, 0]], ['voided_at' => '2026-06-10 12:05']);
        $this->sale($patient, '2026-06-10 12:10', [['Sample Ward Medicine', 2, 0]], ['ipd_transfer' => 100, 'paid' => 0]);
        LabOrder::create(['patient_id' => $patient->id, 'status' => 'pending', 'ordered_at' => '2026-06-10 13:00'])->forceFill(['admission_id' => 77])->save();
        LabOrder::latest('id')->first()->items()->create(['test_name' => 'Sample Ward Test', 'price' => 50]);
        $this->sale($patient, '2026-06-11 09:00', [['Sample Tomorrow', 1, 0]]);
        $this->sale(Patient::factory()->create(), '2026-06-10 09:00', [['Sample Someone Else', 1, 0]]);

        Sanctum::actingAs($doctor);
        $got = $this->getJson("/api/appointments/{$visit->id}/day-records")->assertOk()->json();

        $this->assertSame('2026-06-10', $got['day']);
        $this->assertCount(1, $got['lab']);
        $this->assertFalse($got['lab'][0]['from_pad']);
        $this->assertSame([['name' => 'CBP', 'stage' => 'reported', 'outside' => false, 'abnormal' => 1], ['name' => 'Fasting Blood Sugar', 'stage' => 'booked', 'outside' => false, 'abnormal' => 0]], $got['lab'][0]['tests']);
        // One bill; the medicine billed from two batches is one line, and the one given back is gone.
        $this->assertCount(1, $got['pharmacy']);
        $this->assertSame([['name' => 'Sample Tablet 500mg', 'quantity' => 15]], $got['pharmacy'][0]['medicines']);
        $this->assertFalse($got['pharmacy'][0]['from_prescription']);

        $this->assertSame(['2026-06-03', '2026-05-04'], array_column($got['earlier'], 'day'));
        $paper = $got['earlier'][0];
        $this->assertFalse($paper['written']);
        $this->assertSame(['Dr Sample One'], $paper['doctors']);
        $this->assertSame('Widal', $paper['lab'][0]['tests'][0]['name']);
        $this->assertSame([['name' => 'Sample Capsule 20mg', 'quantity' => 10]], $paper['pharmacy'][0]['medicines']);
        $this->assertTrue($got['earlier'][1]['written']);

        // The case history has each pharmacy bill beside the visits and the lab orders (inpatient and cancelled ones left out).
        $events = collect($this->getJson("/api/patients/{$patient->id}/case-history")->assertOk()->json('events'))->where('kind', 'pharmacy')->values();
        $this->assertSame(['2026-06-11 09:00', '2026-06-10 11:30', '2026-06-03 12:00', '2026-05-04 12:00'], $events->pluck('at')->all());
        $this->assertSame([['name' => 'Sample Tablet 500mg', 'quantity' => 15]], $events[1]['pharmacy']['medicines']);

        // The patient card is given the same, as far back as its visits, to lay beside each visit.
        $card = $this->getJson("/api/patients/{$patient->id}/overview")->assertOk()->json('day_records');
        $this->assertSame(['2026-05-04 12:00', '2026-06-03 12:00', '2026-06-10 11:30', '2026-06-11 09:00'], array_column($card['pharmacy'], 'at'));
        $this->assertSame(['2026-06-03 09:00', '2026-06-10 09:10'], array_column($card['lab'], 'at'));

        // The billing desk is not shown clinical records.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("/api/appointments/{$visit->id}/day-records")->assertForbidden();
    }
}
