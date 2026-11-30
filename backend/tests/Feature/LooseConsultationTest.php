<?php

namespace Tests\Feature;

use App\Models\Appointment;
use App\Models\Bill;
use App\Models\Patient;
use App\Models\Service;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * A consultation that was billed with no visit, before that was refused: found in a list of its own, and made into a
 * visit to its doctor, so it is counted as that doctor's consultation on the day it was billed.
 */
class LooseConsultationTest extends TestCase
{
    use RefreshDatabase;

    private User $rao;

    private User $iyer;

    private Patient $patient;

    private Service $shared;

    private Service $own;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-30 10:30:00');
        $this->rao = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Rao']);
        $this->iyer = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Iyer']);
        $this->patient = Patient::factory()->create();
        $this->shared = Service::create(['name' => 'Consultation', 'type' => 'appointment', 'price' => 200, 'is_active' => false]);
        $this->own = Service::create(['name' => 'OPD consultation', 'type' => 'appointment', 'price' => 600, 'doctor_id' => $this->rao->id, 'is_doctor_fee' => true, 'is_active' => true]);
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
    }

    /** A bill as the desk could make it before: a consultation as a plain line, with no visit. */
    private function loose(Service $consultation, string $at, array $more = []): Bill
    {
        $bill = new Bill(['patient_id' => $this->patient->id, 'kind' => 'other']);
        $bill->created_at = $at;
        $bill->save();
        $bill->addLine($consultation->name, (float) $consultation->price, 1, 0, $consultation->id);
        foreach ($more as $service) {
            $bill->addLine($service->name, (float) $service->price, 1, 0, $service->id);
        }

        return $bill->fresh();
    }

    public function test_the_list_holds_only_live_bills_with_a_consultation_and_no_visit(): void
    {
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $old = $this->loose($this->shared, '2026-11-12 11:00', [$ecg]);
        $mine = $this->loose($this->own, '2026-11-20 09:30');
        // Not in the list: a bill of other services only, a cancelled one, and a visit's own bill.
        $plain = new Bill(['patient_id' => $this->patient->id, 'kind' => 'other']);
        $plain->save();
        $plain->addLine('ECG', 300, 1, 0, $ecg->id);
        $this->loose($this->shared, '2026-11-21 09:30')->forceFill(['cancelled_at' => now(), 'cancel_reason' => 'Entered twice'])->save();
        $this->postJson('/api/appointments', ['patient_id' => $this->patient->id, 'doctor_id' => $this->rao->id, 'service_id' => $this->own->id, 'scheduled_at' => '2026-11-30 11:00', 'status' => 'arrived'])->assertCreated();

        $rows = $this->getJson('/api/bills?loose=1')->assertOk()->json();
        // On every date, newest first; each says its consultation, and the doctor when it is a doctor's own.
        $this->assertSame([$mine->id, $old->id], array_column($rows, 'id'));
        $this->assertSame([['name' => 'OPD consultation', 'amount' => 600, 'doctor' => ['id' => $this->rao->id, 'name' => 'Dr Sample Rao']], ['name' => 'Consultation', 'amount' => 200, 'doctor' => null]], array_column($rows, 'consultation'));
        $this->assertSame([600, 500], array_column($rows, 'total'));

        // The desk's To do names them, each opening ready to be made a visit.
        $todo = collect($this->getJson('/api/todo')->assertOk()->json('waiting'))->flatMap(fn ($g) => $g['items'])->firstWhere('key', 'desk_loose_consultations');
        $this->assertSame([2, "/front-desk/bills?loose=1&make={$mine->id}"], [$todo['count'], $todo['rows'][0]['to']]);
    }

    public function test_a_loose_consultation_becomes_a_visit_to_its_doctor_on_the_day_it_was_billed(): void
    {
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $bill = $this->loose($this->shared, '2026-11-12 11:05', [$ecg]);
        $this->postJson('/api/front-desk/collect', ['patient_id' => $this->patient->id, 'bill_ids' => [$bill->id], 'amount' => 500, 'mode' => 'cash'])->assertOk();

        // A doctor is needed, and a real one.
        $this->postJson("/api/bills/{$bill->id}/make-visit", [])->assertStatus(422)->assertJsonValidationErrors('doctor_id');
        $this->postJson("/api/bills/{$bill->id}/make-visit", ['doctor_id' => User::factory()->create(['role' => 'frontdesk'])->id])->assertStatus(422)->assertJsonValidationErrors('doctor_id');

        $this->postJson("/api/bills/{$bill->id}/make-visit", ['doctor_id' => $this->iyer->id])->assertOk()->assertJsonPath('kind', 'appointment')->assertJsonPath('appointment.doctor.name', 'Dr Sample Iyer');
        $visit = Appointment::firstOrFail();
        // A visit of that day and time, already seen, charged (so not a follow-up), with the bill and its money as they were.
        $this->assertSame([$this->patient->id, $this->iyer->id, '2026-11-12 11:05', 'reviewed', false, $this->shared->id, 1], [$visit->patient_id, $visit->doctor_id, $visit->scheduled_at->format('Y-m-d H:i'), $visit->status, $visit->is_follow_up, $visit->service_id, $visit->token_no]);
        $this->assertSame([$visit->id, 'appointment', 500.0, 500.0], [$bill->fresh()->appointment_id, $bill->fresh()->kind, (float) $bill->fresh()->total, (float) $bill->fresh()->paid]);
        $this->assertDatabaseHas('audit_logs', ['action' => 'bill.made_visit', 'subject_id' => $bill->id]);
        // It has left the list, cannot be made a visit twice, and its doctor's free follow-up days run from that day.
        $this->assertSame([], $this->getJson('/api/bills?loose=1')->json());
        $this->postJson("/api/bills/{$bill->id}/make-visit", ['doctor_id' => $this->iyer->id])->assertStatus(422)->assertJsonValidationErrors('bill');
        $this->getJson("/api/appointments/follow-up?patient_id={$this->patient->id}&doctor_id={$this->iyer->id}&date=2026-11-20")->assertJsonPath('follow_up', true)->assertJsonPath('since', '2026-11-12');
    }

    public function test_a_doctors_own_consultation_goes_to_that_doctor_and_todays_goes_on_the_queue_as_arrived(): void
    {
        $bill = $this->loose($this->own, '2026-11-30 09:40');
        // Dr Rao's own consultation is not made another doctor's visit.
        $this->postJson("/api/bills/{$bill->id}/make-visit", ['doctor_id' => $this->iyer->id])->assertStatus(422)->assertJsonValidationErrors('doctor_id');
        $this->assertSame(0, Appointment::count());

        $this->postJson("/api/bills/{$bill->id}/make-visit", ['doctor_id' => $this->rao->id])->assertOk();
        $this->assertSame(['arrived', '2026-11-30 09:40'], [Appointment::firstOrFail()->status, Appointment::firstOrFail()->arrived_at->format('Y-m-d H:i')]);
    }

    public function test_a_visit_already_there_that_day_takes_the_bill_and_others_are_refused(): void
    {
        // Booked with nothing charged, then the consultation was billed loose beside it.
        $visit = Appointment::create(['patient_id' => $this->patient->id, 'doctor_id' => $this->rao->id, 'scheduled_at' => '2026-11-18 10:00', 'status' => 'reviewed', 'token_no' => 3, 'is_follow_up' => true]);
        $bill = $this->loose($this->own, '2026-11-18 10:20');
        $this->postJson("/api/bills/{$bill->id}/make-visit", ['doctor_id' => $this->rao->id])->assertOk();
        $this->assertSame([1, $visit->id, false, $this->own->id], [Appointment::count(), $bill->fresh()->appointment_id, $visit->fresh()->is_follow_up, $visit->fresh()->service_id]);

        // Not a bill with no consultation, a lab bill, a cancelled bill, nor by someone who does not work the desk.
        $plain = new Bill(['patient_id' => $this->patient->id, 'kind' => 'other']);
        $plain->save();
        $plain->addLine('ECG', 300);
        $this->postJson("/api/bills/{$plain->id}/make-visit", ['doctor_id' => $this->rao->id])->assertStatus(422)->assertJsonValidationErrors('bill');
        $cancelled = $this->loose($this->shared, '2026-11-19 10:20');
        $cancelled->forceFill(['cancelled_at' => now(), 'cancel_reason' => 'Entered twice'])->save();
        $this->postJson("/api/bills/{$cancelled->id}/make-visit", ['doctor_id' => $this->rao->id])->assertStatus(422)->assertJsonValidationErrors('bill');
        $another = $this->loose($this->shared, '2026-11-22 10:20');
        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));
        $this->postJson("/api/bills/{$another->id}/make-visit", ['doctor_id' => $this->rao->id])->assertForbidden();
        $this->assertSame(1, Appointment::count());
    }
}
