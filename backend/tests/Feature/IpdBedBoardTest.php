<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Changing beds from the bed board: a patient dragged onto a free bed moves there, and one dropped on another patient
 * swaps beds with them. The board may have been read a while before the drop, so each step says which bed the board
 * showed, and is refused when another screen has moved the patient since.
 */
class IpdBedBoardTest extends TestCase
{
    use RefreshDatabase;

    private User $nurse;

    private User $doctor;

    private Bed $general1;

    private Bed $general2;

    private Bed $icu;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-03-10 09:00:00');
        $this->nurse = User::factory()->create(['role' => 'nurse']);
        Sanctum::actingAs($this->nurse);
        $this->doctor = User::factory()->create(['role' => 'doctor']);
        $this->general1 = Bed::create(['ward' => 'General Ward', 'bed_no' => '1', 'daily_charge' => 800]);
        $this->general2 = Bed::create(['ward' => 'General Ward', 'bed_no' => '2', 'daily_charge' => 800]);
        $this->icu = Bed::create(['ward' => 'ICU', 'bed_no' => '1', 'daily_charge' => 3000]);
    }

    private function admit(?Bed $bed): array
    {
        return $this->postJson('/api/ipd/admissions', [
            'patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed?->id,
            'admitted_at' => now()->format('Y-m-d H:i'), 'reason' => 'Fever for evaluation',
        ])->assertCreated()->json();
    }

    /** The beds of a stay in order, as "bed id: from → to (moved by)". */
    private function history(int $case): array
    {
        return AdmissionBed::joined(AdmissionBed::where('admission_id', $case)->orderBy('from_at')->orderBy('id')->get())
            ->map(fn (AdmissionBed $s) => "{$s->bed_id}: {$s->from_at->format('H:i')} → ".($s->to_at?->format('H:i') ?? 'now').($s->moved_by ? " ({$s->moved_by})" : ''))
            ->values()->all();
    }

    private function bedOf(int $case): ?int
    {
        return Admission::whereKey($case)->value('bed_id');
    }

    public function test_a_move_from_the_board_goes_ahead_while_the_patient_is_where_the_board_showed(): void
    {
        $case = $this->admit($this->general1);
        $this->travel(1)->hours();

        $this->putJson("/api/ipd/admissions/{$case['id']}", ['bed_id' => $this->icu->id, 'bed_from' => $this->general1->id])
            ->assertOk()->assertJsonPath('bed.ward', 'ICU');

        $this->assertSame(["{$this->general1->id}: 09:00 → 10:00 ({$this->nurse->id})", "{$this->icu->id}: 10:00 → now ({$this->nurse->id})"], $this->history($case['id']));
    }

    public function test_a_move_from_the_board_is_refused_when_another_screen_moved_the_patient_first(): void
    {
        $case = $this->admit($this->general1);
        $url = "/api/ipd/admissions/{$case['id']}";
        // The board is read; then the case page moves the patient.
        $this->putJson($url, ['bed_id' => $this->general2->id])->assertOk();

        // The board, still showing the patient in bed 1, sends them to the ICU: refused, and nothing changes.
        $this->putJson($url, ['bed_id' => $this->icu->id, 'bed_from' => $this->general1->id])
            ->assertStatus(422)->assertJsonValidationErrors('bed_id')
            ->assertJsonPath('errors.bed_id.0', 'This patient was moved to another bed on another screen a moment ago. Look at the beds again.');
        $this->assertSame($this->general2->id, $this->bedOf($case['id']));
        $this->assertCount(2, $this->history($case['id']));

        // Read again, the board shows bed 2, and the move goes through.
        $this->putJson($url, ['bed_id' => $this->icu->id, 'bed_from' => $this->general2->id])->assertOk();
        $this->assertSame($this->icu->id, $this->bedOf($case['id']));
    }

    public function test_a_patient_with_no_bed_is_given_one_from_the_board(): void
    {
        $case = $this->admit(null);
        $url = "/api/ipd/admissions/{$case['id']}";

        $this->putJson($url, ['bed_id' => $this->general1->id, 'bed_from' => null])->assertOk();
        $this->assertSame($this->general1->id, $this->bedOf($case['id']));

        // A board still showing them without a bed cannot move them again.
        $this->putJson($url, ['bed_id' => $this->general2->id, 'bed_from' => null])->assertStatus(422)->assertJsonValidationErrors('bed_id');
        $this->assertSame($this->general1->id, $this->bedOf($case['id']));
    }

    public function test_a_board_read_before_a_discharge_cannot_put_a_bed_on_the_closed_case(): void
    {
        $case = $this->admit($this->general1);
        $url = "/api/ipd/admissions/{$case['id']}";
        $this->travel(1)->hours();
        // Discharged on the case page; a board read before still shows the patient in bed 1, and they are dropped in the ICU.
        $this->postJson("{$url}/discharge", ['status' => 'discharged', 'discharged_at' => now()->format('Y-m-d H:i')])->assertOk();
        $history = $this->history($case['id']);

        $this->putJson($url, ['bed_id' => $this->icu->id, 'bed_from' => $this->general1->id])
            ->assertStatus(422)->assertJsonPath('errors.bed_id.0', 'This case has just been closed. Reopen it to change the bed.');
        $this->assertSame($this->general1->id, $this->bedOf($case['id']));
        $this->assertSame($history, $this->history($case['id']));
        $this->assertNull(collect($this->getJson('/api/ipd/beds')->json())->firstWhere('id', $this->icu->id)['current_admission']);

        // Nor is a patient discharged while still waiting for a bed given one.
        $waiting = $this->admit(null);
        $this->postJson("/api/ipd/admissions/{$waiting['id']}/discharge", ['status' => 'discharged', 'discharged_at' => now()->format('Y-m-d H:i')])->assertOk();
        $this->putJson("/api/ipd/admissions/{$waiting['id']}", ['bed_id' => $this->icu->id, 'bed_from' => null])->assertStatus(422)->assertJsonValidationErrors('bed_id');
        $this->assertNull($this->bedOf($waiting['id']));
        $this->assertSame([], $this->history($waiting['id']));
    }

    public function test_a_drop_on_a_bed_switched_off_since_the_board_was_read_says_so_plainly(): void
    {
        $case = $this->admit($this->general1);
        // A free bed may be switched off in Setup while a board still shows it free.
        $this->general2->update(['is_active' => false]);

        $this->putJson("/api/ipd/admissions/{$case['id']}", ['bed_id' => $this->general2->id, 'bed_from' => $this->general1->id])
            ->assertStatus(422)->assertJsonPath('errors.bed_id.0', 'That bed has been switched off in Setup, so no one can be moved into it. Look at the beds again.');
        $this->assertSame($this->general1->id, $this->bedOf($case['id']));
    }

    public function test_two_patients_swap_beds_in_one_step(): void
    {
        $ravi = $this->admit($this->general1);
        $sita = $this->admit($this->icu);
        $this->travel(2)->hours();

        $this->postJson("/api/ipd/admissions/{$ravi['id']}/swap-bed", ['with' => $sita['id'], 'bed_from' => $this->general1->id, 'with_bed_from' => $this->icu->id])
            ->assertOk()->assertJsonCount(2);

        $this->assertSame($this->icu->id, $this->bedOf($ravi['id']));
        $this->assertSame($this->general1->id, $this->bedOf($sita['id']));
        // Both moves at the same moment, each by the nurse who dropped them.
        $this->assertSame(["{$this->general1->id}: 09:00 → 11:00 ({$this->nurse->id})", "{$this->icu->id}: 11:00 → now ({$this->nurse->id})"], $this->history($ravi['id']));
        $this->assertSame(["{$this->icu->id}: 09:00 → 11:00 ({$this->nurse->id})", "{$this->general1->id}: 11:00 → now ({$this->nurse->id})"], $this->history($sita['id']));

        // The board shows each in the other's bed.
        $beds = collect($this->getJson('/api/ipd/beds')->assertOk()->json())->keyBy('id');
        $this->assertSame($ravi['id'], $beds[$this->icu->id]['current_admission']['id']);
        $this->assertSame($sita['id'], $beds[$this->general1->id]['current_admission']['id']);

        // One line in each case's record, naming the other case and both beds.
        $lines = AuditLog::where('action', 'ipd.bed_swapped')->orderBy('id')->pluck('summary')->all();
        $this->assertSame([
            "IPD {$ravi['ipd_no']}: bed swapped with IPD {$sita['ipd_no']}, from General Ward · Bed 1 to ICU · Bed 1",
            "IPD {$sita['ipd_no']}: bed swapped with IPD {$ravi['ipd_no']}, from ICU · Bed 1 to General Ward · Bed 1",
        ], $lines);
    }

    public function test_a_swap_is_refused_when_the_board_was_out_of_date(): void
    {
        $ravi = $this->admit($this->general1);
        $sita = $this->admit($this->icu);
        $swap = fn (array $with) => $this->postJson("/api/ipd/admissions/{$ravi['id']}/swap-bed", $with + ['with' => $sita['id'], 'bed_from' => $this->general1->id, 'with_bed_from' => $this->icu->id]);

        // Sita is moved on her case page after the board was read.
        $this->putJson("/api/ipd/admissions/{$sita['id']}", ['bed_id' => $this->general2->id])->assertOk();
        $swap([])->assertStatus(422)->assertJsonValidationErrors('with')
            ->assertJsonPath('errors.with.0', 'One of these patients was moved to another bed on another screen a moment ago. Look at the beds again.');
        $this->assertSame($this->general1->id, $this->bedOf($ravi['id']));
        $this->assertSame($this->general2->id, $this->bedOf($sita['id']));

        // Sita goes home; a board that still shows her cannot swap with her.
        $this->postJson("/api/ipd/admissions/{$sita['id']}/discharge", ['status' => 'discharged', 'discharged_at' => now()->format('Y-m-d H:i')])->assertOk();
        $swap(['with_bed_from' => $this->general2->id])->assertStatus(422)->assertJsonPath('errors.with.0', "IPD {$sita['ipd_no']} has just been closed. Look at the beds again.");
        $this->assertSame($this->general1->id, $this->bedOf($ravi['id']));
        $this->assertSame(0, AuditLog::where('action', 'ipd.bed_swapped')->count());
    }

    public function test_a_swap_is_refused_when_the_patient_dragged_was_moved_or_has_left(): void
    {
        $ravi = $this->admit($this->general1);
        $sita = $this->admit($this->icu);
        $swap = fn (int $from) => $this->postJson("/api/ipd/admissions/{$ravi['id']}/swap-bed", ['with' => $sita['id'], 'bed_from' => $from, 'with_bed_from' => $this->icu->id]);

        // Ravi, the one dragged, was moved on his case page after the board was read.
        $this->putJson("/api/ipd/admissions/{$ravi['id']}", ['bed_id' => $this->general2->id])->assertOk();
        $swap($this->general1->id)->assertStatus(422)
            ->assertJsonPath('errors.with.0', 'One of these patients was moved to another bed on another screen a moment ago. Look at the beds again.');

        // Then he went home.
        $this->postJson("/api/ipd/admissions/{$ravi['id']}/discharge", ['status' => 'discharged', 'discharged_at' => now()->format('Y-m-d H:i')])->assertOk();
        $swap($this->general2->id)->assertStatus(422)->assertJsonPath('errors.with.0', "IPD {$ravi['ipd_no']} has just been closed. Look at the beds again.");
        $this->assertSame($this->icu->id, $this->bedOf($sita['id']));
        $this->assertSame(0, AuditLog::where('action', 'ipd.bed_swapped')->count());
    }

    public function test_a_swap_with_the_same_patient_or_into_a_switched_off_bed_is_refused(): void
    {
        $ravi = $this->admit($this->general1);
        $sita = $this->admit($this->icu);
        $url = "/api/ipd/admissions/{$ravi['id']}/swap-bed";

        $this->postJson($url, ['with' => $ravi['id'], 'bed_from' => $this->general1->id, 'with_bed_from' => $this->general1->id])->assertStatus(422)->assertJsonValidationErrors('with');
        $this->postJson($url, ['with' => 999999, 'bed_from' => $this->general1->id, 'with_bed_from' => $this->icu->id])->assertNotFound();

        // The ICU bed is switched off while Sita is still in it (Setup refuses that now; older data may hold it): she may
        // leave it, but Ravi is not put into it.
        $this->icu->update(['is_active' => false]);
        $this->postJson($url, ['with' => $sita['id'], 'bed_from' => $this->general1->id, 'with_bed_from' => $this->icu->id])
            ->assertStatus(422)->assertJsonPath('errors.with.0', 'ICU · Bed 1 is switched off in Setup, so no one can be moved into it.');
        $this->assertSame($this->general1->id, $this->bedOf($ravi['id']));
        $this->assertSame($this->icu->id, $this->bedOf($sita['id']));
        $this->putJson("/api/ipd/admissions/{$sita['id']}", ['bed_id' => $this->general2->id, 'bed_from' => $this->icu->id])->assertOk();
    }

    public function test_only_those_who_work_in_ipd_may_swap_beds(): void
    {
        $ravi = $this->admit($this->general1);
        $sita = $this->admit($this->icu);
        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));

        $this->postJson("/api/ipd/admissions/{$ravi['id']}/swap-bed", ['with' => $sita['id'], 'bed_from' => $this->general1->id, 'with_bed_from' => $this->icu->id])->assertForbidden();
        $this->assertSame($this->general1->id, $this->bedOf($ravi['id']));
    }

    public function test_a_swap_charges_each_patient_for_the_bed_they_were_in_until_then(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->travelTo('2026-03-10 08:59:00');
        $this->putJson('/api/ipd/bed-charging', ['auto' => true])->assertOk();
        Sanctum::actingAs($this->nurse);
        $this->travelTo('2026-03-10 09:00:00');
        $ravi = $this->admit($this->general1);
        $sita = $this->admit($this->icu);

        // Day 2 has begun (24 hours after admission) in the old beds; the swap comes after it.
        $this->travelTo('2026-03-11 15:00:00');
        $this->postJson("/api/ipd/admissions/{$ravi['id']}/swap-bed", ['with' => $sita['id'], 'bed_from' => $this->general1->id, 'with_bed_from' => $this->icu->id])->assertOk();
        // Day 3 begins in the new beds.
        $this->travelTo('2026-03-12 10:00:00');

        $lines = fn (array $case) => collect($this->getJson("/api/ipd/admissions/{$case['id']}")->assertOk()->json('charges'))
            ->where('source_type', 'bed')->mapWithKeys(fn ($c) => [$c['source_id'] => $c['amount']])->all();
        $this->assertEquals([1 => 800, 2 => 800, 3 => 3000], $lines($ravi));
        $this->assertEquals([1 => 3000, 2 => 3000, 3 => 800], $lines($sita));
    }
}
