<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionNote;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\Setting;
use App\Models\User;
use App\Support\BedCharges;
use App\Support\Handover;
use App\Support\NursingTimes;
use Carbon\CarbonImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Testing\TestResponse;
use Illuminate\Validation\ValidationException;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The nursing handover: a nursing note given by the outgoing nurse as her handover, on a new note or on her own note
 * later, and taken by the incoming nurse as her screen showed it (the owner's answers of 30 Nov 2026: handovers at 8 AM
 * and 8 PM, and at other times while the patient is admitted; a bed move asks which it is for). Who may give, take,
 * take back and take back a Taken, and when; the guarded marks; the record of a note added or deleted; and what the
 * notes' answer says. Made-up staff, patients and notes throughout.
 */
class IpdHandoverTest extends TestCase
{
    use RefreshDatabase;

    private User $giver;

    private User $taker;

    private User $third;

    private User $doctor;

    private Admission $stay;

    private string $url;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-30 19:40');
        $this->giver = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        $this->taker = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
        $this->third = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse C']);
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->stay = $this->admit('3');
        $this->url = "/api/ipd/admissions/{$this->stay->id}/notes";
    }

    private function admit(string $bed): Admission
    {
        $stay = Admission::create([
            'patient_id' => Patient::factory()->create(['name' => 'Sample Patient '.$bed])->id, 'doctor_id' => $this->doctor->id,
            'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => $bed, 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-29 14:00', 'status' => 'admitted',
        ]);
        BedCharges::moveTo($stay, $stay->bed_id, Carbon::parse('2026-11-29 14:00'));

        return $stay;
    }

    private function as(User $user): self
    {
        Sanctum::actingAs($user);

        return $this;
    }

    /** A new nursing note by the giver, given as her handover unless said otherwise. */
    private function handover(array $more = [], ?User $as = null, ?Admission $stay = null): TestResponse
    {
        $this->as($as ?? $this->giver);
        $stay ??= $this->stay;

        return $this->postJson("/api/ipd/admissions/{$stay->id}/notes", $more + [
            'kind' => 'nursing', 'noted_at' => now()->format('Y-m-d H:i'), 'body' => 'Sample handover: settled, 10 PM antibiotic due.', 'handover' => true,
        ]);
    }

    /** The note of this id in a notes answer. */
    private function noteIn(TestResponse|array $answer, int $id): array
    {
        $list = $answer instanceof TestResponse ? $answer->json() : $answer;

        return collect($list)->firstWhere('id', $id);
    }

    private function onlyNote(): AdmissionNote
    {
        return AdmissionNote::query()->latest('id')->firstOrFail();
    }

    private function take(AdmissionNote $note, ?string $mark = null, ?User $as = null): TestResponse
    {
        $this->as($as ?? $this->taker);

        return $this->postJson("{$this->url}/{$note->id}/taken", ['mark' => $mark ?? $note->fresh()->fingerprint()]);
    }

    // ---- Giving ----

    public function test_a_new_nursing_note_given_in_the_window_is_the_8_pm_handover_and_says_so_in_the_record_without_its_text(): void
    {
        $answer = $this->handover()->assertCreated()->assertJsonCount(1);
        $note = $this->onlyNote();
        $sent = $this->noteIn($answer, $note->id);
        $this->assertSame(['2026-11-30 20:00', 'shift', '2026-11-30 19:40'], [$sent['handover_for'], $sent['handover_kind'], $sent['handover_at']]);
        $this->assertSame(['take_back'], $sent['handover_actions']);
        $this->assertNull($sent['taker']);
        $this->assertFalse($sent['changed_after_taken']);
        $this->assertSame($note->fingerprint(), $sent['mark']);
        $this->assertArrayNotHasKey('taken_mark', $sent);

        $line = AuditLog::query()->where('action', 'ipd.note_added')->sole();
        $this->assertStringContainsString('nursing note 30 Nov 7:40 PM · given as the 8 PM handover', $line->summary);
        $this->assertStringNotContainsString('antibiotic', $line->summary);
        // The record of it is that line alone: the catch-all writes no second one.
        $this->assertSame(0, AuditLog::query()->where('action', 'change')->count());
    }

    public function test_a_plain_note_is_recorded_by_the_catch_all_as_before(): void
    {
        $this->handover(['handover' => false])->assertCreated();
        $this->assertSame(0, AuditLog::query()->where('action', 'ipd.note_added')->count());
        $this->assertSame(1, AuditLog::query()->where('action', 'change')->where('summary', 'like', 'Added an IPD note%')->count());
        $this->assertNull($this->onlyNote()->handover_for);
    }

    public function test_a_note_sent_without_a_time_is_stamped_by_the_server(): void
    {
        $this->travelTo('2026-11-30 19:41:37');
        $this->as($this->giver)->postJson($this->url, ['kind' => 'nursing', 'body' => 'Sample note from the phone app.'])->assertCreated();
        $this->assertSame('2026-11-30 19:41', $this->onlyNote()->noted_at->format('Y-m-d H:i'));
    }

    public function test_a_handover_at_another_time_is_one_of_its_own_and_one_just_after_the_window_closed_is_still_the_shifts(): void
    {
        // 3:10 PM: outside every window, a handover of its own, for the minute it was given.
        $this->travelTo('2026-11-30 15:10:25');
        $this->handover(['noted_at' => '2026-11-30 15:10'])->assertCreated();
        $this->assertSame(['other', '2026-11-30 15:10'], [$this->onlyNote()->handover_kind, $this->onlyNote()->handover_for->format('Y-m-d H:i')]);

        // 10:03 PM: the 8 PM window closed at 10, but a mark ticked in it and sent a moment late is still filed for it.
        $this->travelTo('2026-11-30 22:03');
        $this->handover(['noted_at' => '2026-11-30 21:59'])->assertCreated();
        $this->assertSame(['shift', '2026-11-30 20:00'], [$this->onlyNote()->handover_kind, $this->onlyNote()->handover_for->format('Y-m-d H:i')]);

        // 10:05 PM: past the grace, a handover of its own.
        $this->travelTo('2026-11-30 22:05');
        $this->handover(['noted_at' => '2026-11-30 22:05'])->assertCreated();
        $this->assertSame(['other', '2026-11-30 22:05'], [$this->onlyNote()->handover_kind, $this->onlyNote()->handover_for->format('Y-m-d H:i')]);
    }

    public function test_a_bed_move_in_the_window_asks_which_handover_the_note_is_for_and_neither_is_chosen(): void
    {
        $icu = Bed::create(['ward' => 'ICU', 'bed_no' => '2', 'daily_charge' => 3000]);
        BedCharges::moveTo($this->stay, $icu->id, Carbon::parse('2026-11-30 19:35'));

        $asked = $this->handover()->assertStatus(422)->assertJsonValidationErrors('handover_kind');
        $this->assertSame(['shift' => 'For the 8 PM handover', 'move' => 'For the move to ICU · Bed 2'], $asked->json('choices'));
        $this->assertStringContainsString('moved to ICU · Bed 2 at 7:35 PM', $asked->json('errors.handover_kind.0'));
        $this->assertSame(0, AdmissionNote::query()->count());

        $this->handover(['handover_kind' => 'move'])->assertCreated();
        $this->assertSame(['move', '2026-11-30 19:40'], [$this->onlyNote()->handover_kind, $this->onlyNote()->handover_for->format('Y-m-d H:i')]);
        $this->handover(['handover_kind' => 'shift'])->assertCreated();
        $this->assertSame(['shift', '2026-11-30 20:00'], [$this->onlyNote()->handover_kind, $this->onlyNote()->handover_for->format('Y-m-d H:i')]);

        // The move's note names the bed it was for, as the nurse chose it (answer 15); a later move changes nothing.
        $this->travelTo('2026-11-30 21:30');
        BedCharges::moveTo($this->stay->fresh(), Bed::create(['ward' => 'General Ward', 'bed_no' => '9', 'daily_charge' => 800])->id, Carbon::parse('2026-11-30 21:30'));
        $notes = collect($this->getJson($this->url)->assertOk()->json())->keyBy('handover_kind');
        $this->assertSame('ICU · Bed 2', $notes['move']['handover_move_to']);
        $this->assertArrayNotHasKey('handover_move_to', $notes['shift']);
    }

    public function test_a_move_before_the_window_opened_asks_nothing(): void
    {
        $icu = Bed::create(['ward' => 'ICU', 'bed_no' => '2', 'daily_charge' => 3000]);
        BedCharges::moveTo($this->stay, $icu->id, Carbon::parse('2026-11-30 18:30'));
        $this->handover()->assertCreated();
        $this->assertSame('shift', $this->onlyNote()->handover_kind);
    }

    public function test_only_a_ward_login_gives_a_handover_only_on_a_nursing_note_and_only_while_the_patient_is_in(): void
    {
        $desk = User::factory()->create(['role' => 'frontdesk']);
        $this->handover([], $desk)->assertStatus(422)->assertJsonValidationErrors('handover');
        $this->handover([], $this->doctor)->assertStatus(422)->assertJsonValidationErrors('handover');
        $this->handover(['kind' => 'clinical'])->assertStatus(422)->assertJsonValidationErrors('handover');
        $this->assertSame(0, AdmissionNote::query()->count());

        $note = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 19:30', 'body' => 'Sample note.', 'created_by' => $desk->id]);
        $this->as($desk)->postJson("{$this->url}/{$note->id}/handover")->assertForbidden();
        $this->as($this->doctor)->postJson("{$this->url}/{$note->id}/handover")->assertForbidden();

        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 19:00']);
        $this->handover()->assertStatus(422)->assertJsonValidationErrors('handover');
    }

    public function test_her_own_note_is_given_later_and_the_same_press_again_answers_the_list(): void
    {
        $this->as($this->giver)->postJson($this->url, ['kind' => 'nursing', 'noted_at' => '2026-11-30 19:30', 'body' => 'Sample note written before the tick.'])->assertCreated();
        $note = $this->onlyNote();
        $listed = $this->getJson($this->url)->assertOk()->json();
        $this->assertSame(['give'], $this->noteIn($listed, $note->id)['handover_actions']);

        // Another nurse may not give it, nor anyone a clinical note.
        $this->as($this->taker)->postJson("{$this->url}/{$note->id}/handover")->assertStatus(422)->assertJsonValidationErrors('note');
        $clinical = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'clinical', 'noted_at' => '2026-11-30 19:30', 'body' => 'Sample.', 'created_by' => $this->giver->id]);
        $this->as($this->giver)->postJson("{$this->url}/{$clinical->id}/handover")->assertStatus(422)->assertJsonValidationErrors('note');

        $updated = $note->fresh()->updated_at;
        $this->travelTo('2026-11-30 19:45');
        $given = $this->as($this->giver)->postJson("{$this->url}/{$note->id}/handover")->assertOk();
        $this->assertSame(['2026-11-30 20:00', 'shift', '2026-11-30 19:45'], [$this->noteIn($given, $note->id)['handover_for'], $this->noteIn($given, $note->id)['handover_kind'], $this->noteIn($given, $note->id)['handover_at']]);
        // The mark moves nothing of the note's own: its text was last saved when it was written.
        $this->assertTrue($note->fresh()->updated_at->equalTo($updated));
        // A lost reply sent again finds it given: the list, not a refusal.
        $this->as($this->giver)->postJson("{$this->url}/{$note->id}/handover")->assertOk();
        $this->assertSame('2026-11-30 19:45', $note->fresh()->handover_at->format('Y-m-d H:i'));

        // Given for the 8 PM handover, it is not given again for the 8 AM one.
        $this->travelTo('2026-12-01 07:30');
        $this->as($this->giver)->postJson("{$this->url}/{$note->id}/handover")->assertStatus(422)->assertJsonValidationErrors('note');
    }

    public function test_the_giver_takes_it_back_until_it_is_taken(): void
    {
        $this->handover()->assertCreated();
        $note = $this->onlyNote();
        $this->as($this->taker)->deleteJson("{$this->url}/{$note->id}/handover")->assertStatus(422)->assertJsonValidationErrors('note');

        $this->as($this->giver)->deleteJson("{$this->url}/{$note->id}/handover")->assertOk();
        $this->assertSame([null, null, null], [$note->fresh()->handover_for, $note->fresh()->handover_kind, $note->fresh()->handover_at]);
        $this->as($this->giver)->deleteJson("{$this->url}/{$note->id}/handover")->assertOk();

        $this->as($this->giver)->postJson("{$this->url}/{$note->id}/handover")->assertOk();
        $this->travelTo('2026-11-30 20:05');
        $this->take($note)->assertOk();
        $refused = $this->as($this->giver)->deleteJson("{$this->url}/{$note->id}/handover")->assertStatus(422);
        $this->assertSame('Taken by Sample Nurse B at 8:05 PM: it can no longer be taken back.', $refused->json('errors.note.0'));
        $this->assertNotNull($note->fresh()->handover_for);
    }

    // ---- Taking ----

    public function test_the_next_nurse_takes_it_as_her_screen_showed_it_and_the_first_press_wins(): void
    {
        $this->handover()->assertCreated();
        $note = $this->onlyNote();
        $updated = $note->updated_at;
        $mark = $note->fingerprint();

        // Not the giver; and only the ward's nurses: never a doctor or the admin.
        $this->take($note, $mark, $this->giver)->assertStatus(422)->assertJsonValidationErrors('note');
        $this->take($note, $mark, $this->doctor)->assertForbidden();
        $this->take($note, $mark, User::factory()->create(['role' => 'admin']))->assertForbidden();
        $this->as($this->taker)->postJson("{$this->url}/{$note->id}/taken", [])->assertStatus(422)->assertJsonValidationErrors('mark');

        $this->travelTo('2026-11-30 20:05:30');
        $taken = $this->take($note, $mark)->assertOk();
        $sent = $this->noteIn($taken, $note->id);
        $this->assertSame([$this->taker->id, 'Sample Nurse B', '2026-11-30 20:05'], [$sent['taken_by'], $sent['taker']['name'], $sent['taken_at']]);
        $this->assertSame(['untake'], $sent['handover_actions']);
        $fresh = $note->fresh();
        $this->assertSame($mark, $fresh->taken_mark);
        // Taken moves nothing of the note's own text: updated_at still says when the text was last saved.
        $this->assertTrue($fresh->updated_at->equalTo($updated));
        $this->assertSame($updated->format('Y-m-d H:i'), $sent['changed_at']);

        // A second nurse is told who took it; the taker's own press again answers as it is.
        $refused = $this->take($note, $mark, $this->third)->assertStatus(422);
        $this->assertSame('Already taken by Sample Nurse B at 8:05 PM.', $refused->json('errors.note.0'));
        $this->take($note, $mark)->assertOk();
        $this->assertSame('2026-11-30 20:05', $note->fresh()->taken_at->format('Y-m-d H:i'));
    }

    public function test_a_note_changed_after_the_screen_showed_it_is_refused_until_it_is_read_again(): void
    {
        $this->handover()->assertCreated();
        $note = $this->onlyNote();
        $seen = $note->fingerprint();

        // The giver adds a line at 8:04; the taker presses Taken at 8:05 on the card her screen showed at 8:03.
        $this->travelTo('2026-11-30 20:04');
        $this->as($this->giver)->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 19:40', 'body' => 'Sample handover: settled, 10 PM antibiotic due. Drain to be emptied at 9.'])->assertOk();
        $this->travelTo('2026-11-30 20:05');
        $refused = $this->take($note, $seen)->assertStatus(422)->assertJsonValidationErrors('mark');
        $this->assertSame('This note was changed at 8:04 PM by Sample Nurse A after your screen showed it: read it again.', $refused->json('errors.mark.0'));
        $this->assertNull($note->fresh()->taken_at);

        $this->take($note, $note->fresh()->fingerprint())->assertOk();
        $this->assertSame($note->fresh()->fingerprint(), $note->fresh()->taken_mark);
    }

    public function test_taken_opens_half_an_hour_before_the_handover_and_closes_when_the_next_reminders_begin(): void
    {
        $this->travelTo('2026-11-30 19:10');
        $this->handover()->assertCreated();
        $note = $this->onlyNote();

        $this->travelTo('2026-11-30 19:29');
        $early = $this->take($note)->assertStatus(422);
        $this->assertSame('Taken opens at 7:30 PM, half an hour before the handover.', $early->json('errors.note.0'));
        $this->as($this->taker);
        $this->assertSame([], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);

        $this->travelTo('2026-11-30 19:30');
        $this->assertSame(['take'], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);

        $this->travelTo('2026-12-01 07:00');
        $late = $this->take($note)->assertStatus(422);
        $this->assertSame('This handover could be taken until 7 AM, when the next handover’s reminders began.', $late->json('errors.note.0'));
        $this->assertSame([], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);
    }

    public function test_a_nurse_who_gave_this_shifts_handover_herself_is_not_offered_taken_on_its_notes(): void
    {
        $other = $this->admit('4');
        $this->handover()->assertCreated();
        $note = $this->onlyNote();
        // Sample Nurse B gives the 8 PM handover of another bed: she is going off duty at 8 PM.
        $this->handover([], $this->taker, $other)->assertCreated();

        $this->travelTo('2026-11-30 20:00');
        $this->as($this->taker);
        $this->assertSame([], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);
        $this->as($this->third);
        $this->assertSame(['take'], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);
        // This only hides: the server does not refuse her.
        $this->take($note, null, $this->taker)->assertOk();
    }

    public function test_a_change_after_it_was_taken_shows_and_only_its_taker_takes_it_again_keeping_her_name(): void
    {
        $this->handover()->assertCreated();
        $note = $this->onlyNote();
        $this->travelTo('2026-11-30 20:05');
        $this->take($note)->assertOk();

        // A doctor corrects the note at 9:10 PM (notes stay editable by anyone who may write them).
        $this->travelTo('2026-11-30 21:10');
        $changed = $this->as($this->doctor)->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 19:40', 'body' => 'Sample handover corrected: 10 PM antibiotic held.'])->assertOk();
        $sent = $this->noteIn($changed, $note->id);
        $this->assertTrue($sent['changed_after_taken']);
        $this->assertSame(['Dr Sample Doctor', '2026-11-30 21:10'], [$sent['editor']['name'], $sent['changed_at']]);
        $this->assertSame('2026-11-30 20:00', $sent['handover_for']);

        $this->as($this->taker);
        $this->assertSame(['take', 'untake'], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);
        $this->take($note, null, $this->third)->assertStatus(422)->assertJsonValidationErrors('note');

        $this->travelTo('2026-11-30 21:12');
        $again = $this->take($note)->assertOk();
        $this->assertFalse($this->noteIn($again, $note->id)['changed_after_taken']);
        $this->assertSame([$this->taker->id, '2026-11-30 21:12'], [$note->fresh()->taken_by, $note->fresh()->taken_at->format('Y-m-d H:i')]);
    }

    public function test_a_taken_pressed_by_mistake_is_taken_back_by_its_taker_until_the_next_reminders_and_recorded(): void
    {
        $this->handover()->assertCreated();
        $note = $this->onlyNote();
        $this->travelTo('2026-11-30 20:05');
        $this->take($note, null, $this->third)->assertOk();

        $this->as($this->taker)->deleteJson("{$this->url}/{$note->id}/taken")->assertStatus(422)->assertJsonValidationErrors('note');
        $this->travelTo('2026-11-30 20:07');
        $back = $this->as($this->third)->deleteJson("{$this->url}/{$note->id}/taken")->assertOk();
        $this->assertSame([null, null, null], [$note->fresh()->taken_by, $note->fresh()->taken_at, $note->fresh()->taken_mark]);
        // To be taken again, by any nurse on the ward but its giver.
        $this->assertSame(['take'], $this->noteIn($back, $note->id)['handover_actions']);
        $line = AuditLog::query()->where('action', 'ipd.handover_untaken')->sole();
        $this->assertStringContainsString('the 8 PM handover · it had been taken at 8:05 PM', $line->summary);
        $this->assertStringNotContainsString('antibiotic', $line->summary);
        // The same press again finds nothing to take back.
        $this->as($this->third)->deleteJson("{$this->url}/{$note->id}/taken")->assertOk();

        // Now taken by the right nurse; too late to take back once the next handover's reminders have begun.
        $this->take($note)->assertOk();
        $this->travelTo('2026-12-01 07:00');
        $this->as($this->taker)->deleteJson("{$this->url}/{$note->id}/taken")->assertStatus(422)->assertJsonValidationErrors('note');
        $this->assertSame($this->taker->id, $note->fresh()->taken_by);
    }

    public function test_a_handover_taken_back_just_before_a_taken_is_not_taken(): void
    {
        $this->handover()->assertCreated();
        $stale = $this->onlyNote();
        $this->travelTo('2026-11-30 20:05');
        // The giver takes it back after the taker's request has read the note, before its guarded update.
        $this->as($this->giver)->deleteJson("{$this->url}/{$stale->id}/handover")->assertOk();

        try {
            Handover::take($this->stay, $stale, $this->taker, $stale->fingerprint(), CarbonImmutable::instance(now()), NursingTimes::settings());
            $this->fail('A Taken on a note no longer marked was saved.');
        } catch (ValidationException $e) {
            $this->assertSame('The nurse who gave it took this handover back: it is no longer a handover.', $e->errors()['note'][0]);
        }
        $this->assertNull($stale->fresh()->taken_by);
        $this->take($stale->fresh())->assertStatus(422)->assertJsonValidationErrors('note');
    }

    public function test_a_handover_at_another_time_is_to_take_until_the_next_reminders_begin(): void
    {
        $this->travelTo('2026-11-30 15:10');
        $this->handover(['noted_at' => '2026-11-30 15:10'])->assertCreated();
        $note = $this->onlyNote();
        $this->travelTo('2026-11-30 15:12');
        $this->as($this->taker);
        $this->assertSame(['take'], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);
        $this->travelTo('2026-11-30 19:00');
        $this->assertSame([], $this->noteIn($this->getJson($this->url), $note->id)['handover_actions']);
    }

    // ---- A press sent again ----

    public function test_a_give_take_back_take_or_untake_sent_again_writes_no_second_line_in_the_record(): void
    {
        $this->as($this->giver)->postJson($this->url, ['kind' => 'nursing', 'noted_at' => '2026-11-30 19:30', 'body' => 'Sample note written before the tick.'])->assertCreated();
        $note = $this->onlyNote();
        $url = "{$this->url}/{$note->id}";
        // Each press once: one line. The same press again (a lost reply sent once more): the list, and no line.
        $presses = [
            'give' => fn () => $this->as($this->giver)->postJson("{$url}/handover"),
            'take back' => fn () => $this->as($this->giver)->deleteJson("{$url}/handover"),
            'give again' => fn () => $this->as($this->giver)->postJson("{$url}/handover"),
            'take' => fn () => $this->take($note),
            'untake' => fn () => $this->as($this->taker)->deleteJson("{$url}/taken"),
        ];
        foreach ($presses as $press => $send) {
            if ($press === 'take') {
                $this->travelTo('2026-11-30 20:05');
            }
            $lines = AuditLog::query()->count();
            $send()->assertOk();
            $this->assertSame($lines + 1, AuditLog::query()->count(), "{$press}: one line");
            $send()->assertOk();
            $this->assertSame($lines + 1, AuditLog::query()->count(), "{$press} sent again: no second line");
        }
        $this->assertNull($note->fresh()->taken_at);
        $this->assertNotNull($note->fresh()->handover_for);
    }

    public function test_a_press_that_finds_its_work_done_meanwhile_from_another_screen_writes_no_line(): void
    {
        $this->as($this->giver)->postJson($this->url, ['kind' => 'nursing', 'noted_at' => '2026-11-30 19:30', 'body' => 'Sample note written before the tick.'])->assertCreated();
        $note = $this->onlyNote();
        $url = "{$this->url}/{$note->id}";
        // Her other screen's press goes in between this one's read of the note and its guarded update.
        $meanwhile = null;
        DB::beforeExecuting(function (string $query) use (&$meanwhile, $note) {
            if ($meanwhile !== null && str_starts_with($query, $meanwhile[0])) {
                $marks = $meanwhile[1];
                $meanwhile = null;
                DB::table('admission_notes')->where('id', $note->id)->update($marks);
            }
        });
        $given = ['handover_for' => '2026-11-30 20:00:00', 'handover_kind' => 'shift', 'handover_at' => '2026-11-30 19:40:00'];

        $lines = AuditLog::query()->count();
        $meanwhile = ['update "admission_notes" set "handover_for"', $given];
        $this->as($this->giver)->postJson("{$url}/handover")->assertOk();
        $this->assertSame([null, $lines], [$meanwhile, AuditLog::query()->count()], 'given meanwhile');

        $meanwhile = ['update "admission_notes" set "handover_for"', ['handover_for' => null, 'handover_kind' => null, 'handover_at' => null]];
        $this->as($this->giver)->deleteJson("{$url}/handover")->assertOk();
        $this->assertSame([null, $lines], [$meanwhile, AuditLog::query()->count()], 'taken back meanwhile');

        DB::table('admission_notes')->where('id', $note->id)->update($given);
        $this->travelTo('2026-11-30 20:05');
        $this->take($note)->assertOk();
        $lines = AuditLog::query()->count();
        $meanwhile = ['update "admission_notes" set "taken_by"', ['taken_by' => null, 'taken_at' => null, 'taken_mark' => null]];
        $this->as($this->taker)->deleteJson("{$url}/taken")->assertOk();
        $this->assertSame([null, $lines], [$meanwhile, AuditLog::query()->count()], 'untaken meanwhile');
    }

    // ---- What a change or a removal does to the marks ----

    public function test_a_change_of_the_note_never_clears_its_marks_and_a_delete_names_what_it_carried_never_its_text(): void
    {
        $vital = AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-30 19:38', 'pulse' => 88, 'recorded_by' => $this->giver->id]);
        $this->handover(['fell' => true, 'fell_at' => '2026-11-30 02:40'])->assertCreated();
        $note = $this->onlyNote();
        $note->forceFill(['admission_vital_id' => $vital->id])->save();
        $this->travelTo('2026-11-30 20:05');
        $this->take($note)->assertOk();

        $this->as($this->third)->putJson("{$this->url}/{$note->id}", ['noted_at' => '2026-11-30 19:40', 'body' => 'Sample handover: settled.'])->assertOk();
        $kept = $note->fresh();
        $this->assertSame(['2026-11-30 20:00', 'shift', $this->taker->id, '2026-11-30 02:40', $vital->id], [$kept->handover_for->format('Y-m-d H:i'), $kept->handover_kind, $kept->taken_by, $kept->fell_at->format('Y-m-d H:i'), $kept->admission_vital_id]);

        $lines = AuditLog::query()->count();
        $this->as($this->third)->deleteJson("{$this->url}/{$note->id}")->assertOk()->assertJsonCount(0);
        $line = AuditLog::query()->where('action', 'ipd.note_deleted')->sole();
        $this->assertSame($lines + 1, AuditLog::query()->count());
        foreach (['nursing note 30 Nov 7:40 PM by Sample Nurse A', 'given as the 8 PM handover at 30 Nov 7:40 PM', 'taken by Sample Nurse B at 8:05 PM', 'it recorded a fall at 30 Nov 2:40 AM', 'its observations of 30 Nov 7:38 PM stay on the chart'] as $words) {
            $this->assertStringContainsString($words, $line->summary);
        }
        $this->assertStringNotContainsString('settled', $line->summary);
        $this->assertNotNull(AdmissionVital::query()->find($vital->id));
    }

    // ---- The notes' answer ----

    public function test_the_notes_screen_is_told_the_servers_time_and_what_a_handover_given_now_is_for(): void
    {
        $this->as($this->giver);
        $look = $this->getJson("{$this->url}?with=handover")->assertOk()->json();
        $this->assertSame([], $look['notes']);
        $this->assertSame('2026-11-30 19:40', $look['now']);
        $this->assertSame(['for' => '2026-11-30 20:00', 'until' => '2026-11-30 22:05'], $look['handover']['shift']);
        $this->assertNull($look['handover']['move']);
        $this->assertSame('7 to 10 AM and 7 to 10 PM', $look['handover']['windows']);

        $this->travelTo('2026-11-30 15:10');
        $look = $this->getJson("{$this->url}?with=handover")->assertOk()->json();
        $this->assertNull($look['handover']['shift']);
        $this->assertSame(['opens_at' => '2026-11-30 19:00', 'for' => '2026-11-30 20:00'], $look['handover']['next']);

        // A bed move in the window is said, for the nurse to choose.
        $this->travelTo('2026-11-30 19:40');
        BedCharges::moveTo($this->stay, Bed::create(['ward' => 'ICU', 'bed_no' => '2', 'daily_charge' => 3000])->id, Carbon::parse('2026-11-30 19:35'));
        $this->assertSame(['at' => '2026-11-30 19:35', 'to' => 'ICU · Bed 2'], $this->getJson("{$this->url}?with=handover")->json('handover.move'));

        // Those who do not give handovers here are told nothing of them; without the question the answer is the bare list.
        $this->as($this->doctor)->getJson("{$this->url}?with=handover")->assertOk()->assertJsonPath('handover', null);
        $this->as(User::factory()->create(['role' => 'frontdesk']))->getJson("{$this->url}?with=handover")->assertOk()->assertJsonPath('handover', null)->assertJsonPath('pain_scale', null);
        $this->as($this->giver)->getJson($this->url)->assertOk()->assertJsonCount(0);
        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 19:39']);
        $this->getJson("{$this->url}?with=handover")->assertOk()->assertJsonPath('handover', null);
    }

    public function test_the_times_in_setup_decide_the_windows(): void
    {
        Setting::updateOrCreate(['key' => 'ipd_nursing'], ['value' => ['handover_times' => ['09:00', '21:00']]]);
        $this->travelTo('2026-11-30 19:40');
        $this->handover()->assertCreated();
        // 7:40 PM is before the 9 PM window (8 PM to 11 PM): a handover of its own.
        $this->assertSame('other', $this->onlyNote()->handover_kind);
        $this->travelTo('2026-11-30 20:10');
        $this->handover()->assertCreated();
        $this->assertSame(['shift', '2026-11-30 21:00'], [$this->onlyNote()->handover_kind, $this->onlyNote()->handover_for->format('Y-m-d H:i')]);
    }
}
