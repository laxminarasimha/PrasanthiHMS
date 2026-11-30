<?php

namespace Tests\Unit;

use App\Models\Admission;
use App\Models\AdmissionNote;
use App\Models\User;
use App\Support\NursingTimes;
use Carbon\CarbonImmutable;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * The ward's nursing times, worked on made-up settings, notes and logins built in memory: which handover a moment
 * belongs to, until when a handover is to be taken, who may take one, and what a saved setting is read as. No database
 * is used. Every time is the server's own.
 */
class NursingTimesTest extends TestCase
{
    private function at(string $time): CarbonImmutable
    {
        return CarbonImmutable::parse($time);
    }

    private function for(string $time, array $settings = []): ?string
    {
        return NursingTimes::handoverFor($this->at($time), NursingTimes::settingsFrom($settings))?->format('Y-m-d H:i');
    }

    /** A nursing note marked as a handover, written by login 7. */
    private function note(string $for, ?string $marked = null, array $more = []): AdmissionNote
    {
        return (new AdmissionNote)->forceFill($more + [
            'id' => 50, 'admission_id' => 1, 'kind' => 'nursing', 'noted_at' => $marked ?? $for, 'body' => 'Sample handover: settled, febrile at 6 PM.',
            'created_by' => 7, 'handover_for' => $for, 'handover_kind' => 'shift', 'handover_at' => $marked ?? $for,
        ]);
    }

    private function person(int $id, string $role, array $permissions = []): User
    {
        return (new User)->forceFill(['id' => $id, 'name' => "Sample {$role} {$id}", 'role' => $role, 'permissions' => $permissions]);
    }

    public function test_the_defaults_are_the_owners_answers(): void
    {
        $this->assertSame([
            'handover_times' => ['08:00', '20:00'], 'handover_opens_minutes' => 60, 'handover_write_minutes' => 120, 'handover_take_urgent_minutes' => 30,
            'vitals_hours' => 4, 'fall_risk_hours' => 24, 'fall_risk_first_hours' => 2, 'fluid_day_starts' => '08:00',
        ], NursingTimes::DEFAULTS);
        $this->assertSame(NursingTimes::DEFAULTS, NursingTimes::settingsFrom([]));
        $this->assertSame([30, 5, 30], [NursingTimes::ENTERED_GRACE_MINUTES, NursingTimes::MARK_GRACE_MINUTES, NursingTimes::TAKE_EARLY_MINUTES]);
        $this->assertSame('08:00', NursingTimes::fluidDayStart(NursingTimes::settingsFrom([])));
    }

    /** @return array<string, array{0: string, 1: ?string}> */
    public static function moments(): array
    {
        return [
            '7:40 PM' => ['2026-11-30 19:40', '2026-11-30 20:00'],
            '9:30 PM' => ['2026-11-30 21:30', '2026-11-30 20:00'],
            '10:30 PM' => ['2026-11-30 22:30', null],
            '10:30 AM' => ['2026-11-30 10:30', null],
            '7:00:00 PM, the window opening: in' => ['2026-11-30 19:00:00', '2026-11-30 20:00'],
            '6:59:59 PM: out' => ['2026-11-30 18:59:59', null],
            '9:59:59 PM: in' => ['2026-11-30 21:59:59', '2026-11-30 20:00'],
            '10:00:00 PM, the window closing: out' => ['2026-11-30 22:00:00', null],
            '7:15 AM' => ['2026-11-30 07:15', '2026-11-30 08:00'],
            'midnight' => ['2026-11-30 00:00', null],
        ];
    }

    #[DataProvider('moments')]
    public function test_a_moment_belongs_to_the_handover_whose_window_holds_it(string $moment, ?string $handover): void
    {
        $this->assertSame($handover, $this->for($moment));
    }

    public function test_a_mark_that_reaches_the_server_just_after_its_window_closed_is_still_filed_for_it(): void
    {
        $settings = NursingTimes::settingsFrom([]);
        $grace = NursingTimes::MARK_GRACE_MINUTES;
        $this->assertSame('2026-11-30 20:00', NursingTimes::handoverFor($this->at('2026-11-30 22:00:20'), $settings, $grace)?->format('Y-m-d H:i'));
        $this->assertSame('2026-11-30 20:00', NursingTimes::handoverFor($this->at('2026-11-30 22:04:59'), $settings, $grace)?->format('Y-m-d H:i'));
        $this->assertNull(NursingTimes::handoverFor($this->at('2026-11-30 22:05:00'), $settings, $grace));
        // Without the grace the window is as it is; and the grace never moves a moment a window holds.
        $this->assertNull(NursingTimes::handoverFor($this->at('2026-11-30 22:00:20'), $settings));
        $this->assertSame('2026-11-30 20:00', NursingTimes::handoverFor($this->at('2026-11-30 21:59'), $settings, $grace)?->format('Y-m-d H:i'));
    }

    public function test_windows_across_midnight(): void
    {
        // Handovers at 11 PM and 11 AM: 10 PM to 1 AM, and 10 AM to 1 PM.
        $night = ['handover_times' => ['23:00', '11:00']];
        $this->assertSame(['11:00', '23:00'], NursingTimes::settingsFrom($night)['handover_times']);
        $this->assertSame('2026-11-30 23:00', $this->for('2026-11-30 22:00', $night));
        $this->assertSame('2026-11-30 23:00', $this->for('2026-12-01 00:30', $night));
        $this->assertSame('2026-11-30 23:00', $this->for('2026-12-01 00:59:59', $night));
        $this->assertNull($this->for('2026-12-01 01:00', $night));
        $this->assertSame('2026-12-01 11:00', $this->for('2026-12-01 12:59', $night));
        $this->assertNull($this->for('2026-12-01 13:00', $night));

        $settings = NursingTimes::settingsFrom($night);
        $this->assertSame('2026-12-01 10:00', NursingTimes::takeUntil($this->at('2026-11-30 23:00'), $settings)->format('Y-m-d H:i'));
        $this->assertSame('2026-11-30 22:00', NursingTimes::takeUntil($this->at('2026-11-30 11:00'), $settings)->format('Y-m-d H:i'));
        $this->assertSame('10 AM to 1 PM and 10 PM to 1 AM', NursingTimes::windowsInWords($settings));
    }

    public function test_a_handover_is_to_be_taken_until_the_next_handovers_line_opens(): void
    {
        $settings = NursingTimes::settingsFrom([]);
        // The 8 PM handover until 7 AM; the 8 AM one until 7 PM.
        $this->assertSame('2026-12-01 07:00', NursingTimes::takeUntil($this->at('2026-11-30 20:00'), $settings)->format('Y-m-d H:i'));
        $this->assertSame('2026-11-30 19:00', NursingTimes::takeUntil($this->at('2026-11-30 08:00'), $settings)->format('Y-m-d H:i'));
        // A handover at another time (the owner's answer of 30 Nov): until the next reminder opens.
        $this->assertSame('2026-11-30 19:00', NursingTimes::takeUntil($this->at('2026-11-30 15:10'), $settings)->format('Y-m-d H:i'));
        $this->assertSame('2026-11-30 19:00', NursingTimes::takeUntil($this->at('2026-11-30 18:59'), $settings)->format('Y-m-d H:i'));
        $this->assertSame('2026-12-01 07:00', NursingTimes::takeUntil($this->at('2026-11-30 19:00'), $settings)->format('Y-m-d H:i'));
        $this->assertSame('2026-11-30 07:00', NursingTimes::takeUntil($this->at('2026-11-29 23:30'), $settings)->format('Y-m-d H:i'));

        // The times changed at 7:55 PM to 9 AM and 9 PM: the note marked for 8 PM is still to be taken, until 8 AM.
        $changed = NursingTimes::settingsFrom(['handover_times' => ['09:00', '21:00']]);
        $this->assertSame('2026-12-01 08:00', NursingTimes::takeUntil($this->at('2026-11-30 20:00'), $changed)->format('Y-m-d H:i'));
    }

    public function test_the_handover_whose_line_is_open_now(): void
    {
        $settings = NursingTimes::settingsFrom([]);
        $now = NursingTimes::current($this->at('2026-11-30 19:30'), $settings);
        $this->assertSame(
            ['2026-11-30 20:00', '2026-11-30 19:00', '2026-11-30 22:00', '2026-12-01 07:00'],
            array_map(fn (CarbonImmutable $t) => $t->format('Y-m-d H:i'), array_values($now)),
        );
        $this->assertSame(['at', 'opens_at', 'write_until', 'next_opens_at'], array_keys($now));
        $this->assertNull(NursingTimes::current($this->at('2026-11-30 18:00'), $settings));
        $this->assertNull(NursingTimes::current($this->at('2026-11-30 22:00'), $settings));
        $this->assertSame('7 to 10 AM and 7 to 10 PM', NursingTimes::windowsInWords($settings));
    }

    public function test_what_a_saved_setting_is_read_as(): void
    {
        // Each number on its own: one out of its range, or not a number, is the default; one written as text is read.
        $settings = NursingTimes::settingsFrom(['vitals_hours' => '6', 'fall_risk_hours' => 0, 'handover_opens_minutes' => 'soon', 'handover_write_minutes' => 90]);
        $this->assertSame([6, 24, 60, 90], [$settings['vitals_hours'], $settings['fall_risk_hours'], $settings['handover_opens_minutes'], $settings['handover_write_minutes']]);

        // The times as a whole, kept sorted, only when they pass; otherwise the defaults.
        $this->assertSame(['06:00', '14:00', '22:00'], NursingTimes::settingsFrom(['handover_times' => ['22:00', '06:00', '14:00']])['handover_times']);
        $this->assertSame(['08:00', '20:00'], NursingTimes::settingsFrom(['handover_times' => ['08:00', '10:00']])['handover_times']);
        $this->assertSame(['08:00', '20:00'], NursingTimes::settingsFrom(['handover_times' => []])['handover_times']);
        $this->assertSame(['08:00', '20:00'], NursingTimes::settingsFrom(['handover_times' => '20:00'])['handover_times']);

        // The fluid day is fixed in this release, whatever was saved.
        $this->assertSame('08:00', NursingTimes::settingsFrom(['fluid_day_starts' => '06:00'])['fluid_day_starts']);
    }

    public function test_the_times_setup_refuses(): void
    {
        $this->assertNull(NursingTimes::timesProblem(['08:00', '20:00'], 60, 120));
        $this->assertNull(NursingTimes::timesProblem(['20:00'], 60, 120));
        $this->assertNull(NursingTimes::timesProblem(['06:00', '14:00', '22:00'], 60, 120));
        // Three hours apart is just enough for 7-10 windows.
        $this->assertNull(NursingTimes::timesProblem(['08:00', '11:00'], 60, 120));
        $this->assertSame('Give at least one handover time.', NursingTimes::timesProblem([], 60, 120));
        $this->assertSame('Write each handover time as HH:mm, for example 08:00.', NursingTimes::timesProblem(['8 AM'], 60, 120));
        $this->assertSame('Write each handover time as HH:mm, for example 08:00.', NursingTimes::timesProblem(['24:00'], 60, 120));
        $this->assertSame('8 PM is given twice.', NursingTimes::timesProblem(['20:00', '08:00', '20:00'], 60, 120));
        $this->assertSame('The handovers at 8 AM and 10 AM are too close: their reminders would overlap. Keep them at least 3 hours apart.', NursingTimes::timesProblem(['08:00', '10:00'], 60, 120));
        // Around the clock: 11 PM and 1 AM are two hours apart.
        $this->assertSame('The handovers at 11 PM and 1 AM are too close: their reminders would overlap. Keep them at least 3 hours apart.', NursingTimes::timesProblem(['01:00', '12:00', '23:00'], 60, 120));
        $this->assertSame(['08:00', '20:00'], NursingTimes::sortedTimes(['20:00', '08:00', '20:00']));
    }

    public function test_a_stay_is_asked_for_its_handovers_once_it_has_been_entered_half_an_hour(): void
    {
        // Entered at 7:40 PM, back-dated to the afternoon: counted from when it was entered.
        $stay = (new Admission)->forceFill(['id' => 1, 'admitted_at' => '2026-11-30 15:00', 'created_at' => '2026-11-30 19:40']);
        $this->assertFalse(NursingTimes::enteredLongEnough($stay, $this->at('2026-11-30 20:09')));
        $this->assertTrue(NursingTimes::enteredLongEnough($stay, $this->at('2026-11-30 20:10')));
    }

    public function test_who_may_take_a_handover_and_when(): void
    {
        $settings = NursingTimes::settingsFrom([]);
        $nurse = $this->person(9, 'nurse');
        // Marked for 8 PM at 7:10 PM: Taken is offered from 7:30 PM, half an hour before, until 7 AM.
        $early = $this->note('2026-11-30 20:00', '2026-11-30 19:10');
        $take = fn (AdmissionNote $note, User $who, string $now) => NursingTimes::toTake($note, $who, $this->at($now), $settings);
        $this->assertFalse($take($early, $nurse, '2026-11-30 19:29:59'));
        $this->assertTrue($take($early, $nurse, '2026-11-30 19:30'));
        $this->assertTrue($take($early, $nurse, '2026-12-01 06:59'));
        $this->assertFalse($take($early, $nurse, '2026-12-01 07:00'));
        // Marked at 7:45 PM: from its marking.
        $late = $this->note('2026-11-30 20:00', '2026-11-30 19:45');
        $this->assertFalse($take($late, $nurse, '2026-11-30 19:44'));
        $this->assertTrue($take($late, $nurse, '2026-11-30 19:45'));
        // A handover at another time: from its marking until the next reminder opens.
        $other = $this->note('2026-11-30 15:10', '2026-11-30 15:10', ['handover_kind' => 'other']);
        $this->assertTrue($take($other, $nurse, '2026-11-30 15:11'));
        $this->assertFalse($take($other, $nurse, '2026-11-30 19:00'));

        // Ward logins only, and never the note's own author: not a doctor, not the admin, not the desk; a desk login
        // given the chart works on the ward and may.
        $this->assertFalse($take($early, $this->person(7, 'nurse'), '2026-11-30 20:05'));
        $this->assertFalse($take($early, $this->person(3, 'doctor'), '2026-11-30 20:05'));
        $this->assertFalse($take($early, $this->person(1, 'admin'), '2026-11-30 20:05'));
        $this->assertFalse($take($early, $this->person(2, 'frontdesk'), '2026-11-30 20:05'));
        $this->assertTrue($take($early, $this->person(4, 'frontdesk', ['canChartIpd' => true]), '2026-11-30 20:05'));
        $this->assertFalse($take($early, $this->person(5, 'nurse', ['canChartIpd' => false, 'canConsult' => false]), '2026-11-30 20:05'));

        // Only a nursing note marked as a handover.
        $this->assertFalse($take($this->note('2026-11-30 20:00', null, ['kind' => 'clinical']), $nurse, '2026-11-30 20:05'));
        $this->assertFalse($take($this->note('2026-11-30 20:00', null, ['handover_for' => null]), $nurse, '2026-11-30 20:05'));

        // Taken: nobody else takes it; its taker again only once it changed after she took it.
        $taken = $this->note('2026-11-30 20:00', '2026-11-30 19:50', ['taken_by' => 9, 'taken_at' => '2026-11-30 20:05']);
        $taken->forceFill(['taken_mark' => $taken->fingerprint()]);
        $this->assertFalse($take($taken, $this->person(10, 'nurse'), '2026-11-30 20:10'));
        $this->assertFalse($take($taken, $nurse, '2026-11-30 20:10'));
        $taken->forceFill(['body' => $taken->body.' 10 PM antibiotic due.']);
        $this->assertTrue($take($taken, $nurse, '2026-11-30 20:10'));
        $this->assertFalse($take($taken, $this->person(10, 'nurse'), '2026-11-30 20:10'));
        $this->assertFalse($take($taken, $nurse, '2026-12-01 07:00'));
    }
}
