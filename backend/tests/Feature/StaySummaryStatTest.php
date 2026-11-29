<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionOrder;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * What the discharge summary is offered from the medicine chart once a STAT was ordered: it says the day and whether
 * the one dose was given, and a STAT is never offered as a medicine to go home with. An order written before the chart
 * had the STAT mark, which only says "stat" in words, reads as it always did. Made-up staff, patients and medicines.
 */
class StaySummaryStatTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_stat_says_its_day_and_whether_its_one_dose_was_given_and_is_never_offered_to_go_home_with(): void
    {
        $this->travelTo('2026-11-24 10:00');
        $doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
        $case = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'admitted_at' => '2026-11-24 08:00', 'status' => 'admitted']);
        $url = "/api/ipd/admissions/{$case->id}";
        // Written before the chart had the STAT mark: only the word says "stat".
        AdmissionOrder::create(['admission_id' => $case->id, 'kind' => 'medicine', 'title' => 'Inj Sample Ondansetron', 'dose' => '4 mg', 'route' => 'IV', 'frequency' => 'Stat', 'started_at' => '2026-11-24 09:30', 'ordered_by' => $doctor->id]);

        Sanctum::actingAs($doctor);
        $write = fn (array $body) => (int) collect($this->postJson("{$url}/chart/orders", $body + ['kind' => 'medicine'])->assertCreated()->json('orders'))->max('id');
        $given = $write(['title' => 'Inj Sample Adrenaline', 'dose' => '0.5 mg', 'route' => 'IM', 'stat' => true, 'slots' => []]);
        $held = $write(['title' => 'Inj Sample Avil', 'dose' => '1 amp', 'route' => 'IV', 'frequency' => 'STAT', 'stat' => true, 'slots' => []]);
        // A page not refreshed still writes a plain "Stat", which is now a real STAT.
        $none = $write(['title' => 'Inj Sample Hydrocortisone', 'dose' => '100 mg', 'route' => 'IV', 'frequency' => 'Stat']);
        $write(['title' => 'Inj Sample Ceftriaxone', 'dose' => '1 g', 'route' => 'IV', 'frequency' => 'BD']);

        Sanctum::actingAs($nurse);
        $this->postJson("{$url}/chart/orders/{$given}/doses", ['status' => 'given', 'slot' => 'STAT'])->assertCreated();
        $this->travelTo('2026-11-24 10:10');
        $this->postJson("{$url}/chart/orders/{$held}/doses", ['status' => 'held', 'slot' => 'STAT', 'remarks' => 'Not available on the ward'])->assertCreated();

        // Stopped the next day, a STAT still says the day it was ordered and whether it was given.
        $this->travelTo('2026-11-25 09:00');
        Sanctum::actingAs($doctor);
        $this->postJson("{$url}/chart/orders/{$none}/stop")->assertOk();
        $offer = $this->getJson("{$url}/summary/from-stay")->assertOk()->json();
        $this->assertSame(implode("\n", [
            'Inj Sample Ondansetron 4 mg IV Stat (from 24 Nov)',
            'Inj Sample Adrenaline 0.5 mg IM STAT (24 Nov, once)',
            'Inj Sample Avil 1 amp IV STAT (24 Nov, STAT, no dose recorded)',
            'Inj Sample Hydrocortisone 100 mg IV Stat (24 Nov, STAT, no dose recorded)',
            'Inj Sample Ceftriaxone 1 g IV BD (from 24 Nov)',
        ]), $offer['treatment_given']);
        // To go home with: what still runs, never a STAT. The older order is offered as it always was.
        $this->assertSame([
            ['medicine' => 'Inj Sample Ondansetron', 'dose' => '4 mg', 'frequency' => 'Stat', 'timing' => null, 'duration' => null, 'instructions' => null],
            ['medicine' => 'Inj Sample Ceftriaxone', 'dose' => '1 g', 'frequency' => 'BD', 'timing' => null, 'duration' => null, 'instructions' => null],
        ], $offer['medicines']);

        // Someone who may not see the chart is still offered none of it.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("{$url}/summary/from-stay")->assertOk()->assertJsonPath('treatment_given', '')->assertJsonPath('medicines', []);
    }
}
