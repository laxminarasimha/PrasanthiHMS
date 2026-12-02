<?php

namespace Tests\Feature;

use App\Models\Appointment;
use App\Models\Bill;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Someone who walks into the doctor's chamber without going to the front desk first. */
class DoctorWalkInTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_doctor_sees_someone_not_on_file_by_name_alone_and_the_desk_finds_the_visit_unbilled(): void
    {
        // The desk still needs the mobile for a temporary patient of its own.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->postJson('/api/patients/temporary', ['name' => 'Sample Caller'])->assertStatus(422)->assertJsonValidationErrors('mobile');

        Sanctum::actingAs($doctor = User::factory()->create(['role' => 'doctor']));
        $patient = $this->postJson('/api/patients/temporary', ['name' => 'Sample Friend'])->assertCreated()->assertJsonPath('is_temporary', true)->assertJsonPath('mobile', '')->json();
        $visit = $this->postJson('/api/doctor/visits', ['patient_id' => $patient['id']])->assertSuccessful()->json('id');

        // A visit of today with this doctor, arrived, with nothing billed: free until the desk bills it.
        $made = Appointment::findOrFail($visit);
        $this->assertSame([$patient['id'], $doctor->id, 'arrived', 0], [$made->patient_id, $made->doctor_id, $made->status, Bill::count()]);
        // It is on the front desk's list for the day, where the patient's details are completed and a bill made.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->assertSame([$visit], collect($this->getJson('/api/appointments')->assertOk()->json('data'))->pluck('id')->all());
        $this->assertTrue((bool) Patient::find($patient['id'])->is_temporary);
    }
}
