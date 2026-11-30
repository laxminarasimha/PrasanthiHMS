<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\Patient;
use App\Models\User;
use App\Support\TprRows;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * The rows of the TPR and intake / output chart as the server works them out: one row per round, older entries
 * joining a round only at the same minute and by the same person, intake and output that join none a row of their
 * own, a finished bottle's intake on its own row, rows of sugar, urine or pain alone left to their own pages, a late
 * entry marked, and every intake and output entry on exactly one row. Made-up staff, patients and figures.
 */
class TprRowsTest extends TestCase
{
    use RefreshDatabase;

    private User $nurse;

    private User $other;

    private Admission $stay;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-30 12:00');
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        $this->other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
        $doctor = User::factory()->create(['role' => 'doctor']);
        $this->stay = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'admitted_at' => '2026-11-29 14:00', 'status' => 'admitted']);
    }

    private function vital(string $at, array $readings, ?User $by = null): AdmissionVital
    {
        return AdmissionVital::create($readings + ['admission_id' => $this->stay->id, 'recorded_at' => $at, 'recorded_by' => ($by ?? $this->nurse)->id]);
    }

    private function fluid(string $at, string $direction, string $kind, int $ml, array $more = [], ?User $by = null): AdmissionFluid
    {
        return AdmissionFluid::create($more + ['admission_id' => $this->stay->id, 'recorded_at' => $at, 'direction' => $direction, 'kind' => $kind, 'amount_ml' => $ml, 'recorded_by' => ($by ?? $this->nurse)->id]);
    }

    /** @return list<array<string, mixed>> */
    private function rows(?User $viewer = null): array
    {
        $rounds = TprRows::rounds($this->stay->fresh(), $viewer ?? $this->nurse, now());

        return collect($rounds['days'])->flatMap(fn (array $day) => $day['rows'])->values()->all();
    }

    public function test_every_intake_and_output_entry_is_on_exactly_one_row(): void
    {
        // A round, its intake and output linked to it.
        $round = $this->vital('2026-11-30 06:00', ['pulse' => 84, 'temperature_f' => 99.1]);
        $linked = $this->fluid('2026-11-30 06:00', 'out', 'Urine', 350, ['admission_vital_id' => $round->id]);
        // Pain with an output: the output on no TPR round, so a row of its own.
        $this->vital('2026-11-30 07:00', ['pain_score' => 4, 'pain_scale' => 'nrs']);
        $withPain = $this->fluid('2026-11-30 07:00', 'out', 'Urine', 200);
        // Older entries: the same minute and person join the round; another person, or a minute later, do not.
        $old = $this->vital('2026-11-30 09:00', ['bp_systolic' => 110, 'bp_diastolic' => 70]);
        $sameMinute = $this->fluid('2026-11-30 09:00', 'in', 'Oral', 150);
        $someoneElse = $this->fluid('2026-11-30 09:00', 'out', 'Drain', 40, [], $this->other);
        $minuteLater = $this->fluid('2026-11-30 09:01', 'out', 'Vomit', 90);
        // A link to a round since removed is read as none.
        $gone = $this->vital('2026-11-30 10:00', ['pulse' => 92]);
        $dangling = $this->fluid('2026-11-30 10:00', 'in', 'IV fluid', 100, ['admission_vital_id' => $gone->id]);
        DB::table('admission_vitals')->where('id', $gone->id)->delete();
        // A finished bottle's intake.
        $order = AdmissionOrder::create(['admission_id' => $this->stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-30 05:00', 'infusion' => 'fluid']);
        $dose = AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-30 05:00', 'status' => 'given', 'given_by' => $this->nurse->id, 'ended_at' => '2026-11-30 09:00', 'volume_ml' => 500]);
        $fromBottle = $this->fluid('2026-11-30 09:00', 'in', 'IV fluid', 500, ['admission_dose_id' => $dose->id]);

        $rows = $this->rows();
        $ids = collect($rows)->flatMap(fn (array $row) => array_column($row['fluids'], 'id'))->sort()->values()->all();
        $this->assertSame(AdmissionFluid::orderBy('id')->pluck('id')->all(), $ids);

        $byFluid = fn (AdmissionFluid $f) => collect($rows)->first(fn (array $row) => in_array($f->id, array_column($row['fluids'], 'id'), true));
        $this->assertSame($round->id, $byFluid($linked)['vital_id']);
        $this->assertSame([null, null], [$byFluid($withPain)['vital_id'], $byFluid($withPain)['pain']]);
        $this->assertSame([$old->id, [$sameMinute->id]], [$byFluid($sameMinute)['vital_id'], array_column($byFluid($sameMinute)['fluids'], 'id')]);
        $this->assertSame([null, [$someoneElse->id]], [$byFluid($someoneElse)['vital_id'], array_column($byFluid($someoneElse)['fluids'], 'id')]);
        $this->assertSame([null, '2026-11-30 09:01'], [$byFluid($minuteLater)['vital_id'], $byFluid($minuteLater)['at']]);
        $this->assertSame([null, ['iv' => 100]], [$byFluid($dangling)['vital_id'], (array) $byFluid($dangling)['io']]);
        $this->assertSame([null, [$fromBottle->id], [$dose->id]], [$byFluid($fromBottle)['vital_id'], array_column($byFluid($fromBottle)['fluids'], 'id'), array_column($byFluid($fromBottle)['fluids'], 'dose_id')]);

        // Oldest first; at one minute a round before intake or output alone.
        $this->assertSame(['2026-11-30 06:00', '2026-11-30 07:00', '2026-11-30 09:00', '2026-11-30 09:00', '2026-11-30 09:00', '2026-11-30 09:01', '2026-11-30 10:00'], array_column($rows, 'at'));
        $this->assertSame($old->id, $rows[2]['vital_id']);
    }

    public function test_rows_of_sugar_urine_or_pain_alone_are_not_rows_of_the_tpr_chart(): void
    {
        $this->vital('2026-11-30 06:00', ['blood_sugar' => 180]);
        $this->vital('2026-11-30 06:05', ['urine_sugar' => '++']);
        $pain = $this->vital('2026-11-30 06:10', ['pain_score' => 5, 'pain_scale' => 'nrs']);
        $round = $this->vital('2026-11-30 06:15', ['resp_rate' => 18, 'pain_score' => 2]);

        $this->assertSame([$round->id], array_column($this->rows(), 'vital_id'));
        $rounds = TprRows::rounds($this->stay, $this->nurse, now());
        $this->assertSame([[$pain->id, true], [$round->id, false]], array_map(fn (array $p) => [$p['vital_id'], $p['removable']], $rounds['pain']));
        $this->assertSame(1, $rounds['count']);
    }

    public function test_a_round_at_eight_is_the_last_row_of_the_day_ending_then_above_its_24_hour_line(): void
    {
        $this->vital('2026-11-30 07:00', ['pulse' => 80]);
        // The night nurse empties the bag at 8 AM and writes the 24-hour total under that row.
        $eight = $this->vital('2026-11-30 08:00', ['pulse' => 82]);
        $this->fluid('2026-11-30 08:00', 'out', 'Urine', 900, ['admission_vital_id' => $eight->id]);
        $this->vital('2026-11-30 08:01', ['pulse' => 84]);
        $this->fluid('2026-11-30 08:01', 'out', 'Urine', 100);

        $days = TprRows::rounds($this->stay, $this->nurse, now())['days'];
        $this->assertSame([
            ['2026-11-29', '2026-11-30 08:00', ['2026-11-30 07:00', '2026-11-30 08:00'], 900],
            ['2026-11-30', '2026-11-30 08:01', ['2026-11-30 08:01'], 100],
        ], array_map(fn (array $day) => [$day['date'], $day['to'], array_column($day['rows'], 'at'), $day['totals']['output']], $days));
        $this->assertSame($eight->id, $days[0]['rows'][1]['vital_id']);
    }

    public function test_a_late_entry_is_marked_with_when_it_was_entered(): void
    {
        $this->travelTo('2026-11-30 10:40');
        $this->vital('2026-11-30 06:00', ['pulse' => 80]);
        $this->vital('2026-11-30 10:00', ['pulse' => 82]);
        $rows = $this->rows();
        $this->assertSame([[true, '2026-11-30 10:40'], [false, '2026-11-30 10:40']], array_map(fn (array $row) => [$row['late'], $row['entered_at']], $rows));
    }

    public function test_a_row_says_who_may_remove_it_and_when_it_is_after_the_discharge(): void
    {
        $this->vital('2026-11-30 09:00', ['pulse' => 80]);
        $this->fluid('2026-11-30 09:30', 'out', 'Urine', 200, [], $this->other);
        $this->assertSame([true, false], array_column($this->rows(), 'removable'));
        $this->assertSame([false, true], array_column($this->rows($this->other), 'removable'));

        $this->stay->update(['status' => 'discharged', 'discharged_at' => '2026-11-30 09:15']);
        $rows = $this->rows();
        $this->assertSame([[false, false], [true, false]], array_map(fn (array $row) => [$row['after_discharge'], $row['removable']], $rows));
    }
}
