<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Schema;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The To do lines read from the medicine chart: the ward's medicines due now or overdue, with a STAT still to be
 * given first; a doctor's courses whose last day has come; the telephone orders a doctor is still to confirm; and the
 * two money lines, which open the case at its bill. Made-up staff, patients and medicines throughout.
 */
class ToDoMedicinesTest extends TestCase
{
    use RefreshDatabase;

    private User $doctor;

    private User $nurse;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 10:20');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Rao']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
    }

    /** The signed-in person's waiting work, each line by "section.key". */
    private function todo(?User $as = null): array
    {
        Sanctum::actingAs($as ?? $this->nurse);
        $screen = $this->getJson('/api/todo')->assertOk()->json();

        return collect($screen['waiting'])->flatMap(fn ($section) => collect($section['items'])->mapWithKeys(fn ($i) => [$section['key'].'.'.$i['key'] => $i]))->all();
    }

    /** The ward's medicines line as the nurse sees it, or null when there is none. */
    private function medicines(?User $as = null): ?array
    {
        return $this->todo($as)['ipd.medicines_due'] ?? null;
    }

    private function stay(?Bed $bed, string $name, array $more = [], ?string $title = null): Admission
    {
        return Admission::create($more + [
            'patient_id' => Patient::factory()->create(['title' => $title, 'name' => $name])->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed?->id,
            'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted',
        ]);
    }

    private function bed(string $ward, string $bedNo, ?string $room = null): Bed
    {
        return Bed::create(['ward' => $ward, 'room' => $room, 'bed_no' => $bedNo, 'daily_charge' => 800]);
    }

    private function order(Admission $stay, array $more): AdmissionOrder
    {
        return AdmissionOrder::create($more + ['admission_id' => $stay->id, 'kind' => 'medicine', 'title' => 'Inj Sample 1g', 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
    }

    private function chart(Admission $stay): string
    {
        return "/ipd/{$stay->id}?tab=charts&part=medicines";
    }

    // ---- Medicines due now or overdue (C33) ----

    public function test_the_ward_sees_each_patients_medicines_due_and_overdue_with_the_stats_first(): void
    {
        // Bed 2: three STATs (written 15 minutes ago, 40 minutes ago, and one held), a TDS 6 AM not recorded, a BD and
        // an insulin due at 10, and what is never listed.
        $two = $this->stay($this->bed('General Ward', '2'), 'Sample Ward', [], 'Mrs');
        $stat = ['stat' => true, 'slots' => [], 'frequency' => 'STAT'];
        $this->order($two, ['title' => 'Inj Sample Adrenaline', 'started_at' => '2026-11-29 10:05'] + $stat);
        $this->order($two, ['title' => 'Inj Sample Hydrocortisone', 'started_at' => '2026-11-29 09:40'] + $stat);
        $held = $this->order($two, ['title' => 'Inj Sample Avil', 'started_at' => '2026-11-29 09:00'] + $stat);
        AdmissionDose::create(['admission_order_id' => $held->id, 'given_at' => '2026-11-29 09:10', 'status' => 'held', 'remarks' => 'Not available on the ward', 'slot' => 'STAT', 'slot_on' => '2026-11-29', 'given_by' => $this->nurse->id]);
        $this->order($two, ['title' => 'Tab Sample TDS', 'frequency' => 'TDS']);
        $this->order($two, ['title' => 'Inj Sample BD', 'dose' => '1 g', 'route' => 'IV', 'frequency' => 'BD']);
        $this->order($two, ['title' => 'Inj Sample Insulin', 'dose' => 'by sliding scale', 'frequency' => 'BD', 'slots' => ['10:00', '22:00'], 'dose_each_time' => true]);
        $this->order($two, ['title' => 'Inj Sample Paracetamol', 'frequency' => '6 hourly']);
        $this->order($two, ['title' => 'Tab Sample SOS', 'frequency' => 'SOS']);
        $this->order($two, ['title' => 'Tab Sample Stopped', 'frequency' => 'QID', 'stopped_at' => '2026-11-28 20:00']);
        // The annex: a course gone by, and the same medicine given as a STAT a quarter of an hour before its time.
        $annex = $this->stay($this->bed('Annex', '1', '4'), 'Sample Annex');
        $this->order($annex, ['title' => 'Inj Sample Cef', 'frequency' => 'BD', 'planned_stop_on' => '2026-11-28']);
        $first = $this->order($annex, ['title' => 'Inj Sample Cef', 'started_at' => '2026-11-29 09:40'] + $stat);
        AdmissionDose::create(['admission_order_id' => $first->id, 'given_at' => '2026-11-29 09:45', 'status' => 'given', 'slot' => 'STAT', 'slot_on' => '2026-11-29', 'given_by' => $this->nurse->id]);
        // No bed yet; a patient with only a medicine that has no set times; and one gone home.
        $waiting = $this->stay(null, 'Sample Waiting');
        $this->order($waiting, ['title' => 'Tab Sample OD', 'frequency' => 'OD']);
        $this->order($this->stay($this->bed('General Ward', '5'), 'Sample Untimed'), ['title' => 'Inj Sample Untimed', 'frequency' => '4 hourly']);
        $this->order($this->stay($this->bed('General Ward', '9'), 'Sample Gone', ['status' => 'discharged', 'discharged_at' => '2026-11-29 08:00']), ['title' => 'Inj Sample Gone', 'frequency' => 'BD']);

        $line = $this->medicines();
        $this->assertSame('Medicines due now or overdue', $line['label']);
        $this->assertSame('Due from an hour before the time on the chart, overdue an hour after it (a STAT, 30 minutes after it is written). Overdue means nothing was recorded: check whether it was given before giving it, then record it with the time it was given, or mark it not given with the reason.', $line['help']);
        $this->assertSame('/ipd?view=ward', $line['to']);
        // The bed with anything pressing first, then in bed order, no bed last. Four medicines, then how many more.
        $this->assertSame([
            ['text' => 'General Ward · Bed 2 · Mrs Sample Ward', 'detail' => 'STAT: Inj Sample Adrenaline · STAT not recorded since 9:40 AM: Inj Sample Hydrocortisone, check whether it was given · STAT not given (Not available on the ward): Inj Sample Avil · Overdue since 7 AM, nothing recorded: Tab Sample TDS and 2 more · Times not set: Inj Sample Paracetamol', 'to' => $this->chart($two)],
            ['text' => 'Annex · Room 4 · Bed 1 · Sample Annex', 'detail' => 'Due 10 AM: Inj Sample Cef (given 9:45 AM under another order, check first) (course ended 28 Nov, ask the doctor)', 'to' => $this->chart($annex)],
            ['text' => 'No bed yet · Sample Waiting', 'detail' => 'Due 10 AM: Tab Sample OD', 'to' => $this->chart($waiting)],
        ], $line['rows']);
        // Every medicine listed counts, the held STAT too; and the line presses.
        $this->assertSame([8, true], [$line['count'], $line['urgent']]);
        // Never the dose of a medicine decided at each time.
        $this->assertStringNotContainsString('sliding scale', json_encode($line));
    }

    public function test_a_time_is_due_from_an_hour_before_overdue_an_hour_after_and_asked_until_the_next_time_falls_due(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', ['admitted_at' => '2026-11-29 07:00']);
        $this->order($stay, ['title' => 'Inj Sample BD', 'frequency' => 'BD', 'started_at' => '2026-11-29 07:30']);
        $at = function (string $time) {
            $this->travelTo("2026-11-29 {$time}");
            $line = $this->medicines();

            return $line === null ? null : [$line['rows'][0]['detail'], $line['count'], $line['urgent']];
        };

        $this->assertNull($at('08:59'));
        $this->assertSame(['Due 10 AM: Inj Sample BD', 1, false], $at('09:00'));
        $this->assertSame(['Due 10 AM: Inj Sample BD', 1, false], $at('10:59'));
        $this->assertSame(['Overdue since 11 AM, nothing recorded: Inj Sample BD', 1, true], $at('11:01'));
        $this->assertSame(['Overdue since 11 AM, nothing recorded: Inj Sample BD', 1, true], $at('20:59'));
        // The 10 PM falls due: the 10 AM is no longer asked, so two doses are never asked at once.
        $this->assertSame(['Due 10 PM: Inj Sample BD', 1, false], $at('21:00'));
    }

    public function test_at_the_turn_from_one_time_to_the_next_exactly_one_is_asked(): void
    {
        $stay = $this->stay($this->bed('General Ward', '4'), 'Sample Patient', ['admitted_at' => '2026-11-29 05:00']);
        $this->order($stay, ['title' => 'Tab Sample QID', 'frequency' => 'QID', 'started_at' => '2026-11-29 05:30']);

        for ($minute = 55; $minute <= 65; $minute++) {
            $time = sprintf('%02d:%02d', 8 + intdiv($minute, 60), $minute % 60);
            $this->travelTo("2026-11-29 {$time}");
            $line = $this->medicines();
            $this->assertSame(1, $line['count'], $time);
            $this->assertSame($minute < 60 ? 'Overdue since 7 AM, nothing recorded: Tab Sample QID' : 'Due 10 AM: Tab Sample QID', $line['rows'][0]['detail'], $time);
        }
    }

    public function test_a_ten_pm_dose_not_recorded_is_still_asked_after_midnight_as_yesterdays(): void
    {
        $stay = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', ['admitted_at' => '2026-11-29 15:00']);
        $this->order($stay, ['title' => 'Inj Sample BD', 'frequency' => 'BD', 'started_at' => '2026-11-29 15:30']);

        $this->travelTo('2026-11-30 00:30');
        $line = $this->medicines();
        $this->assertSame([['text' => 'General Ward · Bed 3 · Sample Patient', 'detail' => 'Overdue since yesterday 11 PM, nothing recorded: Inj Sample BD', 'to' => $this->chart($stay)]], $line['rows']);
        $this->assertSame([1, true], [$line['count'], $line['urgent']]);
        // Asked until the next time falls due.
        $this->travelTo('2026-11-30 09:00');
        $this->assertSame('Due 10 AM: Inj Sample BD', $this->medicines()['rows'][0]['detail']);
    }

    public function test_a_stat_is_asked_at_once_overdue_thirty_minutes_after_and_while_held_still_listed_but_not_pressing(): void
    {
        $stay = $this->stay($this->bed('General Ward', '7'), 'Sample Patient');
        $url = "/api/ipd/admissions/{$stay->id}/chart/orders";
        $stat = $this->order($stay, ['title' => 'Inj Sample Adrenaline', 'frequency' => 'STAT', 'stat' => true, 'slots' => [], 'started_at' => '2026-11-29 10:00']);
        // Written before the chart had the STAT mark: shown with the as-needed doses, never asked.
        $this->order($stay, ['title' => 'Inj Sample Older', 'frequency' => 'Stat', 'started_at' => '2026-11-29 10:00']);
        $at = function (string $when) {
            $this->travelTo($when);
            $line = $this->medicines();

            return $line === null ? null : [$line['rows'][0]['detail'], $line['count'], $line['urgent']];
        };

        $this->assertSame(['STAT: Inj Sample Adrenaline', 1, true], $at('2026-11-29 10:29'));
        $late = ['STAT not recorded since 10:00 AM: Inj Sample Adrenaline, check whether it was given', 1, true];
        $this->assertSame($late, $at('2026-11-29 10:30'));
        $this->assertSame($late, $at('2026-11-29 10:31'));

        // Held for a reason, it stays on the line, counted, without pressing; given after all, it goes.
        $this->travelTo('2026-11-29 10:40');
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$url}/{$stat->id}/doses", ['status' => 'held', 'slot' => 'STAT', 'remarks' => 'Not available on the ward'])->assertCreated();
        $this->assertSame(['STAT not given (Not available on the ward): Inj Sample Adrenaline', 1, false], $at('2026-11-29 10:40'));
        $this->assertSame(['STAT not given (Not available on the ward): Inj Sample Adrenaline', 1, false], $at('2026-11-30 09:59'));
        $this->travelTo('2026-11-29 11:00');
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$url}/{$stat->id}/doses", ['status' => 'given', 'slot' => 'STAT'])->assertCreated();
        $this->assertNull($at('2026-11-29 11:00'));

        // One never recorded is asked for a day, then no more.
        $this->order($stay, ['title' => 'Inj Sample Hydrocortisone', 'frequency' => 'STAT', 'stat' => true, 'slots' => [], 'started_at' => '2026-11-29 11:00']);
        $this->assertSame(['STAT not recorded since yesterday 11:00 AM: Inj Sample Hydrocortisone, check whether it was given', 1, true], $at('2026-11-30 10:59'));
        $this->assertNull($at('2026-11-30 11:00'));
    }

    public function test_a_held_stats_reason_is_said_whole_in_the_words_of_the_ward_card(): void
    {
        $stay = $this->stay($this->bed('General Ward', '7'), 'Sample Patient');
        $stat = $this->order($stay, ['title' => 'Inj Sample 1g', 'frequency' => 'STAT', 'stat' => true, 'slots' => [], 'started_at' => '2026-11-29 10:00']);
        // A reason typed under Other, longer than the chips.
        $reason = 'Patient was taken to the CT scan room on the second floor for an urgent scan and is not back yet';
        Sanctum::actingAs($this->nurse);
        $this->postJson("/api/ipd/admissions/{$stay->id}/chart/orders/{$stat->id}/doses", ['status' => 'held', 'slot' => 'STAT', 'remarks' => $reason])->assertCreated();

        $card = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0.stat.0');
        $this->assertSame(['not_given', $reason], [$card['state'], $card['remarks']]);
        $this->assertSame("STAT not given ({$card['remarks']}): {$card['title']}", $this->medicines()['rows'][0]['detail']);
    }

    public function test_an_old_dose_written_without_a_time_far_from_every_time_leaves_nothing_asked(): void
    {
        // An older BD's morning dose given late at 4:30 PM by a page not refreshed, filed in neither cell: at 5 PM the
        // 10 AM is not asked as if nothing was given, and the 10 PM is covered.
        $late = $this->stay($this->bed('General Ward', '2'), 'Sample Late');
        $bd = $this->order($late, ['title' => 'Inj Sample BD', 'frequency' => 'BD', 'started_at' => '2026-11-29 08:00']);
        AdmissionDose::create(['admission_order_id' => $bd->id, 'given_at' => '2026-11-29 16:30', 'status' => 'given', 'given_by' => $this->nurse->id]);
        $this->travelTo('2026-11-29 17:00');
        $this->assertNull($this->medicines());

        // A QID's 6 PM not recorded and its dose written at 10 PM by such a page: not asked after midnight.
        $night = $this->stay($this->bed('General Ward', '5'), 'Sample Night', ['admitted_at' => '2026-11-29 05:00']);
        $qid = $this->order($night, ['title' => 'Tab Sample QID', 'frequency' => 'QID', 'started_at' => '2026-11-29 05:30']);
        foreach (['06:00', '10:00', '14:00'] as $slot) {
            AdmissionDose::create(['admission_order_id' => $qid->id, 'given_at' => "2026-11-29 {$slot}", 'status' => 'given', 'slot' => $slot, 'slot_on' => '2026-11-29', 'given_by' => $this->nurse->id]);
        }
        AdmissionDose::create(['admission_order_id' => $qid->id, 'given_at' => '2026-11-29 22:00', 'status' => 'given', 'given_by' => $this->nurse->id]);
        $this->travelTo('2026-11-30 00:30');
        $this->assertNull($this->medicines());
    }

    public function test_the_line_says_how_many_patients_are_left_out_not_how_many_medicines(): void
    {
        $stays = [];
        $fill = function (int $from, int $to, int $each) use (&$stays) {
            for ($n = $from; $n <= $to; $n++) {
                $stays[$n] ??= $this->stay($this->bed('General Ward', (string) $n), "Sample Patient {$n}");
                for ($m = AdmissionOrder::where('admission_id', $stays[$n]->id)->count() + 1; $m <= $each; $m++) {
                    $this->order($stays[$n], ['title' => "Inj Sample {$m}", 'frequency' => 'BD']);
                }
            }
        };

        // Two beds with three medicines due each: every patient is listed, so none is left out.
        $fill(1, 2, 3);
        $line = $this->medicines();
        $this->assertSame([6, 2, 0], [$line['count'], count($line['rows']), $line['more']]);
        // Twenty-seven beds with three each: twenty-five listed (as many as any line lists), two left out; the count is
        // still every medicine.
        $fill(1, 27, 3);
        $line = $this->medicines();
        $this->assertSame([81, 25, 2], [$line['count'], count($line['rows']), $line['more']]);
    }

    public function test_what_was_recorded_or_covered_or_is_given_as_needed_stopped_or_gone_home_is_never_asked(): void
    {
        $stay = $this->stay($this->bed('General Ward', '6'), 'Sample Patient');
        $dose = fn (AdmissionOrder $o, array $more) => AdmissionDose::create($more + ['admission_order_id' => $o->id, 'given_by' => $this->nurse->id]);
        $dose($this->order($stay, ['title' => 'Inj Sample Given', 'frequency' => 'BD']), ['given_at' => '2026-11-29 10:05', 'status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29']);
        $dose($this->order($stay, ['title' => 'Inj Sample Held', 'frequency' => 'BD']), ['given_at' => '2026-11-29 10:05', 'status' => 'held', 'remarks' => 'Nil by mouth', 'slot' => '10:00', 'slot_on' => '2026-11-29']);
        // Written before the chart, without a time: filed in the 10 AM.
        $dose($this->order($stay, ['title' => 'Inj Sample Old Page', 'frequency' => 'BD']), ['given_at' => '2026-11-29 10:05', 'status' => 'given']);
        // Last night's 10 PM given late at 8:30 this morning covers this morning's 10 AM.
        $dose($this->order($stay, ['title' => 'Tab Sample Covered', 'frequency' => 'BD']), ['given_at' => '2026-11-29 08:30', 'status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-28']);
        $this->order($stay, ['title' => 'Tab Sample SOS', 'frequency' => 'SOS']);
        $this->order($stay, ['title' => 'Inj Sample Paracetamol', 'frequency' => '6 hourly', 'slots' => []]);
        $this->order($stay, ['title' => 'Inj Sample Stopped', 'frequency' => 'BD', 'stopped_at' => '2026-11-29 10:15']);
        $this->order($this->stay($this->bed('General Ward', '8'), 'Sample Gone', ['status' => 'discharged', 'discharged_at' => '2026-11-29 09:00']), ['frequency' => 'BD']);
        $due = $this->order($stay, ['title' => 'Inj Sample Due', 'frequency' => 'BD']);
        $refused = $this->order($stay, ['title' => 'Inj Sample Due Two', 'frequency' => 'BD']);

        $this->assertSame('Due 10 AM: Inj Sample Due · Due 10 AM: Inj Sample Due Two · Times not set: Inj Sample Paracetamol', $this->medicines()['rows'][0]['detail']);

        // Given now, or not given with the reason: either way, nothing is asked any more.
        Sanctum::actingAs($this->nurse);
        $url = "/api/ipd/admissions/{$stay->id}/chart/orders";
        $this->postJson("{$url}/{$due->id}/doses", ['status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $this->assertSame('Due 10 AM: Inj Sample Due Two · Times not set: Inj Sample Paracetamol', $this->medicines()['rows'][0]['detail']);
        $this->postJson("{$url}/{$refused->id}/doses", ['status' => 'refused', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'remarks' => 'Patient refused'])->assertCreated();
        // A medicine with no set times alone makes no line.
        $this->assertNull($this->medicines());
    }

    public function test_only_those_who_chart_and_do_not_approve_ipd_work_see_the_medicines_due(): void
    {
        $this->order($this->stay($this->bed('General Ward', '1'), 'Sample Patient'), ['title' => 'Inj Sample BD', 'frequency' => 'BD']);

        $this->assertSame(1, $this->medicines()['count']);
        // A front desk login given the bedside chart by an admin gives medicines too.
        $this->assertSame(1, $this->medicines(User::factory()->create(['role' => 'frontdesk', 'permissions' => ['canChartIpd' => true]]))['count']);
        foreach (['doctor', 'admin', 'manager', 'lab_tech', 'pharmacist', 'frontdesk'] as $role) {
            $this->assertNull($this->medicines(User::factory()->create(['role' => $role])), $role);
        }
        // A nurse whose chart was taken away, or who may not open IPD cases.
        $this->assertNull($this->medicines(User::factory()->create(['role' => 'nurse', 'permissions' => ['canChartIpd' => false]])));
        $this->assertSame([], array_keys(array_filter($this->todo(User::factory()->create(['role' => 'nurse', 'permissions' => ['canWorkIpd' => false]])), fn ($i, $key) => str_starts_with($key, 'ipd.'), ARRAY_FILTER_USE_BOTH)));
    }

    public function test_a_patient_whose_medicines_cannot_be_worked_out_is_listed_to_be_checked_by_hand(): void
    {
        $seven = $this->stay($this->bed('General Ward', '7'), 'Sample Seven');
        $this->order($seven, ['frequency' => 'BD']);
        $one = $this->stay($this->bed('General Ward', '1'), 'Sample One', ['admitted_at' => '2026-11-20 08:00']);
        Exceptions::fake();
        Schema::drop('admission_doses');

        $todo = $this->todo();
        $this->assertSame([
            ['text' => 'General Ward · Bed 1 · Sample One', 'detail' => 'The medicines could not be worked out: open the chart and check by hand.', 'to' => $this->chart($one)],
            ['text' => 'General Ward · Bed 7 · Sample Seven', 'detail' => 'The medicines could not be worked out: open the chart and check by hand.', 'to' => $this->chart($seven)],
        ], $todo['ipd.medicines_due']['rows']);
        $this->assertSame([2, true], [$todo['ipd.medicines_due']['count'], $todo['ipd.medicines_due']['urgent']]);
        // The rest of the list is still there.
        $this->assertSame(1, $todo['ipd.long_stay']['count']);
        Exceptions::assertReported(QueryException::class);
    }

    // ---- Courses ending (C22) ----

    public function test_a_doctor_is_told_of_a_course_from_its_last_day_until_it_is_stopped(): void
    {
        $devi = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Devi']);
        $admin = User::factory()->create(['role' => 'admin']);
        $mine = $this->stay($this->bed('General Ward', '1'), 'Sample One', [], 'Mrs');
        $cef = $this->order($mine, ['title' => 'Inj Sample Cef', 'frequency' => 'BD', 'planned_stop_on' => '2026-11-30']);
        $this->order($mine, ['title' => 'Tab Sample Pan', 'frequency' => 'OD', 'planned_stop_on' => '2026-12-01']);
        $this->order($mine, ['title' => 'Tab Sample Stopped', 'frequency' => 'OD', 'planned_stop_on' => '2026-11-30', 'stopped_at' => '2026-11-29 09:00']);
        $theirs = $this->stay($this->bed('General Ward', '2'), 'Sample Two', ['doctor_id' => $devi->id]);
        $this->order($theirs, ['title' => 'Inj Sample Devi', 'frequency' => 'BD', 'planned_stop_on' => '2026-11-30']);
        $this->order($this->stay(null, 'Sample Gone', ['status' => 'discharged', 'discharged_at' => '2026-11-29 08:00']), ['title' => 'Inj Sample Gone', 'frequency' => 'BD', 'planned_stop_on' => '2026-11-29']);
        $row = fn (Admission $a, string $name, string $detail) => ['text' => "{$a->ipd_no} · {$name}", 'detail' => $detail, 'to' => $this->chart($a)];

        // The day before, nothing yet.
        $this->assertArrayNotHasKey('ipd.courses_ending', $this->todo($this->doctor));

        // On its last day: the doctor of the case is told, not another doctor or the ward; anyone else who approves sees all.
        $this->travelTo('2026-11-30 09:00');
        $line = $this->todo($this->doctor)['ipd.courses_ending'];
        $this->assertSame(['Courses ending', 'Medicines written for a number of days whose last day is today or has gone by. Nothing stops by itself: stop each on the medicine chart, or, to go on with it, stop it and write it again.', '/ipd'],
            [$line['label'], $line['help'], $line['to']]);
        $this->assertSame([[$row($mine, 'Mrs Sample One', 'Inj Sample Cef · last day today')], 1, false], [$line['rows'], $line['count'], $line['urgent']]);
        $this->assertSame([$row($theirs, 'Sample Two', 'Inj Sample Devi · last day today')], $this->todo($devi)['ipd.courses_ending']['rows']);
        $this->assertArrayNotHasKey('ipd.courses_ending', $this->todo());
        $this->assertSame(2, $this->todo($admin)['ipd.courses_ending']['count']);

        // The day after, still running: it presses. Nothing stopped by itself, so the ward is still asked for its doses.
        $this->travelTo('2026-12-01 09:00');
        $line = $this->todo($this->doctor)['ipd.courses_ending'];
        $this->assertSame([[$row($mine, 'Mrs Sample One', 'Inj Sample Cef · course ended 30 Nov, still running; Tab Sample Pan · last day today')], 2, true], [$line['rows'], $line['count'], $line['urgent']]);
        $this->assertSame('Due 10 AM: Inj Sample Cef (course ended 30 Nov, ask the doctor) · Due 10 AM: Tab Sample Pan', $this->medicines()['rows'][0]['detail']);

        // Stopped, it leaves the line; gone home, so does the rest.
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$mine->id}/chart/orders/{$cef->id}/stop")->assertOk();
        $this->assertSame([[$row($mine, 'Mrs Sample One', 'Tab Sample Pan · last day today')], false], [$this->todo($this->doctor)['ipd.courses_ending']['rows'], $this->todo($this->doctor)['ipd.courses_ending']['urgent']]);
        $mine->update(['status' => 'discharged', 'discharged_at' => now()]);
        $this->assertArrayNotHasKey('ipd.courses_ending', $this->todo($this->doctor));
    }

    // ---- Telephone orders to confirm (C20) ----

    public function test_a_telephone_order_waits_for_the_doctor_who_gave_it_until_they_confirm_it(): void
    {
        $this->travelTo('2026-11-29 21:40');
        $devi = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Devi']);
        $case = $this->stay($this->bed('General Ward', '3'), 'Sample Phone', [], 'Mrs');
        Sanctum::actingAs($this->nurse);
        $take = fn (string $title, array $more) => (int) collect($this->postJson("/api/ipd/admissions/{$case->id}/chart/orders", $more + [
            'kind' => 'medicine', 'title' => $title, 'prn' => false, 'stat' => false, 'telephone_doctor_id' => $this->doctor->id,
        ])->assertCreated()->json('orders'))->max('id');
        $pan = $take('Inj Sample Pan 40mg', ['frequency' => 'OD', 'slots' => ['10:00']]);
        $take('Tab Sample Para 500mg', ['frequency' => 'TDS', 'slots' => ['06:00', '14:00', '22:00']]);
        $row = fn (Admission $a, string $name, string $detail) => ['text' => "{$a->ipd_no} · {$name}", 'detail' => $detail, 'to' => $this->chart($a)];

        $line = $this->todo($this->doctor)['ipd.telephone_orders'];
        $this->assertSame(['Telephone orders to confirm', 'Orders you gave by telephone, written on the medicine chart by the ward and marked T.O. Check each and confirm it there.', '/ipd', false, 2],
            [$line['label'], $line['help'], $line['to'], $line['urgent'], $line['count']]);
        $this->assertSame([$row($case, 'Mrs Sample Phone', 'Inj Sample Pan 40mg, Tab Sample Para 500mg · taken by Sample Nurse, 9:40 PM')], $line['rows']);
        // Only the doctor named: not another doctor, the nurse who took it down, or the admin.
        foreach ([$devi, $this->nurse, User::factory()->create(['role' => 'admin'])] as $other) {
            $this->assertArrayNotHasKey('ipd.telephone_orders', $this->todo($other));
        }

        // The next morning it is still waiting; confirmed, each leaves the line.
        $this->travelTo('2026-11-30 08:15');
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$case->id}/chart/orders/{$pan}/confirm")->assertOk();
        $this->assertSame([$row($case, 'Mrs Sample Phone', 'Tab Sample Para 500mg · taken by Sample Nurse, yesterday 9:40 PM')], $this->todo($this->doctor)['ipd.telephone_orders']['rows']);

        // However old, while the patient is in; gone home in the last 14 days, still owed; before that, a report.
        $long = $this->stay($this->bed('General Ward', '4'), 'Sample Long', ['admitted_at' => '2026-11-01 08:00']);
        $home = $this->stay(null, 'Sample Home', ['admitted_at' => '2026-11-18 08:00', 'status' => 'discharged', 'discharged_at' => '2026-11-20 11:00']);
        $old = $this->stay(null, 'Sample Old', ['admitted_at' => '2026-11-08 08:00', 'status' => 'discharged', 'discharged_at' => '2026-11-10 11:00']);
        foreach ([[$long, '2026-11-02 23:10'], [$home, '2026-11-19 06:30'], [$old, '2026-11-09 07:00']] as [$stay, $taken]) {
            $this->order($stay, ['title' => 'Inj Sample Older', 'frequency' => 'OD', 'started_at' => $taken, 'ordered_by' => $this->nurse->id, 'telephone_doctor_id' => $this->doctor->id]);
        }
        $this->assertSame([
            $row($long, 'Sample Long', 'Inj Sample Older · taken by Sample Nurse, 2 Nov 11:10 PM'),
            $row($home, 'Sample Home', 'Inj Sample Older · taken by Sample Nurse, 19 Nov 6:30 AM'),
            $row($case, 'Mrs Sample Phone', 'Tab Sample Para 500mg · taken by Sample Nurse, yesterday 9:40 PM'),
        ], $this->todo($this->doctor)['ipd.telephone_orders']['rows']);

        // No longer approving IPD work, the doctor cannot confirm, and is not asked to.
        $this->doctor->update(['permissions' => ['canApproveIpd' => false]]);
        $this->assertArrayNotHasKey('ipd.telephone_orders', $this->todo($this->doctor->fresh()));
    }

    public function test_a_doctor_without_the_bedside_chart_is_never_sent_to_it(): void
    {
        // A doctor who approves IPD work, with the bedside chart unticked on the Staff page: Stop and Confirm are on the
        // medicine chart, which his screens never open.
        $visiting = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Visiting', 'permissions' => ['canChartIpd' => false]]);
        $case = $this->stay($this->bed('General Ward', '3'), 'Sample Patient', ['doctor_id' => $visiting->id]);
        $this->order($case, ['title' => 'Inj Sample Cef', 'frequency' => 'BD', 'planned_stop_on' => '2026-11-29']);
        // A telephone order naming him, written before his chart was unticked.
        $this->order($case, ['title' => 'Inj Sample Phone', 'frequency' => 'OD', 'ordered_by' => $this->nurse->id, 'telephone_doctor_id' => $visiting->id]);
        $chartLines = fn (User $as) => array_values(array_intersect(array_keys($this->todo($as)), ['ipd.courses_ending', 'ipd.telephone_orders']));

        $this->assertSame([], $chartLines($visiting));
        // The rest of his day is still there.
        $this->assertArrayHasKey('doctor.inpatients', $this->todo($visiting));
        // Given the chart back, both lines are his again.
        $visiting->update(['permissions' => null]);
        $this->assertSame(['ipd.courses_ending', 'ipd.telephone_orders'], $chartLines($visiting->fresh()));
    }

    // ---- The rest of the IPD lines ----

    public function test_the_two_money_lines_open_the_case_at_its_bill(): void
    {
        $approved = $this->stay($this->bed('General Ward', '1'), 'Sample Approved');
        $approved->forceFill(['total' => 1000, 'bill_approved_at' => '2026-11-29 09:00'])->save();
        $unpaid = $this->stay(null, 'Sample Unpaid', ['status' => 'discharged', 'discharged_at' => '2026-11-27 11:00']);
        $unpaid->forceFill(['total' => 500])->save();

        $todo = $this->todo();
        $this->assertSame(["/ipd/{$approved->id}?tab=bill"], array_column($todo['ipd.ready_home']['rows'], 'to'));
        $this->assertSame(["/ipd/{$unpaid->id}?tab=bill"], array_column($todo['ipd.gone_unpaid']['rows'], 'to'));
    }

    public function test_a_line_from_the_medicine_chart_that_cannot_be_worked_out_never_blanks_the_to_do(): void
    {
        // A doctor kept out of the pharmacy, whose own ward line reads the same orders and is not one of these.
        $doctor = User::factory()->create(['role' => 'doctor', 'permissions' => ['canRunPharmacy' => false]]);
        $case = $this->stay($this->bed('General Ward', '1'), 'Sample Patient', ['doctor_id' => $doctor->id]);
        $this->order($case, ['frequency' => 'BD', 'planned_stop_on' => '2026-11-29', 'ordered_by' => $this->nurse->id, 'telephone_doctor_id' => $doctor->id]);
        Sanctum::actingAs($this->nurse);
        $this->putJson("/api/ipd/admissions/{$case->id}/summary", ['diagnosis' => 'Sample diagnosis words'])->assertOk();
        $this->assertSame(['ipd.summaries', 'ipd.courses_ending', 'ipd.telephone_orders'], array_values(array_filter(array_keys($this->todo($doctor)), fn ($key) => str_starts_with($key, 'ipd.'))));

        Exceptions::fake();
        Schema::drop('admission_doses');
        Schema::drop('admission_orders');
        $this->assertSame(['ipd.summaries'], array_values(array_filter(array_keys($this->todo($doctor)), fn ($key) => str_starts_with($key, 'ipd.'))));
        Exceptions::assertReported(QueryException::class);
    }
}
