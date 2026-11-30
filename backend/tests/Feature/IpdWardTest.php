<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionScore;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\Setting;
use App\Models\User;
use App\Support\BedCharges;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Schema;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The Ward view: every admitted patient in bed order with the medicines due now, overdue, or a STAT still to be
 * given, and nothing of the money; and the times on the medicine chart, which only a doctor changes, from the next
 * chart day, each change kept so the days before it keep their own times. Made-up staff, patients and medicines
 * throughout.
 */
class IpdWardTest extends TestCase
{
    use RefreshDatabase;

    /** The seven times as Setup has them to start with; a change is written over them. */
    private const USUAL = ['od' => ['10:00'], 'bd' => ['10:00', '22:00'], 'tds' => ['06:00', '14:00', '22:00'], 'qid' => ['06:00', '10:00', '14:00', '18:00'], 'morning' => '10:00', 'afternoon' => '14:00', 'night' => '22:00'];

    private User $doctor;

    private User $nurse;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 09:30');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
    }

    private function stay(?Bed $bed, string $name, string $status = 'admitted'): Admission
    {
        return Admission::create([
            'patient_id' => Patient::factory()->create(['name' => $name, 'allergies' => $name === 'Sample Allergic' ? 'Penicillin' : null])->id,
            'doctor_id' => $this->doctor->id, 'bed_id' => $bed?->id, 'admitted_at' => '2026-11-28 08:00', 'status' => $status,
            'discharged_at' => $status === 'admitted' ? null : '2026-11-29 08:00',
        ]);
    }

    private function order(Admission $stay, array $more): AdmissionOrder
    {
        return AdmissionOrder::create($more + ['admission_id' => $stay->id, 'kind' => 'medicine', 'title' => 'Inj Sample 1g', 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
    }

    public function test_every_admitted_patient_is_listed_in_bed_order_with_what_is_due_and_no_money(): void
    {
        $general10 = Bed::create(['ward' => 'General Ward', 'bed_no' => '10', 'daily_charge' => 800]);
        $general2 = Bed::create(['ward' => 'General Ward', 'bed_no' => '2', 'daily_charge' => 800]);
        $annex = Bed::create(['ward' => 'Annex', 'bed_no' => '1', 'room' => '4', 'daily_charge' => 900]);
        $ten = $this->stay($general10, 'Sample Ten');
        $two = $this->stay($general2, 'Sample Allergic');
        $one = $this->stay($annex, 'Sample Annex');
        $none = $this->stay(null, 'Sample Waiting');
        $gone = $this->stay(null, 'Sample Gone', 'discharged');

        // Bed 2: a STAT written twenty minutes ago, a TDS 6 AM not recorded, a BD 10 AM due, insulin due, and what is never listed.
        $stat = $this->order($two, ['title' => 'Inj Sample Stat', 'frequency' => 'STAT', 'stat' => true, 'slots' => [], 'started_at' => '2026-11-29 09:10']);
        $tds = $this->order($two, ['title' => 'Tab Sample TDS', 'frequency' => 'TDS']);
        $bd = $this->order($two, ['title' => 'Inj Sample BD', 'dose' => '1 g', 'route' => 'IV', 'frequency' => 'BD', 'planned_stop_on' => '2026-11-28']);
        $insulin = $this->order($two, ['title' => 'Inj Sample Insulin', 'dose' => 'by sliding scale', 'frequency' => 'BD', 'slots' => ['10:00', '22:00'], 'dose_each_time' => true]);
        $this->order($two, ['title' => 'Tab Sample SOS', 'frequency' => 'SOS']);
        $this->order($two, ['title' => 'Tab Sample Stopped', 'frequency' => 'QID', 'stopped_at' => '2026-11-28 20:00']);
        $untimed = $this->order($two, ['title' => 'Inj Sample Paracetamol', 'frequency' => '6 hourly']);
        AdmissionDose::create(['admission_order_id' => $untimed->id, 'given_at' => '2026-11-29 04:05', 'status' => 'given']);
        // Bed 10: the 10 AM is covered by a dose given at 8:30, and the next time is 10 PM.
        $covered = $this->order($ten, ['title' => 'Tab Sample OD', 'frequency' => 'BD']);
        AdmissionDose::create(['admission_order_id' => $covered->id, 'given_at' => '2026-11-29 08:30', 'status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-28']);
        // A telephone order still to be confirmed, and one confirmed.
        $this->order($one, ['frequency' => 'OD', 'telephone_doctor_id' => $this->doctor->id, 'started_at' => '2026-11-29 09:00']);
        $this->order($one, ['frequency' => 'OD', 'telephone_doctor_id' => $this->doctor->id, 'confirmed_at' => '2026-11-29 09:20', 'started_at' => '2026-11-29 09:00']);
        $this->order($gone, ['frequency' => 'BD']);

        Sanctum::actingAs($this->nurse);
        $lines = AuditLog::count();
        $ward = $this->getJson('/api/ipd/ward')->assertOk()->json();
        $this->assertSame($lines, AuditLog::count());
        $this->assertSame('2026-11-29 09:30', $ward['now']);
        $this->assertSame(['06:00', '10:00', '14:00', '18:00', '22:00'], $ward['columns']);
        $this->assertSame([$one->id, $two->id, $ten->id, $none->id], array_column($ward['beds'], 'admission_id'));

        $bed = $ward['beds'][1];
        // The nursing chart adds one key, the bed's nursing checks (vitals, fall risk, handover): changed on purpose.
        $this->assertSame(['admission_id', 'ipd_no', 'admitted_at', 'bed', 'patient', 'doctor', 'stat', 'overdue', 'due', 'untimed', 'next', 'failed', 'to_confirm', 'nursing'], array_keys($bed));
        $this->assertSame(['ward' => 'General Ward', 'room' => null, 'bed_no' => '2'], $bed['bed']);
        $this->assertSame(['Sample Allergic', 'Penicillin'], [$bed['patient']['name'], $bed['patient']['allergies']]);
        $this->assertSame([$stat->id, 'STAT', 'due', '2026-11-30 09:10'], [$bed['stat'][0]['order_id'], $bed['stat'][0]['slot'], $bed['stat'][0]['state'], $bed['stat'][0]['chase_until']]);
        $this->assertSame([[$tds->id, '06:00', '2026-11-29', 'overdue']], array_map(fn ($i) => [$i['order_id'], $i['slot'], $i['day'], $i['state']], $bed['overdue']));
        $this->assertSame([$bd->id, $insulin->id], array_column($bed['due'], 'order_id'));
        $item = $bed['due'][0];
        $this->assertSame(['1 g', 'IV', '10:00', '2026-11-29 09:00', '2026-11-29 11:00', '2026-11-29 21:00', '2026-11-28', 'Dr Sample Doctor'], [$item['dose'], $item['route'], $item['slot'], $item['due_from'], $item['late_from'], $item['chase_until'], $item['course_ended_on'], $item['ordered_by']]);
        // Never the dose of a medicine decided at each time.
        $this->assertSame([null, true], [$bed['due'][1]['dose'], $bed['due'][1]['dose_each_time']]);
        $this->assertSame([['order_id' => $untimed->id, 'title' => 'Inj Sample Paracetamol', 'frequency' => '6 hourly', 'last_given_at' => '2026-11-29 04:05', 'about_next' => '2026-11-29 10:05']], $bed['untimed']);
        $this->assertSame([false, 0], [$bed['failed'], $bed['to_confirm']]);

        $covered = $ward['beds'][2];
        $this->assertSame([[], [], [], '2026-11-29 22:00'], [$covered['stat'], $covered['overdue'], $covered['due'], $covered['next']]);
        $this->assertSame(1, $ward['beds'][0]['to_confirm']);
        $this->assertSame(['ward' => 'Annex', 'room' => '4', 'bed_no' => '1'], $ward['beds'][0]['bed']);
        $this->assertNull($ward['beds'][3]['bed']);
        $this->assertStringNotContainsString('"net"', json_encode($ward));

        // Half an hour after it was written, the STAT is overdue.
        $this->travelTo('2026-11-29 09:41');
        $this->assertSame('overdue', $this->getJson('/api/ipd/ward')->json('beds.1.stat.0.state'));
    }

    public function test_the_ward_is_read_in_the_same_few_queries_however_many_beds_are_full(): void
    {
        // Every bed, in both fills, holds every nursing fact the cards name someone for (A36): a round by one nurse and
        // a partial one, a Morse by another, a handover given by one nurse and taken by another, a note changed after it
        // was taken, a fall, an operation note and a bed move; and one bed of each fill is a reopened case.
        $other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse Two']);
        $fill = function (int $from, int $to) use ($other) {
            for ($n = $from; $n <= $to; $n++) {
                $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => (string) $n, 'daily_charge' => 800]);
                $stay = $this->stay($bed, "Sample Patient {$n}");
                $order = $this->order($stay, ['frequency' => 'TDS', 'telephone_doctor_id' => $this->doctor->id]);
                AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-29 06:05', 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'given_by' => $this->nurse->id]);
                AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-28 22:05', 'status' => 'held', 'remarks' => 'Asleep', 'slot' => '22:00', 'slot_on' => '2026-11-28', 'given_by' => $this->nurse->id]);
                $this->nursingFacts($stay, $bed, $other, $n === $from);
            }
        };
        $queries = function () {
            DB::flushQueryLog();
            DB::enableQueryLog();
            $this->getJson('/api/ipd/ward')->assertOk();
            DB::disableQueryLog();

            return count(DB::getQueryLog());
        };
        Sanctum::actingAs($this->nurse);
        $fill(1, 2);
        $few = $queries();
        $fill(3, 8);

        $this->assertSame($few, $queries());
    }

    /** Every nursing fact on one bed: rounds, a score, handovers given, taken and changed, a fall, an operation, a move. */
    private function nursingFacts(Admission $stay, Bed $bed, User $other, bool $reopened): void
    {
        // Entered when admitted, as on the ward (a stay entered later than its admission time is given its grace).
        $stay->forceFill(['created_at' => '2026-11-28 08:00'])->save();
        BedCharges::moveTo($stay, $bed->id, Carbon::parse('2026-11-28 08:00'), $this->nurse->id);
        BedCharges::moveTo($stay, Bed::create(['ward' => 'ICU', 'bed_no' => 'I'.$bed->bed_no, 'daily_charge' => 2000])->id, Carbon::parse('2026-11-29 07:10'), $this->nurse->id);
        AdmissionVital::create(['admission_id' => $stay->id, 'recorded_at' => '2026-11-29 06:00', 'temperature_f' => 98.6, 'pulse' => 80, 'resp_rate' => 18, 'recorded_by' => $this->nurse->id]);
        AdmissionVital::create(['admission_id' => $stay->id, 'recorded_at' => '2026-11-29 08:30', 'bp_systolic' => 120, 'bp_diastolic' => 80, 'recorded_by' => $other->id]);
        AdmissionScore::create(['admission_id' => $stay->id, 'scored_at' => '2026-11-28 09:00', 'items' => [], 'total' => 50, 'band' => 'high', 'occasion' => 'admission', 'scored_by' => $other->id]);
        $note = fn (array $marks, array $more = []) => tap(AdmissionNote::create($more + ['admission_id' => $stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 07:40', 'body' => 'Sample handover words.', 'created_by' => $this->nurse->id]))
            ->forceFill($marks)->save();
        $taken = AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 07:45', 'body' => 'Sample taken words.', 'created_by' => $this->nurse->id]);
        $taken->forceFill(['handover_for' => '2026-11-29 08:00', 'handover_kind' => 'shift', 'handover_at' => '2026-11-29 07:45', 'taken_by' => $other->id, 'taken_at' => '2026-11-29 08:05'])->save();
        $taken->forceFill(['taken_mark' => $taken->fresh()->fingerprint()])->save();
        $note(['handover_for' => '2026-11-29 08:00', 'handover_kind' => 'shift', 'handover_at' => '2026-11-29 07:50', 'taken_by' => $other->id, 'taken_at' => '2026-11-29 08:06', 'taken_mark' => 'changed since']);
        $note(['fell_at' => '2026-11-29 02:40']);
        AdmissionNote::create(['admission_id' => $stay->id, 'kind' => 'ot', 'noted_at' => '2026-11-28 11:00', 'body' => 'Sample operation.', 'created_by' => $this->doctor->id]);
        if ($reopened) {
            $stay->update(['reopened_at' => '2026-11-28 20:00']);
        }
    }

    public function test_each_bed_carries_its_nursing_checks_from_the_reader_to_do_uses(): void
    {
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '4', 'daily_charge' => 800]);
        $stay = $this->stay($bed, 'Sample Patient');
        $other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse Two']);
        $this->nursingFacts($stay, $bed, $other, false);

        Sanctum::actingAs($this->nurse);
        $nursing = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.nursing');
        $this->assertSame(['vitals', 'fall_risk', 'handover', 'to_take', 'failed'], array_keys($nursing));
        $this->assertSame(['vitals' => false, 'fall_risk' => false, 'handover' => false], $nursing['failed']);
        // The 6 AM round had temperature, pulse and breathing rate; the 8:30 one only a BP.
        $this->assertSame(['2026-11-29 06:00', 'Sample Nurse', '2026-11-29 10:00', '2026-11-29 11:00', '2026-11-29 14:00', ['temperature_f', 'pulse', 'resp_rate']], [
            $nursing['vitals']['last_at'], $nursing['vitals']['by'], $nursing['vitals']['due_at'], $nursing['vitals']['late_from'], $nursing['vitals']['urgent_from'], $nursing['vitals']['missing'],
        ]);
        $this->assertSame(['at' => '2026-11-29 08:30', 'readings' => ['bp']], $nursing['vitals']['latest_partial']);
        // Scored High yesterday at 9 AM; then an operation noted at 11 AM, a fall at 2:40 AM and a move to the ICU at
        // 7:10 AM: due since the operation, pressing since the 8 PM handover after it, and the fall is the reason named.
        $this->assertSame(['high', 50, '2026-11-28 09:00', 'Sample Nurse Two', 'fall', 'Due again: fell at 2:40 AM', '2026-11-28 11:00', '2026-11-28 20:00'], [
            $nursing['fall_risk']['band'], $nursing['fall_risk']['total'], $nursing['fall_risk']['scored_at'], $nursing['fall_risk']['by'], $nursing['fall_risk']['occasion'], $nursing['fall_risk']['why'], $nursing['fall_risk']['due_from'], $nursing['fall_risk']['urgent_from'],
        ]);
        // The 8 AM handover's line is open: two notes given, one taken as it stands, one changed after it was taken.
        $this->assertSame(['2026-11-29 08:00', '2026-11-29 07:00', '2026-11-29 10:00', '2026-11-29 08:00', '2026-11-29 19:00'], [
            $nursing['handover']['for'], $nursing['handover']['opens_at'], $nursing['handover']['write_until'], $nursing['handover']['urgent_from'], $nursing['handover']['until'],
        ]);
        $this->assertSame([[false, 'Sample Nurse Two'], [true, 'Sample Nurse Two']], array_map(fn (array $n) => [$n['changed'], $n['taken_by']['name']], $nursing['handover']['written']));
        // Taken is offered from half an hour before the handover, or from the marking when that is later.
        $this->assertSame([['id' => $this->nurse->id, 'name' => 'Sample Nurse'], '2026-11-29 07:45', '2026-11-29 08:30', '2026-11-29 19:00'], [
            $nursing['handover']['written'][0]['given_by'], $nursing['handover']['written'][0]['take_from'], $nursing['handover']['written'][0]['urgent_from'], $nursing['handover']['written'][0]['until'],
        ]);
        // Still to be taken, as the Taken button and To do decide it for each login: the nurse who gave both notes has
        // none of her own to take; the one who took them has the note changed since; anyone else, none (it was taken).
        $this->assertSame([], $nursing['to_take']);
        $toTake = function (User $who) {
            Sanctum::actingAs($who);

            return $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.nursing.to_take');
        };
        $this->assertSame([true], array_column($toTake($other), 'changed'));
        $this->assertSame([], $toTake(User::factory()->create(['role' => 'nurse'])));
        // A doctor never takes a handover.
        $this->assertSame([], $toTake($this->doctor));

        // Outside every window: no handover, the note still to take kept until 7 PM.
        $this->travelTo('2026-11-29 13:00');
        $this->assertNull($this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.nursing.handover'));
        $this->assertCount(1, $toTake($other));
        $this->travelTo('2026-11-29 19:00');
        $this->assertSame([], $toTake($other));
    }

    public function test_the_notes_to_take_on_a_card_follow_the_taken_buttons_rule_and_the_clock_is_left_to_the_screen(): void
    {
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '4', 'daily_charge' => 800]);
        $two = Bed::create(['ward' => 'General Ward', 'bed_no' => '5', 'daily_charge' => 800]);
        $stay = $this->stay($bed, 'Sample Patient');
        $other = $this->stay($two, 'Sample Other');
        $outgoing = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse Out']);
        $incoming = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse In']);
        $mark = function (Admission $on, User $by, string $at, string $for, string $kind = 'shift') {
            $this->travelTo($at);
            $note = AdmissionNote::create(['admission_id' => $on->id, 'kind' => 'nursing', 'noted_at' => $at, 'body' => 'Sample handover words.', 'created_by' => $by->id]);
            $note->forceFill(['handover_for' => $for, 'handover_kind' => $kind, 'handover_at' => $at])->save();

            return $note->id;
        };
        $first = $mark($stay, $outgoing, '2026-11-29 19:10', '2026-11-29 20:00');
        $second = $mark($other, $this->nurse, '2026-11-29 19:10', '2026-11-29 20:00');
        $ids = function (User $who) {
            Sanctum::actingAs($who);

            return collect($this->getJson('/api/ipd/ward')->assertOk()->json('beds'))->flatMap(fn (array $b) => array_column($b['nursing']['to_take'], 'id'))->all();
        };

        // Sent before the handover's time, for the card to list from 8 PM by the clock, as To do does.
        $this->assertSame([$first, $second], $ids($incoming));
        // The nurse going off duty (she gave a note for 8 PM) is not asked to take the other bed's 8 PM note.
        $this->assertSame([], $ids($outgoing));
        // A handover at another time (3:10 AM) is hers to take all the same, while the 8 PM notes stay out.
        $late = $mark($stay, $this->nurse, '2026-11-30 03:10', '2026-11-30 03:10', 'other');
        $this->assertSame([$late], $ids($outgoing));
        $this->assertSame([$first, $late, $second], $ids($incoming));
    }

    public function test_a_nursing_fact_that_cannot_be_read_says_check_by_hand_and_the_ward_still_answers(): void
    {
        $stay = $this->stay(Bed::create(['ward' => 'General Ward', 'bed_no' => '5', 'daily_charge' => 800]), 'Sample Patient');
        $this->order($stay, ['frequency' => 'BD']);
        Exceptions::fake();
        Schema::drop('admission_scores');

        Sanctum::actingAs($this->nurse);
        $bed = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0');
        // The medicines still stand, and so do the vitals and the handover: only the fall risk is to be checked by hand.
        $this->assertFalse($bed['failed']);
        $this->assertSame(['vitals' => false, 'fall_risk' => true, 'handover' => false], $bed['nursing']['failed']);
        $this->assertNull($bed['nursing']['fall_risk']['why']);
        Exceptions::assertReported(QueryException::class);
    }

    public function test_the_ward_is_read_by_those_who_read_the_chart(): void
    {
        foreach (['nurse' => 200, 'doctor' => 200, 'admin' => 200, 'manager' => 200, 'lab_tech' => 200, 'frontdesk' => 403, 'pharmacist' => 403, 'accountant' => 403] as $role => $status) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->getJson('/api/ipd/ward')->assertStatus($status);
        }
    }

    public function test_when_the_medicines_cannot_be_worked_out_each_bed_says_so_and_the_ward_still_answers(): void
    {
        $stay = $this->stay(Bed::create(['ward' => 'General Ward', 'bed_no' => '5', 'daily_charge' => 800]), 'Sample Patient');
        $this->order($stay, ['frequency' => 'BD']);
        Exceptions::fake();
        Schema::drop('admission_doses');

        Sanctum::actingAs($this->nurse);
        $bed = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0');
        $this->assertSame([true, [], [], [], [], null], [$bed['failed'], $bed['stat'], $bed['overdue'], $bed['due'], $bed['untimed'], $bed['next']]);
        Exceptions::assertReported(QueryException::class);
    }

    // ---- The times on the medicine chart (C17) ----

    public function test_only_a_doctor_changes_the_times_and_older_orders_take_them_from_the_next_day(): void
    {
        $stay = $this->stay(Bed::create(['ward' => 'General Ward', 'bed_no' => '7', 'daily_charge' => 800]), 'Sample Patient');
        $older = $this->order($stay, ['frequency' => 'BD']);
        $this->order($stay, ['title' => 'Inj Sample Own Times', 'frequency' => 'BD', 'slots' => ['10:00', '22:00']]);
        $times = ['od' => ['10:00'], 'bd' => ['18:00', '06:00'], 'tds' => ['06:00', '14:00', '22:00'], 'qid' => ['06:00', '10:00', '14:00', '18:00'], 'morning' => '10:00', 'afternoon' => '14:00', 'night' => '22:00'];

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $usual = $this->getJson('/api/ipd/medicine-times')->assertOk()->json();
        $this->assertSame([['10:00', '22:00'], null, null, 1, 30, 60, 60], [$usual['bd'], $usual['from'], $usual['before'], $usual['older_running'], $usual['stat_late_after_minutes'], $usual['due_before_minutes'], $usual['late_after_minutes']]);
        $this->assertContains('12 hourly', $usual['follows']['bd']);
        $this->assertContains('HS', $usual['follows']['night']);
        $this->putJson('/api/ipd/medicine-times', $times)->assertForbidden();
        Sanctum::actingAs(User::factory()->create(['role' => 'manager']));
        $this->putJson('/api/ipd/medicine-times', $times)->assertForbidden()->assertJsonPath('message', 'Only a doctor can change when medicines fall due.');

        Sanctum::actingAs($this->doctor);
        $this->putJson('/api/ipd/medicine-times', ['afternoon' => '10:00'] + $times)->assertStatus(422)->assertJsonPath('errors.morning.0', 'Morning, afternoon and night must be three different times, in that order.');
        $this->putJson('/api/ipd/medicine-times', ['bd' => ['06:00']] + $times)->assertStatus(422)->assertJsonPath('errors.bd.0', 'BD needs two different times from the chart’s columns.')->assertJsonMissingValidationErrors('bd.0');
        $this->putJson('/api/ipd/medicine-times', ['qid' => ['06:00', '10:00', '14:00', '19:00']] + $times)->assertStatus(422)->assertJsonValidationErrors('qid');
        $this->putJson('/api/ipd/medicine-times', ['night' => '23:00'] + $times)->assertStatus(422)->assertJsonValidationErrors('night');

        // Saved at 3 PM: today's chart stays as it is; tomorrow the older order follows the new times.
        $this->travelTo('2026-11-29 15:00');
        $lines = AuditLog::count();
        $saved = $this->putJson('/api/ipd/medicine-times', $times)->assertOk()->json();
        $this->assertSame([['06:00', '18:00'], '2026-11-30', ['10:00', '22:00']], [$saved['bd'], $saved['from'], $saved['before']['bd']]);
        $this->assertSame(1, AuditLog::count() - $lines);
        $this->assertSame('Changed the medicine chart times from 30 Nov 2026: BD 10:00, 22:00 → 06:00, 18:00', AuditLog::latest('id')->value('summary'));
        $this->assertSame(['06:00', '18:00'], Setting::find('ipd_mar')->value['bd']);

        $url = "/api/ipd/admissions/{$stay->id}/chart";
        Sanctum::actingAs($this->nurse);
        $mar = $this->getJson("{$url}/mar?from=2026-11-29&to=2026-11-29")->json();
        $this->assertSame(['10:00', '22:00'], array_keys(collect($mar['days'][0]['rows'])->firstWhere('order_id', $older->id)['cells']));
        $this->travelTo('2026-11-30 07:00');
        $mar = $this->getJson("{$url}/mar?from=2026-11-29&to=2026-11-30")->json();
        $this->assertSame(['10:00', '22:00'], array_keys(collect($mar['days'][0]['rows'])->firstWhere('order_id', $older->id)['cells']));
        $this->assertSame(['06:00', '18:00'], array_keys(collect($mar['days'][1]['rows'])->firstWhere('order_id', $older->id)['cells']));
        $this->assertSame(['10:00', '22:00'], array_keys(collect($mar['days'][1]['rows'])->firstWhere('order_id', $older->id + 1)['cells']));
        $this->assertSame(['06:00', '18:00'], collect($mar['words'])->firstWhere('key', 'bd')['ticks']);

        // Changed again after it took hold: a change of its own from the next day, the days before it as they were.
        Sanctum::actingAs($this->doctor);
        $again = $this->putJson('/api/ipd/medicine-times', ['night' => '18:00', 'afternoon' => '14:00', 'bd' => ['06:00', '18:00']] + $times)->assertOk()->json();
        $this->assertSame(['2026-12-01', '22:00', '18:00'], [$again['from'], $again['before']['night'], $again['night']]);
        // Saved again before it takes hold: the waiting change is replaced, and still waits for the same day.
        $replaced = $this->putJson('/api/ipd/medicine-times', ['night' => '22:00', 'od' => ['06:00'], 'bd' => ['06:00', '18:00']] + $times)->assertOk()->json();
        $this->assertSame(['2026-12-01', ['10:00'], ['06:00']], [$replaced['from'], $replaced['before']['od'], $replaced['od']]);
        $this->assertSame([null, '2026-11-30', '2026-12-01'], array_column(Setting::find('ipd_mar')->value['periods'], 'from'));
        // Saving what is already saved changes nothing, and says so.
        $lines = AuditLog::count();
        $this->putJson('/api/ipd/medicine-times', ['night' => '22:00', 'od' => ['06:00'], 'bd' => ['06:00', '18:00']] + $times)->assertOk();
        $this->assertSame(['Saved the medicine chart times with no change', 1], [AuditLog::latest('id')->value('summary'), AuditLog::count() - $lines]);
        // Put back as they are today before it takes hold: nothing waits any more, and the change before it stays.
        $back = $this->putJson('/api/ipd/medicine-times', ['bd' => ['06:00', '18:00']] + $times)->assertOk()->json();
        $this->assertSame([null, null, ['10:00'], ['06:00', '18:00']], [$back['from'], $back['before'], $back['od'], $back['bd']]);
        $this->assertSame('Put the medicine chart times back as they are now, before the change took hold: OD 06:00 → 10:00', AuditLog::latest('id')->value('summary'));
        $this->assertSame([null, '2026-11-30'], array_column(Setting::find('ipd_mar')->value['periods'], 'from'));

        Sanctum::actingAs($this->nurse);
        $mar = $this->getJson("{$url}/mar?from=2026-11-29&to=2026-11-30")->json();
        $this->assertSame(['10:00', '22:00'], array_keys(collect($mar['days'][0]['rows'])->firstWhere('order_id', $older->id)['cells']));
        $this->assertSame(['06:00', '18:00'], array_keys(collect($mar['days'][1]['rows'])->firstWhere('order_id', $older->id)['cells']));
    }

    private function changeTimes(string $at, array $change, string $from): void
    {
        $this->travelTo($at);
        Sanctum::actingAs($this->doctor);
        $this->putJson('/api/ipd/medicine-times', $change + self::USUAL)->assertOk()->assertJsonPath('from', $from);
    }

    /**
     * Each cell's state, by time, of one order on one day of a chart answer.
     *
     * @return array<string, string>
     */
    private function cellsOf(array $mar, string $day, AdmissionOrder $order): array
    {
        $row = collect(collect($mar['days'])->firstWhere('date', $day)['rows'])->firstWhere('order_id', $order->id);

        return array_map(fn (array $cell) => $cell['state'], $row['cells']);
    }

    public function test_a_second_change_the_morning_the_first_takes_hold_leaves_yesterday_as_it_was(): void
    {
        $stay = $this->stay(Bed::create(['ward' => 'General Ward', 'bed_no' => '4', 'daily_charge' => 800]), 'Sample Patient');
        $qid = $this->order($stay, ['title' => 'Inj Sample QID', 'frequency' => 'QID']);
        $bd = $this->order($stay, ['title' => 'Tab Sample BD', 'frequency' => 'BD']);
        foreach (['06:00', '10:00', '14:00', '18:00'] as $slot) {
            AdmissionDose::create(['admission_order_id' => $qid->id, 'given_at' => "2026-11-29 {$slot}", 'status' => 'given', 'slot' => $slot, 'slot_on' => '2026-11-29']);
        }
        // Written by a page not refreshed, with no time on the chart: filed by yesterday's times.
        AdmissionDose::create(['admission_order_id' => $bd->id, 'given_at' => '2026-11-29 09:55', 'status' => 'given']);
        AdmissionDose::create(['admission_order_id' => $bd->id, 'given_at' => '2026-11-29 21:50', 'status' => 'given']);
        // A stay closed a week before any change.
        $gone = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Gone'])->id, 'doctor_id' => $this->doctor->id, 'admitted_at' => '2026-11-20 08:00', 'status' => 'discharged', 'discharged_at' => '2026-11-22 12:00']);
        $goneQid = $this->order($gone, ['frequency' => 'QID', 'started_at' => '2026-11-20 08:30']);
        AdmissionDose::create(['admission_order_id' => $goneQid->id, 'given_at' => '2026-11-21 10:05', 'status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-21']);
        AdmissionDose::create(['admission_order_id' => $goneQid->id, 'given_at' => '2026-11-22 09:55', 'status' => 'given']);
        $url = "/api/ipd/admissions/{$stay->id}/chart";
        $todo = fn () => collect($this->getJson('/api/todo')->assertOk()->json('waiting'))->flatMap(fn (array $s) => array_column($s['items'], 'key'))->all();
        Sanctum::actingAs($this->nurse);
        $closed = $this->getJson("/api/ipd/admissions/{$gone->id}/chart/mar")->assertOk()->json();
        $this->assertSame(['10:00' => 'missed', '14:00' => 'missed', '18:00' => 'missed'], $this->cellsOf($closed, '2026-11-20', $goneQid));
        $this->assertSame(['06:00' => 'missed', '10:00' => 'done', '14:00' => 'missed', '18:00' => 'missed'], $this->cellsOf($closed, '2026-11-21', $goneQid));
        $this->assertSame(['06:00' => 'missed', '10:00' => 'done'], $this->cellsOf($closed, '2026-11-22', $goneQid));

        // QID moved to 10 AM, 2 PM, 6 PM and 10 PM from tomorrow. The next morning nothing of yesterday is asked.
        $this->changeTimes('2026-11-29 15:00', ['qid' => ['10:00', '14:00', '18:00', '22:00']], '2026-11-30');
        $this->travelTo('2026-11-30 07:00');
        Sanctum::actingAs($this->nurse);
        $morning = $this->getJson("{$url}/mar?from=2026-11-29&to=2026-11-30")->assertOk()->json();
        $this->assertSame([], $this->getJson('/api/ipd/ward')->json('beds.0.overdue'));

        // Half an hour later a doctor changes only OD.
        $this->changeTimes('2026-11-30 07:30', ['qid' => ['10:00', '14:00', '18:00', '22:00'], 'od' => ['06:00']], '2026-12-01');
        Sanctum::actingAs($this->nurse);
        $mar = $this->getJson("{$url}/mar?from=2026-11-29&to=2026-11-30")->assertOk()->json();
        $this->assertSame($morning['days'], $mar['days']);
        $this->assertSame(['06:00' => 'done', '10:00' => 'done', '14:00' => 'done', '18:00' => 'done'], $this->cellsOf($mar, '2026-11-29', $qid));
        $this->assertSame(['10:00' => 'upcoming', '14:00' => 'upcoming', '18:00' => 'upcoming', '22:00' => 'upcoming'], $this->cellsOf($mar, '2026-11-30', $qid));
        $this->assertSame(['10:00' => 'done', '22:00' => 'done'], $this->cellsOf($mar, '2026-11-29', $bd));
        // No 10 PM of yesterday that was never due, on the Ward view or the nurse's To do, and nothing can be written in it.
        $this->assertSame([], $this->getJson('/api/ipd/ward')->json('beds.0.overdue'));
        $this->assertNotContains('medicines_due', $todo());
        $this->postJson("{$url}/orders/{$qid->id}/doses", ['status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.slot.0', 'This medicine is not charted at 10 PM on 29 Nov.');
        // The stay closed before any change reads as it did; and every change is kept.
        $after = $this->getJson("/api/ipd/admissions/{$gone->id}/chart/mar")->assertOk()->json();
        $this->assertSame([$closed['columns'], $closed['days']], [$after['columns'], $after['days']]);
        $this->assertSame([null, '2026-11-30', '2026-12-01'], array_column(Setting::find('ipd_mar')->value['periods'], 'from'));
    }

    public function test_a_change_a_week_later_moves_none_of_the_days_before_it(): void
    {
        $stay = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Long'])->id, 'doctor_id' => $this->doctor->id, 'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => '8', 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-27 07:00', 'status' => 'admitted']);
        $bd = $this->order($stay, ['title' => 'Inj Sample BD', 'frequency' => 'BD', 'started_at' => '2026-11-27 07:30']);
        $od = $this->order($stay, ['title' => 'Tab Sample OD', 'frequency' => 'OD', 'started_at' => '2026-11-27 07:30']);
        $dose = fn (AdmissionOrder $o, string $at, ?string $slot = null) => AdmissionDose::create(['admission_order_id' => $o->id, 'given_at' => $at, 'status' => 'given', 'slot' => $slot, 'slot_on' => $slot ? substr($at, 0, 10) : null]);
        // 27 Nov written by an old page with no times; 28 Nov's 10 PM not recorded.
        $dose($bd, '2026-11-27 08:00');
        $dose($od, '2026-11-27 08:00');
        $dose($bd, '2026-11-27 20:00');
        $dose($bd, '2026-11-28 10:05', '10:00');
        $dose($bd, '2026-11-29 10:05', '10:00');
        $dose($bd, '2026-11-29 22:05', '22:00');
        $url = "/api/ipd/admissions/{$stay->id}/chart/mar?from=2026-11-27&to=2026-12-07";
        Sanctum::actingAs($this->nurse);
        $this->travelTo('2026-11-29 14:00');
        $first = $this->getJson($url)->assertOk()->json('days');

        // BD 6 AM and 6 PM, OD 6 PM, from 30 Nov; a week later only the night time, from 7 Dec.
        $this->changeTimes('2026-11-29 15:00', ['bd' => ['06:00', '18:00'], 'od' => ['18:00']], '2026-11-30');
        $this->changeTimes('2026-12-06 10:00', ['bd' => ['06:00', '18:00'], 'od' => ['18:00'], 'night' => '18:00'], '2026-12-07');
        $this->travelTo('2026-12-07 08:00');
        Sanctum::actingAs($this->nurse);
        $mar = $this->getJson($url)->assertOk()->json();

        // The days before the first change keep their cells, the old doses in them, and the 10 PM missed on 28 Nov.
        $this->assertSame(array_slice($first, 0, 2), array_slice($mar['days'], 0, 2));
        $this->assertSame(['10:00' => 'done', '22:00' => 'done'], $this->cellsOf($mar, '2026-11-27', $bd));
        $this->assertSame([true, true], [$mar['days'][0]['rows'][0]['cells']['10:00']['doses'][0]['placed'], $mar['days'][0]['rows'][0]['cells']['22:00']['doses'][0]['placed']]);
        $this->assertSame([[], []], [$mar['days'][0]['rows'][0]['other'], $mar['days'][0]['rows'][1]['other']]);
        $this->assertSame(['10:00' => 'done'], $this->cellsOf($mar, '2026-11-27', $od));
        $this->assertSame(['10:00' => 'done', '22:00' => 'missed'], $this->cellsOf($mar, '2026-11-28', $bd));
        $this->assertSame(['10:00' => 'done', '22:00' => 'done'], $this->cellsOf($mar, '2026-11-29', $bd));
        // The first change holds from its day until the second, which moved none of these.
        foreach (['2026-11-30', '2026-12-06', '2026-12-07'] as $day) {
            $this->assertSame([['06:00', '18:00'], ['18:00']], [array_keys($this->cellsOf($mar, $day, $bd)), array_keys($this->cellsOf($mar, $day, $od))], $day);
        }
        $this->assertSame([null, '2026-11-30', '2026-12-07'], array_column(Setting::find('ipd_mar')->value['periods'], 'from'));
    }

    public function test_a_change_saved_after_midnight_leaves_last_nights_dose_asked_where_it_was(): void
    {
        $stay = $this->stay(Bed::create(['ward' => 'General Ward', 'bed_no' => '6', 'daily_charge' => 800]), 'Sample Patient');
        $this->order($stay, ['title' => 'Inj Sample BD', 'frequency' => 'BD', 'started_at' => '2026-11-29 12:00']);
        $overdue = function () {
            Sanctum::actingAs($this->nurse);

            return array_map(fn (array $i) => [$i['day'], $i['slot'], $i['state'], $i['chase_until']], $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.overdue'));
        };

        // BD moved to 6 AM and 6 PM from 30 Nov. At half past midnight last night's 10 PM is still asked.
        $this->changeTimes('2026-11-29 15:00', ['bd' => ['06:00', '18:00']], '2026-11-30');
        $this->travelTo('2026-11-30 00:30');
        $this->assertSame([['2026-11-29', '22:00', 'overdue', '2026-11-30 05:00']], $overdue());
        // Another change now (the night time, from tomorrow) leaves it where it is.
        $this->changeTimes('2026-11-30 00:30', ['bd' => ['06:00', '18:00'], 'night' => '18:00'], '2026-12-01');
        $this->assertSame([['2026-11-29', '22:00', 'overdue', '2026-11-30 05:00']], $overdue());
    }
}
