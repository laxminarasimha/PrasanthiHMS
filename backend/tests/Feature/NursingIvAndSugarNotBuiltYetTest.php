<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use App\Models\AdmissionOrder;
use App\Models\AuditLog;
use App\Models\Patient;
use App\Models\User;
use App\Support\DoseWriter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use LogicException;
use Tests\TestCase;

/**
 * The IV and diabetic charts as the nursing chart's groundwork left them: the addresses of IpdInfusionController and
 * IpdSugarController each answer "Not built yet" and record nothing, and DoseWriter refuses to be called, so nothing
 * seems to have recorded a dose. The IV and diabetic charts' own part of the nursing chart takes out of this file what
 * it fills, and deletes the file once IpdInfusionController, IpdSugarController and DoseWriter are all filled; no
 * other part edits it. Made-up staff, patients and medicines.
 */
class NursingIvAndSugarNotBuiltYetTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_iv_and_sugar_addresses_answer_not_built_yet_and_record_nothing(): void
    {
        $this->travelTo('2026-11-29 09:30');
        $doctor = User::factory()->create(['role' => 'doctor']);
        $nurse = User::factory()->create(['role' => 'nurse']);
        $stay = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $order = AdmissionOrder::create(['admission_id' => $stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-28 09:00', 'ordered_by' => $doctor->id, 'infusion' => 'fluid']);
        $bottle = AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-29 06:00', 'status' => 'given', 'given_by' => $nurse->id, 'rate' => '100 ml/hr']);
        $rate = AdmissionDoseRate::create(['admission_dose_id' => $bottle->id, 'changed_at' => '2026-11-29 07:00', 'rate' => '60 ml/hr', 'changed_by' => $nurse->id]);
        $chart = "/api/ipd/admissions/{$stay->id}/chart";
        $lines = AuditLog::count();
        Sanctum::actingAs($nurse);

        foreach ([
            ['GET', "{$chart}/iv"], ['POST', "{$chart}/doses/{$bottle->id}/end"], ['DELETE', "{$chart}/doses/{$bottle->id}/end"],
            ['POST', "{$chart}/doses/{$bottle->id}/intake"], ['POST', "{$chart}/doses/{$bottle->id}/rate"], ['DELETE', "{$chart}/doses/{$bottle->id}/rates/{$rate->id}"],
            ['GET', "{$chart}/sugar"], ['POST', "{$chart}/sugar"], ['PUT', "{$chart}/sugar/dm"],
        ] as [$method, $address]) {
            $this->json($method, $address)->assertStatus(501)->assertExactJson(['message' => 'Not built yet.']);
        }
        $this->assertSame($lines, AuditLog::count());

        try {
            DoseWriter::record($stay, $order, $nurse, [], [], []);
            $this->fail('The dose writer recorded a dose before it was built.');
        } catch (LogicException) {
            $this->assertSame(1, AdmissionDose::count());
        }
    }
}
