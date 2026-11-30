<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Database\Events\TransactionBeginning;
use Illuminate\Database\Events\TransactionCommitted;
use Illuminate\Database\Events\TransactionRolledBack;
use Illuminate\Database\Query\Builder;
use Illuminate\Database\Query\Grammars\SQLiteGrammar;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * A new nursing note's figures: readings taken now, charted on the bedside chart in the same step as the note (all or
 * nothing, at the server's time unless another is given, refused under `round.`), shown on the note as the chart has
 * them and only to those who may read the chart; never intake or output. The fall a nursing note records, at its own
 * time, changed only when a save says so and recorded when it is. Old notes keep their boxes; a database not yet given
 * the nursing chart still answers the notes. Made-up staff, patients and figures throughout.
 */
class IpdNoteFiguresTest extends TestCase
{
    use RefreshDatabase;

    private User $nurse;

    private User $other;

    private User $doctor;

    private Admission $stay;

    private string $url;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-30 10:00:40');
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        $this->other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->stay = Admission::create([
            'patient_id' => Patient::factory()->create(['name' => 'Sample Patient', 'date_of_birth' => '1980-05-01'])->id, 'doctor_id' => $this->doctor->id,
            'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-29 14:00', 'status' => 'admitted',
        ]);
        $this->url = "/api/ipd/admissions/{$this->stay->id}/notes";
    }

    private function note(array $body, ?User $as = null): TestResponse
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return $this->postJson($this->url, $body + ['kind' => 'nursing']);
    }

    private function latest(): AdmissionNote
    {
        return AdmissionNote::query()->latest('id')->firstOrFail();
    }

    // ---- Figures charted with the note ----

    public function test_a_nursing_note_charts_its_readings_in_the_same_step_at_the_servers_time(): void
    {
        $answer = $this->note([
            'body' => 'Sample: comfortable, sleeping.',
            'round' => ['bp_systolic' => 120, 'bp_diastolic' => 80, 'pulse' => 84, 'temperature_f' => 99.1, 'pain_scale' => 'nrs', 'pain_score' => 3],
        ])->assertCreated()->assertJsonCount(1);

        $vital = AdmissionVital::query()->sole();
        $note = $this->latest();
        // "Now" is the server's: the note and its round at the same minute, never the phone's clock.
        $this->assertSame(['2026-11-30 10:00', '2026-11-30 10:00', $this->nurse->id, $vital->id], [$vital->recorded_at->format('Y-m-d H:i'), $note->noted_at->format('Y-m-d H:i'), $vital->recorded_by, $note->admission_vital_id]);
        $this->assertSame([
            'vital_id' => $vital->id, 'at' => '2026-11-30 10:00', 'readable' => true, 'bp' => '120/80', 'pulse' => 84, 'resp_rate' => null, 'temperature_f' => 99.1, 'spo2' => null, 'pain' => 3, 'pain_scale' => 'nrs',
        ], $answer->json('0.figures'));
        $this->assertSame(0, AdmissionFluid::query()->count());

        $line = AuditLog::query()->where('action', 'ipd.note_added')->sole();
        $this->assertStringContainsString('observations charted: BP, P, T, pain', $line->summary);
        $this->assertStringNotContainsString('sleeping', $line->summary);

        // Taken at another time: the round at the note's time.
        $this->note(['body' => 'Sample: earlier round.', 'noted_at' => '2026-11-30 09:30', 'round' => ['pulse' => 90, 'resp_rate' => 20]])->assertCreated();
        $this->assertSame('2026-11-30 09:30', AdmissionVital::query()->latest('id')->first()->recorded_at->format('Y-m-d H:i'));
    }

    public function test_figures_with_no_words_save_and_intake_or_output_stay_on_the_charts_form(): void
    {
        $this->note(['round' => ['pulse' => 84, 'resp_rate' => 18, 'temperature_f' => 98.6]])->assertCreated();
        $this->assertNull($this->latest()->body);
        $this->assertNotNull($this->latest()->admission_vital_id);

        $this->note(['round' => ['pulse' => 88, 'fluids' => [['direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500]]]])->assertStatus(422)->assertJsonValidationErrors('round.fluids');
        $this->note(['round' => ['pulse' => 88, 'notes' => 'Sample']])->assertStatus(422)->assertJsonValidationErrors('round.notes');
        $this->note(['round' => ['pulse' => null, 'spo2' => null]])->assertStatus(422)->assertJsonValidationErrors('round.readings');
        $this->note([])->assertStatus(422)->assertJsonValidationErrors('body');
        $this->assertSame(1, AdmissionVital::query()->count());
        $this->assertSame(1, AdmissionNote::query()->count());
    }

    public function test_the_rounds_refusals_come_back_under_round_and_nothing_is_saved_by_halves(): void
    {
        $this->note(['body' => 'Sample', 'round' => ['pulse' => 400]])->assertStatus(422)->assertJsonValidationErrors('round.pulse');
        $this->note(['body' => 'Sample', 'noted_at' => '2026-11-28 09:00', 'round' => ['pulse' => 84]])->assertStatus(422)->assertJsonValidationErrors('noted_at');
        // A fall with no time refuses the whole note: its round is not charted alone.
        $this->note(['body' => 'Sample', 'fell' => true, 'round' => ['pulse' => 84]])->assertStatus(422)->assertJsonValidationErrors('fell_at');
        $this->assertSame([0, 0], [AdmissionVital::query()->count(), AdmissionNote::query()->count()]);

        // The same readings as a round of ten minutes before, by another nurse, are asked about first.
        AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-30 09:50', 'bp_systolic' => 160, 'bp_diastolic' => 100, 'recorded_by' => $this->other->id]);
        $asked = $this->note(['body' => 'Sample: headache.', 'round' => ['bp_systolic' => 160, 'bp_diastolic' => 100]])->assertStatus(422)->assertJsonValidationErrors('round.confirm_repeat');
        $this->assertStringContainsString('Sample Nurse B', $asked->json('errors')['round.confirm_repeat'][0]);
        $this->assertSame([1, 0], [AdmissionVital::query()->count(), AdmissionNote::query()->count()]);
        $this->note(['body' => 'Sample: headache.', 'round' => ['bp_systolic' => 160, 'bp_diastolic' => 100, 'confirm_repeat' => true]])->assertCreated();
        $this->assertSame([2, 1], [AdmissionVital::query()->count(), AdmissionNote::query()->count()]);
    }

    public function test_flacc_on_a_notes_round_is_totalled_by_the_server(): void
    {
        $this->note(['body' => 'Sample', 'round' => ['pain_scale' => 'flacc', 'pain_detail' => ['face' => 1, 'legs' => 2, 'activity' => 1, 'cry' => 0, 'consolability' => 1]]])->assertCreated();
        $this->assertSame([5, 'flacc'], [AdmissionVital::query()->sole()->pain_score, AdmissionVital::query()->sole()->pain_scale]);
        $this->note(['body' => 'Sample', 'round' => ['pain_scale' => 'flacc', 'pain_score' => 5, 'pain_detail' => ['face' => 1, 'legs' => 2, 'activity' => 1, 'cry' => 0, 'consolability' => 1]]])
            ->assertStatus(422)->assertJsonValidationErrors('round.pain_score');
    }

    public function test_only_a_login_that_charts_on_an_open_stay_charts_a_notes_figures_on_a_nursing_note(): void
    {
        $desk = User::factory()->create(['role' => 'frontdesk']);
        $this->note(['body' => 'Sample', 'round' => ['pulse' => 84]], $desk)->assertStatus(422)->assertJsonValidationErrors('round');
        $this->note(['body' => 'Sample: desk note, words only.'], $desk)->assertCreated();
        $this->note(['kind' => 'clinical', 'body' => 'Sample', 'round' => ['pulse' => 84]], $this->doctor)->assertStatus(422)->assertJsonValidationErrors('round');
        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 09:00']);
        $this->note(['body' => 'Sample', 'round' => ['pulse' => 84]])->assertStatus(422)->assertJsonValidationErrors('round');
        $this->assertSame(0, AdmissionVital::query()->count());
    }

    public function test_the_figures_are_shown_only_to_those_who_may_read_the_chart(): void
    {
        $this->note(['body' => 'Sample', 'round' => ['pulse' => 84, 'spo2' => 97]])->assertCreated();
        $vital = AdmissionVital::query()->sole();

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->assertSame(['vital_id' => $vital->id, 'at' => '2026-11-30 10:00', 'readable' => false], $this->getJson($this->url)->assertOk()->json('0.figures'));
        Sanctum::actingAs(User::factory()->create(['role' => 'manager']));
        $this->assertSame(84, $this->getJson($this->url)->json('0.figures.pulse'));
    }

    // ---- Old notes, a change, and a round removed on the chart ----

    public function test_an_old_notes_boxes_stay_when_its_words_are_corrected_and_a_round_is_never_changed_on_the_note(): void
    {
        $old = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 20:00', 'details' => ['bp' => '130/80', 'intake' => '1500'], 'created_by' => $this->other->id]);
        Sanctum::actingAs($this->nurse);
        $this->putJson("{$this->url}/{$old->id}", ['noted_at' => '2026-11-29 20:00', 'body' => 'Sample: words added.', 'details' => ['bp' => '130/80', 'intake' => '1500']])->assertOk();
        $this->assertSame(['bp' => '130/80', 'intake' => '1500'], $old->fresh()->details);
        $this->putJson("{$this->url}/{$old->id}", ['noted_at' => '2026-11-29 20:00', 'body' => 'Sample', 'round' => ['pulse' => 84]])->assertStatus(422)->assertJsonValidationErrors('round');
        $this->putJson("{$this->url}/{$old->id}", ['noted_at' => '2026-11-29 20:00'])->assertStatus(422)->assertJsonValidationErrors('body');
    }

    public function test_a_round_removed_on_the_chart_leaves_the_note_without_figures_and_not_changed_after_it_was_taken(): void
    {
        $this->note(['body' => 'Sample: settled.', 'round' => ['pulse' => 84]])->assertCreated();
        $note = $this->latest();
        $vital = AdmissionVital::query()->sole();
        $note->forceFill(['handover_for' => '2026-11-30 08:00', 'handover_kind' => 'shift', 'handover_at' => '2026-11-30 07:50', 'taken_by' => $this->other->id, 'taken_at' => '2026-11-30 08:05'])->save();
        $note->forceFill(['taken_mark' => $note->fresh()->fingerprint()])->save();

        Sanctum::actingAs($this->nurse);
        $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/rounds", ['vital_id' => $vital->id, 'fluid_ids' => []])->assertOk();
        $sent = $this->getJson($this->url)->assertOk()->json('0');
        $this->assertNull($sent['figures']);
        $this->assertNull($sent['admission_vital_id']);
        $this->assertFalse($sent['changed_after_taken']);
    }

    public function test_a_round_charted_by_a_note_with_no_words_stays_until_the_note_says_something(): void
    {
        $this->note(['round' => ['pulse' => 84]])->assertCreated();
        $vital = AdmissionVital::query()->sole();
        Sanctum::actingAs($this->nurse);
        $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/rounds", ['vital_id' => $vital->id, 'fluid_ids' => []])->assertStatus(422)->assertJsonValidationErrors('entry');
        $this->assertNotNull(AdmissionVital::query()->find($vital->id));
    }

    public function test_a_note_emptied_of_its_words_just_before_its_round_is_removed_keeps_the_round(): void
    {
        $this->note(['body' => 'Sample: settled.', 'round' => ['pulse' => 84]])->assertCreated();
        $note = $this->latest();
        $vital = AdmissionVital::query()->sole();
        // Another nurse's change of the note, its words cleared (taken, as its round says something), is saved after the
        // removal's first look at the note and before its own step: on the chart's form, and from an older tab.
        $meanwhile = false;
        DB::beforeStartingTransaction(function () use (&$meanwhile, $note) {
            if (! $meanwhile) {
                $meanwhile = true;
                DB::table('admission_notes')->where('id', $note->id)->update(['body' => null, 'details' => null]);
            }
        });
        $words = 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.';
        Sanctum::actingAs($this->nurse);
        $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/rounds", ['vital_id' => $vital->id, 'fluid_ids' => []])->assertStatus(422)->assertJsonPath('errors.entry.0', $words);
        $this->assertTrue($meanwhile);
        $this->assertSame([$vital->id, 1], [$note->fresh()->admission_vital_id, AdmissionVital::query()->count()]);

        DB::table('admission_notes')->where('id', $note->id)->update(['body' => 'Sample: settled.']);
        $meanwhile = false;
        $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/vitals/{$vital->id}")->assertStatus(422)->assertJsonPath('errors.entry.0', $words);
        $this->assertTrue($meanwhile);
        $this->assertSame([$vital->id, 1], [$note->fresh()->admission_vital_id, AdmissionVital::query()->count()]);
    }

    public function test_a_note_emptied_of_its_words_as_its_round_is_removed_is_refused_once_the_round_is_gone(): void
    {
        $this->note(['body' => 'Sample: settled.', 'round' => ['pulse' => 84]])->assertCreated();
        $note = $this->latest();
        $vital = AdmissionVital::query()->sole();
        // The round's removal is saved at the last moment it can before this change is: just before the change's own
        // step, which holds the note (a removal holds it too, so it waits for the change); with nothing held, just
        // before the change is written.
        $meanwhile = false;
        $removal = function () use (&$meanwhile, $vital) {
            if (! $meanwhile) {
                $meanwhile = true;
                DB::table('admission_vitals')->where('id', $vital->id)->delete();
                DB::table('admission_notes')->where('admission_vital_id', $vital->id)->update(['admission_vital_id' => null]);
            }
        };
        DB::beforeStartingTransaction($removal);
        DB::beforeExecuting(function (string $query) use ($removal) {
            if (str_starts_with($query, 'update "admission_notes" set')) {
                $removal();
            }
        });
        Sanctum::actingAs($this->other);
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => ''])->assertStatus(422)->assertJsonPath('errors.body.0', 'Write something in the note.');
        $this->assertTrue($meanwhile);
        $this->assertSame(['Sample: settled.', null], [$note->fresh()->body, $note->fresh()->admission_vital_id]);
    }

    public function test_a_rounds_removal_and_a_notes_change_each_hold_the_note_before_they_read_it(): void
    {
        $this->note(['body' => 'Sample: settled.', 'round' => ['pulse' => 84]])->assertCreated();
        $note = $this->latest();
        $vital = AdmissionVital::query()->sole();
        Sanctum::actingAs($this->nurse);

        // The note's change: its first statement holds the note's row; the round is read under it.
        $steps = $this->stepsOf(fn () => $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: settled, sleeping.'])->assertOk());
        $this->assertCount(1, $steps);
        $this->assertMatchesRegularExpression('#^select \* from "admission_notes" where "admission_notes"\."id" = \? limit 1 /\* for update \*/$#', $steps[0][0]);
        $this->assertMatchesRegularExpression('#from "admission_vitals"#', $steps[0][1]);

        // The round's removal, and an older tab's removal of the reading: the notes that charted it are held first.
        $held = '#^select .+ from "admission_notes" where "admission_vital_id" = \? /\* for update \*/$#';
        $steps = $this->stepsOf(fn () => $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/vitals/{$vital->id}")->assertOk());
        $this->assertCount(1, $steps);
        $this->assertMatchesRegularExpression($held, $steps[0][0]);
        $this->note(['body' => 'Sample: rechecked.', 'round' => ['pulse' => 88]])->assertCreated();
        $again = AdmissionVital::query()->sole();
        Sanctum::actingAs($this->nurse);
        $steps = $this->stepsOf(fn () => $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/rounds", ['vital_id' => $again->id, 'fluid_ids' => []])->assertOk());
        $this->assertCount(1, $steps);
        $this->assertMatchesRegularExpression($held, $steps[0][0]);
        $this->assertNull($this->latest()->admission_vital_id);
    }

    /**
     * The statements of each database step a request runs, in order. MySQL's "for update" is marked in them here, as
     * SQLite has no row locks.
     *
     * @return list<list<string>>
     */
    private function stepsOf(callable $send): array
    {
        $db = DB::connection();
        $db->setQueryGrammar(new class($db) extends SQLiteGrammar
        {
            protected function compileLock(Builder $query, $value)
            {
                return is_bool($value) ? '/* '.($value ? 'for update' : 'lock in share mode').' */' : parent::compileLock($query, $value);
            }
        });
        $base = DB::transactionLevel();
        $steps = [];
        $inStep = false;
        $recording = true;
        Event::listen(TransactionBeginning::class, function (TransactionBeginning $event) use (&$steps, &$inStep, &$recording, $base) {
            if ($recording && $event->connection->transactionLevel() === $base + 1) {
                $steps[] = [];
                $inStep = true;
            }
        });
        Event::listen([TransactionCommitted::class, TransactionRolledBack::class], function ($event) use (&$inStep, $base) {
            if ($event->connection->transactionLevel() === $base) {
                $inStep = false;
            }
        });
        DB::listen(function (QueryExecuted $query) use (&$steps, &$inStep, &$recording) {
            if ($recording && $inStep) {
                $steps[array_key_last($steps)][] = $query->sql;
            }
        });
        try {
            $send();
        } finally {
            $recording = false;
        }

        return $steps;
    }

    // ---- The fall ----

    public function test_the_fall_is_asked_its_own_time_never_filled_in_and_kept_within_the_stay(): void
    {
        $this->note(['body' => 'Sample: found on the floor.', 'fell' => true])->assertStatus(422)->assertJsonValidationErrors('fell_at');
        $this->note(['body' => 'Sample', 'fell' => true, 'fell_at' => '2026-11-29 09:00'])->assertStatus(422)->assertJsonValidationErrors('fell_at');
        $this->note(['body' => 'Sample', 'fell' => true, 'fell_at' => '2026-11-30 11:00'])->assertStatus(422)->assertJsonValidationErrors('fell_at');
        $this->note(['kind' => 'clinical', 'body' => 'Sample', 'fell' => true, 'fell_at' => '2026-11-30 02:40'], $this->doctor)->assertStatus(422)->assertJsonValidationErrors('fell');
        $this->assertSame(0, AdmissionNote::query()->count());

        $answer = $this->note(['body' => 'Sample: found on the floor, no injury seen.', 'fell' => true, 'fell_at' => '2026-11-30 02:40'])->assertCreated();
        $this->assertSame('2026-11-30 02:40', $answer->json('0.fell_at'));
        $this->assertStringContainsString('patient fell at 30 Nov 2:40 AM', AuditLog::query()->where('action', 'ipd.note_added')->sole()->summary);
        // Not ticked: no fall, whatever time came with it.
        $this->note(['body' => 'Sample', 'fell' => false, 'fell_at' => '2026-11-30 02:40'])->assertCreated();
        $this->assertNull($this->latest()->fell_at);
    }

    public function test_a_save_from_an_older_page_keeps_the_fall_and_the_round_and_a_change_of_the_fall_is_recorded_before_and_after(): void
    {
        $this->note(['body' => 'Sample: found on the floor.', 'fell' => true, 'fell_at' => '2026-11-30 02:40', 'round' => ['pulse' => 96]])->assertCreated();
        $note = $this->latest();
        $vital = $note->admission_vital_id;
        $mark = $note->fingerprint();
        $lines = AuditLog::query()->where('action', 'ipd.note_fall_changed')->count();

        // A page opened before falls were recorded sends the kind, time, text and boxes only.
        Sanctum::actingAs($this->other);
        $this->putJson("{$this->url}/{$note->id}", ['kind' => 'nursing', 'noted_at' => '2026-11-30 10:00', 'body' => 'Sample: found on the floor. Seen by the duty doctor.', 'details' => []])->assertOk();
        $this->assertSame(['2026-11-30 02:40', $vital], [$note->fresh()->fell_at->format('Y-m-d H:i'), $note->fresh()->admission_vital_id]);
        $this->assertSame($lines, AuditLog::query()->where('action', 'ipd.note_fall_changed')->count());

        // Moved: recorded with before and after; the note's fingerprint changes with its fall.
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: found on the floor. Seen by the duty doctor.', 'fell' => true, 'fell_at' => '2026-11-30 02:30'])->assertOk();
        $this->assertStringContainsString('the fall it records: 30 Nov 2:40 AM → 30 Nov 2:30 AM', AuditLog::query()->where('action', 'ipd.note_fall_changed')->latest('id')->first()->summary);
        $this->assertNotSame($mark, $note->fresh()->fingerprint());

        // Cleared: recorded too, never silently.
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: did not fall after all.', 'fell' => false])->assertOk();
        $this->assertNull($note->fresh()->fell_at);
        $last = AuditLog::query()->where('action', 'ipd.note_fall_changed')->latest('id')->first();
        $this->assertStringContainsString('30 Nov 2:30 AM → removed', $last->summary);
        $this->assertStringNotContainsString('did not fall', $last->summary);
    }

    public function test_a_note_with_figures_and_no_words_takes_the_fall_tick_on_a_change(): void
    {
        $this->note(['round' => ['pulse' => 84]])->assertCreated();
        $note = $this->latest();
        Sanctum::actingAs($this->nurse);
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'fell' => true, 'fell_at' => '2026-11-30 09:55'])->assertOk();
        $this->assertSame('2026-11-30 09:55', $note->fresh()->fell_at->format('Y-m-d H:i'));
    }

    public function test_when_a_fall_was_put_on_record_stays_through_a_correction_of_its_time_and_goes_with_it(): void
    {
        // Recorded with the note, at the server's time.
        $this->note(['body' => 'Sample: found on the floor.', 'fell' => true, 'fell_at' => '2026-11-30 02:40'])->assertCreated();
        $note = $this->latest();
        $noted = fn () => $note->fresh()->fell_noted_at?->format('Y-m-d H:i:s');
        $this->assertSame('2026-11-30 10:00:40', $noted());
        // Its time corrected later, or its words changed from an older page: still on record since then.
        $this->travelTo('2026-11-30 10:30');
        Sanctum::actingAs($this->nurse);
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: found on the floor.', 'fell' => true, 'fell_at' => '2026-11-30 02:30'])->assertOk();
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: found on the floor, helped up.'])->assertOk();
        $this->assertSame('2026-11-30 10:00:40', $noted());
        // Cleared, it goes; ticked again, it is on record from then.
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: did not fall.', 'fell' => false])->assertOk();
        $this->assertNull($noted());
        $this->travelTo('2026-11-30 11:00');
        $this->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: fell after all.', 'fell' => true, 'fell_at' => '2026-11-30 02:30'])->assertOk();
        $this->assertSame('2026-11-30 11:00:00', $noted());
        // Read on the server only, never sent with the notes.
        $this->assertArrayNotHasKey('fell_noted_at', $this->getJson($this->url)->assertOk()->json('0'));
    }

    // ---- A database one release behind ----

    public function test_the_notes_still_answer_and_save_on_a_database_not_yet_given_the_nursing_chart(): void
    {
        AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 08:00', 'body' => 'Sample: older note.', 'details' => ['bp' => '120/80'], 'created_by' => $this->other->id]);
        Exceptions::fake();
        (require database_path('migrations/2027_01_23_100001_nursing_chart_and_handover.php'))->down();

        Sanctum::actingAs($this->nurse);
        $listed = $this->getJson($this->url)->assertOk()->assertJsonCount(1)->json('0');
        foreach (['id', 'admission_id', 'kind', 'noted_at', 'body', 'details', 'created_by', 'updated_by', 'author'] as $key) {
            $this->assertArrayHasKey($key, $listed);
        }
        $this->assertSame('Sample Nurse B', $listed['author']['name']);
        $this->getJson("{$this->url}?with=handover")->assertOk()->assertJsonCount(1, 'notes');
        $added = $this->postJson($this->url, ['kind' => 'nursing', 'noted_at' => '2026-11-30 10:00', 'body' => 'Sample: plain note.'])->assertCreated()->assertJsonCount(2)->json();
        $id = collect($added)->firstWhere('body', 'Sample: plain note.')['id'];
        $this->putJson("{$this->url}/{$id}", ['noted_at' => '2026-11-30 10:00', 'body' => 'Sample: plain note, changed.'])->assertOk();
        $this->deleteJson("{$this->url}/{$id}")->assertOk()->assertJsonCount(1);
    }
}
