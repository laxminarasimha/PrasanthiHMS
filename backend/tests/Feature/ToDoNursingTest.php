<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionNote;
use App\Models\AdmissionScore;
use App\Models\AdmissionVital;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\Setting;
use App\Models\User;
use App\Support\BedCharges;
use App\Support\ToDoList;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Schema;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The nursing lines of To do, read from the same reader as the Ward view (WardNursing): vitals not recorded (a round
 * with temperature, pulse and breathing rate restarts the hours), the handover notes to write and to take, and the fall
 * risk to assess. Each at its edges, cleared by the right entry, given its grace for a stay just entered, for the
 * ward's logins only, never blanked by a reader that fails, and read in the same few queries however many beds are
 * full. Made-up staff, patients and times throughout.
 */
class ToDoNursingTest extends TestCase
{
    use RefreshDatabase;

    private User $doctor;

    private User $nurse;

    private User $other;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 09:30');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Rao']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        $this->other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
    }

    /** The signed-in person's waiting work, each line by "section.key". */
    private function todo(?User $as = null): array
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return collect($this->getJson('/api/todo')->assertOk()->json('waiting'))
            ->flatMap(fn ($section) => collect($section['items'])->mapWithKeys(fn ($i) => [$section['key'].'.'.$i['key'] => $i]))->all();
    }

    /** One nursing line as the person sees it at this moment, or null. */
    private function line(string $key, ?User $as = null, ?string $at = null): ?array
    {
        if ($at !== null) {
            $this->travelTo($at);
        }

        return $this->todo($as)["ipd.{$key}"] ?? null;
    }

    /** A line's rows as [detail, urgent] for one patient, or null when it is not listed. */
    private function rowOf(?array $line, Admission $stay): ?string
    {
        return collect($line['rows'] ?? [])->first(fn (array $r) => str_contains((string) $r['to'], "/ipd/{$stay->id}?"))['detail'] ?? null;
    }

    private function bed(string $ward, string $bedNo): Bed
    {
        return Bed::create(['ward' => $ward, 'bed_no' => $bedNo, 'daily_charge' => 800]);
    }

    /** A stay entered when it was admitted (as on the ward), unless `entered` says when it was entered. */
    private function stay(?Bed $bed, string $name, string $admitted = '2026-11-28 08:00', array $more = [], ?string $entered = null): Admission
    {
        $stay = Admission::create($more + [
            'patient_id' => Patient::factory()->create(['name' => $name])->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed?->id,
            'admitted_at' => $admitted, 'status' => 'admitted',
        ]);
        $stay->forceFill(['created_at' => $entered ?? $admitted])->save();
        if ($bed) {
            AdmissionBed::create(['admission_id' => $stay->id, 'bed_id' => $bed->id, 'ward' => $bed->ward, 'bed_no' => $bed->bed_no, 'from_at' => $admitted]);
        }

        return $stay->fresh();
    }

    private function round(Admission $stay, string $at, array $readings, ?User $by = null): AdmissionVital
    {
        return AdmissionVital::create($readings + ['admission_id' => $stay->id, 'recorded_at' => $at, 'recorded_by' => ($by ?? $this->nurse)->id]);
    }

    private function full(Admission $stay, string $at, ?User $by = null): AdmissionVital
    {
        return $this->round($stay, $at, ['temperature_f' => 98.6, 'pulse' => 82, 'resp_rate' => 18], $by);
    }

    private function score(Admission $stay, string $at, ?User $by = null): AdmissionScore
    {
        return AdmissionScore::create(['admission_id' => $stay->id, 'scored_at' => $at, 'items' => [], 'total' => 30, 'band' => 'moderate', 'scored_by' => ($by ?? $this->other)->id]);
    }

    /** A nursing note marked as a handover, as Part D's endpoints mark one. */
    private function handover(Admission $stay, string $for, ?User $by = null, string $kind = 'shift', ?string $marked = null): AdmissionNote
    {
        $note = AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'nursing', 'noted_at' => $marked ?? $for, 'body' => 'Sample handover: settled, drip running.', 'created_by' => ($by ?? $this->nurse)->id]);
        $note->forceFill(['handover_for' => $for, 'handover_kind' => $kind, 'handover_at' => $marked ?? $for])->save();

        return $note->fresh();
    }

    private function taken(AdmissionNote $note, User $by, string $at): void
    {
        $note->forceFill(['taken_by' => $by->id, 'taken_at' => $at, 'taken_mark' => $note->fingerprint()])->save();
    }

    // ---- Vitals not recorded (owner, 30 Nov: temperature, pulse and respiration restart the 4 hours) ----

    public function test_vitals_are_listed_an_hour_after_they_fall_due_and_press_at_twice_the_hours(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 06:00');
        $this->full($stay, '2026-11-29 06:10');

        $this->assertNull($this->line('vitals_due', at: '2026-11-29 11:09'));
        $line = $this->line('vitals_due', at: '2026-11-29 11:10');
        $this->assertSame(['Vitals not recorded in 4 hours', '/ipd?view=ward&show=vitals', 1, false], [$line['label'], $line['to'], $line['count'], $line['urgent']]);
        $this->assertSame([['text' => 'General Ward · Bed 3 · Sample Patient', 'detail' => 'Vitals not recorded since 6:10 AM · last by Sample Nurse A', 'to' => "/ipd/{$stay->id}?tab=charts&part=vitals"]], $line['rows']);
        $this->assertFalse($this->line('vitals_due', at: '2026-11-29 14:09')['urgent']);
        $this->assertTrue($this->line('vitals_due', at: '2026-11-29 14:10')['urgent']);
    }

    public function test_a_bp_or_spo2_check_alone_does_not_restart_the_hours_and_the_line_says_what_was_missed(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 06:00');
        $this->full($stay, '2026-11-29 06:10');
        $this->round($stay, '2026-11-29 10:00', ['bp_systolic' => 130, 'bp_diastolic' => 84, 'pulse' => 90, 'resp_rate' => 20, 'spo2' => 97]);
        // A sugar round and a pain score are no TPR round at all: they neither restart nor name anything.
        $this->round($stay, '2026-11-29 10:30', ['blood_sugar' => 180]);
        $this->round($stay, '2026-11-29 10:40', ['pain_score' => 3]);

        $this->assertSame('Temperature not recorded since 6:10 AM (10:00 AM round: BP, pulse, RR, SpO₂)', $this->rowOf($this->line('vitals_due', at: '2026-11-29 11:10'), $stay));
        $this->travelTo('2026-11-29 11:20');
        $this->round($stay, '2026-11-29 11:20', ['bp_systolic' => 128, 'bp_diastolic' => 80]);
        // Pulse and RR were charted at 10:00 AM: only the temperature is still missing since the last full round.
        $this->assertSame('Temperature not recorded since 6:10 AM (11:20 AM round: BP)', $this->rowOf($this->line('vitals_due'), $stay));

        // The round charted on the chart's own form, with all three: the line goes, and the next round is due 4 hours on.
        $this->travelTo('2026-11-29 11:25');
        Sanctum::actingAs($this->nurse);
        $this->postJson("/api/ipd/admissions/{$stay->id}/chart/vitals", ['recorded_at' => '2026-11-29 11:25', 'temperature_f' => 99, 'pulse' => 88, 'resp_rate' => 18])->assertCreated();
        $this->assertNull($this->line('vitals_due'));
        $this->assertNull($this->line('vitals_due', at: '2026-11-29 16:24'));
        $this->assertSame('Vitals not recorded since 11:25 AM · last by Sample Nurse A', $this->rowOf($this->line('vitals_due', at: '2026-11-29 16:25'), $stay));
    }

    public function test_a_reading_charted_in_an_earlier_round_since_is_never_said_to_be_missing(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 06:00');
        $this->full($stay, '2026-11-29 06:10');
        // Temperature and pulse at 10 AM, a BP check alone at 11 AM: only the breathing rate is still to be taken.
        $this->round($stay, '2026-11-29 10:00', ['temperature_f' => 99.1, 'pulse' => 84]);
        $this->round($stay, '2026-11-29 11:00', ['bp_systolic' => 130, 'bp_diastolic' => 84]);

        $this->assertSame('RR not recorded since 6:10 AM (11:00 AM round: BP)', $this->rowOf($this->line('vitals_due', at: '2026-11-29 13:30'), $stay));
        Sanctum::actingAs($this->nurse);
        $vitals = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.nursing.vitals');
        $this->assertSame([['resp_rate'], false, ['at' => '2026-11-29 11:00', 'readings' => ['bp']]], [$vitals['missing'], $vitals['apart'], $vitals['latest_partial']]);

        // The breathing rate at 1:40 PM: each of the three is charted, never together, so the hours still run from 6:10.
        $this->travelTo('2026-11-29 13:40');
        $this->round($stay, '2026-11-29 13:40', ['resp_rate' => 20]);
        $this->assertSame('Temperature, pulse and RR not taken together since 6:10 AM (1:40 PM round: RR)', $this->rowOf($this->line('vitals_due'), $stay));
        $vitals = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.nursing.vitals');
        $this->assertSame([[], true, '2026-11-29 06:10'], [$vitals['missing'], $vitals['apart'], $vitals['last_at']]);
        $this->assertTrue($this->line('vitals_due', at: '2026-11-29 14:10')['urgent']);
    }

    public function test_with_no_round_since_admission_the_hours_run_from_when_the_stay_was_entered(): void
    {
        $now = $this->stay($this->bed('General Ward', '1'), 'Sample Now', '2026-11-29 06:00');
        // Admitted at 2 AM but entered at 9 AM: not late the moment it is entered.
        $late = $this->stay($this->bed('General Ward', '2'), 'Sample Entered Late', '2026-11-29 02:00', [], '2026-11-29 09:00');
        // A round recorded before the admission was entered still counts from its own time... but the hours run from the entry.
        $this->round($late, '2026-11-29 03:00', ['temperature_f' => 99.2, 'pulse' => 90, 'resp_rate' => 20]);

        $line = $this->line('vitals_due', at: '2026-11-29 11:00');
        $this->assertSame('Vitals not recorded since admission at 6:00 AM', $this->rowOf($line, $now));
        $this->assertNull($this->rowOf($line, $late));
        $this->assertSame('Vitals not recorded since 3:00 AM · last by Sample Nurse A', $this->rowOf($this->line('vitals_due', at: '2026-11-29 14:00'), $late));
    }

    // ---- A stay just entered (ConsultationTest L238 holds at any hour) ----

    public function test_a_stay_just_entered_is_never_listed_at_any_hour(): void
    {
        foreach (['00:30', '07:30', '09:00', '13:00', '19:10', '19:59', '20:05', '23:50'] as $time) {
            $this->travelTo("2026-11-29 {$time}");
            $stay = $this->stay($this->bed('General Ward', "B{$time}"), "Sample Just In {$time}", "2026-11-29 {$time}");
            // Back-dated by three days, entered now: still not listed.
            $back = $this->stay(null, "Sample Back-dated {$time}", '2026-11-26 10:00', [], "2026-11-29 {$time}");
            $lines = array_filter($this->todo(), fn (array $i, string $key) => in_array($key, ['ipd.vitals_due', 'ipd.handover_write', 'ipd.handover_take', 'ipd.fall_risk'], true), ARRAY_FILTER_USE_BOTH);
            $this->assertSame([], $lines, $time);
            $stay->update(['status' => 'discharged', 'discharged_at' => "2026-11-29 {$time}"]);
            $back->update(['status' => 'discharged', 'discharged_at' => "2026-11-29 {$time}"]);
        }
    }

    // ---- Handover notes to write (owner: 8 AM and 8 PM, every admitted patient, day care included) ----

    public function test_handover_notes_to_write_from_an_hour_before_until_two_hours_after_pressing_from_the_time(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient');
        $day = $this->stay($this->bed('Day Care', '1'), 'Sample Day Care', '2026-11-29 09:00', ['is_day_care' => true]);

        $this->assertNull($this->line('handover_write', at: '2026-11-29 18:59'));
        $line = $this->line('handover_write', at: '2026-11-29 19:00');
        $this->assertSame(['Handover notes to write', '/ipd?view=ward&show=handover', 2, false], [$line['label'], $line['to'], $line['count'], $line['urgent']]);
        $this->assertSame([
            ['text' => 'Day Care · Bed 1 · Sample Day Care', 'detail' => 'For the 8 PM handover', 'to' => "/ipd/{$day->id}?tab=notes&write=handover"],
            ['text' => 'General Ward · Bed 3 · Sample Patient', 'detail' => 'For the 8 PM handover', 'to' => "/ipd/{$stay->id}?tab=notes&write=handover"],
        ], $line['rows']);
        $this->assertTrue($this->line('handover_write', at: '2026-11-29 20:00')['urgent']);
        $this->assertNotNull($this->line('handover_write', at: '2026-11-29 21:59'));
        $this->assertNull($this->line('handover_write', at: '2026-11-29 22:00'));

        // A note marked for the 8 PM handover clears it; one marked for another time does not; deleting it brings it back.
        $this->travelTo('2026-11-29 19:40');
        $this->handover($stay, '2026-11-29 15:10', kind: 'other');
        $this->assertNotNull($this->rowOf($this->line('handover_write'), $stay));
        $note = $this->handover($stay, '2026-11-29 20:00', marked: '2026-11-29 19:40');
        $this->assertNull($this->rowOf($this->line('handover_write'), $stay));
        $note->delete();
        $this->assertNotNull($this->rowOf($this->line('handover_write'), $stay));
    }

    public function test_a_stay_entered_twenty_minutes_before_a_handover_is_asked_from_its_thirtieth_minute(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 19:40');

        $this->assertNull($this->line('handover_write', at: '2026-11-29 20:09'));
        $line = $this->line('handover_write', at: '2026-11-29 20:10');
        $this->assertSame(['For the 8 PM handover', true], [$this->rowOf($line, $stay), $line['urgent']]);
        // Its vitals and its first fall-risk score are not asked yet.
        $this->assertNull($this->line('vitals_due'));
        $this->assertNull($this->line('fall_risk'));
    }

    // ---- Handover notes to take ----

    public function test_handover_notes_to_take_start_at_the_handover_press_half_an_hour_after_and_end_when_the_next_line_opens(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient');
        $this->travelTo('2026-11-29 19:10');
        $note = $this->handover($stay, '2026-11-29 20:00', marked: '2026-11-29 19:10');

        $this->assertNull($this->line('handover_take', $this->other, '2026-11-29 19:59'));
        $line = $this->line('handover_take', $this->other, '2026-11-29 20:00');
        $this->assertSame(['Handover notes to take', '/ipd?view=ward&show=handover', 1, false], [$line['label'], $line['to'], $line['count'], $line['urgent']]);
        $this->assertSame([['text' => 'General Ward · Bed 3 · Sample Patient', 'detail' => 'For the 8 PM handover · given by Sample Nurse A at 7:10 PM', 'to' => "/ipd/{$stay->id}?tab=notes&note={$note->id}"]], $line['rows']);
        $this->assertFalse($this->line('handover_take', $this->other, '2026-11-29 20:29')['urgent']);
        $this->assertTrue($this->line('handover_take', $this->other, '2026-11-29 20:30')['urgent']);
        // After midnight the handover is named by its day.
        $this->assertSame('For yesterday’s 8 PM handover · given by Sample Nurse A yesterday at 7:10 PM', $this->rowOf($this->line('handover_take', $this->other, '2026-11-30 06:59'), $stay));
        $this->assertNull($this->line('handover_take', $this->other, '2026-11-30 07:00'));

        // The giver is never asked to take her own note, nor is a doctor.
        $this->travelTo('2026-11-29 21:00');
        $this->assertNull($this->line('handover_take', $this->nurse));
        $this->assertNull($this->line('handover_take', $this->doctor));
    }

    public function test_a_taken_note_goes_from_everyone_and_comes_back_after_a_change_for_its_taker_only(): void
    {
        $third = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse C']);
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient');
        $this->travelTo('2026-11-29 19:45');
        $note = $this->handover($stay, '2026-11-29 20:00', marked: '2026-11-29 19:45');
        $this->travelTo('2026-11-29 20:05');
        $this->taken($note, $this->other, '2026-11-29 20:05');

        $this->assertNull($this->line('handover_take', $this->other));
        $this->assertNull($this->line('handover_take', $third));
        // Changed after it was taken: asked of its taker again, and of nobody else.
        $note->update(['body' => 'Sample handover: settled, drip running. 10 PM antibiotic due.']);
        $this->assertSame('Changed after you took it at 8:05 PM: read it again', $this->rowOf($this->line('handover_take', $this->other, '2026-11-29 20:20'), $stay));
        $this->assertNull($this->line('handover_take', $third));
        $this->assertNull($this->line('handover_take', $this->nurse));
    }

    public function test_with_no_duty_list_the_nurse_going_off_is_not_asked_to_take_and_the_one_coming_on_is_not_asked_to_write(): void
    {
        $one = $this->stay($this->bed('General Ward', '1'), 'Sample One');
        $two = $this->stay($this->bed('General Ward', '2'), 'Sample Two');
        $three = $this->stay($this->bed('General Ward', '3'), 'Sample Three');
        $outgoing = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse Out']);
        $this->travelTo('2026-11-29 19:30');
        $this->handover($one, '2026-11-29 20:00', $outgoing, marked: '2026-11-29 19:30');
        $given = $this->handover($two, '2026-11-29 20:00', $this->nurse, marked: '2026-11-29 19:30');
        $this->travelTo('2026-11-29 20:10');

        // She gave the 8 PM handover on bed 1: bed 2's note is not hers to take, though she did not write it.
        $this->assertNull($this->line('handover_take', $outgoing));
        $this->assertSame(['For the 8 PM handover', true], [$this->rowOf($this->line('handover_write', $outgoing), $three), $this->line('handover_write', $outgoing)['urgent']]);
        // The nurse coming on duty takes bed 1's note: from then she is shown no 8 PM notes to write.
        $this->assertNotNull($this->rowOf($this->line('handover_write', $this->other), $three));
        $this->taken($given, $this->other, '2026-11-29 20:10');
        $this->assertNull($this->line('handover_write', $this->other));
        $this->assertNotNull($this->rowOf($this->line('handover_take', $this->other), $one));
    }

    public function test_a_handover_given_or_taken_on_a_stay_gone_home_since_still_says_who_is_going_off_and_who_is_coming_on(): void
    {
        $home = $this->stay($this->bed('General Ward', '5'), 'Sample Gone Home');
        $staying = $this->stay($this->bed('General Ward', '6'), 'Sample Staying');
        $third = $this->stay($this->bed('General Ward', '8'), 'Sample Third');
        $nurseC = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse C']);
        $nurseD = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse D']);
        // Marked as the endpoints mark them, the times as Carbon values.
        $give = function (Admission $stay, User $by, string $at): AdmissionNote {
            $this->travelTo($at);
            $note = AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'nursing', 'noted_at' => $at, 'body' => 'Sample handover: settled, drip running.', 'created_by' => $by->id]);
            $note->forceFill(['handover_for' => Carbon::parse('2026-11-29 20:00'), 'handover_kind' => 'shift', 'handover_at' => Carbon::parse($at)])->save();

            return $note->fresh();
        };
        $mine = $give($home, $this->nurse, '2026-11-29 19:45');
        $theirs = $give($staying, $nurseC, '2026-11-29 19:46');
        $this->travelTo('2026-11-29 20:05');
        $this->taken($mine, $this->other, '2026-11-29 20:05');
        // Bed 5 goes home at 8:10 PM, its note given by Sample Nurse A and taken by Sample Nurse B.
        $home->update(['status' => 'discharged', 'discharged_at' => '2026-11-29 20:10']);
        $this->travelTo('2026-11-29 20:15');

        // Sample Nurse A gave an 8 PM handover: she is going off duty, and is not asked to take bed 6's note, on To do,
        // on the Ward card, or by the Taken button.
        $this->assertNull($this->rowOf($this->line('handover_take'), $staying));
        $this->assertSame([], collect($this->getJson('/api/ipd/ward')->assertOk()->json('beds'))->firstWhere('admission_id', $staying->id)['nursing']['to_take']);
        $this->assertSame([], collect($this->getJson("/api/ipd/admissions/{$staying->id}/notes")->assertOk()->json())->firstWhere('id', $theirs->id)['handover_actions']);
        // Sample Nurse B took an 8 PM note: she is coming on duty, and is not asked to write bed 8's; the Ward view says so.
        $this->assertNull($this->rowOf($this->line('handover_write', $this->other), $third));
        $this->assertSame(['2026-11-29 20:00'], $this->getJson('/api/ipd/ward')->assertOk()->json('took'));
        // Anyone else is asked as before.
        $this->assertNotNull($this->rowOf($this->line('handover_take', $nurseD), $staying));
        $this->assertSame([], $this->getJson('/api/ipd/ward')->assertOk()->json('took'));
        $this->assertNotNull($this->rowOf($this->line('handover_write', $nurseC), $third));
    }

    public function test_a_note_marked_for_8_pm_is_still_to_take_after_the_times_change_at_7_55_pm(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient');
        $this->travelTo('2026-11-29 19:30');
        $this->handover($stay, '2026-11-29 20:00', marked: '2026-11-29 19:30');
        $this->travelTo('2026-11-29 19:55');
        Sanctum::actingAs($this->doctor);
        $this->putJson('/api/ipd/nursing-times', ['handover_times' => ['09:00', '21:00']])->assertOk();

        $this->assertNotNull($this->line('handover_take', $this->other, '2026-11-29 20:00'));
        $this->assertNotNull($this->line('handover_take', $this->other, '2026-11-30 07:59'));
        $this->assertNull($this->line('handover_take', $this->other, '2026-11-30 08:00'));
    }

    public function test_a_handover_at_another_time_or_for_a_bed_move_is_to_take_until_the_next_reminder_opens(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient');
        $moved = $this->stay($this->bed('ICU', '2'), 'Sample Moved');
        $this->travelTo('2026-11-29 15:10');
        $this->handover($stay, '2026-11-29 15:10', kind: 'other');
        $this->handover($moved, '2026-11-29 15:10', kind: 'move');

        $line = $this->line('handover_take', $this->other, '2026-11-29 15:10');
        $this->assertSame('Handover at 3:10 PM · given by Sample Nurse A', $this->rowOf($line, $stay));
        $this->assertSame('Handover for a bed move at 3:10 PM · given by Sample Nurse A', $this->rowOf($line, $moved));
        $this->assertNotNull($this->line('handover_take', $this->other, '2026-11-29 18:59'));
        $this->assertNull($this->line('handover_take', $this->other, '2026-11-29 19:00'));
        // Neither counts as the 8 PM handover.
        $this->assertSame(2, $this->line('handover_write', $this->other)['count']);
    }

    // ---- The fall risk to assess (owner: at admission, daily, after a fall, a bed move or an operation) ----

    public function test_the_first_score_is_due_two_hours_after_admission_and_presses_at_the_first_handover_after(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 09:00');

        $this->assertNull($this->line('fall_risk', at: '2026-11-29 10:59'));
        $line = $this->line('fall_risk', at: '2026-11-29 11:00');
        $this->assertSame(['Fall risk to assess', '/ipd?view=ward&show=fall_risk', false], [$line['label'], $line['to'], $line['urgent']]);
        $this->assertSame([['text' => 'General Ward · Bed 3 · Sample Patient', 'detail' => 'Not assessed since admission at 9:00 AM', 'to' => "/ipd/{$stay->id}?tab=charts&part=morse&assess=1"]], $line['rows']);
        $this->assertFalse($this->line('fall_risk', at: '2026-11-29 19:59')['urgent']);
        $this->assertTrue($this->line('fall_risk', at: '2026-11-29 20:00')['urgent']);

        // Scored on the chart: the line goes until the next day.
        Sanctum::actingAs($this->nurse);
        $answers = ['falls' => 'no', 'secondary' => 'yes', 'aid' => 'none', 'iv' => 'no', 'gait' => 'weak', 'mental' => 'oriented'];
        $this->postJson("/api/ipd/admissions/{$stay->id}/chart/scores", ['answers' => $answers])->assertCreated();
        $this->assertNull($this->line('fall_risk'));
        $this->assertNull($this->line('fall_risk', at: '2026-11-30 19:59'));
        $this->assertSame('Due again: last scored yesterday at 8:00 PM (daily)', $this->rowOf($this->line('fall_risk', at: '2026-11-30 20:00'), $stay));
    }

    public function test_an_evening_admission_presses_only_at_the_morning_handover(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 19:40');

        $this->assertNull($this->line('fall_risk', at: '2026-11-29 21:39'));
        $this->assertFalse($this->line('fall_risk', at: '2026-11-29 21:40')['urgent']);
        $this->assertFalse($this->line('fall_risk', at: '2026-11-30 07:59')['urgent']);
        $this->assertTrue($this->line('fall_risk', at: '2026-11-30 08:00')['urgent']);
        $this->assertSame('Not assessed since admission yesterday at 7:40 PM', $this->rowOf($this->line('fall_risk'), $stay));
    }

    public function test_the_score_is_due_again_daily_after_a_bed_move_a_fall_or_an_operation_since_it(): void
    {
        $daily = $this->stay($this->bed('General Ward', '1'), 'Sample Daily');
        $withinWard = $this->stay($this->bed('General Ward', '2'), 'Sample Within');
        $acrossWards = $this->stay($this->bed('General Ward', '3'), 'Sample Across');
        $fell = $this->stay($this->bed('General Ward', '4'), 'Sample Fell');
        $operated = $this->stay($this->bed('General Ward', '5'), 'Sample Operated');
        foreach ([$daily, $withinWard, $acrossWards, $fell, $operated] as $stay) {
            $this->score($stay, '2026-11-28 08:10');
        }
        BedCharges::moveTo($withinWard, $this->bed('General Ward', '12')->id, Carbon::parse('2026-11-28 15:10'));
        BedCharges::moveTo($acrossWards, $this->bed('ICU', '2')->id, Carbon::parse('2026-11-28 15:10'));
        AdmissionNote::create(['admission_id' => $fell->id, 'kind' => 'nursing', 'noted_at' => '2026-11-28 06:00', 'body' => 'Fell before the score.', 'created_by' => $this->nurse->id])->forceFill(['fell_at' => '2026-11-28 05:40'])->save();
        AdmissionNote::create(['admission_id' => $operated->id, 'kind' => 'ot', 'noted_at' => '2026-11-28 13:10', 'body' => 'Sample operation.', 'created_by' => $this->doctor->id]);
        $this->travelTo('2026-11-28 23:00');
        $note = AdmissionNote::create(['admission_id' => $fell->id, 'kind' => 'nursing', 'noted_at' => '2026-11-28 23:00', 'body' => 'Found on the floor.', 'created_by' => $this->nurse->id]);
        $note->forceFill(['fell_at' => '2026-11-28 22:40'])->save();

        $line = $this->line('fall_risk', at: '2026-11-28 23:00');
        $this->assertNull($this->rowOf($line, $daily));
        $this->assertSame('Due again: moved to General Ward · Bed 12 at 3:10 PM', $this->rowOf($line, $withinWard));
        $this->assertSame('Due again: moved to ICU · Bed 2 at 3:10 PM', $this->rowOf($line, $acrossWards));
        $this->assertSame('Due again: fell at 10:40 PM', $this->rowOf($line, $fell));
        $this->assertSame('Due again: after an operation (OT note at 1:10 PM)', $this->rowOf($line, $operated));
        // A fall presses at once; a move or an operation, from the handover after it (8 PM): all press at 11 PM.
        $this->assertTrue($line['urgent']);
        $this->assertSame(4, $line['count']);

        // The daily score: due 24 hours after the last, not a minute before.
        $this->assertNull($this->rowOf($this->line('fall_risk', at: '2026-11-29 08:09'), $daily));
        $this->assertSame('Due again: last scored yesterday at 8:10 AM (daily)', $this->rowOf($this->line('fall_risk', at: '2026-11-29 08:10'), $daily));
    }

    public function test_a_fall_written_up_after_the_last_score_with_a_time_before_it_makes_the_score_due_from_when_it_was_recorded(): void
    {
        $night = $this->stay($this->bed('General Ward', '5'), 'Sample Night Fall');
        $known = $this->stay($this->bed('General Ward', '6'), 'Sample Fall Known');
        // Bed 6's fall was on record at 3 AM, before its score; its note's words are mended after the score.
        $this->travelTo('2026-11-30 03:00');
        $before = AdmissionNote::create(['admission_id' => $known->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 03:00', 'body' => 'Sample: found on the floor.', 'created_by' => $this->nurse->id]);
        $before->forceFill(['fell_at' => Carbon::parse('2026-11-30 02:40')])->save();
        // The daily scores at 7:30 AM, History of falls No: nothing was on record yet about bed 5's night.
        $this->travelTo('2026-11-30 07:30');
        foreach ([$night, $known] as $stay) {
            AdmissionScore::create(['admission_id' => $stay->id, 'scored_at' => '2026-11-30 07:30', 'items' => [['key' => 'falls', 'answer' => 'no', 'points' => 0]], 'total' => 15, 'band' => 'low', 'scored_by' => $this->other->id]);
        }
        // At 7:45 AM the night nurse writes her note: the patient fell at 2:40 AM.
        $this->travelTo('2026-11-30 07:45');
        $note = AdmissionNote::create(['admission_id' => $night->id, 'kind' => 'nursing', 'noted_at' => '2026-11-30 07:45', 'body' => 'Sample: fell at night, no injury seen.', 'created_by' => $this->nurse->id]);
        $note->forceFill(['fell_at' => Carbon::parse('2026-11-30 02:40')])->save();
        $this->travelTo('2026-11-30 08:05');
        $before->update(['body' => 'Sample: found on the floor, helped back to bed.']);

        // Due again from the moment the fall was recorded, and pressing at once, as a fall timed after the score is.
        $line = $this->line('fall_risk', at: '2026-11-30 09:00');
        $this->assertSame('Due again: fell at 2:40 AM (recorded 7:45 AM, after the last score)', $this->rowOf($line, $night));
        $this->assertTrue($line['urgent']);
        // A fall on record before the score was entered is not asked again, however late its note's words were mended.
        $this->assertNull($this->rowOf($line, $known));
        Sanctum::actingAs($this->nurse);
        $ward = collect($this->getJson('/api/ipd/ward')->assertOk()->json('beds'))->firstWhere('admission_id', $night->id)['nursing']['fall_risk'];
        $this->assertSame(['fall', '2026-11-30 07:45', '2026-11-30 07:45'], [$ward['occasion'], $ward['due_from'], $ward['urgent_from']]);
        // The fall-risk part says why, and a score saved now is filed under the fall; then nothing is due until tomorrow.
        $url = "/api/ipd/admissions/{$night->id}/chart/scores";
        $this->assertSame(['why' => 'Due again: fell at 2:40 AM (recorded 7:45 AM, after the last score)', 'occasion' => 'fall'], $this->getJson($url)->assertOk()->json('due'));
        $this->assertNull($this->getJson("/api/ipd/admissions/{$known->id}/chart/scores")->assertOk()->json('due'));
        $answers = ['falls' => 'yes', 'secondary' => 'no', 'aid' => 'none', 'iv' => 'no', 'gait' => 'normal', 'mental' => 'oriented'];
        $this->postJson($url, ['answers' => $answers])->assertCreated();
        $this->assertSame('fall', AdmissionScore::query()->where('admission_id', $night->id)->latest('id')->value('occasion'));
        $this->assertNull($this->rowOf($this->line('fall_risk'), $night));
        $this->assertNull($this->rowOf($this->line('fall_risk', at: '2026-12-01 08:59'), $night));
    }

    public function test_a_fall_ticked_on_an_earlier_note_after_the_last_score_makes_the_score_due_from_when_it_was_ticked(): void
    {
        $stay = $this->stay($this->bed('General Ward', '5'), 'Sample Late Tick');
        $notes = "/api/ipd/admissions/{$stay->id}/notes";
        $scores = "/api/ipd/admissions/{$stay->id}/chart/scores";
        $answers = fn (string $falls) => ['falls' => $falls, 'secondary' => 'no', 'aid' => 'none', 'iv' => 'no', 'gait' => 'normal', 'mental' => 'oriented'];
        Sanctum::actingAs($this->nurse);
        // 7:15 AM: the night nurse's note, nothing about a fall yet; 7:30 AM: the daily score, History of falls No.
        $this->travelTo('2026-11-30 07:15');
        $this->postJson($notes, ['kind' => 'nursing', 'noted_at' => '2026-11-30 07:15', 'body' => 'Sample: quiet night.'])->assertCreated();
        $note = AdmissionNote::query()->latest('id')->firstOrFail();
        $this->travelTo('2026-11-30 07:30');
        $this->postJson($scores, ['answers' => $answers('no')])->assertCreated();
        // 7:45 AM: her 7:15 note is changed to record that the patient fell at 2:40 AM.
        $this->travelTo('2026-11-30 07:45');
        $this->putJson("{$notes}/{$note->id}", ['noted_at' => '2026-11-30 07:15', 'body' => 'Sample: fell at 2:40 AM, no injury seen.', 'fell' => true, 'fell_at' => '2026-11-30 02:40'])->assertOk();

        // Due again from when the fall was put on record, not when its note was first written, and pressing at once.
        $line = $this->line('fall_risk', at: '2026-11-30 09:00');
        $this->assertSame('Due again: fell at 2:40 AM (recorded 7:45 AM, after the last score)', $this->rowOf($line, $stay));
        $this->assertTrue($line['urgent']);
        Sanctum::actingAs($this->nurse);
        $ward = collect($this->getJson('/api/ipd/ward')->assertOk()->json('beds'))->firstWhere('admission_id', $stay->id)['nursing']['fall_risk'];
        $this->assertSame(['fall', '2026-11-30 07:45', '2026-11-30 07:45'], [$ward['occasion'], $ward['due_from'], $ward['urgent_from']]);
        // The next score is filed under the fall, and the row goes.
        $this->postJson($scores, ['answers' => $answers('yes')])->assertCreated();
        $this->assertSame('fall', AdmissionScore::query()->where('admission_id', $stay->id)->latest('id')->value('occasion'));
        $this->assertNull($this->rowOf($this->line('fall_risk'), $stay));
    }

    public function test_a_fall_recorded_again_on_a_later_note_is_one_fall_and_not_asked_again_once_a_score_counted_it(): void
    {
        $stay = $this->stay($this->bed('General Ward', '6'), 'Sample Fell Once');
        $notes = "/api/ipd/admissions/{$stay->id}/notes";
        $scores = "/api/ipd/admissions/{$stay->id}/chart/scores";
        $fell = fn (string $at, string $words) => ['kind' => 'nursing', 'noted_at' => $at, 'body' => $words, 'fell' => true, 'fell_at' => '2026-11-30 02:40'];
        Sanctum::actingAs($this->nurse);
        // 3:00 AM: a note records that the patient fell at 2:40 AM; 7:30 AM: the score counts it, filed under the fall.
        $this->travelTo('2026-11-30 03:00');
        $this->postJson($notes, $fell('2026-11-30 03:00', 'Sample: found on the floor.'))->assertCreated();
        $this->travelTo('2026-11-30 07:30');
        $this->postJson($scores, ['answers' => ['falls' => 'yes', 'secondary' => 'no', 'aid' => 'none', 'iv' => 'no', 'gait' => 'normal', 'mental' => 'oriented']])->assertCreated();
        $this->assertSame('fall', AdmissionScore::query()->where('admission_id', $stay->id)->latest('id')->value('occasion'));
        // 7:45 AM: another note records the same fall.
        $this->travelTo('2026-11-30 07:45');
        $this->postJson($notes, $fell('2026-11-30 07:45', 'Sample: fell at 2:40 AM, no injury seen.'))->assertCreated();

        // On record since 3:00 AM, and counted: nothing is due until the daily score.
        $this->assertNull($this->rowOf($this->line('fall_risk', at: '2026-11-30 09:00'), $stay));
        Sanctum::actingAs($this->nurse);
        $this->assertNull($this->getJson($scores)->assertOk()->json('due'));
        $this->assertSame('Due again: last scored yesterday at 7:30 AM (daily)', $this->rowOf($this->line('fall_risk', at: '2026-12-01 07:30'), $stay));
    }

    public function test_the_doubled_bed_rows_from_before_29_november_are_no_move(): void
    {
        $bed = $this->bed('General Ward', '6');
        $stay = $this->stay(null, 'Sample Doubled', '2026-11-27 08:00');
        $stay->update(['bed_id' => $bed->id]);
        // As every admission wrote them until 29 Nov: a second row in the same bed, from the moment the first ended.
        AdmissionBed::create(['admission_id' => $stay->id, 'bed_id' => $bed->id, 'ward' => 'General Ward', 'bed_no' => '6', 'from_at' => '2026-11-27 08:00', 'to_at' => '2026-11-28 10:00:05']);
        AdmissionBed::create(['admission_id' => $stay->id, 'bed_id' => $bed->id, 'ward' => 'General Ward', 'bed_no' => '6', 'from_at' => '2026-11-28 10:00:05']);
        $this->score($stay, '2026-11-28 09:00');

        $this->assertNull($this->rowOf($this->line('fall_risk', at: '2026-11-28 12:00'), $stay));
    }

    public function test_a_reopened_case_counts_from_the_reopening_in_its_own_bed_or_with_none(): void
    {
        $bed = $this->bed('General Ward', '7');
        $own = $this->stay($bed, 'Sample Own Bed', '2026-11-25 08:00');
        $taken = $this->stay($this->bed('General Ward', '8'), 'Sample Bed Taken', '2026-11-25 08:00');
        foreach ([$own, $taken] as $stay) {
            $this->full($stay, '2026-11-26 10:00');
            $this->score($stay, '2026-11-26 10:00');
        }
        // Discharged on the 27th and reopened at 9 AM on the 29th: one back in its own bed, one whose bed was taken.
        AdmissionBed::where('admission_id', $own->id)->update(['to_at' => '2026-11-27 12:00']);
        AdmissionBed::where('admission_id', $taken->id)->update(['to_at' => '2026-11-27 12:00']);
        BedCharges::moveTo($own, $bed->id, Carbon::parse('2026-11-29 09:00'));
        $own->update(['reopened_at' => '2026-11-29 09:00']);
        $taken->update(['reopened_at' => '2026-11-29 09:00', 'bed_id' => null]);

        $this->travelTo('2026-11-29 09:30');
        $todo = $this->todo();
        $this->assertArrayNotHasKey('ipd.vitals_due', $todo);
        $this->assertArrayNotHasKey('ipd.fall_risk', $todo);
        $line = $this->line('fall_risk', at: '2026-11-29 11:00');
        $this->assertSame('Not assessed since the case was reopened at 9:00 AM', $this->rowOf($line, $own));
        $this->assertSame('Not assessed since the case was reopened at 9:00 AM', $this->rowOf($line, $taken));
        // No round since the reopening: said as the reopening, never as a round charted at 9:00 AM.
        $line = $this->line('vitals_due', at: '2026-11-29 14:00');
        $this->assertSame('Vitals not recorded since the case was reopened at 9:00 AM', $this->rowOf($line, $taken));
        $this->assertSame('Vitals not recorded since the case was reopened at 9:00 AM', $this->rowOf($line, $own));
        $vitals = collect($this->getJson('/api/ipd/ward')->assertOk()->json('beds'))->firstWhere('admission_id', $taken->id)['nursing']['vitals'];
        $this->assertSame([null, '2026-11-29 09:00', null], [$vitals['last_at'], $vitals['reopened_at'], $vitals['by']]);
        // The next day it says which day.
        $this->assertSame('Vitals not recorded since the case was reopened yesterday at 9:00 AM', $this->rowOf($this->line('vitals_due', at: '2026-11-30 08:00'), $taken));
    }

    // ---- Who sees the lines, how many, in what order ----

    public function test_only_those_who_chart_and_do_not_approve_ipd_work_see_the_nursing_lines(): void
    {
        $this->stay($this->bed('General Ward', '1'), 'Sample Patient', '2026-11-28 08:00');
        $keys = ['ipd.vitals_due', 'ipd.handover_write', 'ipd.fall_risk'];
        $seen = fn (User $who) => array_values(array_intersect($keys, array_keys($this->todo($who))));

        $this->travelTo('2026-11-29 19:30');
        $this->assertSame($keys, $seen($this->nurse));
        $this->assertSame($keys, $seen(User::factory()->create(['role' => 'frontdesk', 'permissions' => ['canChartIpd' => true]])));
        foreach (['doctor', 'admin', 'manager', 'frontdesk', 'lab_tech', 'pharmacist'] as $role) {
            $this->assertSame([], $seen(User::factory()->create(['role' => $role])), $role);
        }
        $this->assertSame([], $seen(User::factory()->create(['role' => 'nurse', 'permissions' => ['canChartIpd' => false]])));
    }

    public function test_each_line_lists_ten_rows_pressing_first_and_sends_the_rest_to_the_ward_view(): void
    {
        $stays = [];
        foreach (range(1, 12) as $n) {
            $stays[$n] = $this->stay($this->bed('General Ward', (string) $n), "Sample Patient {$n}", '2026-11-29 01:00');
        }
        // Bed 12's vitals press (none since 1 AM); the others' last round was at 4 AM.
        foreach (range(1, 11) as $n) {
            $this->full($stays[$n], '2026-11-29 04:00');
        }
        $line = $this->line('vitals_due', at: '2026-11-29 09:30');
        $this->assertSame([12, 10, 2, true], [$line['count'], count($line['rows']), $line['more'], $line['urgent']]);
        $this->assertSame('General Ward · Bed 12 · Sample Patient 12', $line['rows'][0]['text']);
        $this->assertSame(['General Ward · Bed 1 · Sample Patient 1', 'General Ward · Bed 2 · Sample Patient 2'], [$line['rows'][1]['text'], $line['rows'][2]['text']]);
        $this->assertSame('/ipd?view=ward&show=vitals', $line['to']);
    }

    public function test_inside_a_handover_window_the_handover_lines_come_right_after_the_medicines(): void
    {
        $stay = $this->stay($this->bed('General Ward', '1'), 'Sample Patient', '2026-11-28 08:00');
        $this->travelTo('2026-11-29 19:10');
        $this->handover($stay, '2026-11-29 08:00', $this->nurse, marked: '2026-11-29 07:50');
        $keys = fn (User $who) => array_values(array_filter(array_keys($this->todo($who)), fn (string $k) => in_array($k, ['ipd.medicines_due', 'ipd.vitals_due', 'ipd.handover_write', 'ipd.handover_take', 'ipd.fall_risk'], true)));

        $this->assertSame(['ipd.handover_write', 'ipd.vitals_due', 'ipd.fall_risk'], $keys($this->other));
        $this->travelTo('2026-11-29 22:30');
        $this->assertSame(['ipd.vitals_due', 'ipd.fall_risk'], $keys($this->other));
    }

    // ---- Never blanked by a reader that fails ----

    public function test_a_fact_that_cannot_be_read_is_listed_to_be_checked_by_hand_and_the_rest_stays(): void
    {
        $one = $this->stay($this->bed('General Ward', '1'), 'Sample One', '2026-11-20 08:00');
        $two = $this->stay($this->bed('General Ward', '2'), 'Sample Two', '2026-11-20 08:00');
        $this->full($one, '2026-11-29 09:00');
        Exceptions::fake();
        Schema::drop('admission_scores');

        $todo = $this->todo();
        $this->assertSame([
            ['text' => 'General Ward · Bed 1 · Sample One', 'detail' => 'The nursing checks could not be worked out: open the chart and check by hand.', 'to' => "/ipd/{$one->id}?tab=charts&part=morse&assess=1"],
            ['text' => 'General Ward · Bed 2 · Sample Two', 'detail' => 'The nursing checks could not be worked out: open the chart and check by hand.', 'to' => "/ipd/{$two->id}?tab=charts&part=morse&assess=1"],
        ], $todo['ipd.fall_risk']['rows']);
        $this->assertTrue($todo['ipd.fall_risk']['urgent']);
        // The vitals still read as they are, and the other IPD lines are still there.
        $this->assertSame(['Vitals not recorded since admission on 20 Nov at 8:00 AM'], array_column($todo['ipd.vitals_due']['rows'], 'detail'));
        $this->assertSame(2, $todo['ipd.long_stay']['count']);
        Exceptions::assertReported(QueryException::class);
    }

    public function test_when_no_nursing_fact_can_be_read_every_line_lists_every_patient_to_check_by_hand(): void
    {
        $one = $this->stay($this->bed('General Ward', '1'), 'Sample One', '2026-11-20 08:00');
        $this->travelTo('2026-11-29 19:30');
        Exceptions::fake();
        foreach (['admission_scores', 'admission_vitals', 'admission_notes'] as $table) {
            Schema::drop($table);
        }

        $todo = $this->todo();
        $check = 'The nursing checks could not be worked out: open the chart and check by hand.';
        foreach (['handover_write' => 'notes&write=handover', 'handover_take' => 'notes', 'vitals_due' => 'charts&part=vitals', 'fall_risk' => 'charts&part=morse&assess=1'] as $key => $to) {
            $this->assertSame([['text' => 'General Ward · Bed 1 · Sample One', 'detail' => $check, 'to' => "/ipd/{$one->id}?tab={$to}"]], $todo["ipd.{$key}"]['rows'], $key);
            $this->assertTrue($todo["ipd.{$key}"]['urgent'], $key);
        }
        $this->assertSame(1, $todo['ipd.long_stay']['count']);
    }

    public function test_when_the_reader_fails_whole_each_line_says_so_once_and_presses(): void
    {
        // WardNursing guards each of its reads, so it cannot be made to fail whole from outside: the line is asked
        // directly, as To do builds it when the reader's answer is missing.
        $line = (new \ReflectionMethod(ToDoList::class, 'nursingLine'))->invoke(null, 'vitals_due', 'Vitals not recorded in 4 hours', 'Help.', 'vitals', null, fn () => throw new \LogicException('not asked'));
        $this->assertSame(['count' => 1, 'urgent' => true, 'more' => 0], ['count' => $line['count'], 'urgent' => $line['urgent'], 'more' => $line['more']]);
        $this->assertSame([['text' => 'The admitted patients', 'detail' => 'The nursing checks could not be worked out: open the chart and check by hand.', 'to' => '/ipd?view=ward&show=vitals']], $line['rows']);
        // And a line whose own rows throw says the same, never nothing.
        Exceptions::fake();
        $line = (new \ReflectionMethod(ToDoList::class, 'nursingLine'))->invoke(null, 'fall_risk', 'Fall risk to assess', 'Help.', 'fall_risk', ['beds' => []], fn () => throw new \RuntimeException('odd data'));
        $this->assertSame(['/ipd?view=ward&show=fall_risk', true], [$line['rows'][0]['to'], $line['urgent']]);
        Exceptions::assertReported(\RuntimeException::class);
    }

    public function test_to_do_is_read_in_the_same_few_queries_however_many_beds_are_full(): void
    {
        // Every bed, in both fills, holds every nursing fact the lines name someone for (A36): a round by one nurse and a
        // partial one, a Morse by another, a handover given by one nurse and taken by another, a note changed after it
        // was taken, a fall, an operation note and a bed move; and one bed of each fill is a reopened case.
        $fill = function (int $from, int $to) {
            for ($n = $from; $n <= $to; $n++) {
                $bed = $this->bed('General Ward', (string) $n);
                $stay = $this->stay($bed, "Sample Patient {$n}", '2026-11-28 08:00');
                BedCharges::moveTo($stay, $this->bed('ICU', "I{$n}")->id, Carbon::parse('2026-11-29 07:10'), $this->nurse->id);
                $this->full($stay, '2026-11-29 03:00');
                $this->round($stay, '2026-11-29 08:30', ['bp_systolic' => 120, 'bp_diastolic' => 80], $this->other);
                $this->score($stay, '2026-11-28 09:00', $this->other);
                $taken = $this->handover($stay, '2026-11-29 08:00', marked: '2026-11-29 07:45');
                $this->taken($taken, $this->other, '2026-11-29 08:05');
                $changed = $this->handover($stay, '2026-11-29 08:00', marked: '2026-11-29 07:50');
                $this->taken($changed, $this->other, '2026-11-29 08:06');
                $changed->update(['body' => 'Changed after it was taken.']);
                $this->handover($stay, '2026-11-29 08:00', $this->other, marked: '2026-11-29 07:55');
                AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 03:00', 'body' => 'Fell.', 'created_by' => $this->nurse->id])->forceFill(['fell_at' => '2026-11-29 02:40'])->save();
                AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'ot', 'noted_at' => '2026-11-28 11:00', 'body' => 'Sample operation.', 'created_by' => $this->doctor->id]);
                if ($n === $from) {
                    $stay->update(['reopened_at' => '2026-11-28 20:00']);
                }
            }
        };
        $third = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse C']);
        $queries = function () use ($third) {
            Sanctum::actingAs($third);
            DB::flushQueryLog();
            DB::enableQueryLog();
            $this->getJson('/api/todo')->assertOk();
            DB::disableQueryLog();

            return count(DB::getQueryLog());
        };
        $fill(1, 2);
        // The first screen of the run also asks once which branches there are, kept for the rest of it.
        $queries();
        $few = $queries();
        $fill(3, 8);

        $this->assertSame($few, $queries());
        $todo = $this->todo($third);
        $this->assertSame([8, 8, 8], [$todo['ipd.vitals_due']['count'], $todo['ipd.fall_risk']['count'], $todo['ipd.handover_take']['count']]);
    }

    // ---- The bottles on the medicines line (the IV chart's fields of DoseSlots::ward(), from a fixture) ----

    public function test_the_medicines_line_words_the_bottles_the_iv_chart_reports(): void
    {
        $medicinesOf = new \ReflectionMethod(ToDoList::class, 'medicinesOf');
        $bed = [
            'failed' => false, 'stat' => [], 'overdue' => [], 'next' => null,
            'due' => [['title' => 'Sample saline 500 ml', 'at' => '2026-11-29 14:00', 'state' => 'due', 'other_order_dose' => null, 'course_ended_on' => null, 'open_bottle' => ['dose_id' => 4, 'at' => '2026-11-29 06:05']]],
            'untimed' => [
                ['title' => 'Sample RL 500 ml', 'running_since' => '2026-11-29 10:30', 'check_from' => '2026-11-30 10:30'],
                ['title' => 'Sample DNS 500 ml', 'running_since' => '2026-11-28 10:30', 'check_from' => '2026-11-29 10:30'],
                ['title' => 'Inj Sample Paracetamol'],
            ],
            'bottles_stopped' => [['dose_id' => 9, 'order_id' => 3, 'title' => 'Sample KCl drip', 'started_at' => '2026-11-29 09:00', 'rate' => null, 'stopped_at' => '2026-11-29 15:10', 'stopped_by' => 'Dr Sample Rao']],
        ];
        [$detail, $count, $pressing] = $medicinesOf->invoke(null, $bed, '2026-11-29', Carbon::parse('2026-11-29 15:30'));
        $this->assertSame(
            'Stopped at 3:10 PM by Dr Sample Rao while running (since 9:00 AM): Sample KCl drip, take it down, then record Finished'
            .' · No end recorded since yesterday 10:30 AM (29 h): Sample DNS 500 ml, check it'
            .' · Due 2 PM: Sample saline 500 ml (the 6:05 AM bottle is still recorded as running: check it)'
            .' · Running since 10:30 AM: Sample RL 500 ml · Times not set: Inj Sample Paracetamol',
            $detail,
        );
        $this->assertSame([3, true], [$count, $pressing]);
        // A bed whose only news is a bottle with no set times, recorded running for a day, is listed and presses.
        [$detail, $count, $pressing] = $medicinesOf->invoke(null, ['failed' => false, 'stat' => [], 'overdue' => [], 'due' => [], 'next' => null, 'untimed' => [$bed['untimed'][1]]], '2026-11-29', Carbon::parse('2026-11-29 10:30'));
        $this->assertSame(['No end recorded since yesterday 10:30 AM (24 h): Sample DNS 500 ml, check it', 1, true], [$detail, $count, $pressing]);
        // Before its day is out it is only said beside the rest, and never listed alone.
        $this->assertSame(['', 0, false], $medicinesOf->invoke(null, ['failed' => false, 'stat' => [], 'overdue' => [], 'due' => [], 'next' => null, 'untimed' => [$bed['untimed'][0]]], '2026-11-29', Carbon::parse('2026-11-29 15:30')));
    }

    // ---- The settings in force ----

    public function test_the_hours_follow_the_nursing_times_in_force(): void
    {
        Setting::updateOrCreate(['key' => 'ipd_nursing'], ['value' => ['vitals_hours' => 6, 'fall_risk_first_hours' => 4]]);
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', '2026-11-29 06:00');

        $this->assertNull($this->line('vitals_due', at: '2026-11-29 12:59'));
        $line = $this->line('vitals_due', at: '2026-11-29 13:00');
        $this->assertSame(['Vitals not recorded in 6 hours', 'Vitals not recorded since admission at 6:00 AM'], [$line['label'], $this->rowOf($line, $stay)]);
        $this->assertNull($this->line('fall_risk', at: '2026-11-29 09:59'));
        $this->assertNotNull($this->line('fall_risk', at: '2026-11-29 10:00'));
    }
}
