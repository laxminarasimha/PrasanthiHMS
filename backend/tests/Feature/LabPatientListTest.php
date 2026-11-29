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
}
