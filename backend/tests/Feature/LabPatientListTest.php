<?php

namespace Tests\Feature;

use App\Models\LabTest;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The lab opened for one patient (from the front desk's "Lab tests and results"): that patient's orders on every day,
 * as the lab's own list shows them, and never another patient's.
 */
class LabPatientListTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_lab_list_for_one_patient_holds_only_their_orders_on_every_day(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $test = LabTest::create(['name' => 'CBP', 'price' => 300]);
        $test->parameters()->create(['name' => 'Haemoglobin']);
        $ours = Patient::factory()->create(['name' => 'Sample Lab Patient']);
        $other = Patient::factory()->create(['name' => 'Sample Other Patient']);

        $this->travelTo(now()->subDays(5));
        $earlier = $this->postJson('/api/lab/orders', ['patient_id' => $ours->id, 'test_ids' => [$test->id]])->assertCreated()->json('id');
        $this->travelBack();
        $today = $this->postJson('/api/lab/orders', ['patient_id' => $ours->id, 'test_ids' => [$test->id]])->assertCreated()->json('id');
        $this->postJson('/api/lab/orders', ['patient_id' => $other->id, 'test_ids' => [$test->id]])->assertCreated();

        $list = $this->getJson("/api/lab/orders?patient_id={$ours->id}&list=1")->assertOk()->json();
        $this->assertSame([$today, $earlier], array_column($list, 'id'));
        // As the lab's list shows an order: whose it is, its tests and its bill.
        $this->assertSame([$ours->id, $ours->id], array_map(fn (array $o) => $o['patient']['id'], $list));
        $this->assertArrayHasKey('bill', $list[0]);

        // Without "list", the visit pad's history of the same patient is as it was.
        $history = $this->getJson("/api/lab/orders?patient_id={$ours->id}")->assertOk()->json();
        $this->assertSame([$today, $earlier], array_column($history, 'id'));
        $this->assertArrayHasKey('results', $history[0]['items'][0]);
    }

    public function test_reports_are_found_between_two_days_with_or_without_a_name(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $test = LabTest::create(['name' => 'CBP', 'price' => 300]);
        $test->parameters()->create(['name' => 'Haemoglobin']);
        $one = Patient::factory()->create(['name' => 'Sample Range One']);
        $two = Patient::factory()->create(['name' => 'Sample Range Two']);
        $order = fn (Patient $p, string $day) => \App\Models\LabOrder::whereKey($this->postJson('/api/lab/orders', ['patient_id' => $p->id, 'test_ids' => [$test->id]])->assertCreated()->json('id'))->update(['ordered_at' => "{$day} 09:00:00"]);
        $order($one, '2026-11-05');
        $order($two, '2026-11-12');
        $order($one, '2026-11-25');

        // Both ends of the range are counted, to the last minute of the last day.
        $this->getJson('/api/lab/orders?from=2026-11-05&to=2026-11-12')->assertOk()->assertJsonCount(2);
        $this->getJson('/api/lab/orders?from=2026-11-06&to=2026-11-30')->assertOk()->assertJsonCount(2);
        // Narrowed by a name inside the range; a name alone still looks on every day.
        $this->getJson('/api/lab/orders?from=2026-11-01&to=2026-11-20&q=Range One')->assertOk()->assertJsonCount(1)->assertJsonPath('0.patient.name', 'Sample Range One');
        $this->getJson('/api/lab/orders?q=Range One')->assertOk()->assertJsonCount(2);
        // Half a range, or one that ends before it starts, is refused.
        $this->getJson('/api/lab/orders?from=2026-11-05')->assertStatus(422);
        $this->getJson('/api/lab/orders?from=2026-11-12&to=2026-11-05')->assertStatus(422);
    }
}
