<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionNote;
use App\Models\AuditLog;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The handovers as the nursing chart's groundwork left them: the four handover addresses of IpdRecordsController
 * (give, take back, take, take back a Taken) each answer "Not built yet", record nothing and leave the note unmarked.
 * The notes' and handover's own part of the nursing chart deletes this file when it fills them; no other part edits
 * it. Made-up staff, patients and notes.
 */
class NursingHandoverNotBuiltYetTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_handover_addresses_answer_not_built_yet_and_record_nothing(): void
    {
        $this->travelTo('2026-11-29 07:55');
        $giver = User::factory()->create(['role' => 'nurse']);
        $stay = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => User::factory()->create(['role' => 'doctor'])->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $note = AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 07:50', 'body' => 'Sample handover: settled overnight.', 'created_by' => $giver->id]);
        $taker = User::factory()->create(['role' => 'nurse']);
        $address = "/api/ipd/admissions/{$stay->id}/notes/{$note->id}";
        $lines = AuditLog::count();

        foreach ([
            [$giver, 'POST', "{$address}/handover", []],
            [$giver, 'DELETE', "{$address}/handover", []],
            [$taker, 'POST', "{$address}/taken", ['mark' => $note->fingerprint()]],
            [$taker, 'DELETE', "{$address}/taken", []],
        ] as [$who, $method, $to, $body]) {
            Sanctum::actingAs($who);
            $this->json($method, $to, $body)->assertStatus(501)->assertExactJson(['message' => 'Not built yet.']);
        }
        $this->assertSame($lines, AuditLog::count());
        $this->assertSame([null, null, null], [$note->fresh()->handover_for, $note->fresh()->taken_by, $note->fresh()->taken_at]);
    }
}
