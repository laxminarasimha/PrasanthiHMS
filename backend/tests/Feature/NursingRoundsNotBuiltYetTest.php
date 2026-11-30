<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AuditLog;
use App\Models\Patient;
use App\Models\User;
use App\Support\ChartRound;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use LogicException;
use Tests\TestCase;

/**
 * The rounds as the nursing chart's groundwork left them: IpdRoundController's addresses each answer "Not built yet"
 * and record nothing, and ChartRound refuses to be called, so nothing seems to have written a round. The rounds' own
 * part of the nursing chart deletes this file when it fills IpdRoundController and ChartRound; no other part edits
 * it. Made-up staff and patients.
 */
class NursingRoundsNotBuiltYetTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_rounds_answer_not_built_yet_and_record_nothing(): void
    {
        $this->travelTo('2026-11-29 09:30');
        $nurse = User::factory()->create(['role' => 'nurse']);
        $stay = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => User::factory()->create(['role' => 'doctor'])->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $chart = "/api/ipd/admissions/{$stay->id}/chart";
        $lines = AuditLog::count();
        Sanctum::actingAs($nurse);

        foreach ([['GET', "{$chart}/rounds"], ['POST', "{$chart}/round"], ['DELETE', "{$chart}/rounds"]] as [$method, $address]) {
            $this->json($method, $address)->assertStatus(501)->assertExactJson(['message' => 'Not built yet.']);
        }
        $this->assertSame($lines, AuditLog::count());

        $refused = function (callable $call): bool {
            try {
                $call();
            } catch (LogicException) {
                return true;
            }

            return false;
        };
        $this->assertTrue($refused(fn () => ChartRound::rules($stay)));
        $this->assertTrue($refused(fn () => ChartRound::write($stay, $nurse, ['pulse' => 84], now())));
    }
}
