<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Schema;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The nursing chart's one migration: what it adds, that it takes it all away again, that a run stopped halfway
 * finishes on a re-run, and that the screens of today still answer, with every key they had before the nursing chart,
 * on a database that has not been given it yet (code uploaded before the sync). Those keys are frozen in a fixture
 * (as the code at ad6d36e answered), so a part's new keys, or one it leaves out when it cannot be worked out, never
 * read as lost: no part edits this file. On SQLite a column that is not there, named without its table, is read as a
 * word where MySQL refuses it, so this test sees an unguarded read of a new column only when the read names its table
 * or reads a new table: the guard (DoseSlots::safely()) is what keeps the live screens answering. Made-up staff,
 * patients and medicines throughout.
 *
 * Today's writes save on such a database too, as an older page's did: an order from the new form with no mark set,
 * a round with intake, output and a 0-10 pain score, a case reopened, a plain note. What it cannot keep (an insulin or
 * infusion mark, a FLACC score, a note's figures, fall or handover) is refused with words, never dropped; on a
 * database given the nursing chart each is kept.
 */
class NursingChartMigrationTest extends TestCase
{
    use RefreshDatabase;

    private const MIGRATION = 'migrations/2027_01_23_100001_nursing_chart_and_handover.php';

    /** The keys of today's screens, as the code before the nursing chart answered them for this test's stay. */
    private const TODAY = __DIR__.'/../Fixtures/nursing-chart-screens-ad6d36e.json';

    /** Every column it adds, by table. */
    private const COLUMNS = [
        'admission_vitals' => ['pain_scale', 'pain_detail', 'urine_sugar', 'urine_ketones', 'blood_sugar_mark'],
        'admission_fluids' => ['admission_vital_id', 'admission_dose_id'],
        'admission_orders' => ['infusion', 'insulin'],
        'admission_doses' => ['rate', 'ended_at', 'ended_by', 'ended_entered_at', 'volume_ml', 'admission_vital_id'],
        'admission_notes' => ['handover_for', 'handover_kind', 'handover_at', 'taken_by', 'taken_at', 'taken_mark', 'admission_vital_id', 'fell_at', 'fell_noted_at'],
        'admissions' => ['reopened_at', 'dm_item_id'],
    ];

    /** Every index it adds, on old tables and new: table, columns, unique. */
    private const INDEXES = [
        ['admission_fluids', ['admission_vital_id'], false],
        ['admission_fluids', ['admission_dose_id'], true],
        ['admission_doses', ['admission_vital_id'], false],
        ['admission_notes', ['taken_by'], false],
        ['admission_notes', ['admission_vital_id'], false],
        ['admission_notes', ['admission_id', 'handover_for'], false],
    ];

    /** A column of each old table, which must outlive the migration's going back. */
    private const KEPT = ['admission_vitals' => 'pain_score', 'admission_fluids' => 'amount_ml', 'admission_orders' => 'dose_each_time', 'admission_doses' => 'dose_given', 'admission_notes' => 'details', 'admissions' => 'is_mlc'];

    private function migration(): object
    {
        return require database_path(self::MIGRATION);
    }

    private function assertMigrated(bool $up): void
    {
        foreach (self::COLUMNS as $table => $columns) {
            foreach ($columns as $column) {
                $this->assertSame($up, Schema::hasColumn($table, $column), "{$table}.{$column}");
            }
        }
        foreach (self::INDEXES as [$table, $columns, $unique]) {
            $this->assertSame($up, Schema::hasIndex($table, $columns, $unique ? 'unique' : null), "{$table} (".implode(', ', $columns).')');
        }
        $this->assertSame($up, Schema::hasTable('admission_scores'));
        $this->assertSame($up, Schema::hasTable('admission_dose_rates'));
        if ($up) {
            $this->assertTrue(Schema::hasIndex('admission_scores', ['admission_id', 'scale', 'scored_at']));
            $this->assertTrue(Schema::hasIndex('admission_dose_rates', ['admission_dose_id', 'changed_at']));
            $this->assertSame(['id', 'admission_id', 'scale', 'scored_at', 'items', 'total', 'band', 'occasion', 'remarks', 'scored_by', 'created_at', 'updated_at'], Schema::getColumnListing('admission_scores'));
            $this->assertSame(['id', 'admission_dose_id', 'changed_at', 'rate', 'changed_by', 'created_at', 'updated_at'], Schema::getColumnListing('admission_dose_rates'));
        }
        foreach (self::KEPT as $table => $column) {
            $this->assertTrue(Schema::hasColumn($table, $column), "{$table}.{$column} kept");
        }
    }

    public function test_it_adds_every_column_table_and_index_and_takes_them_all_away_again(): void
    {
        $this->assertMigrated(true);

        $this->migration()->down();
        $this->assertMigrated(false);
        // Going back twice is as harmless as going back once.
        $this->migration()->down();
        $this->assertMigrated(false);

        $this->migration()->up();
        $this->assertMigrated(true);
        // And a second run changes nothing.
        $this->migration()->up();
        $this->assertMigrated(true);
    }

    public function test_a_run_stopped_between_a_column_and_its_index_adds_the_index_when_it_runs_again(): void
    {
        Schema::table('admission_fluids', fn (Blueprint $t) => $t->dropUnique(['admission_dose_id']));
        Schema::table('admission_notes', fn (Blueprint $t) => $t->dropIndex(['admission_id', 'handover_for']));
        $this->assertTrue(Schema::hasColumn('admission_fluids', 'admission_dose_id'));
        $this->assertFalse(Schema::hasIndex('admission_fluids', ['admission_dose_id'], 'unique'));

        $this->migration()->up();
        $this->assertMigrated(true);
    }

    public function test_a_finished_bottle_goes_on_the_intake_once_and_any_number_of_entries_come_from_no_bottle(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        $stay = Admission::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $order = AdmissionOrder::create(['admission_id' => $stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-28 09:00', 'infusion' => 'fluid']);
        $bottle = AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-28 09:00', 'status' => 'given', 'rate' => '100 ml/hr']);
        $entry = fn (?int $dose) => AdmissionFluid::create(['admission_id' => $stay->id, 'recorded_at' => '2026-11-28 14:10', 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500, 'admission_dose_id' => $dose]);

        $entry(null);
        $entry(null);
        $entry($bottle->id);
        $this->expectException(UniqueConstraintViolationException::class);
        $entry($bottle->id);
    }

    public function test_the_screens_of_today_still_answer_with_every_key_they_have_on_a_database_not_yet_given_it(): void
    {
        $this->travelTo('2026-11-29 09:30');
        $doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800]);
        $stay = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => $doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $order = AdmissionOrder::create(['admission_id' => $stay->id, 'kind' => 'medicine', 'title' => 'Inj Sample 1g', 'frequency' => 'BD', 'started_at' => '2026-11-28 09:00', 'ordered_by' => $doctor->id]);
        AdmissionDose::create(['admission_order_id' => $order->id, 'given_at' => '2026-11-28 22:05', 'status' => 'given', 'given_by' => $nurse->id]);
        AdmissionVital::create(['admission_id' => $stay->id, 'recorded_at' => '2026-11-29 06:00', 'pulse' => 84, 'temperature_f' => 99.1, 'recorded_by' => $nurse->id]);
        AdmissionFluid::create(['admission_id' => $stay->id, 'recorded_at' => '2026-11-29 06:00', 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350, 'recorded_by' => $nurse->id]);
        $chart = "/api/ipd/admissions/{$stay->id}/chart";
        $screens = [
            'chart' => fn () => $this->getJson($chart),
            'admissions' => fn () => $this->getJson('/api/ipd/admissions'),
            'case' => fn () => $this->getJson("/api/ipd/admissions/{$stay->id}"),
            'ward' => fn () => $this->getJson('/api/ipd/ward'),
            'todo' => fn () => $this->getJson('/api/todo'),
            'booklet' => fn () => $this->getJson("/api/ipd/admissions/{$stay->id}/booklet"),
        ];
        Sanctum::actingAs($nurse);
        foreach ($screens as $get) {
            $get()->assertOk();
        }
        /** @var array<string, list<string>> $today */
        $today = json_decode((string) file_get_contents(self::TODAY), true, 512, JSON_THROW_ON_ERROR)['screens'];
        $this->assertSame(array_keys($screens), array_keys($today));

        Exceptions::fake();
        $this->migration()->down();

        // Every key each screen had before the nursing chart is still there; what the parts add may come or go.
        foreach ($screens as $name => $get) {
            $after = $this->shape($get()->assertOk()->json());
            $this->assertSame([], array_values(array_diff($today[$name], $after)), "{$name} lost a key");
        }
        $this->assertSame([], array_values(array_diff(['open', 'vitals', 'orders', 'fluids', 'fluid_days', 'fluid_kinds', 'round_times', 'mar'], array_keys($this->getJson($chart)->json()))));
        $this->assertNotNull($this->getJson($chart)->json('mar'));

        // A dose recorded on such a database is saved, and answered with the chart.
        $given = $this->postJson("{$chart}/orders/{$order->id}/doses", ['status' => 'given', 'given_at' => '2026-11-29 09:25'])->assertCreated()->json();
        $this->assertSame(array_keys($this->getJson($chart)->json()), array_keys($given));
        $this->assertSame(2, AdmissionDose::where('admission_order_id', $order->id)->count());
        // The chart's new reads failed, and were let go of, out loud.
        Exceptions::assertReported(QueryException::class);
    }

    public function test_an_order_from_the_new_form_saves_on_a_database_not_yet_given_the_marks_and_a_set_mark_waits_for_them(): void
    {
        [$doctor, $nurse, $stay] = $this->ward();
        $orders = "/api/ipd/admissions/{$stay->id}/chart/orders";
        // A medicine as the new order form sends it: both marks, an unticked insulin as "no".
        $order = fn (array $more = []) => $more + [
            'kind' => 'medicine', 'title' => 'Tab Sample 5 mg', 'dose' => '5 mg', 'route' => 'Oral', 'frequency' => 'OD', 'slots' => ['06:00'],
            'prn' => false, 'stat' => false, 'dose_each_time' => false, 'infusion' => null, 'insulin' => false,
        ];
        $drip = ['title' => 'Inj Sample insulin drip', 'dose' => '50 units in 50 ml', 'route' => 'IV', 'frequency' => 'continuous', 'slots' => [], 'infusion' => 'drug', 'insulin' => true];
        Sanctum::actingAs($doctor);

        // Given the marks, each is kept as the doctor set it: an unticked insulin as "no", never as "not said".
        $this->postJson($orders, $order())->assertCreated();
        $this->postJson($orders, $order($drip))->assertCreated();
        $this->assertSame([['Tab Sample 5 mg', null, false], ['Inj Sample insulin drip', 'drug', true]], AdmissionOrder::orderBy('id')->get()->map(fn (AdmissionOrder $o) => [$o->title, $o->infusion, $o->insulin])->all());

        Exceptions::fake();
        $this->migration()->down();

        // Not given them yet: an order with no mark set saves as an older page's, a telephone order too.
        $this->postJson($orders, $order(['title' => 'Tab Sample 10 mg', 'dose' => '10 mg']))->assertCreated();
        Sanctum::actingAs($nurse);
        $this->postJson($orders, $order(['title' => 'Inj Sample 1 g', 'dose' => '1 g', 'route' => 'IV', 'telephone_doctor_id' => $doctor->id]))->assertCreated();
        // A set mark is never dropped without a word: the order waits for the update.
        Sanctum::actingAs($doctor);
        $waits = 'The chart is being updated: save this order again in a few minutes.';
        $this->postJson($orders, $order(['title' => 'Inj Sample glargine', 'dose' => '10 units', 'route' => 'SC', 'slots' => ['22:00'], 'insulin' => true]))
            ->assertStatus(422)->assertJsonPath('errors.insulin.0', $waits)->assertJsonMissingValidationErrors('infusion');
        $this->postJson($orders, $order(['title' => 'Sample saline 500 ml', 'dose' => '500 ml', 'route' => 'IV', 'frequency' => 'continuous', 'slots' => [], 'infusion' => 'fluid']))
            ->assertStatus(422)->assertJsonPath('errors.infusion.0', $waits)->assertJsonMissingValidationErrors('insulin');
        $this->postJson($orders, $order($drip))->assertStatus(422)->assertJsonPath('errors.infusion.0', $waits)->assertJsonPath('errors.insulin.0', $waits);
        $this->assertSame(['Tab Sample 5 mg', 'Inj Sample insulin drip', 'Tab Sample 10 mg', 'Inj Sample 1 g'], AdmissionOrder::orderBy('id')->pluck('title')->all());
    }

    public function test_a_round_with_intake_output_and_pain_saves_on_a_database_not_yet_given_their_columns(): void
    {
        [, $nurse, $stay] = $this->ward();
        $round = "/api/ipd/admissions/{$stay->id}/chart/round";
        $flacc = ['pain_scale' => 'flacc', 'pain_detail' => ['face' => 1, 'legs' => 0, 'activity' => 1, 'cry' => 0, 'consolability' => 0]];
        $latest = fn () => AdmissionVital::latest('id')->first();
        Sanctum::actingAs($nurse);

        // Given the columns: intake and output are tied to the round they were written with, and each pain keeps its scale.
        $this->postJson($round, ['pulse' => 84, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350], ['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 150]]])->assertCreated();
        $this->assertSame([$latest()->id, $latest()->id], AdmissionFluid::orderBy('id')->pluck('admission_vital_id')->all());
        $this->postJson($round, ['pain_scale' => 'nrs', 'pain_score' => 4])->assertCreated();
        $this->assertSame(['nrs', 4], [$latest()->pain_scale, $latest()->pain_score]);
        $this->postJson($round, $flacc)->assertCreated();
        $this->assertSame(['flacc', 2, $flacc['pain_detail']], [$latest()->pain_scale, $latest()->pain_score, $latest()->pain_detail]);

        Exceptions::fake();
        $this->migration()->down();

        // Not given them yet: intake and output save unlinked, as the older forms saved them, with readings or alone.
        $this->postJson($round, ['pulse' => 88, 'fluids' => [['direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300], ['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 200]]])->assertCreated();
        $this->assertSame(88, $latest()->pulse);
        $this->postJson($round, ['fluids' => [['direction' => 'in', 'kind' => 'Oral', 'amount_ml' => 100]]])->assertCreated();
        $this->assertSame([350, 150, 300, 200, 100], AdmissionFluid::orderBy('id')->pluck('amount_ml')->all());
        // A 0-10 score is kept bare, as an older page's.
        $this->postJson($round, ['pain_scale' => 'nrs', 'pain_score' => 3])->assertCreated();
        $this->assertSame(3, $latest()->pain_score);
        $this->assertArrayNotHasKey('pain_scale', $latest()->getAttributes());
        // A FLACC total kept bare would read as a 0-10 score: it waits for the update, and nothing of the round is saved.
        $rounds = AdmissionVital::count();
        $this->postJson($round, ['pulse' => 92] + $flacc)->assertStatus(422)->assertJsonPath('errors.pain_scale.0', 'The chart is being updated: record this FLACC score again in a few minutes.');
        $this->assertSame($rounds, AdmissionVital::count());
    }

    public function test_a_flacc_score_waits_for_its_items_when_a_sync_stopped_after_the_scale(): void
    {
        [, $nurse, $stay] = $this->ward();
        $round = "/api/ipd/admissions/{$stay->id}/chart/round";
        // Each column is added on its own: a sync that stopped between the scale and the FLACC items.
        Schema::table('admission_vitals', fn (Blueprint $t) => $t->dropColumn('pain_detail'));
        Exceptions::fake();
        Sanctum::actingAs($nurse);

        $this->postJson($round, ['pain_scale' => 'flacc', 'pain_detail' => ['face' => 1, 'legs' => 1, 'activity' => 0, 'cry' => 0, 'consolability' => 0]])
            ->assertStatus(422)->assertJsonPath('errors.pain_scale.0', 'The chart is being updated: record this FLACC score again in a few minutes.');
        $this->assertSame(0, AdmissionVital::count());
        $this->postJson($round, ['pain_scale' => 'nrs', 'pain_score' => 3])->assertCreated();
        $this->assertSame(['nrs', 3], [AdmissionVital::sole()->pain_scale, AdmissionVital::sole()->pain_score]);
    }

    public function test_a_closed_case_reopens_on_a_database_not_yet_given_the_time_of_reopening(): void
    {
        [$doctor, , $stay] = $this->ward();
        $case = "/api/ipd/admissions/{$stay->id}";
        $heldBed = fn () => AdmissionBed::where('admission_id', $stay->id)->whereNull('to_at')->value('bed_id');
        Sanctum::actingAs($doctor);

        // Given the column, the case keeps when it was reopened.
        $this->postJson("{$case}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 09:00'])->assertOk();
        $this->travelTo('2026-11-29 09:40');
        $this->postJson("{$case}/reopen", ['reason' => 'Closed by mistake'])->assertOk()->assertJsonPath('status', 'admitted')->assertJsonPath('reopened_at', '2026-11-29 09:40');
        $this->assertSame('2026-11-29 09:40', $stay->fresh()->reopened_at->format('Y-m-d H:i'));

        Exceptions::fake();
        $this->migration()->down();

        // Not given it yet: the case is closed and reopened as before, its bed held again.
        $this->travelTo('2026-11-29 10:00');
        $this->postJson("{$case}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 09:55'])->assertOk();
        $this->assertNull($heldBed());
        $this->travelTo('2026-11-29 10:10');
        $this->postJson("{$case}/reopen", ['reason' => 'Closed by mistake again'])->assertOk()->assertJsonPath('status', 'admitted');
        $this->assertSame(['admitted', null, $stay->bed_id, $stay->bed_id], [$stay->fresh()->status, $stay->fresh()->discharged_at, $stay->fresh()->bed_id, $heldBed()]);
    }

    public function test_a_notes_figures_fall_or_handover_waits_for_their_columns_and_a_plain_note_saves(): void
    {
        [, $nurse, $stay] = $this->ward();
        $notes = "/api/ipd/admissions/{$stay->id}/notes";
        $note = fn (array $more = []) => $more + ['kind' => 'nursing', 'noted_at' => '2026-11-29 09:30', 'body' => 'Sample: settled.'];
        $waits = 'The chart is being updated: save this note again in a few minutes.';
        $saved = fn () => [AdmissionNote::count(), AdmissionVital::count()];
        Exceptions::fake();
        Sanctum::actingAs($nurse);

        // A sync stopped among the handover's columns: a handover waits, and nothing of it is saved; a fall and figures
        // are kept, as their columns are there.
        Schema::table('admission_notes', fn (Blueprint $t) => $t->dropColumn('handover_at'));
        $this->postJson($notes, $note(['handover' => true]))->assertStatus(422)->assertJsonPath('errors.handover.0', $waits)->assertJsonMissingValidationErrors(['round', 'fell']);
        $this->assertSame([0, 0], $saved());
        $this->postJson($notes, $note(['fell' => true, 'fell_at' => '2026-11-29 02:40', 'round' => ['pulse' => 96]]))->assertCreated();
        $this->assertSame(['2026-11-29 02:40', AdmissionVital::sole()->id], [AdmissionNote::sole()->fell_at?->format('Y-m-d H:i'), AdmissionNote::sole()->admission_vital_id]);

        // Not given the nursing chart at all: figures, a fall and a handover each wait, and nothing of the note is saved.
        $this->migration()->down();
        $this->postJson($notes, $note(['round' => ['pulse' => 84, 'pain_scale' => 'nrs', 'pain_score' => 2]]))->assertStatus(422)->assertJsonPath('errors.round.0', $waits);
        $this->postJson($notes, $note(['fell' => true, 'fell_at' => '2026-11-29 02:40']))->assertStatus(422)->assertJsonPath('errors.fell.0', $waits);
        $this->postJson($notes, $note(['handover' => true]))->assertStatus(422)->assertJsonPath('errors.handover.0', $waits);
        $this->assertSame([1, 1], $saved());

        // A plain note saves as an older page's, and its words change as before; a change that records a fall waits.
        $this->postJson($notes, $note(['body' => 'Sample: plain note.']))->assertCreated();
        $plain = AdmissionNote::query()->latest('id')->firstOrFail();
        $this->putJson("{$notes}/{$plain->id}", ['noted_at' => '2026-11-29 09:30', 'body' => 'Sample: plain note.', 'fell' => true, 'fell_at' => '2026-11-29 02:40'])
            ->assertStatus(422)->assertJsonPath('errors.fell.0', $waits);
        $this->putJson("{$notes}/{$plain->id}", ['noted_at' => '2026-11-29 09:30', 'body' => 'Sample: plain note, changed.'])->assertOk();
        $this->assertSame([2, 1, 'Sample: plain note, changed.'], [...$saved(), $plain->fresh()->body]);

        // A note already written, given as the handover: it waits too, under the words its card shows, and is left as it was.
        $this->postJson("{$notes}/{$plain->id}/handover")->assertStatus(422)->assertJsonPath('errors.note.0', 'The chart is being updated: give this handover again in a few minutes.');
        $this->assertSame([2, 'Sample: plain note, changed.'], [AdmissionNote::count(), $plain->fresh()->body]);
        Exceptions::assertNothingReported();
    }

    /**
     * A doctor, a nurse and a patient admitted to a bed, on 29 Nov at 9:30 AM.
     *
     * @return array{User, User, Admission}
     */
    private function ward(): array
    {
        $this->travelTo('2026-11-29 09:30');
        $doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800]);
        $stay = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => $doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);

        return [$doctor, $nurse, $stay];
    }

    /**
     * The keys of an answer, two levels into it: "vitals[].pulse", "mar.days[].rows[]". A list is read by its first row.
     *
     * @return list<string>
     */
    private function shape(mixed $value, string $at = '', int $depth = 0): array
    {
        if (! is_array($value) || $depth > 3) {
            return [];
        }
        if (array_is_list($value)) {
            return $value === [] ? [] : $this->shape($value[0], $at.'[]', $depth);
        }
        $paths = [];
        foreach ($value as $key => $inner) {
            $path = ($at === '' ? '' : $at.'.').$key;
            $paths = [...$paths, $path, ...$this->shape($inner, $path, $depth + 1)];
        }

        return $paths;
    }
}
