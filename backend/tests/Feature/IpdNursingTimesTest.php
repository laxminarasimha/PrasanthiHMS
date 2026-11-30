<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\Setting;
use App\Models\User;
use App\Support\NursingTimes;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The nursing times in Setup: the handovers and how often the vitals and the fall-risk score fall due, read by every
 * login and changed only by those who change the medicine times (a doctor or the admin). A change applies at once and
 * is recorded with what it was and what it became; times whose reminders would overlap are refused, and the fluid day
 * stays fixed in this release. Made-up staff and patients.
 */
class IpdNursingTimesTest extends TestCase
{
    use RefreshDatabase;

    private const URL = '/api/ipd/nursing-times';

    /** The owner's answers of 30 Nov, as Setup shows them before any change. */
    private const USUAL = [
        'handover_times' => ['08:00', '20:00'], 'handover_opens_minutes' => 60, 'handover_write_minutes' => 120, 'handover_take_urgent_minutes' => 30,
        'vitals_hours' => 4, 'fall_risk_hours' => 24, 'fall_risk_first_hours' => 2, 'fluid_day_starts' => '08:00',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 09:30');
    }

    public function test_every_login_reads_the_times_and_they_start_as_the_owner_answered(): void
    {
        foreach (['nurse', 'frontdesk', 'pharmacist', 'manager'] as $role) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->getJson(self::URL)->assertOk()->assertExactJson(self::USUAL);
        }
    }

    public function test_only_a_doctor_or_the_admin_changes_them(): void
    {
        $change = ['vitals_hours' => 6];
        foreach (['nurse' => 403, 'frontdesk' => 403, 'pharmacist' => 403, 'manager' => 403, 'doctor' => 200, 'admin' => 200] as $role => $status) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->putJson(self::URL, $change)->assertStatus($status);
        }
        Sanctum::actingAs(User::factory()->create(['role' => 'manager']));
        $this->putJson(self::URL, $change)->assertJsonPath('message', 'Only a doctor or the admin can change the nursing times.');
    }

    public function test_a_change_is_kept_recorded_with_before_and_after_and_whatever_is_left_out_stays(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Rao']));
        $lines = AuditLog::count();
        $saved = $this->putJson(self::URL, ['handover_times' => ['21:00', '09:00'], 'vitals_hours' => 6])->assertOk()->json();
        $this->assertSame(['09:00', '21:00'], $saved['handover_times']);
        $this->assertSame([6, 60, 24], [$saved['vitals_hours'], $saved['handover_opens_minutes'], $saved['fall_risk_hours']]);
        $this->assertSame(['09:00', '21:00'], Setting::find('ipd_nursing')->value['handover_times']);
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame(['setup.nursing_times', 'Changed the nursing times: Handover times 08:00, 20:00 → 09:00, 21:00; Vitals every (hours) 4 → 6'], [$line->action, $line->summary]);
        $this->assertSame('Changed the nursing times', AuditLog::words($line)['action']);

        // The rest kept; saved again as it is, nothing changes and the record says so.
        $this->putJson(self::URL, ['fall_risk_first_hours' => 3])->assertOk()->assertJsonPath('handover_times', ['09:00', '21:00'])->assertJsonPath('vitals_hours', 6);
        $this->putJson(self::URL, $this->getJson(self::URL)->json())->assertOk();
        $this->assertSame('Saved the nursing times with no change', AuditLog::latest('id')->value('summary'));
        $this->assertSame(3, NursingTimes::settings()['fall_risk_first_hours']);
    }

    public function test_times_whose_reminders_would_overlap_and_numbers_out_of_their_range_are_refused(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $refused = fn (array $body, string $key) => $this->putJson(self::URL, $body)->assertStatus(422)->assertJsonValidationErrors($key)->json("errors.{$key}.0");

        $this->assertSame('Give at least one handover time.', $refused(['handover_times' => []], 'handover_times'));
        $this->assertSame('Write each handover time as HH:mm, for example 08:00.', $refused(['handover_times' => ['8:00', '20:00']], 'handover_times'));
        $this->assertSame('8 AM is given twice.', $refused(['handover_times' => ['08:00', '08:00']], 'handover_times'));
        $this->assertSame('The handovers at 8 AM and 10 AM are too close: their reminders would overlap. Keep them at least 3 hours apart.', $refused(['handover_times' => ['08:00', '10:00', '20:00']], 'handover_times'));
        // Around the clock too: 11 PM and 1 AM are two hours apart.
        $this->assertStringContainsString('too close', $refused(['handover_times' => ['01:00', '13:00', '23:00']], 'handover_times'));
        // A longer window makes times that fitted too close.
        $this->assertStringContainsString('Keep them at least 4 hours apart', $refused(['handover_times' => ['08:00', '11:00', '20:00'], 'handover_write_minutes' => 180], 'handover_times'));
        $this->assertSame('The hours between vitals: from 1 to 24.', $refused(['vitals_hours' => 25], 'vitals_hours'));
        $this->assertSame('The minutes after a handover that its note is still written: from 30 to 360.', $refused(['handover_write_minutes' => 29], 'handover_write_minutes'));
        $this->assertSame('The hours between fall-risk scores: a whole number from 1 to 168.', $refused(['fall_risk_hours' => 'daily'], 'fall_risk_hours'));
        // At their edges they are taken, and read back as saved.
        $edges = $this->putJson(self::URL, ['vitals_hours' => 24, 'fall_risk_hours' => 168, 'fall_risk_first_hours' => 48, 'handover_take_urgent_minutes' => 0])->assertOk()->json();
        $this->assertSame([24, 168, 48, 0], [$edges['vitals_hours'], $edges['fall_risk_hours'], $edges['fall_risk_first_hours'], $edges['handover_take_urgent_minutes']]);
        $read = NursingTimes::settings();
        $this->assertSame([24, 168, 48, 0], [$read['vitals_hours'], $read['fall_risk_hours'], $read['fall_risk_first_hours'], $read['handover_take_urgent_minutes']]);
    }

    public function test_the_fluid_day_is_fixed_in_this_release(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->putJson(self::URL, ['fluid_day_starts' => '06:00'])->assertStatus(422)->assertJsonPath('errors.fluid_day_starts.0', 'The fluid day is fixed in this release: it runs from 8 AM to 8 AM.');
        $this->putJson(self::URL, ['fluid_day_starts' => '08:00', 'vitals_hours' => 6])->assertOk()->assertJsonPath('fluid_day_starts', '08:00');
        $this->assertSame('08:00', NursingTimes::settings()['fluid_day_starts']);
    }

    public function test_a_change_applies_at_once(): void
    {
        $nurse = User::factory()->create(['role' => 'nurse']);
        $stay = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => User::factory()->create(['role' => 'doctor'])->id,
            'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => '1', 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $stay->forceFill(['created_at' => '2026-11-28 08:00'])->save();
        $lines = function () use ($nurse) {
            Sanctum::actingAs($nurse);

            return collect($this->getJson('/api/todo')->assertOk()->json('waiting'))->flatMap(fn ($s) => array_column($s['items'], 'key'))->all();
        };

        // At 11:30 AM nothing is written for a handover; moved to noon, its line opens now.
        $this->travelTo('2026-11-29 11:30');
        $this->assertNotContains('handover_write', $lines());
        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->putJson(self::URL, ['handover_times' => ['00:00', '12:00']])->assertOk();
        $this->assertContains('handover_write', $lines());
        $this->assertSame('/ipd?view=ward&show=handover', collect($this->getJson('/api/todo')->json('waiting'))->flatMap(fn ($s) => $s['items'])->firstWhere('key', 'handover_write')['to']);
    }
}
