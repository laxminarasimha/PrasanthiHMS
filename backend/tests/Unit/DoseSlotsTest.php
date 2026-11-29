<?php

namespace Tests\Unit;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
use App\Models\User;
use App\Support\DoseSlots;
use Illuminate\Support\Facades\Exceptions;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\TestCase;

/**
 * The medicine chart's one rule, worked on made-up orders and doses built in memory: which times each word falls due
 * at, where each dose is filed, and what each cell says at a given moment. No database is used.
 */
class DoseSlotsTest extends TestCase
{
    private int $ids = 100;

    private function stay(string $admitted = '2026-11-27 09:00', string $status = 'admitted', ?string $discharged = null): Admission
    {
        return (new Admission)->forceFill(['id' => 1, 'status' => $status, 'admitted_at' => $admitted, 'discharged_at' => $discharged]);
    }

    /** A medicine order with its doses, as the chart reads it. */
    private function order(array $attributes, array $doses = [], ?int $id = null): AdmissionOrder
    {
        $order = (new AdmissionOrder)->forceFill($attributes + ['id' => $id ?? ++$this->ids, 'admission_id' => 1, 'kind' => 'medicine', 'title' => 'Inj Sample 1g', 'started_at' => '2026-11-27 09:00']);
        $order->setRelation('doses', collect($doses));

        return $order;
    }

    private function dose(string $givenAt, array $more = []): AdmissionDose
    {
        return (new AdmissionDose)->forceFill($more + ['id' => ++$this->ids, 'given_at' => $givenAt, 'status' => 'given']);
    }

    /** @param list<AdmissionOrder> $orders */
    private function mar(array $orders, string $from, string $to, ?Admission $stay = null, array $settings = DoseSlots::DEFAULTS): array
    {
        return DoseSlots::grid($stay ?? $this->stay(), collect($orders), $from, $to, now(), $settings, 7);
    }

    private function row(array $mar, string $day, int $orderId): ?array
    {
        foreach ($mar['days'] as $d) {
            foreach ($d['date'] === $day ? $d['rows'] : [] as $row) {
                if ($row['order_id'] === $orderId) {
                    return $row;
                }
            }
        }

        return null;
    }

    private function cell(array $mar, string $day, AdmissionOrder $order, string $slot): ?array
    {
        $row = $this->row($mar, $day, $order->id);
        if ($row === null) {
            return null;
        }

        return $slot === 'STAT' ? $row['stat'] : (((array) $row['cells'])[$slot] ?? null);
    }

    // ---- Words ----

    /** @return array<string, array{0: ?string, 1: string, 2: list<string>}> */
    public static function words(): array
    {
        $od = ['10:00'];
        $bd = ['10:00', '22:00'];
        $tds = ['06:00', '14:00', '22:00'];
        $qid = ['06:00', '10:00', '14:00', '18:00'];

        return [
            'OD' => ['OD', 'times', $od], 'o.d. with dots' => ['o.d.', 'times', $od], 'once daily' => ['Once daily', 'times', $od], 'daily' => ['daily', 'times', $od],
            '24 hourly' => ['24 hourly', 'times', $od], 'q24h' => ['q24h', 'times', $od], 'every 24 hours' => ['every 24 hours', 'times', $od],
            'BD' => ['BD', 'times', $bd], 'B.D. with full stops' => ['B.D.', 'times', $bd], 'bid' => ['bid', 'times', $bd], 'twice a day' => ['Twice a day', 'times', $bd],
            '12 hourly' => ['12 hourly', 'times', $bd], '12-hourly' => ['12-hourly', 'times', $bd], '12th hrly' => ['12th hrly', 'times', $bd],
            'q12h' => ['q12h', 'times', $bd], 'q 12 h' => ['q 12 h', 'times', $bd], 'every 12 hours' => ['every 12 hours', 'times', $bd],
            'TDS' => ['TDS', 'times', $tds], 'tid' => ['tid', 'times', $tds], 'thrice daily' => ['thrice daily', 'times', $tds], 'three times a day' => ['three times a day', 'times', $tds],
            '8 hourly' => ['8 hourly', 'times', $tds], '8hourly' => ['8hourly', 'times', $tds], '8th hourly' => ['8th hourly', 'times', $tds], '8 - hourly' => ['8 - hourly', 'times', $tds],
            'every 8 hrs' => ['every 8 hrs', 'times', $tds], 'q8h' => ['q8h', 'times', $tds], '8 hrly' => ['8 hrly', 'times', $tds],
            'QID' => ['QID', 'times', $qid], 'qds' => ['QDS', 'times', $qid], 'four times a day' => ['four times a day', 'times', $qid],
            '1-1-1-1' => ['1-1-1-1', 'times', $qid], '1 - 1 - 1 - 1' => ['1 - 1 - 1 - 1', 'times', $qid],
            'HS' => ['HS', 'times', ['22:00']], 'at bedtime' => ['at bedtime', 'times', ['22:00']], 'once at night' => ['Once at night', 'times', ['22:00']],
            '1-0-1' => ['1-0-1', 'times', $bd], '1 - 0 - 1' => ['1 - 0 - 1', 'times', $bd], '1–0–1 with en dashes' => ['1–0–1', 'times', $bd],
            '1-1-1' => ['1-1-1', 'times', ['10:00', '14:00', '22:00']], '0-0-1' => ['0-0-1', 'times', ['22:00']], '1-0-0' => ['1-0-0', 'times', ['10:00']],
            '0-1-0' => ['0-1-0', 'times', ['14:00']], '1-1-0' => ['1-1-0', 'times', ['10:00', '14:00']], '0-1-1' => ['0-1-1', 'times', ['14:00', '22:00']],
            'half doses' => ['½-0-½', 'times', $bd], 'halves written out' => ['1/2-0-1/2', 'times', $bd], 'decimal halves' => ['0.5-0-0.5', 'times', $bd], 'two tablets' => ['2-0-2', 'times', $bd],
            'SOS' => ['SOS', 'prn', []], 'prn' => ['prn', 'prn', []], 'as needed' => ['as needed', 'prn', []], 'when required' => ['when required', 'prn', []],
            'if fever' => ['if fever', 'prn', []], 'If pain' => ['If pain', 'prn', []], 'when needed' => ['when needed', 'prn', []],
            // An older STAT written only as a word: in the PRN/STAT column, never due.
            'Stat' => ['Stat', 'prn', []], 'stat dose' => ['stat dose', 'prn', []],
            '6 hourly' => ['6 hourly', 'unset', []], '4 hourly' => ['4 hourly', 'unset', []], '2 hourly' => ['2 hourly', 'unset', []], 'every 6 hours' => ['every 6 hours', 'unset', []],
            'q6h' => ['q6h', 'unset', []], '48 hourly' => ['48 hourly', 'unset', []], 'hourly' => ['hourly', 'unset', []], 'alternate days' => ['Alternate days', 'unset', []],
            'once a week' => ['Once a week', 'unset', []], 'a course' => ['TDS x 5 days', 'unset', []], 'stat then BD' => ['stat then BD', 'unset', []],
            'all zero' => ['0-0-0', 'unset', []], 'nothing written' => [null, 'unset', []], 'empty' => ['', 'unset', []],
        ];
    }

    /** @param list<string> $ticks */
    #[DataProvider('words')]
    public function test_each_word_is_read_exactly_as_the_owner_set_it(?string $word, string $timing, array $ticks): void
    {
        $order = $this->order(['frequency' => $word]);

        $this->assertSame(['timing' => $timing, 'ticks' => $ticks], array_intersect_key(DoseSlots::timing($order, DoseSlots::DEFAULTS), ['timing' => 1, 'ticks' => 1]));
        $this->assertSame($timing === 'times' ? 'word' : null, DoseSlots::timing($order, DoseSlots::DEFAULTS)['from']);
        // Never a STAT from a word, and a reason is asked only for as-needed medicines, never for an older "stat".
        $this->assertFalse(DoseSlots::isStat($order));
        $this->assertSame($timing === 'prn' && ! str_contains(strtolower((string) $word), 'stat'), DoseSlots::needsReason($order));
    }

    public function test_the_doctors_ticks_and_marks_come_before_the_word(): void
    {
        $this->assertSame(['timing' => 'times', 'ticks' => ['06:00', '18:00'], 'from' => 'order'], DoseSlots::timing($this->order(['frequency' => 'BD', 'slots' => ['18:00', '06:00']]), DoseSlots::DEFAULTS));
        $this->assertSame(['timing' => 'unset', 'ticks' => [], 'from' => 'order'], DoseSlots::timing($this->order(['frequency' => '6 hourly', 'slots' => []]), DoseSlots::DEFAULTS));
        $this->assertSame('stat', DoseSlots::timing($this->order(['frequency' => 'STAT', 'stat' => true, 'slots' => []]), DoseSlots::DEFAULTS)['timing']);
        $this->assertSame('prn', DoseSlots::timing($this->order(['frequency' => 'SOS', 'prn' => true, 'slots' => []]), DoseSlots::DEFAULTS)['timing']);
        $this->assertTrue(DoseSlots::isStat($this->order(['frequency' => 'STAT', 'stat' => true])));
        $this->assertFalse(DoseSlots::isPrn($this->order(['frequency' => 'STAT', 'stat' => true])));
        // An instruction is never on the medicine chart, whatever it says.
        $this->assertSame('unset', DoseSlots::timing($this->order(['kind' => 'instruction', 'frequency' => 'BD']), DoseSlots::DEFAULTS)['timing']);
        $this->assertSame([], $this->mar([$this->order(['kind' => 'instruction', 'frequency' => 'BD'])], '2026-11-28', '2026-11-28')['orders']);
    }

    public function test_how_often_a_word_gives_and_every_n_hours(): void
    {
        $this->assertSame([2, 2, 3, 1, 3, 4, 1, null, null, null], array_map(fn ($w) => DoseSlots::timesADay(DoseSlots::tidy($w)), ['bd', '1-0-1', '1-1-1', 'HS', '8 hourly', 'QID', '24 hourly', '6 hourly', 'SOS', '0-0-0']));
        $this->assertSame([6, 8, 12, 4, 72, null, null], array_map(fn ($w) => DoseSlots::hourly($w), ['6 hourly', '8th hourly', '12th hrly', 'q4h', '72 hrs', '96 hourly', 'BD']));
    }

    public function test_the_shortest_gap_is_half_the_shortest_interval(): void
    {
        $gap = fn (array $o) => DoseSlots::minGapMinutes($this->order($o), DoseSlots::DEFAULTS, '2026-11-28');

        $this->assertSame(720, $gap(['frequency' => 'OD']));
        $this->assertSame(360, $gap(['frequency' => 'BD']));
        $this->assertSame(240, $gap(['frequency' => 'TDS']));
        $this->assertSame(120, $gap(['frequency' => 'QID']));
        $this->assertSame(120, $gap(['frequency' => '1-1-0']));
        $this->assertSame(240, $gap(['frequency' => '0-1-1']));
        $this->assertSame(30, $gap(['frequency' => 'STAT', 'stat' => true]));
        $this->assertSame(30, $gap(['frequency' => 'SOS']));
        $this->assertSame(30, $gap(['frequency' => '6 hourly']));
        $this->assertSame(30, $gap(['frequency' => 'Stat']));
    }

    public function test_the_same_medicine_is_known_by_its_name_set_aside_stat_sos_and_prn(): void
    {
        $a = $this->order(['title' => 'Inj Ceftriaxone 1g']);

        $this->assertTrue(DoseSlots::sameMedicine($a, $this->order(['title' => 'inj. ceftriaxone  1g STAT'])));
        $this->assertTrue(DoseSlots::sameMedicine($a, $this->order(['title' => 'Inj Ceftriaxone 1g SOS', 'stopped_at' => '2026-11-27 12:00'])));
        $this->assertFalse(DoseSlots::sameMedicine($a, $this->order(['title' => 'Inj Ceftriaxone 2g'])));
        $this->assertFalse(DoseSlots::sameMedicine($a, $this->order(['title' => 'Inj Ceftriaxone 1g', 'admission_id' => 2])));
        $this->assertFalse(DoseSlots::sameMedicine($a, $this->order(['title' => 'Inj Ceftriaxone 1g', 'kind' => 'instruction'])));
        $this->assertFalse(DoseSlots::sameMedicine($a, $a));
    }

    // ---- When a time is asked about (C3) ----

    public function test_an_unrecorded_time_is_chased_until_the_next_time_falls_due(): void
    {
        $bd = $this->order(['frequency' => 'BD']);
        $tds = $this->order(['frequency' => 'TDS']);
        $od = $this->order(['frequency' => 'OD']);

        $this->travelTo('2026-11-28 23:30');
        $cell = $this->cell($this->mar([$bd], '2026-11-28', '2026-11-28'), '2026-11-28', $bd, '22:00');
        $this->assertSame(['2026-11-28 22:00', '2026-11-28 21:00', '2026-11-28 23:00', '2026-11-28 19:00', '2026-11-29 09:00', '2026-11-29 09:00', 'overdue'],
            [$cell['at'], $cell['due_from'], $cell['late_from'], $cell['reach_from'], $cell['window_to'], $cell['chase_until'], $cell['state']]);

        // Still asked after midnight, on the day before.
        $this->travelTo('2026-11-29 00:30');
        $cell = $this->cell($this->mar([$tds], '2026-11-28', '2026-11-29'), '2026-11-28', $tds, '22:00');
        $this->assertSame(['2026-11-29 05:00', 'overdue'], [$cell['chase_until'], $cell['state']]);
        $this->travelTo('2026-11-29 05:00');
        $this->assertSame('missed', $this->cell($this->mar([$tds], '2026-11-28', '2026-11-29'), '2026-11-28', $tds, '22:00')['state']);

        $this->travelTo('2026-11-28 12:00');
        $this->assertSame('2026-11-29 09:00', $this->cell($this->mar([$od], '2026-11-28', '2026-11-28'), '2026-11-28', $od, '10:00')['chase_until']);
    }

    public function test_a_stat_is_due_at_once_overdue_after_30_minutes_and_asked_about_for_a_day(): void
    {
        $stat = $this->order(['frequency' => 'STAT', 'stat' => true, 'started_at' => '2026-11-28 09:40']);
        $at = function (string $now) use ($stat) {
            $this->travelTo($now);

            return $this->cell($this->mar([$stat], '2026-11-28', '2026-11-28'), '2026-11-28', $stat, 'STAT');
        };

        $cell = $at('2026-11-28 09:50');
        $this->assertSame(['STAT', '2026-11-28 09:40', '2026-11-28 10:10', '2026-11-28 06:40', '2026-11-29 09:40', '2026-11-29 09:40', 'due'],
            [$cell['slot'], $cell['due_from'], $cell['late_from'], $cell['reach_from'], $cell['window_to'], $cell['chase_until'], $cell['state']]);
        $this->assertSame('overdue', $at('2026-11-28 10:10')['state']);
        $this->assertSame('missed', $at('2026-11-29 09:40')['state']);
    }

    public function test_a_stat_held_stays_asked_about_and_one_given_or_refused_is_done(): void
    {
        $this->travelTo('2026-11-28 10:30');
        $held = $this->order(['frequency' => 'STAT', 'stat' => true, 'started_at' => '2026-11-28 09:40'], [$this->dose('2026-11-28 09:45', ['status' => 'held', 'remarks' => 'Not available on the ward', 'slot' => 'STAT', 'slot_on' => '2026-11-28'])]);
        $refused = $this->order(['frequency' => 'STAT', 'stat' => true, 'started_at' => '2026-11-28 09:40'], [$this->dose('2026-11-28 09:45', ['status' => 'refused', 'remarks' => 'Patient refused', 'slot' => 'STAT', 'slot_on' => '2026-11-28'])]);
        $mar = $this->mar([$held, $refused], '2026-11-28', '2026-11-28');

        $this->assertSame(['not_given', '2026-11-29 09:40'], [$this->cell($mar, '2026-11-28', $held, 'STAT')['state'], $this->cell($mar, '2026-11-28', $held, 'STAT')['chase_until']]);
        $this->assertSame(['done', null], [$this->cell($mar, '2026-11-28', $refused, 'STAT')['state'], $this->cell($mar, '2026-11-28', $refused, 'STAT')['chase_until']]);
        // A STAT still waiting comes first; one done takes its place by when it was written.
        $this->assertSame([$held->id, $refused->id], array_column($mar['orders'], 'id'));
    }

    public function test_an_entry_in_a_later_cell_ends_the_asking_of_an_earlier_one(): void
    {
        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-28 20:00', ['slot' => '22:00', 'slot_on' => '2026-11-28'])]);

        $this->travelTo('2026-11-28 20:30');
        $cell = $this->cell($this->mar([$bd], '2026-11-28', '2026-11-28'), '2026-11-28', $bd, '10:00');
        $this->assertSame(['2026-11-28 20:00', 'missed'], [$cell['chase_until'], $cell['state']]);
    }

    public function test_an_old_dose_under_other_times_ends_the_asking_of_an_earlier_time(): void
    {
        // An older BD's morning dose given late at 4:30 PM and written without a time: six and a half hours from 10 AM
        // and five and a half from 10 PM, it is filed in neither. The 10 AM is no longer asked; the 10 PM is covered.
        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-28 16:30')]);
        $this->travelTo('2026-11-28 17:00');
        $mar = $this->mar([$bd], '2026-11-28', '2026-11-28');
        $this->assertSame(['2026-11-28 16:30'], array_column($this->row($mar, '2026-11-28', $bd->id)['other'], 'given_at'));
        $morning = $this->cell($mar, '2026-11-28', $bd, '10:00');
        // Only the asking ends: a dose for it may still be written up as long as before.
        $this->assertSame(['missed', '2026-11-28 16:30', '2026-11-28 21:00'], [$morning['state'], $morning['chase_until'], $morning['window_to']]);
        $this->assertSame('covered', $this->cell($mar, '2026-11-28', $bd, '22:00')['state']);

        // A QID's dose written at 10 PM by a page not refreshed, four hours from 6 PM: the 6 PM, not recorded, is not
        // asked after midnight.
        $qid = $this->order(['frequency' => 'QID'], [
            $this->dose('2026-11-28 06:05', ['slot' => '06:00', 'slot_on' => '2026-11-28']),
            $this->dose('2026-11-28 10:05', ['slot' => '10:00', 'slot_on' => '2026-11-28']),
            $this->dose('2026-11-28 14:05', ['slot' => '14:00', 'slot_on' => '2026-11-28']),
            $this->dose('2026-11-28 22:00'),
        ]);
        $this->travelTo('2026-11-29 00:30');
        $mar = $this->mar([$qid], '2026-11-28', '2026-11-29');
        $evening = $this->cell($mar, '2026-11-28', $qid, '18:00');
        $this->assertSame(['missed', '2026-11-28 22:00'], [$evening['state'], $evening['chase_until']]);
        $this->assertSame(['2026-11-28 22:00'], array_column($this->row($mar, '2026-11-28', $qid->id)['other'], 'given_at'));
        // A dose under other times before a time never ends its asking.
        $this->travelTo('2026-11-28 10:30');
        $early = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-28 03:30')]);
        $cell = $this->cell($this->mar([$early], '2026-11-28', '2026-11-28'), '2026-11-28', $early, '10:00');
        $this->assertSame(['due', '2026-11-28 21:00'], [$cell['state'], $cell['chase_until']]);
    }

    public function test_a_stopped_order_and_a_closed_case_ask_for_nothing(): void
    {
        $this->travelTo('2026-11-28 06:30');
        $stopped = $this->order(['frequency' => 'TDS', 'stopped_at' => '2026-11-28 06:20']);
        $mar = $this->mar([$stopped], '2026-11-28', '2026-11-28');
        $this->assertSame(['missed', null], [$this->cell($mar, '2026-11-28', $stopped, '06:00')['state'], $this->cell($mar, '2026-11-28', $stopped, '06:00')['chase_until']]);
        $this->assertNull($this->cell($mar, '2026-11-28', $stopped, '14:00')); // after the stop: not on the chart
        // A dose for it may still be written, given before the stop: the window ends at the stop.
        $this->assertSame('2026-11-28 06:20', $this->cell($mar, '2026-11-28', $stopped, '06:00')['window_to']);
        // Stopped as a time's due hour began: that time is not on the chart. A minute into it, or at the very time, it
        // is, so a dose given for it before the stop can still be written up, until the stop. Holding nothing, it reads
        // stopped, never missed: no dose was owed at it.
        $this->travelTo('2026-11-28 12:00');
        $atDue = $this->order(['frequency' => 'BD', 'stopped_at' => '2026-11-28 09:00']);
        $inDue = $this->order(['frequency' => 'BD', 'stopped_at' => '2026-11-28 09:01']);
        $atTime = $this->order(['frequency' => 'BD', 'stopped_at' => '2026-11-28 10:00']);
        $mar = $this->mar([$atDue, $inDue, $atTime], '2026-11-28', '2026-11-28');
        $this->assertNull($this->cell($mar, '2026-11-28', $atDue, '10:00'));
        $inDueCell = $this->cell($mar, '2026-11-28', $inDue, '10:00');
        $this->assertSame(['stopped', null, '2026-11-28 07:00', '2026-11-28 09:01'], [$inDueCell['state'], $inDueCell['chase_until'], $inDueCell['reach_from'], $inDueCell['window_to']]);
        $this->assertSame(['stopped', '2026-11-28 10:00'], [$this->cell($mar, '2026-11-28', $atTime, '10:00')['state'], $this->cell($mar, '2026-11-28', $atTime, '10:00')['window_to']]);
        $this->assertNull($this->cell($mar, '2026-11-28', $atTime, '22:00'));

        $this->travelTo('2026-11-28 10:30');
        $bd = $this->order(['frequency' => 'BD']);
        $closed = $this->mar([$bd], '2026-11-28', '2026-11-28', $this->stay('2026-11-27 09:00', 'discharged', '2026-11-28 10:15'));
        $this->assertSame(['missed', null], [$this->cell($closed, '2026-11-28', $bd, '10:00')['state'], $this->cell($closed, '2026-11-28', $bd, '10:00')['chase_until']]);
        $this->assertNull($this->cell($closed, '2026-11-28', $bd, '22:00')); // after the discharge
        $this->assertFalse($closed['open']);
    }

    public function test_a_time_the_medicine_was_stopped_before_reads_stopped_and_one_owed_reads_missed(): void
    {
        // The morning round: BD at 10 AM and 10 PM written at 8:00, stopped at 9:40 for another antibiotic, nothing given
        // under it. Another is stopped at 10:20, after its 10 AM, which was owed and is still a blank.
        $this->travelTo('2026-11-28 10:30');
        $switched = $this->order(['frequency' => 'BD', 'slots' => ['10:00', '22:00'], 'started_at' => '2026-11-28 08:00', 'stopped_at' => '2026-11-28 09:40']);
        $owed = $this->order(['frequency' => 'BD', 'slots' => ['10:00', '22:00'], 'started_at' => '2026-11-28 08:00', 'stopped_at' => '2026-11-28 10:20']);
        $mar = $this->mar([$switched, $owed], '2026-11-28', '2026-11-28');
        $ten = $this->cell($mar, '2026-11-28', $switched, '10:00');
        // Kept for a dose given before the stop, up to the stop; never asked about.
        $this->assertSame(['stopped', null, '2026-11-28 07:00', '2026-11-28 09:40', [], null], [$ten['state'], $ten['chase_until'], $ten['reach_from'], $ten['window_to'], $ten['doses'], $ten['covered_by']]);
        $this->assertSame(['missed', null, '2026-11-28 10:20'], [$this->cell($mar, '2026-11-28', $owed, '10:00')['state'], $this->cell($mar, '2026-11-28', $owed, '10:00')['chase_until'], $this->cell($mar, '2026-11-28', $owed, '10:00')['window_to']]);
        $this->assertNull($this->cell($mar, '2026-11-28', $switched, '22:00'));

        // The same on any later reading, and once the patient has gone home.
        $this->travelTo('2026-11-30 12:00');
        $closed = $this->mar([$switched], '2026-11-28', '2026-11-28', $this->stay('2026-11-27 09:00', 'discharged', '2026-11-29 11:00'));
        $this->assertSame(['stopped', null], [$this->cell($closed, '2026-11-28', $switched, '10:00')['state'], $this->cell($closed, '2026-11-28', $switched, '10:00')['chase_until']]);

        // A dose given close to it never makes it covered: a QID whose 6 AM was given at 8:30, stopped at 9:30.
        $qid = $this->order(['frequency' => 'QID', 'started_at' => '2026-11-28 05:00', 'stopped_at' => '2026-11-28 09:30'], [$this->dose('2026-11-28 08:30', ['slot' => '06:00', 'slot_on' => '2026-11-28'])]);
        $mar = $this->mar([$qid], '2026-11-28', '2026-11-28');
        $this->assertSame(['done', 'stopped'], [$this->cell($mar, '2026-11-28', $qid, '06:00')['state'], $this->cell($mar, '2026-11-28', $qid, '10:00')['state']]);

        // Once a dose given before the stop is written up in it, or one held then, it reads as any other time.
        $given = $this->order(['frequency' => 'BD', 'slots' => ['10:00', '22:00'], 'started_at' => '2026-11-28 08:00', 'stopped_at' => '2026-11-28 09:40'], [$this->dose('2026-11-28 09:30', ['slot' => '10:00', 'slot_on' => '2026-11-28'])]);
        $held = $this->order(['frequency' => 'BD', 'slots' => ['10:00', '22:00'], 'started_at' => '2026-11-28 08:00', 'stopped_at' => '2026-11-28 09:40'], [$this->dose('2026-11-28 09:20', ['status' => 'held', 'remarks' => 'Nil by mouth', 'slot' => '10:00', 'slot_on' => '2026-11-28'])]);
        $mar = $this->mar([$given, $held], '2026-11-28', '2026-11-28');
        $this->assertSame(['done', 'not_given'], [$this->cell($mar, '2026-11-28', $given, '10:00')['state'], $this->cell($mar, '2026-11-28', $held, '10:00')['state']]);
    }

    public function test_one_time_asks_at_each_minute_of_a_qid_round(): void
    {
        $qid = $this->order(['frequency' => 'QID']);
        for ($minute = 0; $minute <= 10; $minute++) {
            $this->travelTo('2026-11-28 08:55');
            $this->travel($minute)->minutes();
            $mar = $this->mar([$qid], '2026-11-28', '2026-11-28');
            $asking = array_filter(['06:00', '10:00'], fn ($slot) => in_array($this->cell($mar, '2026-11-28', $qid, $slot)['state'], ['due', 'overdue'], true));
            $this->assertCount(1, $asking, 'At '.now()->format('H:i'));
        }
    }

    public function test_an_order_written_mid_day_starts_at_the_time_whose_late_mark_is_still_ahead(): void
    {
        $this->travelTo('2026-11-28 10:45');
        $early = $this->order(['frequency' => 'BD', 'started_at' => '2026-11-28 10:40']);
        $late = $this->order(['frequency' => 'BD', 'started_at' => '2026-11-28 11:30']);
        $mar = $this->mar([$early, $late], '2026-11-28', '2026-11-28');

        $this->assertSame('due', $this->cell($mar, '2026-11-28', $early, '10:00')['state']);
        $this->assertSame('2026-11-28 10:00', $mar['orders'][0]['first_at']);
        $this->assertNull($this->cell($mar, '2026-11-28', $late, '10:00'));
        $this->assertSame('2026-11-28 22:00', $mar['orders'][1]['first_at']);
    }

    // ---- Covering (C5) ----

    public function test_a_dose_given_late_or_early_covers_the_same_orders_next_time_within_half_its_interval(): void
    {
        $this->travelTo('2026-11-28 09:30');
        $odDose = $this->dose('2026-11-28 08:30', ['slot' => '10:00', 'slot_on' => '2026-11-27']);
        $od = $this->order(['frequency' => 'OD'], [$odDose]);
        $mar = $this->mar([$od], '2026-11-27', '2026-11-28');
        $this->assertSame('done', $this->cell($mar, '2026-11-27', $od, '10:00')['state']);
        $today = $this->cell($mar, '2026-11-28', $od, '10:00');
        $this->assertSame(['covered', null, []], [$today['state'], $today['chase_until'], $today['doses']]);
        $this->assertSame(['dose_id' => $odDose->id, 'at' => '2026-11-28 08:30', 'slot' => '10:00', 'slot_on' => '2026-11-27'], $today['covered_by']);

        $this->travelTo('2026-11-28 13:30');
        $tds = $this->order(['frequency' => 'TDS'], [$this->dose('2026-11-28 12:50', ['slot' => '06:00', 'slot_on' => '2026-11-28'])]);
        $this->assertSame('covered', $this->cell($this->mar([$tds], '2026-11-28', '2026-11-28'), '2026-11-28', $tds, '14:00')['state']);
        // Removed, the same time asks again.
        $tds->setRelation('doses', collect());
        $this->assertSame('due', $this->cell($this->mar([$tds], '2026-11-28', '2026-11-28'), '2026-11-28', $tds, '14:00')['state']);
        // A dose decided at each time is always asked.
        $insulin = $this->order(['title' => 'Inj Sample Insulin', 'frequency' => 'TDS', 'dose_each_time' => true], [$this->dose('2026-11-28 12:50', ['slot' => '06:00', 'slot_on' => '2026-11-28', 'dose_given' => '8 units'])]);
        $insulinMar = $this->mar([$insulin], '2026-11-28', '2026-11-28');
        $this->assertSame('due', $this->cell($insulinMar, '2026-11-28', $insulin, '14:00')['state']);
        // The amount is shown as the nurse wrote it, on its own entry only; the order says it is decided at each time.
        $this->assertSame('8 units', $this->cell($insulinMar, '2026-11-28', $insulin, '06:00')['doses'][0]['dose_given']);
        $this->assertTrue($insulinMar['orders'][0]['dose_each_time']);

        // Seven hours on is more than half of BD's twelve: asked.
        $this->travelTo('2026-11-28 21:30');
        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-28 15:00', ['slot' => '10:00', 'slot_on' => '2026-11-28'])]);
        $this->assertSame('due', $this->cell($this->mar([$bd], '2026-11-28', '2026-11-28'), '2026-11-28', $bd, '22:00')['state']);
    }

    public function test_a_change_of_times_in_setup_takes_hold_the_next_day_and_recorded_doses_stay(): void
    {
        $settings = DoseSlots::settingsFrom(['od' => ['06:00'], 'bd' => ['10:00', '22:00'], 'tds' => ['06:00', '14:00', '22:00'], 'qid' => ['06:00', '10:00', '14:00', '18:00'], 'morning' => '10:00', 'afternoon' => '14:00', 'night' => '22:00', 'from' => '2026-11-29', 'before' => DoseSlots::seven(DoseSlots::DEFAULTS)]);
        // Given late on the last day of the old time, it covers the first new one, ten hours on.
        $od = $this->order(['frequency' => 'OD'], [$this->dose('2026-11-28 20:00', ['slot' => '10:00', 'slot_on' => '2026-11-28'])]);
        $written = $this->order(['frequency' => 'OD', 'slots' => ['14:00']]);

        $this->travelTo('2026-11-29 05:30');
        $mar = $this->mar([$od, $written], '2026-11-28', '2026-11-29', null, $settings);
        $this->assertSame(['10:00'], array_keys((array) $this->row($mar, '2026-11-28', $od->id)['cells']));
        $this->assertSame(['06:00'], array_keys((array) $this->row($mar, '2026-11-29', $od->id)['cells']));
        $this->assertSame('2026-11-29 05:00', $this->cell($mar, '2026-11-28', $od, '10:00')['window_to']);
        $this->assertSame('covered', $this->cell($mar, '2026-11-29', $od, '06:00')['state']);
        // An order written with its own times keeps them.
        $this->assertSame(['14:00'], array_keys((array) $this->row($mar, '2026-11-29', $written->id)['cells']));
        // The order form's words follow the newest times; today's row heads the times in force today.
        $this->assertSame(['06:00'], collect($mar['words'])->firstWhere('key', 'od')['ticks']);
        $this->assertSame(['06:00'], $mar['orders'][0]['ticks']);
        $this->travelTo('2026-11-28 15:00');
        $this->assertSame(['10:00'], $this->mar([$od], '2026-11-28', '2026-11-28', null, $settings)['orders'][0]['ticks']);
    }

    public function test_stored_times_that_cannot_be_read_are_the_usual_ones(): void
    {
        $settings = DoseSlots::settingsFrom(['bd' => ['22:00', '10:00'], 'tds' => ['06:00'], 'night' => '9 pm', 'columns' => ['07:00'], 'late_after_minutes' => 5, 'from' => 'soon']);

        $this->assertSame(['10:00', '22:00'], $settings['bd']);
        $this->assertSame(['06:00', '14:00', '22:00'], $settings['tds']);
        $this->assertSame('22:00', $settings['night']);
        $this->assertSame(DoseSlots::DEFAULTS['columns'], $settings['columns']);
        $this->assertSame(60, $settings['late_after_minutes']);
        // A day that cannot be read is no change.
        $this->assertSame([null], array_column(DoseSlots::periods($settings), 'from'));

        // Saved before every change was kept (the newest times, the day they take hold, and those in force before): two.
        $saved = DoseSlots::settingsFrom(['bd' => ['06:00', '18:00'], 'from' => '2026-11-29', 'before' => ['bd' => ['10:00', '22:00']]]);
        $this->assertSame([null, '2026-11-29'], array_column(DoseSlots::periods($saved), 'from'));
        $this->assertSame(['10:00', '22:00'], DoseSlots::inForce($saved, '2026-11-28')['bd']);
        $this->assertSame(['06:00', '18:00'], DoseSlots::inForce($saved, '2026-11-29')['bd']);
        $this->assertSame(['06:00', '18:00'], DoseSlots::seven($saved)['bd']);

        // Each change as saved since: one that cannot be read, or whose day is not after the one before, is left out;
        // the first holds from the start whatever day it names; a time that cannot be read is the usual one.
        $changes = DoseSlots::settingsFrom(['periods' => [
            'x', ['from' => '2026-11-20', 'bd' => ['06:00', '18:00']], ['from' => 'soon', 'bd' => ['08:00', '20:00']],
            ['from' => '2026-11-25', 'od' => ['14:00'], 'night' => '9 pm'], ['from' => '2026-11-24', 'od' => ['18:00']],
        ]]);
        $this->assertSame([null, '2026-11-25'], array_column(DoseSlots::periods($changes), 'from'));
        $this->assertSame([['06:00', '18:00'], ['10:00', '22:00']], array_column(DoseSlots::periods($changes), 'bd'));
        $this->assertSame([['14:00'], '22:00'], [DoseSlots::seven($changes)['od'], DoseSlots::seven($changes)['night']]);
        $this->assertSame(['10:00'], DoseSlots::inForce($changes, '2026-11-24')['od']);
    }

    public function test_each_change_of_the_times_holds_from_its_own_day_and_every_day_before_keeps_its_times(): void
    {
        $usual = DoseSlots::seven(DoseSlots::DEFAULTS);
        $qidLater = ['10:00', '14:00', '18:00', '22:00'];
        // Saved twice: QID moved to 10 AM, 2 PM, 6 PM and 10 PM from 30 Nov; the next morning, only OD, to 6 AM from 1 Dec.
        $settings = DoseSlots::settingsFrom(['periods' => [
            ['from' => null] + $usual,
            ['from' => '2026-11-30', 'qid' => $qidLater] + $usual,
            ['from' => '2026-12-01', 'qid' => $qidLater, 'od' => ['06:00']] + $usual,
        ]]);
        $given = fn (string $day, string $slot) => $this->dose("{$day} ".substr($slot, 0, 2).':05', ['slot' => $slot, 'slot_on' => $day]);
        // The 6 AM written without a time (an old page), filed by the times of its own day.
        $qid = $this->order(['frequency' => 'QID'], [$this->dose('2026-11-29 06:10'), $given('2026-11-29', '10:00'), $given('2026-11-29', '14:00'), $given('2026-11-29', '18:00')]);
        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-29 09:55'), $this->dose('2026-11-29 21:50')]);
        $od = $this->order(['frequency' => 'OD'], [$this->dose('2026-11-28 08:00')]);
        $own = $this->order(['frequency' => 'QID', 'slots' => ['06:00', '10:00', '14:00', '18:00']]);

        $this->travelTo('2026-11-30 07:30');
        $mar = $this->mar([$qid, $bd, $od, $own], '2026-11-28', '2026-12-01', null, $settings);
        $cells = fn (string $day, AdmissionOrder $o) => array_map(fn (array $c) => $c['state'], (array) $this->row($mar, $day, $o->id)['cells']);
        // The day before the first change keeps its times: no 10 PM that was never in force, and nothing asked.
        $this->assertSame(['06:00' => 'done', '10:00' => 'done', '14:00' => 'done', '18:00' => 'done'], $cells('2026-11-29', $qid));
        $this->assertSame([true, []], [$this->cell($mar, '2026-11-29', $qid, '06:00')['doses'][0]['placed'], $this->row($mar, '2026-11-29', $qid->id)['other']]);
        $this->assertSame(['10:00' => 'upcoming', '14:00' => 'upcoming', '18:00' => 'upcoming', '22:00' => 'upcoming'], $cells('2026-11-30', $qid));
        // Yesterday's 6 PM may be written up until today's first time falls due, by today's times.
        $this->assertSame('2026-11-30 09:00', $this->cell($mar, '2026-11-29', $qid, '18:00')['window_to']);
        $this->assertSame(['10:00' => 'done', '22:00' => 'done'], $cells('2026-11-29', $bd));
        $this->assertSame(['10:00' => 'done'], $cells('2026-11-28', $od));
        $this->assertSame(['10:00'], array_keys($cells('2026-11-30', $od)));
        $this->assertSame(['06:00'], array_keys($cells('2026-12-01', $od)));
        $this->assertSame(['06:00', '10:00', '14:00', '18:00'], array_keys($cells('2026-11-30', $own)));
        // The row heads say today's times, the order form's words the newest.
        $this->assertSame($qidLater, collect($mar['orders'])->firstWhere('id', $qid->id)['ticks']);
        $this->assertSame(['06:00'], collect($mar['words'])->firstWhere('key', 'od')['ticks']);
        $this->assertSame([['06:00', '10:00', '14:00', '18:00'], $qidLater, $qidLater], [DoseSlots::inForce($settings, '2026-11-29')['qid'], DoseSlots::inForce($settings, '2026-11-30')['qid'], DoseSlots::inForce($settings, '2026-12-01')['qid']]);
        // How close two doses may be follows the times of each day: OD 10 AM on 30 Nov is 20 hours from 6 AM on 1 Dec.
        $this->assertSame([720, 600, 720], [DoseSlots::minGapMinutes($od, $settings, '2026-11-29'), DoseSlots::minGapMinutes($od, $settings, '2026-11-30'), DoseSlots::minGapMinutes($od, $settings, '2026-12-01')]);
    }

    // ---- Doses written without a time (C7) ----

    public function test_old_doses_are_filed_in_the_nearest_time_within_three_hours(): void
    {
        $this->travelTo('2026-11-28 13:30');
        $od = $this->order(['frequency' => 'OD'], [$this->dose('2026-11-28 08:00')]);
        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-28 08:00'), $this->dose('2026-11-28 20:00')]);
        $qid = $this->order(['frequency' => 'QID'], [$this->dose('2026-11-28 12:00')]);
        $mar = $this->mar([$od, $bd, $qid], '2026-11-28', '2026-11-28');

        $placed = $this->cell($mar, '2026-11-28', $od, '10:00');
        $this->assertSame(['done', true, null], [$placed['state'], $placed['doses'][0]['placed'], $placed['doses'][0]['slot']]);
        $this->assertSame('done', $this->cell($mar, '2026-11-28', $bd, '10:00')['state']);
        $this->assertSame('done', $this->cell($mar, '2026-11-28', $bd, '22:00')['state']);
        // QID at 12: two hours from 10 and from 14, filed at the earlier, and covering the later.
        $this->assertSame('done', $this->cell($mar, '2026-11-28', $qid, '10:00')['state']);
        $this->assertSame('covered', $this->cell($mar, '2026-11-28', $qid, '14:00')['state']);
    }

    public function test_an_old_dose_at_midnight_is_under_other_times_and_one_after_midnight_belongs_to_the_day_before(): void
    {
        $this->travelTo('2026-11-28 05:30');
        $qid = $this->order(['frequency' => 'QID'], [$this->dose('2026-11-28 00:00')]);
        $mar = $this->mar([$qid], '2026-11-27', '2026-11-28');
        $this->assertSame(['2026-11-28 00:00'], array_column($this->row($mar, '2026-11-28', $qid->id)['other'], 'given_at'));
        $this->assertSame('due', $this->cell($mar, '2026-11-28', $qid, '06:00')['state']);

        $this->travelTo('2026-11-29 01:00');
        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-29 00:30')]);
        $mar = $this->mar([$bd], '2026-11-28', '2026-11-29');
        $this->assertSame('done', $this->cell($mar, '2026-11-28', $bd, '22:00')['state']);
        $this->assertSame([], $this->row($mar, '2026-11-29', $bd->id)['other']);
    }

    public function test_stat_as_needed_and_untimed_doses_have_their_own_lanes(): void
    {
        $this->travelTo('2026-12-01 12:00');
        $stat = $this->order(['frequency' => 'STAT', 'stat' => true, 'started_at' => '2026-11-28 09:40'], [$this->dose('2026-11-28 09:45'), $this->dose('2026-11-29 10:00')]);
        $sos = $this->order(['frequency' => 'SOS', 'started_at' => '2026-11-28 09:00'], [$this->dose('2026-11-28 14:00', ['remarks' => 'Fever 101']), $this->dose('2026-11-29 02:00', ['slot' => 'PRN', 'slot_on' => '2026-11-29', 'remarks' => 'Pain'])]);
        $untimed = $this->order(['frequency' => '6 hourly', 'started_at' => '2026-11-28 09:00'], [$this->dose('2026-11-28 15:00', ['slot' => '14:00', 'slot_on' => '2026-11-28'])]);
        $mar = $this->mar([$stat, $sos, $untimed], '2026-11-28', '2026-12-01');

        $this->assertSame(['done', true], [$this->cell($mar, '2026-11-28', $stat, 'STAT')['state'], $this->cell($mar, '2026-11-28', $stat, 'STAT')['doses'][0]['placed']]);
        // More than a day after it was written: another time, on its own day, and the STAT's row is there only for it.
        $this->assertNull($this->row($mar, '2026-11-29', $stat->id)['stat']);
        $this->assertSame(['2026-11-29 10:00'], array_column($this->row($mar, '2026-11-29', $stat->id)['other'], 'given_at'));
        $this->assertNull($this->row($mar, '2026-12-01', $stat->id));
        $this->assertSame(['2026-11-28 14:00'], array_column($this->row($mar, '2026-11-28', $sos->id)['prn'], 'given_at'));
        $this->assertSame(['2026-11-29 02:00'], array_column($this->row($mar, '2026-11-29', $sos->id)['prn'], 'given_at'));
        $this->assertSame([], (array) $this->row($mar, '2026-11-28', $sos->id)['cells']);
        // No set times: every dose under other times, and "about" the next one, never due.
        $this->assertSame(['2026-11-28 15:00'], array_column($this->row($mar, '2026-11-28', $untimed->id)['other'], 'given_at'));
        $order = collect($mar['orders'])->firstWhere('id', $untimed->id);
        $this->assertSame(['unset', '2026-11-28 21:00'], [$order['timing'], $order['about_next']]);
        $this->assertTrue(collect($mar['orders'])->firstWhere('id', $sos->id)['reason_needed']);
        $this->assertFalse(collect($mar['orders'])->firstWhere('id', $stat->id)['reason_needed']);
    }

    // ---- Cells that always stay (C4), and rows (C10) ----

    public function test_a_cell_holding_an_entry_stays_whatever_the_stop_discharge_or_setup_say(): void
    {
        $this->travelTo('2026-11-28 12:00');
        $stopped = $this->order(['frequency' => 'BD', 'stopped_at' => '2026-11-28 09:55'], [$this->dose('2026-11-28 09:50', ['slot' => '10:00', 'slot_on' => '2026-11-28'])]);
        $mar = $this->mar([$stopped], '2026-11-28', '2026-11-28');
        $this->assertSame('done', $this->cell($mar, '2026-11-28', $stopped, '10:00')['state']);
        $this->assertNull($this->cell($mar, '2026-11-28', $stopped, '22:00'));

        $bd = $this->order(['frequency' => 'BD'], [$this->dose('2026-11-28 10:05', ['slot' => '10:00', 'slot_on' => '2026-11-28']), $this->dose('2026-11-28 08:10', ['slot' => '08:00', 'slot_on' => '2026-11-28'])]);
        $closed = $this->mar([$bd], '2026-11-28', '2026-11-28', $this->stay('2026-11-27 09:00', 'discharged', '2026-11-28 09:30'));
        $this->assertSame('done', $this->cell($closed, '2026-11-28', $bd, '10:00')['state']);
        // A time from before a change of times, not one of the columns: still shown, and its column with it.
        $this->assertSame('done', $this->cell($closed, '2026-11-28', $bd, '08:00')['state']);
        $this->assertSame(['06:00', '08:00', '10:00', '14:00', '18:00', '22:00'], $closed['columns']);
    }

    public function test_a_row_is_on_each_day_the_order_ran_or_has_an_entry(): void
    {
        $this->travelTo('2026-11-28 12:00');
        $bd = $this->order(['frequency' => 'BD', 'started_at' => '2026-11-28 09:40'], [$this->dose('2026-11-27 20:00')]);
        $mar = $this->mar([$bd], '2026-11-27', '2026-11-28');

        // Given before the order was written: on its day, under other times.
        $this->assertSame(['2026-11-27 20:00'], array_column($this->row($mar, '2026-11-27', $bd->id)['other'], 'given_at'));
        $this->assertSame([], (array) $this->row($mar, '2026-11-27', $bd->id)['cells']);
        $this->assertSame(['10:00', '22:00'], array_keys((array) $this->row($mar, '2026-11-28', $bd->id)['cells']));
        $this->assertSame(['2026-11-27', '2026-11-28'], array_column($mar['days'], 'date'));
        $this->assertSame(['from' => '2026-11-27', 'to' => '2026-11-28'], $mar['stay']);
    }

    // ---- The same medicine under another order (C6) and what a row head says ----

    public function test_the_same_medicine_under_another_order_is_shown_beside_a_cell_and_never_covers_it(): void
    {
        $this->travelTo('2026-11-28 09:50');
        $statDose = $this->dose('2026-11-28 09:45', ['slot' => 'STAT', 'slot_on' => '2026-11-28']);
        $stat = $this->order(['title' => 'Inj Ceftriaxone 1g STAT', 'frequency' => 'STAT', 'stat' => true, 'started_at' => '2026-11-28 09:40'], [$statDose], 1);
        $bd = $this->order(['title' => 'Inj Ceftriaxone 1g', 'frequency' => 'BD', 'started_at' => '2026-11-28 09:40'], [], 2);
        $mar = $this->mar([$stat, $bd], '2026-11-28', '2026-11-28');

        $cell = $this->cell($mar, '2026-11-28', $bd, '10:00');
        $this->assertSame(['due', ['at' => '2026-11-28 09:45', 'order_id' => 1, 'title' => 'Inj Ceftriaxone 1g STAT']], [$cell['state'], $cell['other_order_dose']]);
        $last = collect($mar['orders'])->firstWhere('id', 2)['last_given'];
        $this->assertSame([$statDose->id, '2026-11-28 09:45', 'STAT', 1, 'Inj Ceftriaxone 1g STAT'], [$last['dose_id'], $last['at'], $last['slot'], $last['order_id'], $last['other_title']]);
        $this->assertNull(collect($mar['orders'])->firstWhere('id', 1)['last_given']['other_title']);
    }

    public function test_an_order_carries_what_its_row_head_shows(): void
    {
        $this->travelTo('2026-11-30 09:00');
        $giver = (new User)->forceFill(['id' => 7, 'name' => 'Sample Nurse']);
        $mine = $this->dose('2026-11-30 06:05', ['slot' => '06:00', 'slot_on' => '2026-11-30', 'given_by' => 7, 'created_at' => '2026-11-30 06:06']);
        $mine->setRelation('giver', $giver);
        $older = $this->dose('2026-11-29 06:00', ['slot' => '06:00', 'slot_on' => '2026-11-29', 'given_by' => 7, 'created_at' => '2026-11-29 06:01']);
        $older->setRelation('giver', $giver);
        $tds = $this->order(['frequency' => 'TDS', 'planned_stop_on' => '2026-11-29', 'started_at' => '2026-11-28 09:00'], [$mine, $older]);
        $mar = $this->mar([$tds], '2026-11-29', '2026-11-30');
        $order = $mar['orders'][0];

        $this->assertSame(['times', ['06:00', '14:00', '22:00'], 'word', '2026-11-29', '2026-11-29', 1], [$order['timing'], $order['ticks'], $order['ticks_from'], $order['course_ended_on'], $order['planned_stop_on'], $order['given_24h']]);
        $this->assertSame(['at' => '2026-11-30 06:05', 'by' => 'Sample Nurse', 'slot' => '06:00', 'slot_on' => '2026-11-30'], array_intersect_key($order['last_given'], ['at' => 1, 'by' => 1, 'slot' => 1, 'slot_on' => 1]));
        $today = $this->cell($mar, '2026-11-30', $tds, '06:00')['doses'][0];
        // Only one's own entry of today may be removed, and its time is the server's own, not ISO.
        $this->assertSame(['2026-11-30 06:06', true, ['id' => 7, 'name' => 'Sample Nurse']], [$today['created_at'], $today['removable'], $today['giver']]);
        $this->assertFalse($this->cell($mar, '2026-11-30', $tds, '06:00')['doses'][0]['placed']);
        $this->assertFalse($this->cell($mar, '2026-11-29', $tds, '06:00')['doses'][0]['removable']);
        $this->assertNull($order['telephone']);
    }

    // ---- The cell a dose is recorded for ----

    public function test_the_cell_a_dose_is_recorded_for_and_its_window(): void
    {
        $this->travelTo('2026-11-28 21:00');
        $stay = $this->stay();
        $bd = $this->order(['frequency' => 'BD']);
        $sos = $this->order(['frequency' => 'SOS']);
        $stat = $this->order(['frequency' => 'STAT', 'stat' => true, 'started_at' => '2026-11-28 09:40']);

        $cell = DoseSlots::cell($bd, '22:00', '2026-11-28', $stay, now(), DoseSlots::DEFAULTS);
        $this->assertSame(['2026-11-28 19:00', '2026-11-29 09:00', '2026-11-28'], [$cell['reach_from'], $cell['window_to'], $cell['day']]);
        $this->assertNull(DoseSlots::cell($bd, '14:00', '2026-11-28', $stay, now(), DoseSlots::DEFAULTS));
        $this->assertNull(DoseSlots::cell($bd, 'PRN', '2026-11-28', $stay, now(), DoseSlots::DEFAULTS));
        $this->assertSame('PRN', DoseSlots::cell($sos, 'PRN', '2026-11-28', $stay, now(), DoseSlots::DEFAULTS)['slot']);
        $this->assertSame(['2026-11-28 06:40', '2026-11-29 09:40'], array_values(array_intersect_key(DoseSlots::cell($stat, 'STAT', '2026-11-28', $stay, now(), DoseSlots::DEFAULTS), ['reach_from' => 1, 'window_to' => 1])));
        $this->assertNull(DoseSlots::cell($bd, 'STAT', '2026-11-28', $stay, now(), DoseSlots::DEFAULTS));
    }

    public function test_the_nearest_given_doses_are_found_on_both_sides(): void
    {
        $this->travelTo('2026-11-28 14:30');
        $tds = $this->order(['frequency' => 'TDS'], [$this->dose('2026-11-28 08:00'), $this->dose('2026-11-28 14:00')]);
        $other = $this->order(['frequency' => 'STAT', 'stat' => true, 'title' => 'Inj Sample 1g', 'started_at' => '2026-11-28 08:05'], [$this->dose('2026-11-28 08:05', ['slot' => 'STAT', 'slot_on' => '2026-11-28'])]);

        $near = DoseSlots::closest($tds, now()->setTime(8, 10), '2026-11-28', $this->stay(), now(), DoseSlots::DEFAULTS, [$other]);
        $this->assertSame(['2026-11-28 08:00', 10, '06:00'], [$near['same']['at']->format('Y-m-d H:i'), $near['same']['minutes'], $near['same']['slot']]);
        $this->assertSame([5, $other->id], [$near['other']['minutes'], $near['other']['order']->id]);
        $this->assertNull(DoseSlots::closest($tds, now()->setTime(18, 30), '2026-11-28', $this->stay(), now(), DoseSlots::DEFAULTS)['same']);
    }

    // ---- Odd data never breaks the chart (C12) ----

    public function test_odd_stored_data_never_throws(): void
    {
        $this->travelTo('2026-11-28 12:00');
        $sevens = $this->order(['frequency' => 'BD', 'slots' => [7]]);
        $text = $this->order(['frequency' => 'BD', 'slots' => 'x']);
        $broken = $this->order(['frequency' => 'TDS']);
        $broken->setRawAttributes(['slots' => 'x'] + $broken->getAttributes());
        $noWord = $this->order(['frequency' => null]);
        $badDay = $this->dose('2026-11-28 10:00', ['slot' => '10:00']);
        $badDay->setRawAttributes(['slot_on' => 'x'] + $badDay->getAttributes());
        $odd = $this->order(['frequency' => 'BD', 'started_at' => '2026-11-28 09:00'], [$badDay, $this->dose('2026-11-28 11:00', ['slot' => '25:99', 'slot_on' => '2026-11-28']), $this->dose('2026-11-27 09:30')]);
        $noStart = $this->order(['frequency' => 'OD']);
        $noStart->setRawAttributes(['started_at' => null] + $noStart->getAttributes());
        $badTime = $this->dose('2026-11-28 10:00');
        $badTime->setRawAttributes(['given_at' => 'x'] + $badTime->getAttributes());
        $withBadTime = $this->order(['frequency' => 'OD'], [$badTime]);

        $mar = $this->mar([$sevens, $text, $broken, $noWord, $odd, $noStart, $withBadTime], '2026-11-27', '2026-11-28');

        $this->assertSame(['times', 'times', 'times', 'unset'], array_map(fn ($o) => collect($mar['orders'])->firstWhere('id', $o->id)['timing'], [$sevens, $text, $broken, $noWord]));
        $this->assertSame(['2026-11-28 10:00', '2026-11-28 11:00'], array_column($this->row($mar, '2026-11-28', $odd->id)['other'], 'given_at'));
        $this->assertSame(['2026-11-27 09:30'], array_column($this->row($mar, '2026-11-27', $odd->id)['other'], 'given_at'));
        $this->assertNotNull($this->row($mar, '2026-11-28', $noStart->id));
        $this->assertSame(30, DoseSlots::minGapMinutes($noWord, DoseSlots::DEFAULTS, 'not a day'));
    }

    public function test_a_reader_that_fails_is_reported_and_answers_with_its_fallback(): void
    {
        Exceptions::fake();

        $this->assertSame('fallback', DoseSlots::safely(fn () => throw new RuntimeException('Sample failure'), 'fallback'));
        $this->assertSame('worked', DoseSlots::safely(fn () => 'worked', 'fallback'));
        Exceptions::assertReported(RuntimeException::class);
    }

    public function test_the_order_forms_words_tick_the_newest_times(): void
    {
        $words = collect(DoseSlots::words(DoseSlots::DEFAULTS))->keyBy('key');

        $this->assertSame(['od', 'bd', 'tds', 'qid', '1-0-1', '1-1-1', '0-0-1', '1-0-0', 'hs', '8_hourly', '12_hourly', 'sos', 'stat'], $words->keys()->all());
        $this->assertSame(['OD', 'BD', 'TDS', 'QID', '1-0-1', '1-1-1', '0-0-1', '1-0-0', 'HS', '8 hourly', '12 hourly', 'SOS', 'STAT'], $words->pluck('frequency')->values()->all());
        $this->assertSame(['10:00', '22:00'], $words['1-0-1']['ticks']);
        $this->assertSame(['06:00', '14:00', '22:00'], $words['8_hourly']['ticks']);
        $this->assertSame(['22:00'], $words['hs']['ticks']);
        $this->assertTrue($words['sos']['prn']);
        $this->assertTrue($words['stat']['stat']);
    }
}
