<?php

namespace Tests\Unit;

use App\Models\Admission;
use App\Support\FluidDays;
use App\Support\NursingTimes;
use Carbon\CarbonImmutable;
use Tests\TestCase;

/**
 * The fluid day, 8 AM to 8 AM, and its edges: an entry at exactly 8:00 closes the day ending then, the first day runs
 * from the admission, a 2:00 AM admission's short first day shares its date with the next, an entry after the
 * discharge time or a minute or two ahead of now still lands on a day, and the day totals and what they leave out.
 * Made-up stays built in memory; no database. Every time is the server's own.
 */
class FluidDaysTest extends TestCase
{
    private function stay(string $admitted, ?string $discharged = null): Admission
    {
        return (new Admission)->forceFill(['id' => 1, 'admitted_at' => $admitted, 'status' => $discharged === null ? 'admitted' : 'discharged', 'discharged_at' => $discharged]);
    }

    private function days(string $admitted, string $now, ?string $discharged = null): FluidDays
    {
        return FluidDays::of($this->stay($admitted, $discharged), CarbonImmutable::parse($now), NursingTimes::DEFAULTS);
    }

    public function test_an_entry_at_exactly_eight_closes_the_day_ending_then(): void
    {
        $days = $this->days('2026-11-28 14:00', '2026-11-30 12:00');
        $this->assertSame('2026-11-29 08:00', $days->keyOf('2026-11-29 07:59'));
        $this->assertSame('2026-11-29 08:00', $days->keyOf('2026-11-29 08:00'));
        // Seconds are not a reason to move a day: 8:00:30 is 8:00.
        $this->assertSame('2026-11-29 08:00', $days->keyOf('2026-11-29 08:00:30'));
        $this->assertSame('2026-11-30 08:00', $days->keyOf('2026-11-29 08:01'));

        // The first day runs from the admission; the next is a whole day, 8 AM to 8 AM, dated by its start.
        $this->assertSame(['date' => '2026-11-28', 'from' => '2026-11-28 14:00', 'to' => '2026-11-29 08:00', 'whole' => false], $days->frame('2026-11-29 08:00'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 08:00', 'to' => '2026-11-30 08:00', 'whole' => true], $days->frame('2026-11-30 08:00'));
        // The day still running: so far, to its latest entry.
        $this->assertSame(['date' => '2026-11-30', 'from' => '2026-11-30 08:00', 'to' => '2026-11-30 11:40', 'whole' => false], $days->frame('2026-12-01 08:00', '2026-11-30 11:40'));
    }

    public function test_a_night_admission_has_a_short_first_day_sharing_its_date_with_the_next(): void
    {
        $days = $this->days('2026-11-29 02:00', '2026-11-30 10:00');
        $this->assertSame('2026-11-29 08:00', $days->keyOf('2026-11-29 05:00'));
        $this->assertSame('2026-11-30 08:00', $days->keyOf('2026-11-29 09:00'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 02:00', 'to' => '2026-11-29 08:00', 'whole' => false], $days->frame('2026-11-29 08:00'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 08:00', 'to' => '2026-11-30 08:00', 'whole' => true], $days->frame('2026-11-30 08:00'));
        // Anything timed before the admission is on the first day.
        $this->assertSame('2026-11-29 08:00', $days->keyOf('2026-11-28 23:00'));
        // An admission at exactly 8:00 has a whole first day.
        $eight = $this->days('2026-11-29 08:00', '2026-11-30 10:00');
        $this->assertSame('2026-11-30 08:00', $eight->keyOf('2026-11-29 08:00'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 08:00', 'to' => '2026-11-30 08:00', 'whole' => true], $eight->frame('2026-11-30 08:00'));
    }

    public function test_an_entry_after_the_discharge_time_is_on_the_last_day_and_marked(): void
    {
        // Charted at 10:15 on a case whose leaving time was entered as 10:00.
        $days = $this->days('2026-11-28 14:00', '2026-11-30 11:00', '2026-11-30 10:00');
        $this->assertSame('2026-12-01 08:00', $days->keyOf('2026-11-30 10:15'));
        $this->assertSame('2026-12-01 08:00', $days->keyOf('2026-12-01 09:30'));
        $this->assertSame(['date' => '2026-11-30', 'from' => '2026-11-30 08:00', 'to' => '2026-11-30 10:00', 'whole' => false], $days->frame('2026-12-01 08:00'));
        $this->assertTrue($days->afterDischarge('2026-11-30 10:15'));
        $this->assertFalse($days->afterDischarge('2026-11-30 10:00'));
        $this->assertFalse($this->days('2026-11-28 14:00', '2026-11-30 11:00')->afterDischarge('2026-11-30 10:15'));
    }

    public function test_a_discharge_at_exactly_eight_ends_the_day_ending_then(): void
    {
        $days = $this->days('2026-11-28 14:00', '2026-11-30 09:00', '2026-11-30 08:00');
        $this->assertSame('2026-11-30 08:00', $days->keyOf('2026-11-30 08:00'));
        // An entry after it stays on that day rather than opening a day with nothing else in it.
        $this->assertSame('2026-11-30 08:00', $days->keyOf('2026-11-30 08:05'));
        $this->assertTrue($days->afterDischarge('2026-11-30 08:05'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 08:00', 'to' => '2026-11-30 08:00', 'whole' => true], $days->frame('2026-11-30 08:00'));
        $this->assertSame('2026-11-30 08:00', $days->lastKey());
    }

    public function test_a_discharge_corrected_earlier_keeps_every_later_entry_on_its_last_day(): void
    {
        $before = $this->days('2026-11-28 14:00', '2026-11-30 12:00', '2026-11-30 11:00');
        $this->assertSame('2026-12-01 08:00', $before->keyOf('2026-11-30 09:00'));
        $this->assertFalse($before->afterDischarge('2026-11-30 09:00'));

        $after = $this->days('2026-11-28 14:00', '2026-11-30 12:00', '2026-11-29 20:00');
        $this->assertSame('2026-11-30 08:00', $after->keyOf('2026-11-30 09:00'));
        $this->assertSame('2026-11-30 08:00', $after->keyOf('2026-11-30 10:00'));
        $this->assertTrue($after->afterDischarge('2026-11-30 09:00'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 08:00', 'to' => '2026-11-29 20:00', 'whole' => false], $after->frame('2026-11-30 08:00'));
    }

    public function test_an_entry_a_few_minutes_ahead_of_now_lands_on_its_own_day(): void
    {
        // Now 7:58 AM; a time "taken at another time" may be up to 5 minutes ahead of the server's clock.
        $days = $this->days('2026-11-28 14:00', '2026-11-29 07:58');
        $this->assertSame('2026-11-30 08:00', $days->keyOf('2026-11-29 08:01'));
        $this->assertSame(['date' => '2026-11-29', 'from' => '2026-11-29 08:00', 'to' => '2026-11-29 08:01', 'whole' => false], $days->frame('2026-11-30 08:00', '2026-11-29 08:01'));
        // The day ending at 8:00 is still running at 7:58: so far, to its last entry.
        $this->assertSame(['date' => '2026-11-28', 'from' => '2026-11-28 14:00', 'to' => '2026-11-29 07:30', 'whole' => false], $days->frame('2026-11-29 08:00', '2026-11-29 07:30'));
    }

    public function test_the_last_two_days_and_the_window_a_range_is_read_in(): void
    {
        $open = $this->days('2026-11-26 14:00', '2026-11-30 10:00');
        $this->assertSame('2026-12-01 08:00', $open->lastKey());
        $this->assertSame('2026-11-29', $open->lastTwoFrom());
        // At exactly 8:00 the day ending then is still the current one.
        $this->assertSame('2026-11-28', $this->days('2026-11-26 14:00', '2026-11-30 08:00')->lastTwoFrom());
        // A stay still on its first day reads from its first day.
        $this->assertSame('2026-11-30', $this->days('2026-11-30 09:00', '2026-11-30 10:00')->lastTwoFrom());
        $closed = $this->days('2026-11-26 14:00', '2026-12-05 10:00', '2026-11-29 18:00');
        $this->assertSame('2026-11-28', $closed->lastTwoFrom());

        // From the first day's date, or to the last's, leaves that end open: those days hold what lies beyond them.
        $this->assertSame([null, null], $open->window(null, null));
        $this->assertSame([null, null], $open->window('2026-11-26', '2026-11-30'));
        $this->assertSame(['2026-11-28 08:00', '2026-11-30 08:01'], $open->window('2026-11-28', '2026-11-29'));
        $this->assertTrue($open->within('2026-11-29 08:00', '2026-11-28', '2026-11-28'));
        $this->assertFalse($open->within('2026-11-30 08:00', '2026-11-28', '2026-11-28'));
    }

    public function test_the_day_totals_by_the_booklets_columns(): void
    {
        $totals = FluidDays::totals([
            ['direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500],
            ['direction' => 'in', 'kind' => 'Blood', 'amount_ml' => 200],
            ['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 250],
            ['direction' => 'in', 'kind' => 'Tube feed', 'amount_ml' => 150],
            ['direction' => 'in', 'kind' => 'Other', 'amount_ml' => 100],
            ['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 400],
            ['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 0],
            ['direction' => 'out', 'kind' => 'Drain', 'amount_ml' => 50],
            ['direction' => 'out', 'kind' => 'Vomit', 'amount_ml' => 120],
            // A kind an older page wrote: on no column, still counted on its side.
            ['direction' => 'out', 'kind' => 'Ascitic tap', 'amount_ml' => 30],
        ]);
        $this->assertSame(['iv' => 700, 'oral_rt' => 400, 'other_in' => 100, 'intake' => 1200, 'output' => 400, 'others' => 170, 'out' => 600, 'balance' => 600], $totals);
    }

    public function test_what_a_days_intake_leaves_out_bottles_finished_not_added_with_no_volume_and_still_running(): void
    {
        $days = $this->days('2026-11-28 14:00', '2026-11-30 12:00');
        $bottle = fn (int $id, string $started, ?string $ended, ?int $volume, bool $added) => ['dose_id' => $id, 'order_id' => 9, 'title' => 'Sample saline 500 ml', 'started_at' => $started, 'ended_at' => $ended, 'volume_ml' => $volume, 'added' => $added, 'running' => $ended === null];
        $bottles = [
            $bottle(1, '2026-11-29 09:00', '2026-11-29 14:10', 500, false),
            $bottle(2, '2026-11-29 15:00', '2026-11-29 18:40', null, false),
            // Running at 8 AM: it counts on the day it finishes.
            $bottle(3, '2026-11-30 06:30', '2026-11-30 10:00', 500, true),
            // Finished at exactly 8:00: the day ending then.
            $bottle(4, '2026-11-29 22:00', '2026-11-30 08:00', 500, false),
            // Added to the intake: counted, nothing to say.
            $bottle(5, '2026-11-29 10:00', '2026-11-29 12:00', 250, true),
            // No end recorded: running at every day's end since it started.
            $bottle(6, '2026-11-30 09:00', null, null, false),
        ];
        $why = fn (string $key) => array_map(fn (array $line) => [$line['dose_id'], $line['why'], $line['at']], $days->notCounted($key, $bottles));

        $this->assertSame([], $why('2026-11-29 08:00'));
        $this->assertSame([[1, 'not_added', '2026-11-29 14:10'], [2, 'no_volume', '2026-11-29 18:40'], [3, 'running', '2026-11-30 06:30'], [4, 'not_added', '2026-11-30 08:00']], $why('2026-11-30 08:00'));
        $this->assertSame([[6, 'running', '2026-11-30 09:00']], $why('2026-12-01 08:00'));
        $this->assertSame(['2026-11-30 08:00'], $days->keysLeftOut($bottles));
        // A bottle running at a day's end says, once it has finished, when and whether it went on the intake; one still
        // running says neither: a day read later never calls a finished bottle running.
        $running = fn (string $key) => array_map(fn (array $line) => [$line['dose_id'], $line['ended_at'], $line['added']], array_values(array_filter($days->notCounted($key, $bottles), fn (array $line) => $line['why'] === 'running')));
        $this->assertSame([[3, '2026-11-30 10:00', true]], $running('2026-11-30 08:00'));
        $this->assertSame([[6, null, false]], $running('2026-12-01 08:00'));
    }
}
