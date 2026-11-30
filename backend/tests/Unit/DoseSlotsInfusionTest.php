<?php

namespace Tests\Unit;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use App\Models\AdmissionFluid;
use App\Models\AdmissionOrder;
use App\Models\User;
use App\Support\DoseSlots;
use App\Support\InfusionChart;
use Carbon\CarbonImmutable;
use Tests\TestCase;

/**
 * The running-bottle rule of the medicine chart, worked on made-up infusion orders and bottles built in memory: a
 * bottle still recorded as running holds off only its order's next time, so a forgotten Finished never silences the
 * order's later bottles; a time whose window passed while a bottle ran stays held; and what a bottle's entry says. A TDS
 * order's times are 6 AM, 2 PM and 10 PM. No database is used.
 */
class DoseSlotsInfusionTest extends TestCase
{
    private int $ids = 100;

    private function stay(string $status = 'admitted', ?string $discharged = null): Admission
    {
        return (new Admission)->forceFill(['id' => 1, 'status' => $status, 'admitted_at' => '2026-11-27 09:00', 'discharged_at' => $discharged]);
    }

    /** A TDS bottle of saline, given as an infusion, with its bottles. */
    private function saline(array $bottles = [], array $more = []): AdmissionOrder
    {
        $order = (new AdmissionOrder)->forceFill($more + ['id' => ++$this->ids, 'admission_id' => 1, 'kind' => 'medicine', 'title' => 'IVF Sample NS 500 ml', 'dose' => '500 ml', 'frequency' => 'TDS', 'slots' => ['06:00', '14:00', '22:00'], 'infusion' => 'fluid', 'started_at' => '2026-11-27 09:00']);
        $order->setRelation('doses', collect($bottles));

        return $order;
    }

    private function bottle(string $at, ?string $cell, ?string $ended = null, array $more = []): AdmissionDose
    {
        $slot = $cell === null ? [] : ['slot' => $cell, 'slot_on' => substr($at, 0, 10)];

        return (new AdmissionDose)->forceFill($more + $slot + ['id' => ++$this->ids, 'given_at' => $at, 'status' => 'given', 'ended_at' => $ended, 'rate' => '100 ml/hr']);
    }

    /** @param list<AdmissionOrder> $orders */
    private function mar(array $orders, string $from, string $to, ?Admission $stay = null, int $viewer = 7): array
    {
        return DoseSlots::grid($stay ?? $this->stay(), collect($orders), $from, $to, now(), DoseSlots::DEFAULTS, $viewer);
    }

    private function cell(array $mar, string $day, AdmissionOrder $order, string $slot): ?array
    {
        foreach ($mar['days'] as $d) {
            foreach ($d['date'] === $day ? $d['rows'] : [] as $row) {
                if ($row['order_id'] === $order->id) {
                    return ((array) $row['cells'])[$slot] ?? null;
                }
            }
        }

        return null;
    }

    public function test_a_forgotten_bottle_holds_off_only_its_orders_next_time_and_the_one_after_is_asked_naming_it(): void
    {
        $morning = $this->bottle('2026-11-29 06:05', '06:00');
        $order = $this->saline([$morning]);

        // While it runs, the 2 PM bottle is not asked: covered, the running bottle named.
        $this->travelTo('2026-11-29 13:30');
        $two = $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00');
        $this->assertSame(['covered', true, null], [$two['state'], $two['running'] ?? false, $two['chase_until']]);
        $this->assertSame(['dose_id' => $morning->id, 'at' => '2026-11-29 06:05', 'slot' => '06:00', 'slot_on' => '2026-11-29'], $two['covered_by']);

        // Still no end at 9:30 PM: the 10 PM bottle is asked as usual, naming the bottle still recorded as running.
        $this->travelTo('2026-11-29 21:30');
        $mar = $this->mar([$order], '2026-11-29', '2026-11-29');
        $ten = $this->cell($mar, '2026-11-29', $order, '22:00');
        $this->assertSame(['due', ['dose_id' => $morning->id, 'at' => '2026-11-29 06:05']], [$ten['state'], $ten['open_bottle']]);
        $this->assertArrayNotHasKey('running', $ten);
        // The 2 PM stays held: its whole window passed while the bottle ran.
        $this->assertSame('covered', $this->cell($mar, '2026-11-29', $order, '14:00')['state']);
        // The next morning too is asked, never held for days.
        $this->travelTo('2026-11-30 05:30');
        $six = $this->cell($this->mar([$order], '2026-11-29', '2026-11-30'), '2026-11-30', $order, '06:00');
        $this->assertSame(['due', $morning->id], [$six['state'], $six['open_bottle']['dose_id']]);
    }

    public function test_a_bottle_ended_while_its_held_time_is_still_open_makes_that_time_asked_at_once(): void
    {
        // Finished at 2:10 PM: the 2 PM bottle is due at once, overdue from 3 PM.
        $order = $this->saline([$this->bottle('2026-11-29 06:05', '06:00', '2026-11-29 14:10')]);
        $this->travelTo('2026-11-29 14:20');
        $two = $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00');
        $this->assertSame(['due', null, null], [$two['state'], $two['covered_by'], $two['open_bottle'] ?? null]);
        $this->assertArrayNotHasKey('running', $two);
        $this->travelTo('2026-11-29 15:00');
        $this->assertSame('overdue', $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00')['state']);
    }

    public function test_a_bottle_that_ran_through_a_times_whole_window_keeps_that_time_held_after_it_ends(): void
    {
        // Finished at 11 PM: the 2 PM window (to 9 PM) passed while it ran, so 2 PM was never owed; 10 PM is asked.
        $order = $this->saline([$this->bottle('2026-11-29 06:05', '06:00', '2026-11-29 23:00')]);
        $this->travelTo('2026-11-29 23:10');
        $mar = $this->mar([$order], '2026-11-29', '2026-11-29');
        $two = $this->cell($mar, '2026-11-29', $order, '14:00');
        $this->assertSame(['covered', true, null], [$two['state'], $two['running'] ?? false, $two['chase_until']]);
        $ten = $this->cell($mar, '2026-11-29', $order, '22:00');
        $this->assertSame('overdue', $ten['state']);
        $this->assertArrayNotHasKey('open_bottle', $ten);
    }

    public function test_two_bottles_running_together_each_hold_their_own_next_time_and_the_newest_is_named(): void
    {
        // A second line started for 2 PM while the 6 AM bottle runs on.
        $first = $this->bottle('2026-11-29 06:05', '06:00');
        $second = $this->bottle('2026-11-29 14:10', '14:00');
        $order = $this->saline([$first, $second]);
        $this->travelTo('2026-11-30 05:10');
        $mar = $this->mar([$order], '2026-11-29', '2026-11-30');
        $this->assertSame('done', $this->cell($mar, '2026-11-29', $order, '14:00')['state']);
        $ten = $this->cell($mar, '2026-11-29', $order, '22:00');
        $this->assertSame(['covered', true, $second->id], [$ten['state'], $ten['running'] ?? false, $ten['covered_by']['dose_id']]);
        $six = $this->cell($mar, '2026-11-30', $order, '06:00');
        $this->assertSame(['due', $second->id], [$six['state'], $six['open_bottle']['dose_id']]);
    }

    public function test_a_later_bottle_ends_an_older_ones_hold_from_its_own_start(): void
    {
        // The 6 AM bottle has no end; the 10 PM one was started early, at 8:30 PM: from then the 6 AM no longer holds the
        // 2 PM, which (its window still open at 8:30 PM) is no longer asked once a later time holds a bottle.
        $order = $this->saline([$this->bottle('2026-11-29 06:05', '06:00'), $this->bottle('2026-11-29 20:30', '22:00')]);
        $this->travelTo('2026-11-29 20:40');
        $mar = $this->mar([$order], '2026-11-29', '2026-11-29');
        $two = $this->cell($mar, '2026-11-29', $order, '14:00');
        $this->assertSame(['missed', null], [$two['state'], $two['covered_by']]);
        $this->assertArrayNotHasKey('running', $two);
        $this->assertSame('done', $this->cell($mar, '2026-11-29', $order, '22:00')['state']);
    }

    public function test_a_start_at_eleven_filed_in_the_six_am_time_is_held_by_both_rules_and_by_the_half_interval_rule_alone_once_ended(): void
    {
        // Filed in 6 AM at 11:00, three hours from 2 PM: the medicine chart's own cover holds 2 PM (within half of TDS's
        // eight hours), and so does the running bottle.
        $late = $this->bottle('2026-11-29 11:00', '06:00');
        $order = $this->saline([$late]);
        $this->travelTo('2026-11-29 12:00');
        $two = $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00');
        $this->assertSame(['covered', true, $late->id], [$two['state'], $two['running'] ?? false, $two['covered_by']['dose_id']]);

        // Ended at 12:30 PM: the half-interval cover still holds it, as for any medicine; not said to be running.
        $order = $this->saline([$this->bottle('2026-11-29 11:00', '06:00', '2026-11-29 12:30')]);
        $this->travelTo('2026-11-29 13:00');
        $two = $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00');
        $this->assertSame('covered', $two['state']);
        $this->assertArrayNotHasKey('running', $two);
    }

    public function test_a_bottle_with_no_cell_holds_the_next_time_after_its_start_and_one_three_days_old_holds_nothing_today(): void
    {
        // Written by a page not refreshed, with no time: filed in 6 AM within three hours (8:00), so it holds 2 PM.
        $placed = $this->bottle('2026-11-29 08:00', null);
        $order = $this->saline([$placed]);
        $this->travelTo('2026-11-29 13:30');
        $this->assertSame(['covered', $placed->id], [$this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00')['state'], $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00')['covered_by']['dose_id']]);
        // Four hours from any time (filed in none): it holds the next time after its start, 2 PM.
        $between = $this->bottle('2026-11-29 10:00', null);
        $order = $this->saline([$between]);
        $this->assertSame(['covered', true], [$this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00')['state'], $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00')['running'] ?? false]);

        // Started three days ago and never finished: today's times are asked, each naming it.
        $old = $this->bottle('2026-11-26 06:05', '06:00');
        $order = $this->saline([$old]);
        $this->travelTo('2026-11-29 13:30');
        $two = $this->cell($this->mar([$order], '2026-11-29', '2026-11-29'), '2026-11-29', $order, '14:00');
        $this->assertSame(['due', $old->id], [$two['state'], $two['open_bottle']['dose_id']]);
    }

    public function test_a_medicine_not_given_as_an_infusion_reads_as_it_always_has(): void
    {
        // The same doses on a plain TDS medicine: no bottle, nothing running, no open bottle named.
        $order = $this->saline([$this->bottle('2026-11-29 06:05', '06:00')], ['infusion' => null]);
        $this->travelTo('2026-11-29 13:30');
        $mar = $this->mar([$order], '2026-11-29', '2026-11-29');
        $two = $this->cell($mar, '2026-11-29', $order, '14:00');
        $this->assertSame('due', $two['state']);
        $this->assertSame([], array_intersect(['running', 'open_bottle'], array_keys($two)));
        $this->assertSame([null, null], [$mar['orders'][0]['infusion'], $mar['orders'][0]['insulin']]);
        $this->assertSame([], array_intersect(['rate', 'ended_at', 'end_removable'], array_keys($this->cell($mar, '2026-11-29', $order, '06:00')['doses'][0])));
    }

    public function test_a_closed_cases_bottle_with_no_end_keeps_its_held_time_and_asks_nothing(): void
    {
        $order = $this->saline([$this->bottle('2026-11-29 06:05', '06:00')]);
        $this->travelTo('2026-11-30 10:00');
        $mar = $this->mar([$order], '2026-11-29', '2026-11-29', $this->stay('discharged', '2026-11-29 23:30'));
        $this->assertSame(['covered', true], [$this->cell($mar, '2026-11-29', $order, '14:00')['state'], $this->cell($mar, '2026-11-29', $order, '14:00')['running'] ?? false]);
        $this->assertSame(['missed', null], [$this->cell($mar, '2026-11-29', $order, '22:00')['state'], $this->cell($mar, '2026-11-29', $order, '22:00')['chase_until']]);
        $this->assertArrayNotHasKey('open_bottle', $this->cell($mar, '2026-11-29', $order, '22:00'));
    }

    public function test_a_bottles_entry_says_its_rate_end_volume_and_what_this_login_may_do_with_it(): void
    {
        $this->travelTo('2026-11-30 00:30');
        $nurse = (new User)->forceFill(['id' => 7, 'name' => 'Sample Nurse A']);
        // Ended at 11:50 PM, entered at 12:20 AM by the nurse: she may take the end back today, and add it to the intake.
        $done = $this->bottle('2026-11-29 14:05', '14:00', '2026-11-29 23:50', ['given_by' => 7, 'created_at' => '2026-11-29 14:06', 'ended_by' => 7, 'ended_entered_at' => '2026-11-30 00:20', 'volume_ml' => 500]);
        $done->setRelation('ender', $nurse);
        $rate = (new AdmissionDoseRate)->forceFill(['id' => 3, 'admission_dose_id' => $done->id, 'changed_at' => '2026-11-29 18:00', 'rate' => '60 ml/hr', 'changed_by' => 7, 'created_at' => '2026-11-29 18:01']);
        $rate->setRelation('changer', $nurse);
        $done->setRelation('rates', collect([$rate]));
        $order = $this->saline([$done]);
        $entry = $this->cell($this->mar([$order], '2026-11-29', '2026-11-30'), '2026-11-29', $order, '14:00')['doses'][0];
        $this->assertSame(
            ['100 ml/hr', '2026-11-29 23:50', ['id' => 7, 'name' => 'Sample Nurse A'], 500, null, true, true, false],
            [$entry['rate'], $entry['ended_at'], $entry['ender'], $entry['volume_ml'], $entry['intake_id'], $entry['end_removable'], $entry['intake_addable'], $entry['removable']],
        );
        // Its rate change, as recorded: not removable, the bottle having ended.
        $this->assertSame([['id' => 3, 'at' => '2026-11-29 18:00', 'rate' => '60 ml/hr', 'by' => ['id' => 7, 'name' => 'Sample Nurse A'], 'removable' => false]], $entry['rates']);
        // Another login may do neither.
        $other = $this->cell($this->mar([$order], '2026-11-29', '2026-11-30', null, 8), '2026-11-29', $order, '14:00')['doses'][0];
        $this->assertSame([false, true], [$other['end_removable'], $other['intake_addable']]);

        // On the intake: nothing more is added, the end stays, and the start is no longer removed.
        $done->setRelation('intake', (new AdmissionFluid)->forceFill(['id' => 40, 'admission_dose_id' => $done->id]));
        $done->forceFill(['created_at' => '2026-11-30 00:25']);
        $entry = $this->cell($this->mar([$order], '2026-11-29', '2026-11-30'), '2026-11-29', $order, '14:00')['doses'][0];
        $this->assertSame([40, false, false, false], [$entry['intake_id'], $entry['end_removable'], $entry['intake_addable'], $entry['removable']]);

        // A closed case: added only for a bottle that ended by the discharge, and no entry is removed.
        $done->unsetRelation('intake');
        $closed = fn (string $discharged) => $this->cell($this->mar([$order], '2026-11-29', '2026-11-30', $this->stay('discharged', $discharged)), '2026-11-29', $order, '14:00')['doses'][0];
        $this->assertSame([true, false], [$closed('2026-11-30 00:10')['intake_addable'], $closed('2026-11-30 00:10')['removable']]);
        $this->assertFalse($closed('2026-11-29 23:00')['intake_addable']);
    }

    public function test_a_bottles_end_is_offered_back_with_the_intake_entry_its_ender_made_that_day_and_with_no_other(): void
    {
        $this->travelTo('2026-11-30 00:30');
        $done = $this->bottle('2026-11-29 14:05', '14:00', '2026-11-29 23:50', ['given_by' => 7, 'created_at' => '2026-11-29 14:06', 'ended_by' => 7, 'ended_entered_at' => '2026-11-30 00:20', 'volume_ml' => 500]);
        $order = $this->saline([$done]);
        $entry = fn (int $viewer = 7) => $this->cell($this->mar([$order], '2026-11-29', '2026-11-30', null, $viewer), '2026-11-29', $order, '14:00')['doses'][0];
        $intake = fn (int $by, string $made) => $done->setRelation('intake', (new AdmissionFluid)->forceFill(['id' => 40, 'admission_dose_id' => $done->id, 'recorded_by' => $by, 'created_at' => $made]));

        // Put on the intake by the nurse who entered the end, as she entered it: offered back to her, the intake with it.
        $intake(7, '2026-11-30 00:20:05');
        $this->assertSame([40, true, true, false], [$entry()['intake_id'], $entry()['end_removable'], $entry()['end_takes_intake'], $entry()['removable']]);
        $this->assertSame([false, false], [$entry(8)['end_removable'], $entry(8)['end_takes_intake']]);
        // Put there by another nurse: the end stays with it.
        $intake(8, '2026-11-30 00:25:00');
        $this->assertSame([false, false], [$entry()['end_removable'], $entry()['end_takes_intake']]);
        // Nothing on the intake: offered back alone.
        $done->unsetRelation('intake');
        $this->assertSame([true, false], [$entry()['end_removable'], $entry()['end_takes_intake']]);
        // The rule itself: that person, on the day the end was entered.
        $this->assertFalse(InfusionChart::intakeGoesWithEnd(7, CarbonImmutable::parse('2026-11-29 23:59'), 7, CarbonImmutable::parse('2026-11-30 00:20')));
        $this->assertFalse(InfusionChart::intakeGoesWithEnd(null, CarbonImmutable::parse('2026-11-30 00:21'), 7, CarbonImmutable::parse('2026-11-30 00:20')));
        $this->assertTrue(InfusionChart::intakeGoesWithEnd('7', CarbonImmutable::parse('2026-11-30 09:00'), 7, CarbonImmutable::parse('2026-11-30 00:20')));
    }

    public function test_the_check_before_another_bottle_names_the_one_running_of_this_order_or_of_the_same_fluid(): void
    {
        $this->travelTo('2026-11-29 12:00');
        $running = $this->bottle('2026-11-29 06:05', '06:00');
        $order = $this->saline([$running]);
        $found = DoseSlots::runningAt($order, now(), $this->stay(), now(), DoseSlots::DEFAULTS);
        $this->assertSame(['2026-11-29 06:05', null], [$found['at']->format('Y-m-d H:i'), $found['order']]);
        // Before it started, or after its end, none runs.
        $this->assertNull(DoseSlots::runningAt($order, now()->setTime(6, 0), $this->stay(), now(), DoseSlots::DEFAULTS));
        $this->assertNull(DoseSlots::runningAt($this->saline([$this->bottle('2026-11-29 06:05', '06:00', '2026-11-29 11:00')]), now(), $this->stay(), now(), DoseSlots::DEFAULTS));
        // The same fluid running under another order given as an infusion.
        $other = $this->saline([$this->bottle('2026-11-29 09:00', null)], ['slots' => [], 'frequency' => 'continuous']);
        $found = DoseSlots::runningAt($this->saline([]), now(), $this->stay(), now(), DoseSlots::DEFAULTS, [$other]);
        $this->assertSame([$other->id, '2026-11-29 09:00'], [$found['order']->id, $found['at']->format('Y-m-d H:i')]);
    }
}
