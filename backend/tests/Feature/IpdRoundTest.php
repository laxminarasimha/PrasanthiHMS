<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * A round at the bedside: observations, pain and intake and output in one entry, at the server's time; what it
 * refuses; the repeat question only for the same figures; its removal, all of its entries or none; and how the chart
 * and the TPR read give it back by fluid day. Made-up staff, patients and figures throughout.
 */
class IpdRoundTest extends TestCase
{
    use RefreshDatabase;

    private User $doctor;

    private User $nurse;

    private User $other;

    private Admission $stay;

    private string $url;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-30 10:00:40');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        $this->other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
        $this->stay = Admission::create([
            'patient_id' => Patient::factory()->create(['name' => 'Sample Patient', 'date_of_birth' => '1980-05-01'])->id, 'doctor_id' => $this->doctor->id,
            'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-29 14:00', 'status' => 'admitted',
        ]);
        $this->url = "/api/ipd/admissions/{$this->stay->id}/chart";
        Sanctum::actingAs($this->nurse);
    }

    private function round(array $body, ?User $as = null): TestResponse
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return $this->postJson("{$this->url}/round", $body);
    }

    private function remove(?int $vital, array $fluids, ?User $as = null): TestResponse
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return $this->deleteJson("{$this->url}/rounds", ['vital_id' => $vital, 'fluid_ids' => $fluids]);
    }

    /** @return list<array<string, mixed>> every row of the TPR chart of the chart's answer, oldest first */
    private function rowsOf(array $answer): array
    {
        return collect($answer['days'] ?? $answer['rounds']['days'])->flatMap(fn (array $day) => $day['rows'])->values()->all();
    }

    // ---- Writing a round ----

    public function test_a_round_saves_its_readings_pain_and_intake_and_output_in_one_entry_at_the_servers_time(): void
    {
        $chart = $this->round([
            'bp_systolic' => 120, 'bp_diastolic' => 80, 'pulse' => 84, 'resp_rate' => 18, 'temperature_f' => 99.1, 'spo2' => 98,
            'pain_scale' => 'nrs', 'pain_score' => 3, 'notes' => 'Sample: comfortable, sleeping well',
            'fluids' => [['direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500], ['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 200], ['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350]],
        ])->assertCreated()->json();

        // The server's own time, to the minute: never the time a form was opened, nor the phone's.
        $vital = AdmissionVital::sole();
        $this->assertSame(['2026-11-30 10:00', 'nrs', 3, $this->nurse->id, 'Sample: comfortable, sleeping well'], [$vital->recorded_at->format('Y-m-d H:i'), $vital->pain_scale, $vital->pain_score, $vital->recorded_by, $vital->notes]);
        $fluids = AdmissionFluid::orderBy('id')->get();
        $this->assertSame([[$vital->id, '2026-11-30 10:00', $this->nurse->id, null]], $fluids->map(fn (AdmissionFluid $f) => [$f->admission_vital_id, $f->recorded_at->format('Y-m-d H:i'), $f->recorded_by, $f->notes])->unique()->values()->all());
        $this->assertSame([500, 200, 350], $fluids->pluck('amount_ml')->all());

        // Answered with the whole chart, the round on its row.
        $this->assertSame(['open', 'vitals', 'orders', 'fluids', 'fluid_days', 'fluid_kinds', 'round_times', 'mar', 'now', 'counts', 'rounds', 'pain_scale_for_age'], array_keys($chart));
        $row = $this->rowsOf($chart)[0];
        $this->assertSame(['2026-11-30 10:00', $vital->id, '120/80', 84, 18, 99.1, 98], [$row['at'], $row['vital_id'], $row['bp'], $row['pulse'], $row['resp_rate'], $row['temperature_f'], $row['spo2']]);
        $this->assertSame(['iv' => 500, 'oral_rt' => 200, 'output' => 350], $row['io']);
        $this->assertSame([['scale' => 'nrs', 'score' => 3], 'Sample: comfortable, sleeping well', [['id' => $this->nurse->id, 'name' => 'Sample Nurse A']], false, true], [$row['pain'], $row['notes'], $row['by'], $row['late'], $row['removable']]);
        $this->assertSame(['vitals' => 1, 'fluids' => 3], $chart['counts']);

        // The record names the round, as its label says.
        $line = AuditLog::latest('id')->first();
        $this->assertSame('change', $line->action);
        $this->assertStringStartsWith('Charted a round: observations, intake and output', $line->summary);
    }

    public function test_a_round_is_charted_by_those_who_chart_while_the_patient_is_admitted(): void
    {
        $body = ['pulse' => 84];
        $this->round($body, User::factory()->create(['role' => 'frontdesk']))->assertForbidden();
        $this->round($body, User::factory()->create(['role' => 'pharmacist']))->assertForbidden();
        // A doctor charts too.
        $this->round(['pulse' => 90], $this->doctor)->assertCreated();
        // Reading the rounds is for those who may read the chart.
        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech']));
        $this->getJson("{$this->url}/rounds")->assertOk();
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("{$this->url}/rounds")->assertForbidden();

        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 10:00']);
        $this->round($body)->assertStatus(422)->assertJsonValidationErrors('admission');
        $this->assertSame(1, AdmissionVital::count());
    }

    public function test_what_a_round_refuses_and_that_it_saves_all_or_nothing(): void
    {
        $this->round([])->assertStatus(422)->assertJsonPath('errors.readings.0', 'Enter at least one reading, a pain score, or an amount in or out.');
        $this->round(['bp_systolic' => 120])->assertStatus(422)->assertJsonPath('errors.bp_diastolic.0', 'Enter both blood pressure values.');
        $this->round(['pulse' => 300])->assertStatus(422)->assertJsonValidationErrors('pulse');
        $this->round(['temperature_f' => 120])->assertStatus(422)->assertJsonValidationErrors('temperature_f');

        // A time taken earlier, kept inside the stay; no more than 5 minutes ahead of the server's clock.
        $this->round(['pulse' => 84, 'recorded_at' => '2026-11-29 13:00'])->assertStatus(422)->assertJsonPath('errors.recorded_at.0', 'The time cannot be before the patient was admitted.');
        $this->round(['pulse' => 84, 'recorded_at' => '2026-11-30 10:10'])->assertStatus(422)->assertJsonPath('errors.recorded_at.0', 'The time cannot be in the future.');

        // Intake and output: refused as sent, by their place in the list.
        $fluid = fn (array $more) => ['fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300], $more + ['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 100]]];
        $this->round($fluid(['kind' => 'Wine']))->assertStatus(422)->assertJsonPath('errors', ['fluids.1.kind' => ['Choose what it was from the chart’s list.']]);
        $this->round($fluid(['kind' => 'Urine']))->assertStatus(422)->assertJsonValidationErrors('fluids.1.kind');
        $this->round($fluid(['direction' => 'sideways']))->assertStatus(422)->assertJsonValidationErrors('fluids.1.direction');
        $this->assertSame(['Enter the amount in millilitres, up to 10,000.'], $this->round($fluid(['amount_ml' => 20000]))->assertStatus(422)->json('errors')['fluids.1.amount_ml']);
        // A typed 0 is taken only as an output's Nil.
        $this->assertSame(['Enter the amount taken in, in millilitres; leave it empty if it was not measured.'], $this->round($fluid(['amount_ml' => 0]))->assertStatus(422)->json('errors')['fluids.1.amount_ml']);
        $this->round(['fluids' => array_fill(0, 11, ['direction' => 'out', 'kind' => 'Drain', 'amount_ml' => 20])])->assertStatus(422)->assertJsonValidationErrors('fluids');

        // Pain: on FLACC the server's total of all five items; on 0-10 a score.
        $this->round(['pain_scale' => 'flacc', 'pain_score' => 6, 'pain_detail' => ['face' => 1, 'legs' => 1, 'activity' => 1, 'cry' => 1, 'consolability' => 1]])->assertStatus(422)->assertJsonValidationErrors('pain_score');
        $this->round(['pain_scale' => 'flacc', 'pain_detail' => ['face' => 1, 'legs' => 1, 'activity' => 1, 'consolability' => 1]])->assertStatus(422)->assertJsonPath('errors', ['pain_detail.cry' => ['Choose 0, 1 or 2 for Cry.']]);
        $this->round(['pain_scale' => 'flacc', 'pain_detail' => ['face' => 3, 'legs' => 1, 'activity' => 1, 'cry' => 1, 'consolability' => 1]])->assertStatus(422)->assertJsonValidationErrors('pain_detail.face');
        $this->round(['pain_scale' => 'nrs'])->assertStatus(422)->assertJsonPath('errors.pain_score.0', 'Choose the pain score, 0 to 10.');
        $this->round(['pain_scale' => 'nrs', 'pain_score' => 4, 'pain_detail' => ['face' => 1]])->assertStatus(422)->assertJsonValidationErrors('pain_detail');
        $this->round(['pain_scale' => 'faces', 'pain_score' => 4])->assertStatus(422)->assertJsonValidationErrors('pain_scale');
        $this->round(['pain_scale' => 'nrs', 'pain_score' => 11])->assertStatus(422)->assertJsonValidationErrors('pain_score');

        // A round is saved whole or not at all: good readings with one wrong entry save nothing.
        $this->round(['pulse' => 84, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300], ['direction' => 'out', 'kind' => 'Wine', 'amount_ml' => 50]]])->assertStatus(422);
        $this->assertSame([0, 0], [AdmissionVital::count(), AdmissionFluid::count()]);

        // A time taken a moment ago, or a minute or two ahead of the server's clock, is taken as it is given.
        $this->round(['pulse' => 84, 'recorded_at' => '2026-11-30 10:03'])->assertCreated();
        $this->assertSame('2026-11-30 10:03', AdmissionVital::sole()->recorded_at->format('Y-m-d H:i'));
    }

    public function test_nil_output_flacc_worked_out_by_the_server_and_an_older_pages_bare_score(): void
    {
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 0], ['direction' => 'out', 'kind' => 'Drain', 'amount_ml' => 0]]])->assertCreated();
        $this->assertSame([0, 0], AdmissionFluid::orderBy('id')->pluck('amount_ml')->all());
        $this->assertSame(0, AdmissionVital::count());

        $chart = $this->round(['pain_scale' => 'flacc', 'pain_detail' => ['face' => 2, 'legs' => 1, 'activity' => 2, 'cry' => 1, 'consolability' => 1]])->assertCreated()->json();
        $vital = AdmissionVital::sole();
        $this->assertSame(['flacc', 7, ['face' => 2, 'legs' => 1, 'activity' => 2, 'cry' => 1, 'consolability' => 1]], [$vital->pain_scale, $vital->pain_score, $vital->pain_detail]);
        $this->assertSame([['vital_id' => $vital->id, 'at' => '2026-11-30 10:00', 'scale' => 'flacc', 'detail' => ['face' => 2, 'legs' => 1, 'activity' => 2, 'cry' => 1, 'consolability' => 1], 'score' => 7, 'by' => ['id' => $this->nurse->id, 'name' => 'Sample Nurse A'], 'removable' => true]], $chart['rounds']['pain']);

        // A score with no scale, as a page from before sends it: kept, the scale not said.
        $this->round(['pain_score' => 2, 'recorded_at' => '2026-11-30 09:00'])->assertCreated();
        $this->assertNull(AdmissionVital::where('pain_score', 2)->sole()->pain_scale);
    }

    public function test_intake_and_output_are_tied_to_the_round_only_when_it_carries_a_tpr_reading(): void
    {
        // Pain with an output: the output is its own row of the chart, the pain on the pain page.
        $chart = $this->round(['pain_scale' => 'nrs', 'pain_score' => 4, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 200]], 'notes' => 'Sample: after the dressing'])->assertCreated()->json();
        $fluid = AdmissionFluid::sole();
        $this->assertNull($fluid->admission_vital_id);
        // The note goes with the entry the chart shows, and only there.
        $this->assertSame(['Sample: after the dressing', null], [$fluid->notes, AdmissionVital::sole()->notes]);
        $rows = $this->rowsOf($chart);
        $this->assertCount(1, $rows);
        $this->assertSame([null, ['output' => 200], 'Sample: after the dressing', [$fluid->id]], [$rows[0]['vital_id'], $rows[0]['io'], $rows[0]['notes'], array_column($rows[0]['fluids'], 'id')]);
        $this->assertSame([4], array_column($chart['rounds']['pain'], 'score'));

        // Intake or output alone: never an empty vitals row.
        $this->round(['fluids' => [['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 150]], 'recorded_at' => '2026-11-30 09:30'])->assertCreated();
        $this->assertSame(1, AdmissionVital::count());

        // A TPR round's note stays on its readings.
        $this->round(['pulse' => 88, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 250]], 'notes' => 'Sample: settled', 'recorded_at' => '2026-11-30 09:00'])->assertCreated();
        $tpr = AdmissionVital::where('pulse', 88)->sole();
        $this->assertSame(['Sample: settled', $tpr->id, null], [$tpr->notes, AdmissionFluid::where('amount_ml', 250)->sole()->admission_vital_id, AdmissionFluid::where('amount_ml', 250)->sole()->notes]);
    }

    // ---- The repeat question (A10) ----

    public function test_a_round_asks_only_when_it_repeats_the_same_readings_within_15_minutes(): void
    {
        $this->travelTo('2026-11-30 10:30');
        $this->round(['bp_systolic' => 160, 'bp_diastolic' => 100, 'recorded_at' => '2026-11-30 10:00'])->assertCreated();
        // A recheck with other figures saves at once.
        $this->round(['bp_systolic' => 150, 'bp_diastolic' => 96, 'recorded_at' => '2026-11-30 10:12'])->assertCreated();
        // The same figures by another nurse, five minutes on: asked, naming who and when.
        $this->round(['bp_systolic' => 160, 'bp_diastolic' => 100, 'recorded_at' => '2026-11-30 10:05'], $this->other)->assertStatus(422)
            ->assertJsonPath('errors', ['confirm_repeat' => ['BP 160/100 was recorded at 10:00 AM by Sample Nurse A. Record this round too only if it was measured again.']]);
        $this->round(['bp_systolic' => 160, 'bp_diastolic' => 100, 'recorded_at' => '2026-11-30 10:05', 'confirm_repeat' => true], $this->other)->assertCreated();
        $this->assertSame(3, AdmissionVital::count());

        // Every reading the round carries must be the same: one more, taken now, is a new round.
        $this->round(['bp_systolic' => 150, 'bp_diastolic' => 96, 'pulse' => 90, 'recorded_at' => '2026-11-30 10:20'])->assertCreated();
        // A part of an earlier round, the same, is asked.
        $this->round(['pulse' => 90, 'recorded_at' => '2026-11-30 10:25'])->assertStatus(422)->assertJsonValidationErrors('confirm_repeat');
        // More than 15 minutes apart, the same figures save at once.
        $this->round(['bp_systolic' => 150, 'bp_diastolic' => 96, 'recorded_at' => '2026-11-30 09:40'])->assertCreated();
    }

    public function test_a_round_asks_when_it_repeats_the_same_intake_or_output_and_never_for_sugar_or_pain_alone(): void
    {
        $this->travelTo('2026-11-30 10:30');
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350]], 'recorded_at' => '2026-11-30 10:00'])->assertCreated();
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350]], 'recorded_at' => '2026-11-30 10:10'], $this->other)->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'Output Urine 350 ml was recorded at 10:00 AM by Sample Nurse A. Record this round too only if it is another entry, not the same one again.');
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300]], 'recorded_at' => '2026-11-30 10:10'], $this->other)->assertCreated();
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Drain', 'amount_ml' => 350]], 'recorded_at' => '2026-11-30 10:10'], $this->other)->assertCreated();

        // The usual GRBS at 10:15, then the round at 10:20: nothing asked; nor for pain on its own.
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$this->url}/vitals", ['recorded_at' => '2026-11-30 10:15', 'blood_sugar' => 142])->assertCreated();
        $this->round(['pulse' => 84, 'temperature_f' => 98.6, 'recorded_at' => '2026-11-30 10:20'])->assertCreated();
        $this->round(['pain_scale' => 'nrs', 'pain_score' => 3, 'recorded_at' => '2026-11-30 10:21'])->assertCreated();
        $this->round(['pain_scale' => 'nrs', 'pain_score' => 3, 'recorded_at' => '2026-11-30 10:22'])->assertCreated();
    }

    // ---- Removing a round ----

    public function test_a_round_is_removed_whole_by_its_own_entries_and_the_record_names_what_went(): void
    {
        $this->round(['bp_systolic' => 120, 'bp_diastolic' => 80, 'pulse' => 84, 'pain_scale' => 'nrs', 'pain_score' => 3, 'notes' => 'Sample private words',
            'fluids' => [['direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500], ['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 0]]])->assertCreated();
        $vital = AdmissionVital::sole();
        $ids = AdmissionFluid::orderBy('id')->pluck('id')->all();
        $lines = AuditLog::count();

        $chart = $this->remove($vital->id, $ids)->assertOk()->json();
        $this->assertSame([0, 0, []], [AdmissionVital::count(), AdmissionFluid::count(), $this->rowsOf($chart)]);
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame(['ipd.round_removed', $this->stay->patient_id, "IPD {$this->stay->ipd_no}: Removed a round · 30 Nov 10:00 AM · BP 120/80 · P 84 · pain 3 · intake IV fluid 500 ml · output Urine nil"], [$line->action, $line->patient_id, $line->summary]);
        $this->assertStringNotContainsString('private', $line->summary);

        // Removed again from another tab, or a lost reply sent again: said calmly, nothing more removed.
        $this->remove($vital->id, $ids)->assertStatus(422)->assertJsonPath('errors.entry.0', 'This round was already removed. The chart has been read again.');
        $this->assertSame(1, AuditLog::count() - $lines);
    }

    public function test_intake_or_output_alone_and_an_older_same_minute_row_are_removed_by_their_ids(): void
    {
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Drain', 'amount_ml' => 60], ['direction' => 'out', 'kind' => 'Vomit', 'amount_ml' => 100]]])->assertCreated();
        $this->remove(null, AdmissionFluid::orderBy('id')->pluck('id')->all())->assertOk();
        $this->assertSame(0, AdmissionFluid::count());

        // Posted the old way, a minute apart in the old forms but the same minute on the chart: one row, removed together.
        $this->postJson("{$this->url}/vitals", ['recorded_at' => '2026-11-30 09:00', 'pulse' => 80, 'temperature_f' => 98.4])->assertCreated();
        $chart = $this->postJson("{$this->url}/fluids", ['recorded_at' => '2026-11-30 09:00', 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 400])->assertCreated()->json();
        $row = $this->rowsOf($chart)[0];
        $this->assertSame([AdmissionVital::sole()->id, [AdmissionFluid::sole()->id]], [$row['vital_id'], array_column($row['fluids'], 'id')]);
        $this->remove($row['vital_id'], array_column($row['fluids'], 'id'))->assertOk();
        $this->assertSame([0, 0], [AdmissionVital::count(), AdmissionFluid::count()]);
    }

    public function test_a_removal_is_all_or_nothing_own_today_while_admitted_and_this_cases(): void
    {
        $this->round(['pulse' => 84, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300]], 'recorded_at' => '2026-11-30 09:00'])->assertCreated();
        $vital = AdmissionVital::sole();
        $mine = AdmissionFluid::sole();
        $this->round(['fluids' => [['direction' => 'out', 'kind' => 'Drain', 'amount_ml' => 40]], 'recorded_at' => '2026-11-30 09:00'], $this->other)->assertCreated();
        $theirs = AdmissionFluid::where('kind', 'Drain')->sole();

        // One entry someone else's: none is removed.
        $this->remove($vital->id, [$mine->id, $theirs->id])->assertStatus(422)->assertJsonPath('errors.entry.0', 'An entry can be removed only on the day it was made, by the person who made it.');
        $this->assertSame([1, 2], [AdmissionVital::count(), AdmissionFluid::count()]);
        $this->remove(null, [$mine->id], $this->doctor)->assertStatus(422);
        $this->remove(null, [])->assertStatus(422)->assertJsonValidationErrors('entry');
        $this->deleteJson("{$this->url}/rounds", [])->assertStatus(422)->assertJsonValidationErrors('fluid_ids');

        // Another case's entry is not found here.
        $elsewhere = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'admitted_at' => '2026-11-29 08:00', 'status' => 'admitted']);
        $stranger = AdmissionFluid::create(['admission_id' => $elsewhere->id, 'recorded_at' => '2026-11-30 09:00', 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 100, 'recorded_by' => $this->nurse->id]);
        $this->remove(null, [$stranger->id])->assertNotFound();

        // The next day it is no longer removable, nor once the patient has gone home.
        $this->travelTo('2026-12-01 09:00');
        $this->remove($vital->id, [$mine->id])->assertStatus(422)->assertJsonValidationErrors('entry');
        $this->travelTo('2026-11-30 11:00');
        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 10:45']);
        $this->remove($vital->id, [$mine->id])->assertStatus(422)->assertJsonPath('errors.entry.0', 'This patient is no longer admitted, so nothing on the chart can be removed.');
        $this->assertSame([1, 3], [AdmissionVital::count(), AdmissionFluid::count()]);
        $row = collect($this->rowsOf($this->getJson($this->url)->json()))->firstWhere('vital_id', $vital->id);
        $this->assertFalse($row['removable']);
    }

    public function test_a_removal_sent_twice_at_the_same_moment_removes_once(): void
    {
        $this->round(['pulse' => 84, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300]]])->assertCreated();
        $vital = AdmissionVital::sole();
        $fluid = AdmissionFluid::sole();
        $lines = AuditLog::count();

        // The other tab's removal goes in between this one's checks and its own step: this one then takes nothing.
        $meanwhile = false;
        DB::beforeExecuting(function (string $query) use (&$meanwhile, $fluid) {
            if (! $meanwhile && str_starts_with($query, 'delete from "admission_fluids"')) {
                $meanwhile = true;
                DB::table('admission_fluids')->where('id', $fluid->id)->delete();
            }
        });
        $this->remove($vital->id, [$fluid->id])->assertStatus(422)->assertJsonPath('errors.entry.0', 'This round was already removed. The chart has been read again.');
        $this->assertTrue($meanwhile);
        $this->assertSame([1, $lines], [AdmissionVital::count(), AuditLog::count()]);
    }

    public function test_a_removal_lets_go_of_what_pointed_at_the_reading_and_keeps_what_holds_it(): void
    {
        $this->round(['pulse' => 84, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300], ['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 100]]])->assertCreated();
        $vital = AdmissionVital::sole();
        [$urine, $oral] = AdmissionFluid::orderBy('id')->get()->all();
        $note = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 10:00', 'body' => 'Sample: pulse checked after the walk.', 'created_by' => $this->nurse->id]);
        $note->forceFill(['admission_vital_id' => $vital->id])->save();
        $this->travelTo('2026-11-30 10:20');
        $changed = $note->fresh()->updated_at->format('Y-m-d H:i:s');

        // The reading and the urine only: the oral intake stays, no longer tied to it; the note keeps its words.
        $this->remove($vital->id, [$urine->id])->assertOk();
        $this->assertSame([0, null, null], [AdmissionVital::count(), $oral->fresh()->admission_vital_id, $note->fresh()->admission_vital_id]);
        $this->assertSame(['Sample: pulse checked after the walk.', $changed], [$note->fresh()->body, $note->fresh()->updated_at->format('Y-m-d H:i:s')]);
        $this->assertNull($urine->fresh());

        // A round charted by a note with no words of its own stays until the note is deleted or given words.
        $this->round(['pulse' => 90, 'recorded_at' => '2026-11-30 10:15'])->assertCreated();
        $figures = AdmissionVital::sole();
        $wordless = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 10:15', 'body' => '', 'details' => ['bp' => ' '], 'created_by' => $this->nurse->id]);
        $wordless->forceFill(['admission_vital_id' => $figures->id])->save();
        $this->remove($figures->id, [])->assertStatus(422)->assertJsonPath('errors.entry.0', 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.');
        $this->assertFalse(collect($this->rowsOf($this->getJson($this->url)->json()))->firstWhere('vital_id', $figures->id)['removable']);
        $wordless->update(['body' => 'Sample: rechecked.']);
        $this->assertTrue(collect($this->rowsOf($this->getJson($this->url)->json()))->firstWhere('vital_id', $figures->id)['removable']);

        // A reading an insulin dose was decided on stays until the dose is removed.
        $order = AdmissionOrder::create(['admission_id' => $this->stay->id, 'kind' => 'medicine', 'title' => 'Inj Sample Insulin', 'started_at' => '2026-11-29 15:00', 'insulin' => true, 'dose_each_time' => true]);
        AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-30 10:15', 'status' => 'given', 'given_by' => $this->nurse->id, 'dose_given' => '4 units', 'admission_vital_id' => $figures->id]);
        $this->remove($figures->id, [])->assertStatus(422)->assertJsonPath('errors.entry.0', 'An insulin dose was recorded for this reading: remove the insulin entry first.');
        $this->assertSame(1, AdmissionVital::count());
    }

    // ---- Reading the rounds back ----

    public function test_the_rounds_by_fluid_day_an_entry_at_eight_closing_its_day(): void
    {
        foreach (['2026-11-29 15:00' => 80, '2026-11-30 07:59' => 82, '2026-11-30 08:00' => 84, '2026-11-30 08:01' => 86] as $at => $pulse) {
            $this->round(['pulse' => $pulse, 'recorded_at' => $at, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => $pulse * 5]]])->assertCreated();
        }
        $lines = AuditLog::count();
        $rounds = $this->getJson("{$this->url}/rounds")->assertOk()->json();
        $this->assertSame($lines, AuditLog::count());

        $this->assertSame(['08:00', ['iv', 'oral_rt', 'output', 'others'], true, '2026-11-30 10:00', 4], [$rounds['day_starts'], array_column($rounds['columns'], 'key'), $rounds['open'], $rounds['now'], $rounds['count']]);
        $this->assertSame([
            ['2026-11-29', '2026-11-29 14:00', '2026-11-30 08:00', false, [80, 82, 84]],
            ['2026-11-30', '2026-11-30 08:00', '2026-11-30 08:01', false, [86]],
        ], array_map(fn (array $day) => [$day['date'], $day['from'], $day['to'], $day['whole'], array_column($day['rows'], 'pulse')], $rounds['days']));
        // The 8:00 AM emptying is the first day's last row, above its 24-hour line.
        $this->assertSame(['intake' => 0, 'output' => 1230, 'out' => 1230, 'balance' => -1230], array_intersect_key($rounds['days'][0]['totals'], array_flip(['intake', 'output', 'out', 'balance'])));

        // Days by their dates; a first day after the last refused.
        $this->assertSame(['2026-11-30'], array_column($this->getJson("{$this->url}/rounds?from=2026-11-30")->assertOk()->json('days'), 'date'));
        $this->assertSame(['2026-11-29'], array_column($this->getJson("{$this->url}/rounds?to=2026-11-29")->assertOk()->json('days'), 'date'));
        $this->getJson("{$this->url}/rounds?from=2026-11-30&to=2026-11-29")->assertStatus(422)->assertJsonPath('errors.from.0', 'Choose a first day on or before the last.');
        $this->getJson("{$this->url}/rounds?from=30-11-2026")->assertStatus(422)->assertJsonValidationErrors('from');

        // The chart sends a line a fluid day, newest first, and the day totals by the booklet's columns.
        $chart = $this->getJson($this->url)->assertOk()->json();
        $this->assertSame([['2026-11-30', '2026-11-30 08:00', 0, 430, -430], ['2026-11-29', '2026-11-29 14:00', 0, 1230, -1230]], array_map(fn (array $d) => [$d['date'], $d['from'], $d['in'], $d['out'], $d['balance']], $chart['fluid_days']));
        $this->assertSame([0, 0, 0, 1230, 0, []], [$chart['fluid_days'][1]['iv'], $chart['fluid_days'][1]['oral_rt'], $chart['fluid_days'][1]['other_in'], $chart['fluid_days'][1]['output'], $chart['fluid_days'][1]['others'], $chart['fluid_days'][1]['not_counted']]);
    }

    public function test_the_chart_sends_the_last_two_fluid_days_counts_for_the_whole_stay_and_the_pain_scale_for_the_age(): void
    {
        $this->stay->update(['admitted_at' => '2026-11-26 14:00']);
        foreach (['2026-11-27 10:00', '2026-11-28 10:00', '2026-11-29 10:00', '2026-11-30 09:00'] as $at) {
            AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => $at, 'pulse' => 80, 'recorded_by' => $this->nurse->id]);
        }
        // More intake and output than the chart lists (500): the totals still count every one.
        $rows = [];
        for ($i = 0; $i < 510; $i++) {
            $rows[] = ['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-28 12:00:00', 'direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 10, 'recorded_by' => $this->nurse->id, 'created_at' => now(), 'updated_at' => now()];
        }
        DB::table('admission_fluids')->insert($rows);

        $chart = $this->getJson($this->url)->assertOk()->json();
        $this->assertCount(500, $chart['fluids']);
        $this->assertSame(['vitals' => 4, 'fluids' => 510], $chart['counts']);
        $this->assertSame(5100, collect($chart['fluid_days'])->firstWhere('date', '2026-11-28')['in']);
        // The rounds of the last two fluid days: 29 Nov (8 AM to 8 AM) and the day running now.
        $this->assertSame(['2026-11-29', '2026-11-30'], array_column($chart['rounds']['days'], 'date'));
        $this->assertSame('nrs', $chart['pain_scale_for_age']);

        // FLACC for a child under six; none said with no birth date.
        $this->stay->patient->update(['date_of_birth' => '2022-03-10']);
        $this->assertSame('flacc', $this->getJson($this->url)->json('pain_scale_for_age'));
        $this->stay->patient->update(['date_of_birth' => '2020-11-30']);
        $this->assertSame('nrs', $this->getJson($this->url)->json('pain_scale_for_age'));
        $this->stay->patient->update(['date_of_birth' => null]);
        $this->assertArrayNotHasKey('pain_scale_for_age', $this->getJson($this->url)->json());
    }

    public function test_the_chart_reads_as_many_queries_for_many_rounds_and_bottles_as_for_a_few(): void
    {
        $order = AdmissionOrder::create(['admission_id' => $this->stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-29 15:00', 'infusion' => 'fluid']);
        $fill = function (int $from, int $to) use ($order) {
            for ($i = $from; $i <= $to; $i++) {
                $at = sprintf('2026-11-30 %02d:%02d', intdiv($i, 6), ($i % 6) * 10);
                $by = $i % 2 === 0 ? $this->nurse : $this->other;
                $vital = AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => $at, 'pulse' => 80 + $i, 'pain_score' => $i % 10, 'pain_scale' => 'nrs', 'recorded_by' => $by->id]);
                AdmissionFluid::create(['admission_id' => $this->stay->id, 'recorded_at' => $at, 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 100 + $i, 'recorded_by' => $by->id, 'admission_vital_id' => $vital->id]);
                AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => $at, 'pain_score' => 2, 'pain_scale' => 'nrs', 'recorded_by' => $by->id]);
                $note = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => $at, 'body' => 'Sample: settled.', 'created_by' => $by->id]);
                $note->forceFill(['admission_vital_id' => $vital->id])->save();
                $bottle = AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => $at, 'status' => 'given', 'given_by' => $by->id, 'ended_at' => $i % 3 === 0 ? null : $at, 'ended_by' => $by->id, 'volume_ml' => 500]);
                if ($i % 3 === 1) {
                    AdmissionFluid::create(['admission_id' => $this->stay->id, 'recorded_at' => $at, 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500, 'recorded_by' => $by->id, 'admission_dose_id' => $bottle->id]);
                }
            }
        };
        $queries = function () {
            DB::flushQueryLog();
            DB::enableQueryLog();
            $this->getJson($this->url)->assertOk();
            DB::disableQueryLog();

            return count(DB::getQueryLog());
        };

        $fill(0, 2);
        $few = $queries();
        $fill(3, 40);
        $this->assertSame($few, $queries());
    }

    public function test_each_days_intake_says_what_it_leaves_out_and_a_bottles_intake_is_a_row_of_its_own(): void
    {
        $order = AdmissionOrder::create(['admission_id' => $this->stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-29 15:00', 'infusion' => 'fluid']);
        $bottle = fn (string $given, ?string $ended, ?int $volume) => AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => $given, 'status' => 'given', 'given_by' => $this->nurse->id, 'ended_at' => $ended, 'ended_by' => $ended ? $this->nurse->id : null, 'volume_ml' => $volume]);
        $first = $bottle('2026-11-29 16:00', '2026-11-29 20:10', 500);
        $second = $bottle('2026-11-29 22:00', '2026-11-30 08:00', null);
        $third = $bottle('2026-11-30 06:30', null, null);
        $added = $bottle('2026-11-30 08:15', '2026-11-30 09:30', 250);
        AdmissionFluid::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-30 09:30', 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 250, 'recorded_by' => $this->nurse->id, 'admission_dose_id' => $added->id]);

        $chart = $this->getJson($this->url)->assertOk()->json();
        $why = fn (array $day) => array_map(fn (array $line) => [$line['dose_id'], $line['why'], $line['at']], $day['not_counted']);
        $days = collect($chart['fluid_days'])->keyBy('date');
        // The first day ended with nothing typed: it is listed for the bottles it leaves out.
        $this->assertSame([[$first->id, 'not_added', '2026-11-29 20:10'], [$second->id, 'no_volume', '2026-11-30 08:00'], [$third->id, 'running', '2026-11-30 06:30']], $why($days['2026-11-29']));
        $this->assertSame([[$third->id, 'running', '2026-11-30 06:30']], $why($days['2026-11-30']));
        $this->assertSame(250, $days['2026-11-30']['iv']);

        // The bottle's intake is its own row, marked with the bottle; the round's days say the same.
        $rows = $this->rowsOf($chart);
        $this->assertSame([[null, [$added->id], ['iv' => 250]]], array_map(fn (array $row) => [$row['vital_id'], array_column($row['fluids'], 'dose_id'), $row['io']], $rows));
        $this->assertSame($why($days['2026-11-29']), $why($chart['rounds']['days'][0]));
    }
}
