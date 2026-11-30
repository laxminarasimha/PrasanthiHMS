<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionScore;
use App\Models\AuditLog;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The fall risk and the nursing times as the nursing chart's groundwork left them: IpdScoreController's addresses and
 * IpdWardController's nursing times each answer "Not built yet" and record nothing. The fall risk's and nursing
 * times' own part of the nursing chart deletes this file when it fills them; no other part edits it. Made-up staff
 * and patients.
 */
class NursingFallRiskAndTimesNotBuiltYetTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_fall_risk_and_nursing_times_answer_not_built_yet_and_record_nothing(): void
    {
        $this->travelTo('2026-11-29 09:30');
        $nurse = User::factory()->create(['role' => 'nurse']);
        $stay = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => User::factory()->create(['role' => 'doctor'])->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $score = AdmissionScore::create(['admission_id' => $stay->id, 'scored_at' => '2026-11-29 08:00', 'items' => [], 'total' => 0, 'band' => 'low', 'scored_by' => $nurse->id]);
        $chart = "/api/ipd/admissions/{$stay->id}/chart";
        $lines = AuditLog::count();
        Sanctum::actingAs($nurse);

        foreach ([['GET', "{$chart}/scores"], ['POST', "{$chart}/scores"], ['DELETE', "{$chart}/scores/{$score->id}"], ['GET', '/api/ipd/nursing-times']] as [$method, $address]) {
            $this->json($method, $address)->assertStatus(501)->assertExactJson(['message' => 'Not built yet.']);
        }
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->putJson('/api/ipd/nursing-times', ['handover_times' => ['08:00', '20:00']])->assertStatus(501)->assertExactJson(['message' => 'Not built yet.']);
        $this->assertSame($lines, AuditLog::count());
        $this->assertSame(1, AdmissionScore::count());
    }
}
