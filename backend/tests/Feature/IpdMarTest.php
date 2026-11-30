<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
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
 * The medicine chart on the ward: orders whose word and marks agree, each dose filed in the time it was given for
 * with the server's clock, the checks against a second dose too close to another, telephone orders and their
 * confirmation, and the chart sent with every answer. Made-up staff, patients and medicines throughout.
 */
class IpdMarTest extends TestCase
{
    use RefreshDatabase;

    private User $doctor;

    private User $nurse;

    private Admission $case;

    private string $url;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-28 09:00');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
        Sanctum::actingAs($this->nurse);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800]);
        $id = $this->postJson('/api/ipd/admissions', ['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-28 08:00', 'reason' => 'Fever'])->assertCreated()->json('id');
        $this->case = Admission::findOrFail($id);
        $this->url = "/api/ipd/admissions/{$id}/chart";
    }

    /** The doctor writes an order; the new order's id. */
    private function write(array $body, ?User $as = null): int
    {
        Sanctum::actingAs($as ?? $this->doctor);

        return (int) collect($this->postJson("{$this->url}/orders", $body + ['kind' => 'medicine', 'title' => 'Inj Sample 1g'])->assertCreated()->json('orders'))->max('id');
    }

    private function give(int $order, array $body, ?User $as = null): TestResponse
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return $this->postJson("{$this->url}/orders/{$order}/doses", $body);
    }

    private function timed(array $slots): array
    {
        return ['slots' => $slots, 'prn' => false, 'stat' => false];
    }

    /** @return list<string> */
    private function givenAt(int $order): array
    {
        return AdmissionDose::where('admission_order_id', $order)->orderBy('id')->get()->map(fn (AdmissionDose $d) => $d->given_at->format('Y-m-d H:i'))->all();
    }

    private function cellOf(array $mar, string $day, int $order, string $slot): ?array
    {
        foreach ($mar['days'] as $d) {
            foreach ($d['date'] === $day ? $d['rows'] : [] as $row) {
                if ($row['order_id'] === $order) {
                    return $slot === 'STAT' ? $row['stat'] : ($row['cells'][$slot] ?? null);
                }
            }
        }

        return null;
    }

    // ---- Orders (C18) ----

    public function test_a_medicines_word_and_its_marks_must_agree(): void
    {
        Sanctum::actingAs($this->doctor);
        $post = fn (array $body) => $this->postJson("{$this->url}/orders", $body + ['kind' => 'medicine', 'title' => 'Inj Sample 1g']);

        // A page not refreshed writes "Stat" as before, and it is a real STAT.
        $stat = AdmissionOrder::findOrFail(collect($post(['frequency' => 'Stat'])->assertCreated()->json('orders'))->max('id'));
        $this->assertSame([true, null, 'Stat'], [$stat->stat, $stat->slots, $stat->frequency]);
        $post(['frequency' => 'Stat then BD'])->assertStatus(422)->assertJsonValidationErrors('frequency');
        $post(['frequency' => 'Stat', 'stat' => false])->assertStatus(422)->assertJsonValidationErrors('frequency');

        // The new form's marks.
        $post(['frequency' => 'BD'] + $this->timed(['10:00']))->assertStatus(422)->assertJsonValidationErrors('slots')->assertJsonMissingValidationErrors('slots.0');
        $post(['frequency' => 'SOS'] + $this->timed(['10:00']))->assertStatus(422)->assertJsonValidationErrors('slots');
        $post(['frequency' => 'BD', 'prn' => true, 'slots' => []])->assertStatus(422)->assertJsonValidationErrors('frequency');
        $post(['frequency' => 'BD'] + $this->timed(['10:00', '11:00']))->assertStatus(422)->assertJsonPath('errors.slots.0', 'Choose times from the chart’s columns.');
        $post(['frequency' => 'BD'] + $this->timed(['10:00', '10:00']))->assertStatus(422)->assertJsonPath('errors.slots.0', 'A time is ticked twice.');
        $post(['frequency' => '1-1-1'] + $this->timed(['10:00', '22:00']))->assertStatus(422)->assertJsonPath('errors.slots.0', '1-1-1 is three times a day: tick three times, or write another word.');
        $post(['frequency' => ''] + $this->timed(['10:00']))->assertStatus(422)->assertJsonValidationErrors('frequency');
        $post(['frequency' => 'STAT', 'stat' => true, 'slots' => ['10:00']])->assertStatus(422)->assertJsonValidationErrors('slots');
        $post(['frequency' => 'STAT', 'stat' => true, 'prn' => true, 'slots' => []])->assertStatus(422)->assertJsonValidationErrors('stat');
        $post(['frequency' => 'BD', 'stat' => true, 'slots' => []])->assertStatus(422)->assertJsonValidationErrors('frequency');
        $post(['frequency' => 'TDS', 'dose' => '8 units', 'dose_each_time' => true] + $this->timed(['06:00', '14:00', '22:00']))->assertStatus(422)->assertJsonValidationErrors('dose');
        $post(['frequency' => 'OD', 'planned_stop_on' => '2026-11-27'] + $this->timed(['10:00']))->assertStatus(422)->assertJsonValidationErrors('planned_stop_on');

        // What is saved: the ticks in time order, STAT and SOS filled in when How often was left empty.
        $bd = AdmissionOrder::findOrFail(collect($post(['frequency' => 'BD', 'planned_stop_on' => '2026-12-02'] + $this->timed(['22:00', '10:00']))->assertCreated()->json('orders'))->max('id'));
        $this->assertSame([['10:00', '22:00'], false, false, '2026-12-02'], [$bd->slots, $bd->prn, $bd->stat, $bd->planned_stop_on->toDateString()]);
        $this->assertSame('STAT', AdmissionOrder::findOrFail(collect($post(['stat' => true, 'slots' => []])->assertCreated()->json('orders'))->max('id'))->frequency);
        $this->assertSame('SOS', AdmissionOrder::findOrFail(collect($post(['prn' => true, 'slots' => []])->assertCreated()->json('orders'))->max('id'))->frequency);
        $this->assertSame([], AdmissionOrder::findOrFail(collect($post(['frequency' => '6 hourly'] + $this->timed([]))->assertCreated()->json('orders'))->max('id'))->slots);

        // An instruction carries none of the medicine chart's marks.
        $post(['kind' => 'instruction', 'title' => 'Soft diet', 'prn' => false, 'slots' => []])->assertCreated();
        $post(['kind' => 'instruction', 'title' => 'Soft diet', 'slots' => ['10:00']])->assertStatus(422)->assertJsonPath('errors.slots.0', 'Only a medicine order has times, STAT or a course.');
        $post(['kind' => 'instruction', 'title' => 'Soft diet', 'dose_each_time' => true])->assertStatus(422)->assertJsonValidationErrors('dose_each_time');
        $post(['kind' => 'instruction', 'title' => 'Soft diet', 'telephone_doctor_id' => User::factory()->create(['role' => 'doctor'])->id])->assertStatus(422)->assertJsonPath('errors.telephone_doctor_id.0', 'A telephone order is for a medicine.');
        $instruction = AdmissionOrder::where('kind', 'instruction')->firstOrFail();
        $this->assertSame([null, null, null], [$instruction->slots, $instruction->prn, $instruction->stat]);
    }

    // ---- Recording a dose in its cell (C9) ----

    public function test_a_dose_is_filed_in_its_time_and_carries_the_servers_clock_or_the_time_it_was_given(): void
    {
        $bd = $this->write(['frequency' => 'BD'] + $this->timed(['10:00', '22:00']));

        $this->travelTo('2026-11-28 10:05');
        $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-28'])->assertCreated();
        // Entered next morning with the time it was given: kept exactly as sent.
        $this->travelTo('2026-11-29 06:30');
        $this->give($bd, ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-28', 'given_at' => '2026-11-28 22:10'])->assertCreated();
        $this->assertSame(['2026-11-28 10:05', '2026-11-28 22:10'], $this->givenAt($bd));
        $this->assertSame([['10:00', '2026-11-28'], ['22:00', '2026-11-28']], AdmissionDose::orderBy('id')->get()->map(fn ($d) => [$d->slot, $d->slot_on->toDateString()])->all());

        $this->give($bd, ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-29'])->assertStatus(422)->assertJsonPath('errors.slot.0', 'The 10 PM dose can be recorded from 7 PM.');
        $this->give($bd, ['status' => 'given', 'slot' => '22:00'])->assertStatus(422)->assertJsonPath('errors.slot.0', 'Choose the day of this dose on the medicine chart.');
        $this->give($bd, ['status' => 'given', 'slot' => '22:00', 'slot_on' => '29 Nov'])->assertStatus(422)->assertJsonValidationErrors('slot')->assertJsonMissingValidationErrors('slot_on');
        $this->travelTo('2026-11-29 14:30');
        $this->give($bd, ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 14:05'])->assertStatus(422)
            ->assertJsonPath('errors.given_at.0', '2:05 PM is not near the 10 PM dose of 29 Nov: record it under the dose it was given for.');
        $this->give($bd, ['status' => 'given', 'slot' => '14:00', 'slot_on' => '2026-11-29'])->assertStatus(422)->assertJsonPath('errors.slot.0', 'This medicine is not charted at 2 PM on 29 Nov.');
        // Past its window, a dose is recorded only with the time it was given.
        $this->travelTo('2026-11-29 21:30');
        $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.given_at.0', 'The 10 AM dose of 29 Nov is past. If it was given, enter the time it was given.');
        // Given early, inside the window: accepted.
        $this->travelTo('2026-11-29 20:30');
        $this->give($bd, ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $this->assertSame('2026-11-29 20:30', $this->givenAt($bd)[2]);
    }

    public function test_a_stat_takes_a_dose_from_three_hours_before_to_a_day_after_it_was_written(): void
    {
        $this->travelTo('2026-11-29 09:40');
        $stat = $this->write(['frequency' => 'STAT', 'stat' => true, 'slots' => []]);
        $late = $this->write(['title' => 'Inj Other Sample', 'frequency' => 'STAT', 'stat' => true, 'slots' => []]);

        $this->give($stat, ['status' => 'given', 'slot' => 'STAT', 'given_at' => '2026-11-29 07:40'])->assertCreated();
        $this->assertSame(['STAT', '2026-11-29'], [AdmissionDose::where('admission_order_id', $stat)->first()->slot, AdmissionDose::where('admission_order_id', $stat)->first()->slot_on->toDateString()]);
        $this->travelTo('2026-11-30 10:45');
        $this->give($late, ['status' => 'given', 'slot' => 'STAT', 'given_at' => '2026-11-30 10:40'])->assertStatus(422)->assertJsonValidationErrors('given_at');
        $this->give($late, ['status' => 'given', 'slot' => 'STAT'])->assertStatus(422)->assertJsonPath('errors.given_at.0', 'The STAT dose is past. If it was given, enter the time it was given.');
        $this->give($late, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-30'])->assertStatus(422)->assertJsonValidationErrors('slot');
    }

    public function test_a_stopped_medicine_takes_only_a_dose_given_before_the_stop_in_its_time(): void
    {
        $this->travelTo('2026-11-29 09:00');
        $bd = $this->write(['frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $this->travelTo('2026-11-29 10:30');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$bd}/stop")->assertOk();

        $this->travelTo('2026-11-29 10:40');
        $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.given_at.0', 'This medicine was stopped at 10:30 AM. Enter the time the dose was given, before it was stopped.');
        $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 10:35'])->assertStatus(422)
            ->assertJsonPath('errors.given_at.0', 'This medicine was stopped at 10:30 AM; a dose after that cannot be recorded here.');
        $this->give($bd, ['status' => 'given', 'given_at' => '2026-11-29 10:05'])->assertStatus(422)->assertJsonValidationErrors('order');
        $this->give($bd, ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 10:20'])->assertStatus(422)->assertJsonValidationErrors('slot');
        $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 10:05'])->assertCreated();
    }

    public function test_a_dose_given_in_a_times_due_hour_just_before_the_stop_is_written_up_in_that_time(): void
    {
        $bd = $this->write(['frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $sooner = $this->write(['title' => 'Inj Sample Sooner', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        // One stopped at 8:30 PM, before the 10 PM was due: its 10 PM is not on the chart.
        $this->travelTo('2026-11-28 20:30');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$sooner}/stop")->assertOk();
        // At 9:15 the 10 PM is due and given; at 9:30 the doctor stops the medicine; at 9:40 the nurse writes it up.
        $this->travelTo('2026-11-28 21:15');
        Sanctum::actingAs($this->nurse);
        $this->assertSame('due', $this->cellOf($this->getJson($this->url)->json('mar'), '2026-11-28', $bd, '22:00')['state']);
        $this->travelTo('2026-11-28 21:30');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$bd}/stop")->assertOk();
        $this->travelTo('2026-11-28 21:40');
        $at = ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-28'];
        $this->give($bd, $at)->assertStatus(422)->assertJsonPath('errors.given_at.0', 'This medicine was stopped at 9:30 PM. Enter the time the dose was given, before it was stopped.');
        $this->give($bd, $at + ['given_at' => '2026-11-28 21:35'])->assertStatus(422)->assertJsonPath('errors.given_at.0', 'This medicine was stopped at 9:30 PM; a dose after that cannot be recorded here.');
        $chart = $this->give($bd, $at + ['given_at' => '2026-11-28 21:15'])->assertCreated()->json('mar');
        $cell = $this->cellOf($chart, '2026-11-28', $bd, '22:00');
        $this->assertSame(['done', '2026-11-28 21:15', '2026-11-28 21:30'], [$cell['state'], $cell['doses'][0]['given_at'], $cell['window_to']]);
        $this->give($sooner, $at + ['given_at' => '2026-11-28 20:20'])->assertStatus(422)->assertJsonPath('errors.slot.0', 'This medicine is not charted at 10 PM on 28 Nov.');

        // The morning round: the 10 AM given at 9:30, the medicine stopped at 9:45 and written again under the same
        // name. Written up at 10, the dose shows beside the new order's 10 AM, which asks before a second dose.
        $this->travelTo('2026-11-29 08:00');
        $first = $this->write(['title' => 'Tab Sample Switch', 'frequency' => 'OD'] + $this->timed(['10:00']));
        $this->travelTo('2026-11-29 09:45');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$first}/stop")->assertOk();
        $this->travelTo('2026-11-29 09:50');
        $again = $this->write(['title' => 'Tab Sample Switch', 'frequency' => 'OD'] + $this->timed(['10:00']));
        $this->travelTo('2026-11-29 10:00');
        $chart = $this->give($first, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 09:30'])->assertCreated()->json('mar');
        $this->assertSame('2026-11-29 09:30', $this->cellOf($chart, '2026-11-29', $again, '10:00')['other_order_dose']['at']);
        $this->give($again, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'Tab Sample Switch was given at 9:30 AM under Tab Sample Switch, 30 minutes from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.');
    }

    public function test_a_time_the_medicine_was_stopped_before_reads_stopped_never_missed_and_is_never_asked(): void
    {
        // The morning round: BD at 10 AM and 10 PM, stopped at 9:40 for another antibiotic, nothing given under it.
        // Another is stopped at 10:20, after its 10 AM: that dose was owed.
        $switched = $this->write(['title' => 'Inj Sample Cefotaxime 1g', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $owed = $this->write(['title' => 'Inj Sample Owed', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $this->travelTo('2026-11-28 09:40');
        $this->postJson("{$this->url}/orders/{$switched}/stop")->assertOk();
        $this->travelTo('2026-11-28 10:20');
        $this->postJson("{$this->url}/orders/{$owed}/stop")->assertOk();

        $this->travelTo('2026-11-28 10:30');
        Sanctum::actingAs($this->nurse);
        $mar = $this->getJson($this->url)->assertOk()->json('mar');
        $ten = $this->cellOf($mar, '2026-11-28', $switched, '10:00');
        $this->assertSame(['stopped', null, '2026-11-28 09:40', []], [$ten['state'], $ten['chase_until'], $ten['window_to'], $ten['doses']]);
        $this->assertSame(['missed', null], [$this->cellOf($mar, '2026-11-28', $owed, '10:00')['state'], $this->cellOf($mar, '2026-11-28', $owed, '10:00')['chase_until']]);
        // The whole stay, as the case sheet prints it, says the same.
        $this->assertSame('stopped', $this->cellOf($this->getJson("{$this->url}/mar")->assertOk()->json(), '2026-11-28', $switched, '10:00')['state']);
        // Never listed: not on the Ward view, nor on the nurse's To do.
        $bed = collect($this->getJson('/api/ipd/ward')->assertOk()->json('beds'))->firstWhere('admission_id', $this->case->id);
        $this->assertSame([[], [], []], [$bed['stat'], $bed['overdue'], $bed['due']]);
        $todo = collect($this->getJson('/api/todo')->assertOk()->json('waiting'))->flatMap(fn ($section) => collect($section['items'])->map(fn ($i) => $section['key'].'.'.$i['key']))->all();
        $this->assertNotContains('ipd.medicines_due', $todo);

        // A dose given before the stop is still written up in it, and the time then reads as any other.
        $chart = $this->give($switched, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-28', 'given_at' => '2026-11-28 09:30'])->assertCreated()->json('mar');
        $ten = $this->cellOf($chart, '2026-11-28', $switched, '10:00');
        $this->assertSame(['done', '2026-11-28 09:30'], [$ten['state'], $ten['doses'][0]['given_at']]);
    }

    public function test_a_stop_pressed_partway_through_a_minute_reads_as_that_minute(): void
    {
        // Every screen and print shows a stop to the minute. A stop pressed at 10:00:20 reads as one at 10:00, so its
        // 10 AM reads stopped; one pressed at 09:00:20 reads as 9:00, so its 10 AM is not on the chart at all.
        $atTen = $this->write(['title' => 'Inj Sample At Ten', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $atNine = $this->write(['title' => 'Inj Sample At Nine', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $this->travelTo('2026-11-28 09:00:20');
        $this->postJson("{$this->url}/orders/{$atNine}/stop")->assertOk();
        $this->travelTo('2026-11-28 10:00:20');
        $this->postJson("{$this->url}/orders/{$atTen}/stop")->assertOk();

        $this->travelTo('2026-11-28 10:30');
        Sanctum::actingAs($this->nurse);
        $mar = $this->getJson($this->url)->assertOk()->json('mar');
        $ten = $this->cellOf($mar, '2026-11-28', $atTen, '10:00');
        $this->assertSame(['stopped', '2026-11-28 10:00'], [$ten['state'], $ten['window_to']]);
        $this->assertNull($this->cellOf($mar, '2026-11-28', $atNine, '10:00'));
        // A dose given at 10:00 itself, in the minute of the stop, is still written up in that time.
        $this->give($atTen, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-28', 'given_at' => '2026-11-28 10:00'])->assertCreated();
        $this->give($atNine, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-28', 'given_at' => '2026-11-28 09:00'])->assertStatus(422)->assertJsonValidationErrors('slot');
    }

    // ---- A second dose too close (C11) ----

    public function test_a_second_dose_too_close_to_another_is_asked_about_first(): void
    {
        $this->travelTo('2026-11-29 05:00');
        $qid = $this->write(['frequency' => 'QID'] + $this->timed(['06:00', '10:00', '14:00', '18:00']));
        $this->travelTo('2026-11-29 08:55');
        $this->give($qid, ['status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();

        // Five past nine: the 10 AM dose falls due, ten minutes after the late 6 AM one.
        $this->travelTo('2026-11-29 09:05');
        $this->give($qid, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonMissingValidationErrors('given_at')
            ->assertJsonPath('errors.confirm_repeat.0', 'Inj Sample 1g was given at 8:55 AM (for the 6 AM dose), 10 minutes from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.');
        $this->give($qid, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'confirm_repeat' => true])->assertCreated();
        $this->travelTo('2026-11-29 09:10');
        $this->give($qid, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'The 10 AM dose of 29 Nov was already recorded as given at 9:05 AM by Sample Nurse. Record another only if a second dose really was given.');
        // Held back or refused is never asked about.
        $this->give($qid, ['status' => 'held', 'remarks' => 'Nil by mouth', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $this->assertCount(3, $this->givenAt($qid));
    }

    public function test_a_dose_written_without_a_time_is_checked_against_the_nearest_dose_not_only_the_latest(): void
    {
        $this->travelTo('2026-11-29 06:00');
        $tds = $this->write(['frequency' => 'TDS']);
        $this->travelTo('2026-11-29 14:30');
        $this->give($tds, ['status' => 'given', 'given_at' => '2026-11-29 08:00'])->assertCreated();
        $this->give($tds, ['status' => 'given', 'given_at' => '2026-11-29 14:00'])->assertCreated();

        // Older pages read "less than 30 minutes" and offer to record again.
        $this->give($tds, ['status' => 'given', 'given_at' => '2026-11-29 08:10'])->assertStatus(422)
            ->assertJsonPath('errors.given_at.0', 'This medicine was recorded as given at 8:00 AM, less than 30 minutes from this time. Record it again only if a second dose really was given.')
            ->assertJsonValidationErrors('confirm_repeat');
        // Further than that, but inside half the interval: they are told to refresh.
        $this->give($tds, ['status' => 'given', 'given_at' => '2026-11-29 10:00'])->assertStatus(422)
            ->assertJsonPath('errors.given_at.0', 'Inj Sample 1g was given at 8:00 AM (for the 6 AM dose), 2 hours from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given. If this page has no button for that, refresh it.');
        $this->give($tds, ['status' => 'given', 'given_at' => '2026-11-29 08:10', 'confirm_repeat' => true])->assertCreated();

        // As needed: thirty minutes apart at least.
        $sos = $this->write(['title' => 'Tab Sample Paracetamol 500', 'frequency' => 'SOS', 'prn' => true, 'slots' => []]);
        $this->give($sos, ['status' => 'given', 'slot' => 'PRN', 'remarks' => 'Fever 101', 'given_at' => '2026-11-29 11:00'])->assertCreated();
        $this->give($sos, ['status' => 'given', 'slot' => 'PRN', 'remarks' => 'Fever 101', 'given_at' => '2026-11-29 11:10'])->assertStatus(422)->assertJsonValidationErrors('confirm_repeat');
        $this->give($sos, ['status' => 'given', 'slot' => 'PRN', 'remarks' => 'Fever 102', 'given_at' => '2026-11-29 11:40'])->assertCreated();
        $this->assertSame('2026-11-29', AdmissionDose::where('admission_order_id', $sos)->first()->slot_on->toDateString());
    }

    // ---- The same medicine under another order (C6) ----

    public function test_the_same_medicine_given_under_another_order_is_shown_and_checked_first(): void
    {
        $this->travelTo('2026-11-29 09:40');
        $stat = $this->write(['title' => 'Inj Ceftriaxone 1g', 'frequency' => 'STAT', 'stat' => true, 'slots' => []]);
        $bd = $this->write(['title' => 'Inj Ceftriaxone 1g', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $this->travelTo('2026-11-29 09:45');
        $this->give($stat, ['status' => 'given', 'slot' => 'STAT'])->assertCreated();

        $this->travelTo('2026-11-29 09:50');
        $mar = $this->getJson($this->url)->assertOk()->json('mar');
        $cell = $this->cellOf($mar, '2026-11-29', $bd, '10:00');
        $this->assertSame(['due', ['at' => '2026-11-29 09:45', 'order_id' => $stat, 'title' => 'Inj Ceftriaxone 1g']], [$cell['state'], $cell['other_order_dose']]);
        $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'Inj Ceftriaxone 1g was given at 9:45 AM under Inj Ceftriaxone 1g (STAT), 5 minutes from this time. Record another only if the doctor wants doses this close; otherwise mark this one Not given.');

        // Stopped after its 10 AM dose and written again as BD: the new 10 AM shows that dose, and still asks.
        $this->travelTo('2026-11-29 09:00');
        $od = $this->write(['title' => 'Tab Sample 5mg', 'frequency' => 'OD'] + $this->timed(['10:00']));
        $this->travelTo('2026-11-29 10:05');
        $this->give($od, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $this->travelTo('2026-11-29 10:30');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$od}/stop")->assertOk();
        $again = $this->write(['title' => 'Tab Sample 5mg', 'frequency' => 'BD'] + $this->timed(['10:00', '22:00']));
        $cell = $this->cellOf($this->getJson($this->url)->json('mar'), '2026-11-29', $again, '10:00');
        $this->assertSame(['due', '2026-11-29 10:05'], [$cell['state'], $cell['other_order_dose']['at']]);
    }

    // ---- Why, and how much (C15, C19) ----

    public function test_an_as_needed_dose_says_why_and_a_dose_decided_at_each_time_says_how_much(): void
    {
        $this->travelTo('2026-11-29 09:00');
        $sos = $this->write(['frequency' => 'SOS']);
        $this->give($sos, ['status' => 'given'])->assertStatus(422)->assertJsonPath('errors.remarks.0', 'Say why it was given.');
        $this->give($sos, ['status' => 'given', 'remarks' => 'Fever 101'])->assertCreated();
        // An older STAT written only as a word: in the PRN column, no reason asked.
        $old = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample Older', 'frequency' => 'Stat', 'started_at' => '2026-11-29 08:00', 'ordered_by' => $this->doctor->id]);
        $this->give($old->id, ['status' => 'given', 'slot' => 'PRN'])->assertCreated();

        $insulin = $this->write(['title' => 'Inj Sample Insulin', 'frequency' => 'TDS', 'dose_each_time' => true] + $this->timed(['06:00', '14:00', '22:00']));
        $this->travelTo('2026-11-29 13:30');
        $at = ['status' => 'given', 'slot' => '14:00', 'slot_on' => '2026-11-29'];
        $this->give($insulin, $at)->assertStatus(422)->assertJsonPath('errors.dose_given.0', 'Enter the amount given. If this page has no box for it, refresh the page.');
        foreach (['8', '0 units', '8 Units', 'eight units', '123456 units'] as $wrong) {
            $this->give($insulin, $at + ['dose_given' => $wrong])->assertStatus(422)->assertJsonPath('errors.dose_given.0', 'Write the amount as a number and one of: units, ml, mg, mcg, g.');
        }
        $this->give($insulin, ['status' => 'held', 'remarks' => 'Nil by mouth', 'dose_given' => '8 units'] + $at)->assertStatus(422)->assertJsonValidationErrors('dose_given');
        $this->give($insulin, $at + ['dose_given' => '8 units'])->assertCreated();
        $this->give($sos, ['status' => 'given', 'remarks' => 'Pain', 'dose_given' => '2.5 ml'])->assertStatus(422)->assertJsonPath('errors.dose_given.0', 'An amount is written only when the dose is decided at each time and it was given.');
        $this->assertSame('8 units', AdmissionDose::where('admission_order_id', $insulin)->value('dose_given'));
    }

    // ---- Telephone orders (C20, C21) ----

    public function test_a_telephone_order_is_written_by_whoever_charts_and_confirmed_only_by_the_doctor_who_gave_it(): void
    {
        $this->travelTo('2026-11-29 21:40');
        $other = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Other Sample']);
        $admin = User::factory()->create(['role' => 'admin']);
        $visiting = User::factory()->create(['role' => 'doctor', 'sign_in_with' => 'none']);
        $closed = User::factory()->create(['role' => 'doctor', 'is_active' => false]);
        // A doctor whose bedside chart was unticked on the Staff page: Confirm is on the chart, which he cannot open.
        $unticked = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Unticked', 'permissions' => ['canChartIpd' => false]]);
        Sanctum::actingAs($this->nurse);
        $order = ['kind' => 'medicine', 'title' => 'Inj Sample Pantoprazole 40mg', 'dose' => '40 mg', 'route' => 'IV', 'frequency' => 'OD'] + $this->timed(['10:00']);

        $this->postJson("{$this->url}/orders", $order)->assertForbidden();
        $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => $visiting->id])->assertStatus(422)->assertJsonValidationErrors('telephone_doctor_id');
        $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => $closed->id])->assertStatus(422)->assertJsonValidationErrors('telephone_doctor_id');
        $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => User::factory()->create(['role' => 'nurse', 'name' => 'Sample Other Nurse'])->id])->assertStatus(422)
            ->assertJsonPath('errors.telephone_doctor_id.0', 'Sample Other Nurse cannot confirm telephone orders. Choose a doctor who signs in, approves IPD and has the IPD bedside chart.');
        $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => $unticked->id])->assertStatus(422)
            ->assertJsonPath('errors.telephone_doctor_id.0', 'Dr Sample Unticked cannot confirm telephone orders. Choose a doctor who signs in, approves IPD and has the IPD bedside chart.');
        $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => $this->nurse->id])->assertStatus(422)
            ->assertJsonPath('errors.telephone_doctor_id.0', 'Name another doctor: this is your own login.');
        $lines = AuditLog::count();
        $chart = $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => $this->doctor->id])->assertCreated()->json();
        $id = (int) collect($chart['orders'])->max('id');
        $this->assertSame(1, AuditLog::count() - $lines);
        $this->assertSame("IPD {$this->case->ipd_no}: Wrote an inpatient order by telephone from Dr Sample Doctor · Inj Sample Pantoprazole 40mg", AuditLog::latest('id')->value('summary'));
        $this->assertSame([$this->doctor->id, $this->nurse->id, null], [AdmissionOrder::find($id)->telephone_doctor_id, AdmissionOrder::find($id)->ordered_by, AdmissionOrder::find($id)->confirmed_at]);
        $this->assertSame(['doctor' => ['id' => $this->doctor->id, 'name' => 'Dr Sample Doctor'], 'confirmed_at' => null, 'confirmer' => null], collect($chart['mar']['orders'])->firstWhere('id', $id)['telephone']);
        // The doctors who may be named, the case doctor first; never the one writing.
        $this->assertSame([$this->doctor->id, $other->id], array_column($chart['mar']['doctors'], 'id'));
        $this->postJson("{$this->url}/orders/{$id}/stop")->assertForbidden();
        // Still listed when other days are shown, until it is confirmed.
        $this->assertContains($id, array_column($this->getJson("{$this->url}/mar?from=2026-11-28&to=2026-11-28")->assertOk()->json('orders'), 'id'));

        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders", $order + ['telephone_doctor_id' => $this->doctor->id])->assertStatus(422)->assertJsonPath('errors.telephone_doctor_id.0', 'Name another doctor: this is your own login.');
        $plain = (int) collect($this->postJson("{$this->url}/orders", $order)->assertCreated()->json('orders'))->max('id');
        $this->postJson("{$this->url}/orders/{$plain}/confirm")->assertStatus(422)->assertJsonValidationErrors('order');
        Sanctum::actingAs($other);
        $this->postJson("{$this->url}/orders/{$id}/confirm")->assertForbidden();
        Sanctum::actingAs($admin);
        $this->postJson("{$this->url}/orders/{$id}/confirm")->assertForbidden();
        // The doctor's To do line reads the same rule: the named doctor, while they may approve IPD work.
        $this->assertSame([$id], AdmissionOrder::query()->toConfirmBy($this->doctor)->pluck('id')->all());
        $this->assertSame([], AdmissionOrder::query()->toConfirmBy($other)->pluck('id')->all());
        $this->assertSame([], AdmissionOrder::query()->toConfirmBy($this->doctor->forceFill(['permissions' => ['canApproveIpd' => false]]))->pluck('id')->all());
        // Nor once the bedside chart, where Confirm is, was taken from the doctor: the line and the server agree.
        $this->doctor->forceFill(['permissions' => ['canChartIpd' => false]])->save();
        $this->assertSame([], AdmissionOrder::query()->toConfirmBy($this->doctor)->pluck('id')->all());
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$id}/confirm")->assertForbidden();
        $this->doctor->forceFill(['permissions' => null])->save();

        // Stopped first by a doctor, it is still confirmed: the countersign is owed.
        Sanctum::actingAs($other);
        $this->postJson("{$this->url}/orders/{$id}/stop")->assertOk();
        $this->travelTo('2026-11-30 08:15');
        Sanctum::actingAs($this->doctor);
        $lines = AuditLog::count();
        $confirmed = $this->postJson("{$this->url}/orders/{$id}/confirm")->assertOk()->json('orders');
        $this->assertSame('2026-11-30 08:15', collect($confirmed)->firstWhere('id', $id)['confirmed_at']);
        $this->assertSame(1, AuditLog::count() - $lines);
        $this->assertSame("IPD {$this->case->ipd_no}: Confirmed a telephone order · Inj Sample Pantoprazole 40mg, taken by Sample Nurse 29 Nov 9:40 PM", AuditLog::latest('id')->value('summary'));
        $this->assertSame([], AdmissionOrder::query()->toConfirmBy($this->doctor)->pluck('id')->all());
        $this->postJson("{$this->url}/orders/{$id}/confirm")->assertStatus(422)->assertJsonPath('errors.order.0', 'This telephone order was already confirmed.');

        // Both lines are on the patient's record log.
        Sanctum::actingAs($admin);
        $log = collect($this->getJson("/api/patients/{$this->case->patient_id}/audit-log")->assertOk()->json());
        $this->assertSame(['Wrote an inpatient order by telephone', 'Confirmed a telephone order'], $log->whereIn('action', ['Wrote an inpatient order by telephone', 'Confirmed a telephone order'])->pluck('action')->reverse()->values()->all());
    }

    public function test_a_confirm_refused_to_the_doctor_named_says_what_his_login_no_longer_has(): void
    {
        $other = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Other Sample']);
        $id = $this->write(['title' => 'Inj Sample Pantoprazole 40mg', 'frequency' => 'OD', 'telephone_doctor_id' => $this->doctor->id] + $this->timed(['10:00']), $this->nurse);
        $confirm = function (User $as) use ($id): TestResponse {
            Sanctum::actingAs($as);

            return $this->postJson("{$this->url}/orders/{$id}/confirm");
        };

        // Anyone else is told that only the doctor who gave it may.
        $confirm($other)->assertForbidden()->assertJsonPath('message', 'Only the doctor who gave this telephone order can confirm it.');
        // The doctor it names, once the admin took his bedside chart away, is told so; the same for IPD approval, and both.
        $this->doctor->forceFill(['permissions' => ['canChartIpd' => false]])->save();
        $confirm($this->doctor)->assertForbidden()->assertJsonPath('message', 'You can no longer confirm telephone orders: the IPD bedside chart was taken away from your login. Ask an admin.');
        $this->doctor->forceFill(['permissions' => ['canApproveIpd' => false]])->save();
        $confirm($this->doctor)->assertForbidden()->assertJsonPath('message', 'You can no longer confirm telephone orders: IPD approval was taken away from your login. Ask an admin.');
        $this->doctor->forceFill(['permissions' => ['canApproveIpd' => false, 'canChartIpd' => false]])->save();
        $confirm($this->doctor)->assertForbidden()->assertJsonPath('message', 'You can no longer confirm telephone orders: IPD approval and the IPD bedside chart were taken away from your login. Ask an admin.');
        $confirm($other)->assertForbidden()->assertJsonPath('message', 'Only the doctor who gave this telephone order can confirm it.');
        $this->assertNull(AdmissionOrder::findOrFail($id)->confirmed_at);

        // Both given back, he confirms it.
        $this->doctor->forceFill(['permissions' => null])->save();
        $confirm($this->doctor)->assertOk();
        $this->assertNotNull(AdmissionOrder::findOrFail($id)->confirmed_at);
    }

    public function test_removing_an_entry_keeps_a_line_of_what_was_removed(): void
    {
        $this->travelTo('2026-11-29 09:00');
        $bd = $this->write(['title' => 'Inj Sample Removed', 'frequency' => 'BD', 'dose_each_time' => true] + $this->timed(['10:00', '22:00']));
        $this->travelTo('2026-11-29 10:05');
        $dose = $this->give($bd, ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units', 'remarks' => 'Sample private note'])->assertCreated();
        $id = AdmissionDose::where('admission_order_id', $bd)->value('id');

        // The chart says which entries this login may remove.
        $this->assertTrue($this->cellOf($dose->json('mar'), '2026-11-29', $bd, '10:00')['doses'][0]['removable']);
        $this->assertSame('2026-11-29 10:05', $this->cellOf($dose->json('mar'), '2026-11-29', $bd, '10:00')['doses'][0]['created_at']);
        Sanctum::actingAs($this->doctor);
        $this->assertFalse($this->cellOf($this->getJson($this->url)->json('mar'), '2026-11-29', $bd, '10:00')['doses'][0]['removable']);

        Sanctum::actingAs($this->nurse);
        $lines = AuditLog::count();
        $this->deleteJson("{$this->url}/doses/{$id}")->assertOk();
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame(['ipd.dose_removed', $this->case->patient_id, "IPD {$this->case->ipd_no}: Removed a medicine entry · Inj Sample Removed · 10 AM dose of 29 Nov · given"], [$line->action, $line->patient_id, $line->summary]);
        $this->assertStringNotContainsString('units', $line->summary);
        $this->assertStringNotContainsString('private', $line->summary);
    }

    // ---- The chart sent with every answer, and for any days (C10, C12) ----

    public function test_the_chart_answers_with_its_last_two_days_and_any_days_on_request(): void
    {
        $this->travelTo('2026-11-29 09:30');
        $bd = $this->write(['frequency' => 'BD']);
        $chart = $this->getJson($this->url)->assertOk()->json();
        $this->assertSame(['2026-11-28', '2026-11-29', true, ['from' => '2026-11-28', 'to' => '2026-11-29']], [$chart['mar']['from'], $chart['mar']['to'], $chart['mar']['open'], $chart['mar']['stay']]);
        $this->assertSame(['06:00', '10:00', '14:00', '18:00', '22:00'], $chart['mar']['columns']);
        $this->assertSame(['times', ['10:00', '22:00'], 'word'], array_values(array_intersect_key($chart['mar']['orders'][0], ['timing' => 1, 'ticks' => 1, 'ticks_from' => 1])));
        $this->assertSame('due', $this->cellOf($chart['mar'], '2026-11-29', $bd, '10:00')['state']);
        // Every key the chart had before is still there, in its place; the nursing chart's come after them: the
        // server's clock, the stay's counts, the rounds of the last two fluid days and the pain scale for the age.
        $this->assertSame(['open', 'vitals', 'orders', 'fluids', 'fluid_days', 'fluid_kinds', 'round_times', 'mar', 'now', 'counts', 'rounds', 'pain_scale_for_age'], array_keys($chart));

        // Any days, kept inside the stay; the whole stay when none are asked for. Reading writes nothing.
        $lines = AuditLog::count();
        $this->assertSame(['2026-11-28', '2026-11-29'], array_column($this->getJson("{$this->url}/mar?from=2000-01-01&to=2099-12-31")->assertOk()->json('days'), 'date'));
        $this->assertSame(['2026-11-28', '2026-11-29'], array_column($this->getJson("{$this->url}/mar")->assertOk()->json('days'), 'date'));
        $this->assertSame(['2026-11-29'], array_column($this->getJson("{$this->url}/mar?from=2026-11-29&to=2026-11-29")->assertOk()->json('days'), 'date'));
        $this->getJson("{$this->url}/mar?from=2026-11-29&to=2026-11-28")->assertStatus(422)->assertJsonPath('errors.from.0', 'Choose a first day on or before the last.');
        $this->assertSame($lines, AuditLog::count());
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("{$this->url}/mar")->assertForbidden();

        // A closed case answers with its last two days.
        Sanctum::actingAs($this->nurse);
        $this->travelTo('2026-12-02 11:00');
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-12-01 10:30'])->assertOk();
        $this->travelTo('2026-12-04 11:00');
        $mar = $this->getJson($this->url)->assertOk()->json('mar');
        $this->assertSame(['2026-11-30', '2026-12-01', false], [$mar['from'], $mar['to'], $mar['open']]);
        $this->assertNull($this->cellOf($mar, '2026-12-01', $bd, '22:00'));
        $this->assertSame(['missed', null], [$this->cellOf($mar, '2026-12-01', $bd, '10:00')['state'], $this->cellOf($mar, '2026-12-01', $bd, '10:00')['chase_until']]);
    }

    public function test_odd_rows_never_break_the_chart(): void
    {
        $this->travelTo('2026-11-29 09:30');
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$this->url}/vitals", ['recorded_at' => '2026-11-29 09:00', 'pulse' => 84])->assertCreated();
        $order = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Odd Sample', 'frequency' => 'BD', 'started_at' => '2026-11-28 09:00']);
        DB::table('admission_orders')->where('id', $order->id)->update(['slots' => '[7]']);
        AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Odd Text', 'frequency' => null, 'started_at' => '2026-11-28 09:00', 'slots' => 'x']);
        DB::table('admission_doses')->insert(['admission_order_id' => $order->id, 'given_at' => '2026-11-29 08:00:00', 'status' => 'given', 'slot' => '25:99', 'slot_on' => '2026-11-29', 'created_at' => now(), 'updated_at' => now()]);
        DB::table('admission_doses')->insert(['admission_order_id' => $order->id, 'given_at' => '2026-11-27 23:00:00', 'status' => 'given', 'created_at' => now(), 'updated_at' => now()]);

        $chart = $this->getJson($this->url)->assertOk()->assertJsonCount(1, 'vitals')->json();
        $this->assertNotNull($chart['mar']);
        $this->assertSame(['2026-11-29 08:00'], array_column(collect(collect($chart['mar']['days'])->firstWhere('date', '2026-11-29')['rows'])->firstWhere('order_id', $order->id)['other'], 'given_at'));
        $this->getJson("{$this->url}/mar")->assertOk();
    }
}
