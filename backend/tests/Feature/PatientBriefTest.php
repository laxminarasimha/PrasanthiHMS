<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\Appointment;
use App\Models\Consultation;
use App\Models\Patient;
use App\Models\Service;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** What the desk is told about a patient at the moment of giving them an appointment. */
class PatientBriefTest extends TestCase
{
    use RefreshDatabase;

    private User $rao;

    private User $iyer;

    private Patient $patient;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-30 10:30:00');
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->rao = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Rao']);
        $this->iyer = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Iyer']);
        $this->patient = Patient::factory()->create();
    }

    private function visit(User $doctor, string $at, string $status = 'reviewed', array $more = []): Appointment
    {
        return Appointment::create($more + ['patient_id' => $this->patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => $at, 'status' => $status, 'token_no' => 1]);
    }

    private function brief(?string $date = null): array
    {
        return $this->getJson("/api/patients/{$this->patient->id}/brief".($date ? "?date={$date}" : ''))->assertOk()->json();
    }

    public function test_someone_never_seen_has_nothing_to_show(): void
    {
        $brief = $this->brief();
        $this->assertSame(['2026-11-30', 15, [], null, [], [], 0, null, 0, 0], [$brief['date'], $brief['days'], $brief['reviews'], $brief['asked_back'], $brief['on_day'], $brief['last_visits'], $brief['visits'], $brief['stay'], (int) $brief['outstanding'], (int) $brief['deposit_balance']]);
    }

    public function test_it_says_with_which_doctor_a_visit_now_is_a_free_review_and_when_the_patient_was_asked_back(): void
    {
        $service = Service::factory()->create(['name' => 'Consultation', 'price' => 600, 'doctor_id' => $this->rao->id]);
        // An old consultation with another doctor, outside the free days; one only booked and never come for; one cancelled.
        $this->visit($this->iyer, '2026-10-01 09:00');
        $this->visit($this->iyer, '2026-11-25 09:00', 'booked');
        $this->visit($this->rao, '2026-11-26 09:00', 'cancelled');
        // A consultation ten days ago, where the doctor asked the patient to come back today.
        $seen = $this->visit($this->rao, '2026-11-20 11:00', 'reviewed', ['service_id' => $service->id]);
        Consultation::create(['appointment_id' => $seen->id, 'patient_id' => $this->patient->id, 'doctor_id' => $this->rao->id, 'diagnosis' => 'Sample fever', 'follow_up_on' => '2026-11-30', 'completed_at' => '2026-11-20 11:20']);
        // Money still due on that visit's bill.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $this->patient->id, 'services' => [['description' => 'Dressing', 'unit_price' => 150]]])->assertCreated();

        $brief = $this->brief();
        // A visit to Dr Rao up to 5 December is a follow-up of the consultation of the 20th; with Dr Iyer it is not.
        $this->assertSame([['doctor' => ['id' => $this->rao->id, 'name' => 'Dr Sample Rao'], 'since' => '2026-11-20', 'until' => '2026-12-05']], $brief['reviews']);
        $this->assertSame(['doctor' => ['id' => $this->rao->id, 'name' => 'Dr Sample Rao'], 'on' => '2026-11-30', 'advised_on' => '2026-11-20'], $brief['asked_back']);
        // The visits the patient came for, newest first, with what each was for and nothing clinical.
        $this->assertSame([['2026-11-20 11:00', 'Dr Sample Rao', 'Consultation', 'reviewed', false], ['2026-10-01 09:00', 'Dr Sample Iyer', null, 'reviewed', false]], array_map(fn ($v) => [$v['at'], $v['doctor']['name'], $v['service'], $v['status'], $v['is_follow_up']], $brief['last_visits']));
        $this->assertArrayNotHasKey('diagnosis', $brief['last_visits'][0]);
        $this->assertSame([2, [], 150.0], [$brief['visits'], $brief['on_day'], (float) $brief['outstanding']]);

        // After the free days the same doctor is a new consultation again; the date to come back still stands.
        $later = $this->brief('2026-12-10');
        $this->assertSame([[], '2026-11-30'], [$later['reviews'], $later['asked_back']['on']]);
    }

    public function test_someone_already_on_the_days_list_is_said_so_and_has_come_back(): void
    {
        $seen = $this->visit($this->rao, '2026-11-20 11:00');
        Consultation::create(['appointment_id' => $seen->id, 'patient_id' => $this->patient->id, 'doctor_id' => $this->rao->id, 'follow_up_on' => '2026-11-30', 'completed_at' => '2026-11-20 11:20']);
        $today = $this->visit($this->rao, '2026-11-30 09:45', 'arrived', ['is_follow_up' => true, 'token_no' => 4]);

        $brief = $this->brief();
        $this->assertSame([['id' => $today->id, 'at' => '2026-11-30 09:45', 'doctor' => ['id' => $this->rao->id, 'name' => 'Dr Sample Rao'], 'status' => 'arrived', 'is_follow_up' => true]], $brief['on_day']);
        // They are here: the doctor's "come back on" is done with. The earlier visit is still their last one.
        $this->assertNull($brief['asked_back']);
        $this->assertSame(['2026-11-20 11:00'], array_column($brief['last_visits'], 'at'));
    }

    public function test_a_stay_in_a_bed_since_the_last_visit_is_told_with_its_date_to_come_back(): void
    {
        $seen = $this->visit($this->rao, '2026-11-10 11:00');
        Consultation::create(['appointment_id' => $seen->id, 'patient_id' => $this->patient->id, 'doctor_id' => $this->rao->id, 'follow_up_on' => '2026-11-17', 'completed_at' => '2026-11-10 11:20']);
        $stay = Admission::create(['patient_id' => $this->patient->id, 'doctor_id' => $this->iyer->id, 'admitted_at' => '2026-11-15 08:00', 'status' => 'discharged', 'discharged_at' => '2026-11-22 12:00']);
        $stay->summary()->create(['diagnosis' => 'Sample', 'follow_up_on' => '2026-11-29']);

        $brief = $this->brief();
        $this->assertNull($brief['asked_back']);
        $this->assertSame([$stay->ipd_no, 'Dr Sample Iyer', 'discharged', '2026-11-15', '2026-11-22', '2026-11-29'], [$brief['stay']['ipd_no'], $brief['stay']['doctor']['name'], $brief['stay']['status'], $brief['stay']['admitted_on'], $brief['stay']['discharged_on'], $brief['stay']['follow_up_on']]);
    }
}
