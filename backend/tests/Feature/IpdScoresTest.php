<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionDose;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionScore;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\PatientHealthItem;
use App\Models\User;
use App\Support\BedCharges;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Schema;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The fall-risk score (Morse): all six answers asked, none taken for granted; the total and the band worked out by the
 * server, as the booklet bands them; filed under what made it due, never asked of the nurse; the hints shown, never
 * ticked; a score made by mistake removed by its maker the same day while the patient is admitted; and the High pill's
 * data on the case and the IPD list, read so that a database not given the scores yet loses only the pill. Made-up
 * staff and patients throughout.
 */
class IpdScoresTest extends TestCase
{
    use RefreshDatabase;

    /** The answers of a Low score (15: a secondary diagnosis). */
    private const LOW = ['falls' => 'no', 'secondary' => 'yes', 'aid' => 'none', 'iv' => 'no', 'gait' => 'normal', 'mental' => 'oriented'];

    private User $doctor;

    private User $nurse;

    private Admission $stay;

    private string $url;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 09:30');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Rao']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800]);
        $this->stay = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-29 08:00', 'status' => 'admitted']);
        $this->stay->forceFill(['created_at' => '2026-11-29 08:00'])->save();
        AdmissionBed::create(['admission_id' => $this->stay->id, 'bed_id' => $bed->id, 'ward' => 'General Ward', 'bed_no' => '3', 'from_at' => '2026-11-29 08:00']);
        $this->url = "/api/ipd/admissions/{$this->stay->id}/chart/scores";
    }

    private function scoreNow(array $answers, ?User $as = null, array $more = []): array
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return $this->postJson($this->url, ['answers' => $answers] + $more)->assertCreated()->json();
    }

    public function test_the_scale_is_the_booklets_and_a_stay_with_no_score_is_due_since_its_admission(): void
    {
        Sanctum::actingAs($this->nurse);
        $scores = $this->getJson($this->url)->assertOk()->json();
        $this->assertSame(['scale', 'scores', 'hints', 'confirm_no', 'due', 'open', 'now'], array_keys($scores));
        $this->assertSame(['falls', 'secondary', 'aid', 'iv', 'gait', 'mental'], array_column($scores['scale']['items'], 'key'));
        $this->assertSame([['key' => 'furniture', 'label' => 'Furniture', 'points' => 30], ['key' => 'crutches', 'label' => 'Crutches/Cane/Walker', 'points' => 15], ['key' => 'none', 'label' => 'None / Bedrest / Wheel Chair', 'points' => 0]], $scores['scale']['items'][2]['answers']);
        $this->assertSame([['key' => 'low', 'from' => 0, 'to' => 24, 'label' => 'Low Risk'], ['key' => 'moderate', 'from' => 25, 'to' => 44, 'label' => 'Moderate Risk'], ['key' => 'high', 'from' => 45, 'to' => null, 'label' => 'High Risk']], $scores['scale']['bands']);
        $this->assertSame([[], true, '2026-11-29 09:30'], [$scores['scores'], $scores['open'], $scores['now']]);
        // The first score is asked from the admission itself; the To do line waits for its two hours.
        $this->assertSame(['why' => 'Not assessed since admission at 8:00 AM', 'occasion' => 'admission'], $scores['due']);
    }

    public function test_all_six_answers_are_needed_and_none_is_taken_for_granted(): void
    {
        Sanctum::actingAs($this->nurse);
        $this->postJson($this->url, [])->assertStatus(422)->assertJsonValidationErrors(['answers.falls', 'answers.secondary', 'answers.aid', 'answers.iv', 'answers.gait', 'answers.mental']);
        $this->assertSame(['Answer History of Falls.'], $this->postJson($this->url, ['answers' => ['falls' => ''] + self::LOW])->assertStatus(422)->json('errors')['answers.falls']);
        $this->assertSame(['Choose one of the answers for Ambulatory Aid.'], $this->postJson($this->url, ['answers' => ['aid' => 'stick'] + self::LOW])->assertStatus(422)->json('errors')['answers.aid']);
        // The time and the remarks are refused together with the answers.
        $this->postJson($this->url, ['answers' => ['mental' => 'unsure'] + self::LOW, 'scored_at' => '2026-11-29 07:59', 'remarks' => str_repeat('x', 256)])->assertStatus(422)
            ->assertJsonValidationErrors(['answers.mental', 'scored_at', 'remarks'])->assertJsonPath('errors.scored_at.0', 'The time cannot be before the patient was admitted.');
        $this->postJson($this->url, ['answers' => self::LOW, 'scored_at' => '2026-11-29 09:36'])->assertStatus(422)->assertJsonPath('errors.scored_at.0', 'The time cannot be in the future.');
        $this->assertSame(0, AdmissionScore::count());
    }

    public function test_the_server_totals_and_bands_each_score_as_the_booklet_does(): void
    {
        $cases = [
            // 15 + 0 + 0 + 0 + 10 + 0 = 25: Moderate from 25; 24 cannot be scored, so 20 + 0 stays Low.
            [['iv' => 'yes', 'secondary' => 'no'] + self::LOW, 20, 'low'],
            [['gait' => 'weak'] + self::LOW, 25, 'moderate'],
            [['iv' => 'yes', 'gait' => 'weak'] + self::LOW, 45, 'high'],
            [['iv' => 'yes', 'gait' => 'weak', 'secondary' => 'no'] + self::LOW, 30, 'moderate'],
            [['falls' => 'yes', 'iv' => 'yes', 'secondary' => 'no'] + self::LOW, 45, 'high'],
            [['aid' => 'crutches', 'gait' => 'weak', 'secondary' => 'no', 'mental' => 'forgets'] + self::LOW, 40, 'moderate'],
            [['aid' => 'furniture', 'mental' => 'forgets', 'secondary' => 'no'] + self::LOW, 45, 'high'],
            [['falls' => 'yes', 'secondary' => 'yes', 'aid' => 'furniture', 'iv' => 'yes', 'gait' => 'impaired', 'mental' => 'forgets'], 125, 'high'],
        ];
        foreach ($cases as $i => [$answers, $total, $band]) {
            $this->travelTo('2026-11-29 09:'.str_pad((string) (31 + $i), 2, '0', STR_PAD_LEFT));
            $latest = $this->scoreNow($answers)['scores'][0];
            $this->assertSame([$total, $band], [$latest['total'], $latest['band']], json_encode($answers));
        }
        // What is stored is what was answered, item by item with its points, never re-scored: and only the six.
        $stored = AdmissionScore::latest('id')->first();
        $this->assertSame([['key' => 'falls', 'answer' => 'yes', 'points' => 25], ['key' => 'secondary', 'answer' => 'yes', 'points' => 15]], array_slice($stored->items, 0, 2));
        $this->assertCount(6, $stored->items);
        // Each score is one line in the record of changes, in the label's words, naming the case and never the remarks.
        $lines = AuditLog::count();
        $this->scoreNow(self::LOW, more: ['remarks' => 'Sample private remark']);
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame('Scored the fall risk (Morse)', AuditLog::words($line)['action']);
        $this->assertStringNotContainsString('private', (string) $line->summary);
    }

    public function test_the_band_edges_24_and_25_and_44_and_45(): void
    {
        // Every answer is a multiple of five, so 24 and 44 are never scored; the bands still say where they would fall.
        $this->assertSame(['low', 'moderate', 'moderate', 'high'], [AdmissionScore::bandOf(24), AdmissionScore::bandOf(25), AdmissionScore::bandOf(44), AdmissionScore::bandOf(45)]);
        $this->assertSame([25, 'moderate'], [$this->scoreNow(['falls' => 'yes', 'secondary' => 'no'] + self::LOW)['scores'][0]['total'], AdmissionScore::latest('id')->value('band')]);
    }

    public function test_the_occasion_is_filled_in_by_the_server_from_what_made_the_score_due(): void
    {
        $occasion = fn () => AdmissionScore::latest('id')->value('occasion');
        $this->scoreNow(self::LOW);
        $this->assertSame('admission', $occasion());
        // Nothing due an hour later: "other". The next day: daily.
        $this->travelTo('2026-11-29 10:30');
        $this->scoreNow(self::LOW);
        $this->assertSame('other', $occasion());
        $this->travelTo('2026-11-30 10:30');
        $this->scoreNow(self::LOW);
        $this->assertSame('daily', $occasion());
        // A bed move, an operation note and a fall since the last score.
        $this->travelTo('2026-11-30 11:00');
        BedCharges::moveTo($this->stay, Bed::create(['ward' => 'ICU', 'bed_no' => '2', 'daily_charge' => 2000])->id, Carbon::parse('2026-11-30 11:00'));
        $this->scoreNow(self::LOW);
        $this->assertSame('moved', $occasion());
        $this->travelTo('2026-11-30 13:00');
        AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'ot', 'noted_at' => '2026-11-30 12:00', 'body' => 'Sample operation.', 'created_by' => $this->doctor->id]);
        $this->scoreNow(self::LOW);
        $this->assertSame('operation', $occasion());
        $this->travelTo('2026-11-30 15:00');
        $note = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 15:00', 'body' => 'Found on the floor.', 'created_by' => $this->nurse->id]);
        $note->forceFill(['fell_at' => '2026-11-30 14:40'])->save();
        Sanctum::actingAs($this->nurse);
        $this->assertSame(['why' => 'Due again: fell at 2:40 PM', 'occasion' => 'fall'], $this->getJson($this->url)->json('due'));
        $this->scoreNow(['falls' => 'yes'] + self::LOW);
        $this->assertSame('fall', $occasion());
        $this->assertNull($this->getJson($this->url)->json('due'));
        // Reopened after a discharge: assessed afresh.
        $this->stay->update(['reopened_at' => '2026-11-30 16:00']);
        $this->travelTo('2026-11-30 16:10');
        $this->scoreNow(self::LOW);
        $this->assertSame('reopened', $occasion());
        // An occasion sent by the page is not read.
        $this->travelTo('2026-11-30 16:20');
        $this->scoreNow(self::LOW, more: ['occasion' => 'admission']);
        $this->assertSame('other', $occasion());
    }

    public function test_the_hints_are_shown_never_ticked_and_no_is_asked_once_after_a_fall_or_while_a_bottle_runs(): void
    {
        Sanctum::actingAs($this->nurse);
        $none = $this->getJson($this->url)->json();
        $this->assertSame([[], []], [$none['hints'], $none['confirm_no']]);

        $note = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 09:00', 'body' => 'Found on the floor.', 'created_by' => $this->nurse->id]);
        $note->forceFill(['fell_at' => '2026-11-29 08:40'])->save();
        $order = AdmissionOrder::create(['admission_id' => $this->stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-29 08:30', 'ordered_by' => $this->doctor->id, 'infusion' => 'fluid']);
        AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-29 09:00', 'status' => 'given', 'given_by' => $this->nurse->id]);
        PatientHealthItem::create(['patient_id' => $this->stay->patient_id, 'kind' => 'condition', 'title' => 'Sample hypertension', 'is_active' => true]);
        PatientHealthItem::create(['patient_id' => $this->stay->patient_id, 'kind' => 'condition', 'title' => 'Sample old fracture', 'is_active' => false]);
        $this->scoreNow(['falls' => 'yes'] + self::LOW);

        $scores = $this->getJson($this->url)->json();
        $this->assertSame([
            'falls' => 'Fell at 8:40 AM (a nursing note) · last score: Yes',
            'secondary' => '1 ongoing condition on the health summary',
            'iv' => 'Recorded running: Sample saline 500 ml, started 9:00 AM',
        ], $scores['hints']);
        $this->assertSame([
            'falls' => 'A fall was recorded at 8:40 AM on 29 Nov. Answer No?',
            'iv' => 'A bottle is recorded as running (Sample saline 500 ml, started at 9:00 AM on 29 Nov). Answer No?',
        ], $scores['confirm_no']);
        // Only those who may read the health summary are told of its conditions: not a desk login given the chart.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk', 'permissions' => ['canChartIpd' => true]]));
        $this->assertArrayNotHasKey('secondary', $this->getJson($this->url)->assertOk()->json('hints'));
        // A finished bottle is no longer running: its hint and question go.
        AdmissionDose::query()->update(['ended_at' => '2026-11-29 09:20']);
        Sanctum::actingAs($this->nurse);
        $this->assertArrayNotHasKey('iv', $this->getJson($this->url)->json('confirm_no'));
    }

    public function test_those_who_chart_score_those_who_read_the_chart_look_and_a_closed_stay_takes_none(): void
    {
        foreach (['nurse' => 201, 'doctor' => 201, 'admin' => 201, 'manager' => 403, 'frontdesk' => 403, 'lab_tech' => 403] as $role => $status) {
            $this->travelTo('2026-11-29 09:30');
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->postJson($this->url, ['answers' => self::LOW])->assertStatus($status);
        }
        foreach (['nurse' => 200, 'manager' => 200, 'lab_tech' => 200, 'frontdesk' => 403, 'pharmacist' => 403] as $role => $status) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->getJson($this->url)->assertStatus($status);
        }
        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-29 09:30']);
        Sanctum::actingAs($this->nurse);
        $this->postJson($this->url, ['answers' => self::LOW])->assertStatus(422)->assertJsonValidationErrors('admission');
        $closed = $this->getJson($this->url)->assertOk()->json();
        $this->assertSame([false, null, 3], [$closed['open'], $closed['due'], count($closed['scores'])]);
        $this->assertSame([false, false, false], array_column($closed['scores'], 'removable'));
    }

    public function test_a_score_made_by_mistake_is_removed_by_its_maker_the_same_day_while_the_patient_is_admitted(): void
    {
        $mine = $this->scoreNow(['iv' => 'yes', 'gait' => 'weak'] + self::LOW)['scores'][0];
        $this->assertTrue($mine['removable']);
        $other = User::factory()->create(['role' => 'nurse']);
        Sanctum::actingAs($other);
        $this->assertFalse($this->getJson($this->url)->json('scores.0.removable'));
        $this->deleteJson("{$this->url}/{$mine['id']}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'An entry can be removed only on the day it was made, by the person who made it.');

        Sanctum::actingAs($this->nurse);
        $lines = AuditLog::count();
        $this->deleteJson("{$this->url}/{$mine['id']}")->assertOk()->assertJsonPath('scores', []);
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame(['ipd.score_removed', "IPD {$this->stay->ipd_no}: Removed a fall-risk score · 29 Nov 9:30 AM · 45, High Risk"], [$line->action, $line->summary]);
        // Removed twice (two tabs, or a reply lost and sent again): said, never "not found".
        $this->deleteJson("{$this->url}/{$mine['id']}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This score has already been removed.');

        // Yesterday's, or one after the discharge, stays.
        $old = $this->scoreNow(self::LOW)['scores'][0];
        $this->travelTo('2026-11-30 00:05');
        $this->deleteJson("{$this->url}/{$old['id']}")->assertStatus(422)->assertJsonValidationErrors('entry');
        $today = $this->scoreNow(self::LOW)['scores'][0];
        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 00:10']);
        $this->deleteJson("{$this->url}/{$today['id']}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This patient is no longer admitted, so nothing on the chart can be removed.');
        $this->assertSame(2, AdmissionScore::count());
    }

    public function test_the_high_pills_data_is_on_the_case_and_the_list_and_never_read_as_low_when_there_is_none(): void
    {
        Sanctum::actingAs($this->nurse);
        $case = "/api/ipd/admissions/{$this->stay->id}";
        $this->assertNull($this->getJson($case)->assertOk()->json('fall_risk'));
        $this->assertArrayHasKey('fall_risk', $this->getJson('/api/ipd/admissions')->assertOk()->json('0'));
        $this->assertNull($this->getJson('/api/ipd/admissions')->json('0.fall_risk'));

        $this->scoreNow(['iv' => 'yes', 'gait' => 'weak'] + self::LOW);
        $this->travelTo('2026-11-29 09:40');
        $this->scoreNow(self::LOW);
        // The latest counts: Low now, though High before.
        $this->assertSame(['band' => 'low', 'total' => 15, 'scored_at' => '2026-11-29 09:40'], $this->getJson($case)->json('fall_risk'));
        $this->assertSame(['band' => 'low', 'total' => 15, 'scored_at' => '2026-11-29 09:40'], $this->getJson('/api/ipd/admissions')->json('0.fall_risk'));
        // Sent for a closed case too: the screens show the pill only while the patient is admitted.
        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-29 09:45']);
        $this->assertSame('low', $this->getJson($case)->json('fall_risk.band'));
    }

    public function test_with_the_scores_not_there_yet_the_case_the_list_and_the_ward_still_answer_without_the_pill(): void
    {
        $this->scoreNow(['iv' => 'yes', 'gait' => 'weak'] + self::LOW);
        Exceptions::fake();
        Schema::drop('admission_scores');

        Sanctum::actingAs($this->nurse);
        $case = $this->getJson("/api/ipd/admissions/{$this->stay->id}")->assertOk()->json();
        $this->assertArrayNotHasKey('fall_risk', $case);
        $this->assertSame($this->stay->ipd_no, $case['ipd_no']);
        $this->assertArrayNotHasKey('fall_risk', $this->getJson('/api/ipd/admissions')->assertOk()->json('0'));
        $this->assertTrue($this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.nursing.failed.fall_risk'));
        // A money write still answers with the case, its money saved.
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $paid = $this->postJson("/api/ipd/admissions/{$this->stay->id}/payments", ['type' => 'advance', 'amount' => 500, 'mode' => 'cash'])->assertSuccessful()->json();
        $this->assertSame([500.0, false], [(float) $paid['paid'], array_key_exists('fall_risk', $paid)]);
        Exceptions::assertReported(QueryException::class);
    }
}
