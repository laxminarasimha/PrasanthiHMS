<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\PatientHealthItem;
use App\Models\User;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Database\Events\TransactionBeginning;
use Illuminate\Database\Events\TransactionCommitted;
use Illuminate\Database\Events\TransactionRolledBack;
use Illuminate\Database\Query\Builder;
use Illuminate\Database\Query\Grammars\SQLiteGrammar;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Testing\TestResponse;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The diabetic chart on the ward: a sugar round (the meter's number, or its HI or LO, and a urine strip's sugar and
 * ketones) saved with the insulin given for it, or not at all; the insulin recorded by the same writer as any dose,
 * every check kept, the order rows held first; never an amount, a scale or a drip offered by the system; and the
 * diabetes chosen with "Use" from the health summary, kept as a pointer and read live. Made-up staff, patients,
 * conditions and medicines throughout. A TDS order's times are 6 AM, 2 PM and 10 PM.
 */
class IpdSugarRoundTest extends TestCase
{
    use RefreshDatabase;

    private const ORDER_HELD = '#^select .+ from "admission_orders" where "id" in .+ order by "id" asc /\* for update \*/$#';

    private User $doctor;

    private User $nurse;

    private Admission $case;

    private string $url;

    private int $base;

    private bool $recording = false;

    private bool $inStep = false;

    /** @var list<list<string>> */
    private array $steps = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 05:00');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse A']);
        Sanctum::actingAs($this->nurse);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '4', 'daily_charge' => 800]);
        $id = $this->postJson('/api/ipd/admissions', ['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-28 08:00', 'reason' => 'High sugars'])->assertCreated()->json('id');
        $this->case = Admission::findOrFail($id);
        $this->url = "/api/ipd/admissions/{$id}/chart";

        $db = DB::connection();
        $db->setQueryGrammar(new class($db) extends SQLiteGrammar
        {
            protected function compileLock(Builder $query, $value)
            {
                return is_bool($value) ? '/* '.($value ? 'for update' : 'lock in share mode').' */' : parent::compileLock($query, $value);
            }
        });
        $this->base = DB::transactionLevel();
        Event::listen(TransactionBeginning::class, function (TransactionBeginning $event) {
            if ($this->recording && $event->connection->transactionLevel() === $this->base + 1) {
                $this->steps[] = [];
                $this->inStep = true;
            }
        });
        Event::listen([TransactionCommitted::class, TransactionRolledBack::class], function ($event) {
            if ($event->connection->transactionLevel() === $this->base) {
                $this->inStep = false;
            }
        });
        DB::listen(function (QueryExecuted $query) {
            if ($this->recording && $this->inStep) {
                $this->steps[array_key_last($this->steps)][] = $query->sql;
            }
        });
    }

    private function write(array $body): int
    {
        Sanctum::actingAs($this->doctor);
        $id = (int) collect($this->postJson("{$this->url}/orders", $body + ['kind' => 'medicine', 'title' => 'Inj Sample insulin', 'route' => 'SC'])->assertCreated()->json('orders'))->max('id');
        Sanctum::actingAs($this->nurse);

        return $id;
    }

    /** A sliding scale written as a timed order whose dose is decided at each time, marked insulin. */
    private function scale(array $more = []): int
    {
        return $this->write($more + ['frequency' => 'TDS', 'slots' => ['06:00', '14:00', '22:00'], 'prn' => false, 'stat' => false, 'dose_each_time' => true, 'insulin' => true, 'instructions' => 'Sample scale: 151-200 4 units, 201-250 6 units']);
    }

    private function round(array $body): TestResponse
    {
        return $this->postJson("{$this->url}/sugar", $body);
    }

    public function test_a_reading_alone_a_urine_check_alone_and_a_meters_hi_or_lo_are_saved_as_the_meter_and_strip_read(): void
    {
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 286])->assertCreated();
        $this->round(['urine_sugar' => '++', 'urine_ketones' => 'Trace', 'notes' => 'Sample: strip read at the bedside'])->assertCreated();
        $this->round(['blood_sugar_mark' => 'HI', 'recorded_at' => '2026-11-29 03:00'])->assertCreated();
        $rows = AdmissionVital::orderBy('id')->get();
        $this->assertSame([[286, null, null, null, '2026-11-29 06:10'], [null, null, '++', 'Trace', '2026-11-29 06:10'], [null, 'HI', null, null, '2026-11-29 03:00']], $rows->map(fn (AdmissionVital $v) => [$v->blood_sugar, $v->blood_sugar_mark, $v->urine_sugar, $v->urine_ketones, $v->recorded_at->format('Y-m-d H:i')])->all());
        $this->assertSame([$this->nurse->id], $rows->pluck('recorded_by')->unique()->values()->all());

        // Refused: nothing at all, a number and a mark together, a word the strip does not show, a reading out of range.
        $this->round(['notes' => 'Sample'])->assertStatus(422)->assertJsonPath('errors.blood_sugar.0', 'Enter the sugar reading (or HI or LO), or a urine check.');
        $this->round(['blood_sugar' => 600, 'blood_sugar_mark' => 'HI'])->assertStatus(422)->assertJsonPath('errors.blood_sugar_mark.0', 'Enter the number, or HI or LO as the meter shows it: not both.');
        $this->round(['urine_ketones' => '++++'])->assertStatus(422)->assertJsonPath('errors.urine_ketones.0', 'Choose the ketones as the strip reads.');
        $this->round(['blood_sugar_mark' => 'High'])->assertStatus(422)->assertJsonValidationErrors('blood_sugar_mark');
        $this->round(['blood_sugar' => 5])->assertStatus(422)->assertJsonValidationErrors('blood_sugar');
        $this->round(['blood_sugar' => 150, 'recorded_at' => '2026-11-29 06:20'])->assertStatus(422)->assertJsonPath('errors.recorded_at.0', 'The time cannot be in the future.');
        $this->assertSame(3, AdmissionVital::count());

        // Only those who chart, and only while the patient is admitted.
        Sanctum::actingAs(User::factory()->create(['role' => 'manager']));
        $this->round(['blood_sugar' => 150])->assertForbidden();
    }

    public function test_the_insulin_is_saved_with_its_reading_in_its_time_and_names_it(): void
    {
        $scale = $this->scale();
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 220, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29']])->assertStatus(422)
            ->assertJsonValidationErrors(['insulin.dose_given' => 'Enter the amount given. If this page has no box for it, refresh the page.']);
        $this->assertSame(0, AdmissionVital::count());

        $chart = $this->round(['blood_sugar' => 220, 'urine_ketones' => 'Nil', 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']])->assertCreated()->json();
        $reading = AdmissionVital::firstOrFail();
        $dose = AdmissionDose::firstOrFail();
        $this->assertSame([$reading->id, '6 units', '06:00', '2026-11-29 06:10', $this->nurse->id], [$dose->admission_vital_id, $dose->dose_given, $dose->slot, $dose->given_at->format('Y-m-d H:i'), $dose->given_by]);
        // The chart answers, the dose in its cell, naming the reading it was decided on.
        $cell = collect(collect($chart['mar']['days'])->firstWhere('date', '2026-11-29')['rows'])->firstWhere('order_id', $scale)['cells']['06:00'];
        $this->assertSame(['done', $reading->id], [$cell['state'], $cell['doses'][0]['vital_id']]);

        // A time the order has not got, and an amount written wrongly, keyed under the insulin.
        $this->round(['blood_sugar' => 220, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '10:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']])->assertStatus(422)->assertJsonValidationErrors('insulin.slot');
        $this->round(['blood_sugar' => 220, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '14:00', 'slot_on' => '2026-11-29', 'dose_given' => 'six']])->assertStatus(422)->assertJsonValidationErrors('insulin.dose_given');
        $this->round(['blood_sugar' => 220, 'insulin' => ['order_id' => 999999, 'status' => 'given']])->assertStatus(422)->assertJsonValidationErrors(['insulin.order_id' => 'Choose one of this patient’s medicines.']);
        $this->assertSame([1, 1], [AdmissionVital::count(), AdmissionDose::count()]);
    }

    public function test_a_reading_and_its_insulin_keep_each_their_own_time_as_the_sugar_part_sends_them(): void
    {
        $this->travelTo('2026-11-28 20:00');
        $glargine = $this->write(['title' => 'Inj Sample glargine', 'dose' => '10 units', 'frequency' => 'OD', 'slots' => ['22:00'], 'prn' => false, 'stat' => false, 'insulin' => true]);
        // Entered the next morning: the reading "taken at another time", the insulin "given at" its own time.
        $this->travelTo('2026-11-29 07:30');
        $this->round(['recorded_at' => '2026-11-28 21:55', 'blood_sugar' => 286, 'insulin' => ['order_id' => $glargine, 'status' => 'given', 'remarks' => null, 'slot' => '22:00', 'slot_on' => '2026-11-28', 'given_at' => '2026-11-28 22:05']])->assertCreated();
        $reading = AdmissionVital::firstOrFail();
        $dose = AdmissionDose::firstOrFail();
        $this->assertSame(['2026-11-28 21:55', 286], [$reading->recorded_at->format('Y-m-d H:i'), $reading->blood_sugar]);
        $this->assertSame(['2026-11-28 22:05', '22:00', '2026-11-28', $reading->id], [$dose->given_at->format('Y-m-d H:i'), $dose->slot, $dose->slot_on->format('Y-m-d'), $dose->admission_vital_id]);

        // A reading taken now, sent without a time, is the server's now; the insulin given earlier keeps its time.
        $this->travelTo('2026-11-29 08:40');
        $this->round(['blood_sugar' => 132, 'insulin' => ['order_id' => $glargine, 'status' => 'given', 'remarks' => null, 'slot' => '22:00', 'slot_on' => '2026-11-28', 'given_at' => '2026-11-28 22:10'], 'confirm_repeat' => true])->assertCreated();
        $reading = AdmissionVital::latest('id')->firstOrFail();
        $this->assertSame(['2026-11-29 08:40', '2026-11-28 22:10', $reading->id], [$reading->recorded_at->format('Y-m-d H:i'), AdmissionDose::latest('id')->firstOrFail()->given_at->format('Y-m-d H:i'), AdmissionDose::latest('id')->value('admission_vital_id')]);
    }

    public function test_a_refused_insulin_saves_neither_and_the_reading_is_then_saved_alone_or_with_the_second_dose(): void
    {
        $scale = $this->scale();
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 220, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']])->assertCreated();

        // A second nurse, not knowing: the guard asks, and nothing of her round is kept.
        $this->travelTo('2026-11-29 06:40');
        $second = ['blood_sugar' => 210, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']];
        $this->round($second)->assertStatus(422)->assertJsonPath('errors.confirm_repeat.0', 'The 6 AM dose of 29 Nov was already recorded as given at 6:10 AM by Sample Nurse A. Record another only if a second dose really was given.');
        $this->assertSame([1, 1], [AdmissionVital::count(), AdmissionDose::count()]);
        // "Save the reading only": the reading on its own.
        $this->round(['blood_sugar' => 210])->assertCreated();
        $this->assertSame([2, 1], [AdmissionVital::count(), AdmissionDose::count()]);
        // Or, a second dose really given: both, with confirm_repeat at the top.
        $this->round($second + ['confirm_repeat' => true])->assertCreated();
        $this->assertSame([3, 2], [AdmissionVital::count(), AdmissionDose::count()]);
        $this->assertSame(AdmissionVital::max('id'), AdmissionDose::latest('id')->value('admission_vital_id'));
    }

    public function test_an_as_needed_insulin_says_why_and_the_reading_may_be_tapped_in_as_the_reason(): void
    {
        $sos = $this->write(['frequency' => 'SOS', 'prn' => true, 'slots' => [], 'dose_each_time' => true, 'insulin' => true]);
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 286, 'insulin' => ['order_id' => $sos, 'status' => 'given', 'slot' => 'PRN', 'dose_given' => '8 units']])->assertStatus(422)->assertJsonValidationErrors(['insulin.remarks' => 'Say why it was given.']);
        $this->round(['blood_sugar' => 286, 'insulin' => ['order_id' => $sos, 'status' => 'given', 'slot' => 'PRN', 'dose_given' => '8 units', 'remarks' => 'GRBS 286 mg/dL']])->assertCreated();
        $this->assertSame(['GRBS 286 mg/dL', '8 units', 'PRN'], [AdmissionDose::value('remarks'), AdmissionDose::value('dose_given'), AdmissionDose::value('slot')]);
    }

    public function test_not_needed_is_only_for_a_dose_decided_at_each_time_or_given_as_needed_and_never_for_a_fixed_dose(): void
    {
        $scale = $this->scale();
        $fixed = $this->write(['title' => 'Inj Sample glargine', 'dose' => '10 units', 'frequency' => 'OD', 'slots' => ['22:00'], 'prn' => false, 'stat' => false, 'insulin' => true]);
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 132, 'insulin' => ['order_id' => $scale, 'status' => 'held', 'remarks' => 'Not needed (sugar in range)', 'slot' => '06:00', 'slot_on' => '2026-11-29']])->assertCreated();
        $this->assertSame(['held', 'Not needed (sugar in range)'], [AdmissionDose::value('status'), AdmissionDose::value('remarks')]);

        $this->travelTo('2026-11-29 21:40');
        $refused = 'Not needed (sugar in range) is for an insulin whose dose is decided at each time, or one given as needed. A fixed dose held for a low sugar is "Doctor said hold", with the reading in the note.';
        $this->round(['blood_sugar' => 92, 'insulin' => ['order_id' => $fixed, 'status' => 'held', 'remarks' => 'Not needed (sugar in range)', 'slot' => '22:00', 'slot_on' => '2026-11-29']])->assertStatus(422)->assertJsonValidationErrors(['insulin.remarks' => $refused]);
        // Nor on the medicine chart.
        $this->postJson("{$this->url}/orders/{$fixed}/doses", ['status' => 'held', 'remarks' => 'Not needed (sugar in range)', 'slot' => '22:00', 'slot_on' => '2026-11-29'])->assertStatus(422)->assertJsonPath('errors.remarks.0', $refused);
        $this->round(['blood_sugar' => 92, 'notes' => 'Sample: GRBS 92, held as the doctor said', 'insulin' => ['order_id' => $fixed, 'status' => 'held', 'remarks' => 'Doctor said hold', 'slot' => '22:00', 'slot_on' => '2026-11-29']])->assertCreated();
    }

    public function test_not_needed_is_never_for_a_medicine_the_doctor_marked_not_insulin_nor_an_as_needed_one_not_marked_insulin(): void
    {
        $this->travelTo('2026-11-28 20:00');
        // Heparin by APTT: written as a dose decided at each time, the doctor marking it not insulin.
        $heparin = $this->write(['title' => 'Inj Sample heparin', 'frequency' => 'BD', 'slots' => ['06:00', '18:00'], 'prn' => false, 'stat' => false, 'dose_each_time' => true, 'insulin' => false]);
        // As needed: one marked not insulin, and one written before the mark at a fixed dose.
        $ondansetron = $this->write(['title' => 'Inj Sample ondansetron', 'dose' => '4 mg', 'route' => 'IV', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'insulin' => false]);
        $olderSos = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample older actrapid', 'dose' => '6 units', 'route' => 'SC', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
        // Kept: an older scale with the mark left empty (the owner's answer 6), and an as-needed insulin.
        $olderScale = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample older scale', 'route' => 'SC', 'frequency' => 'BD', 'slots' => ['06:00', '18:00'], 'prn' => false, 'stat' => false, 'dose_each_time' => true, 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
        $aspart = $this->write(['title' => 'Inj Sample aspart', 'dose' => '6 units', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'insulin' => true]);

        $this->travelTo('2026-11-29 06:10');
        $notNeeded = ['status' => 'held', 'remarks' => 'Not needed (sugar in range)'];
        $refused = 'Not needed (sugar in range) is for an insulin whose dose is decided at each time, or one given as needed. A fixed dose held for a low sugar is "Doctor said hold", with the reading in the note.';
        $this->postJson("{$this->url}/orders/{$heparin}/doses", $notNeeded + ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertStatus(422)->assertJsonPath('errors.remarks.0', $refused);
        $this->round(['blood_sugar' => 132, 'insulin' => ['order_id' => $heparin, 'slot' => '06:00', 'slot_on' => '2026-11-29'] + $notNeeded])->assertStatus(422)->assertJsonValidationErrors(['insulin.remarks' => $refused]);
        $this->postJson("{$this->url}/orders/{$ondansetron}/doses", $notNeeded + ['slot' => 'PRN'])->assertStatus(422)->assertJsonPath('errors.remarks.0', $refused);
        $this->postJson("{$this->url}/orders/{$olderSos->id}/doses", $notNeeded + ['slot' => 'PRN'])->assertStatus(422)->assertJsonPath('errors.remarks.0', $refused);
        $this->assertSame([0, 0], [AdmissionDose::count(), AdmissionVital::count()]);

        $this->postJson("{$this->url}/orders/{$olderScale->id}/doses", $notNeeded + ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $this->round(['blood_sugar' => 132, 'insulin' => ['order_id' => $aspart, 'slot' => 'PRN'] + $notNeeded])->assertCreated();
        $this->assertSame([$olderScale->id, $aspart], AdmissionDose::orderBy('id')->pluck('admission_order_id')->all());
    }

    public function test_no_drip_is_started_from_a_sugar_round_and_the_system_never_fills_an_amount(): void
    {
        $drip = $this->write(['title' => 'Inj Sample insulin drip', 'dose' => '50 units in 50 ml', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'drug', 'insulin' => true]);
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 320, 'insulin' => ['order_id' => $drip, 'status' => 'given']])->assertStatus(422)->assertJsonValidationErrors(['insulin.order_id' => 'A drip is started, and its rate changed, on the IV chart: never from a sugar round.']);
        $this->assertSame([0, 0], [AdmissionVital::count(), AdmissionDose::count()]);

        // A dose decided at each time sent with no amount is refused, never filled in from the reading or a last dose.
        $scale = $this->scale();
        $this->round(['blood_sugar' => 320, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29']])->assertStatus(422)->assertJsonValidationErrors('insulin.dose_given');
        $this->assertSame(0, AdmissionDose::count());
    }

    public function test_the_round_holds_the_insulins_orders_before_anything_else_then_writes_the_reading_and_the_dose(): void
    {
        $scale = $this->scale();
        $this->write(['title' => 'Inj Sample insulin', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'dose_each_time' => true]);
        $this->travelTo('2026-11-29 06:10');
        $this->steps = [];
        $this->recording = true;
        $this->round(['blood_sugar' => 220, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']])->assertCreated();
        $this->recording = false;

        $step = collect($this->steps)->first(fn (array $s) => collect($s)->contains(fn (string $sql) => str_starts_with($sql, 'insert into "admission_doses"')));
        $this->assertNotNull($step);
        $this->assertMatchesRegularExpression(self::ORDER_HELD, $step[0]);
        $vitals = collect($step)->search(fn (string $sql) => str_starts_with($sql, 'insert into "admission_vitals"'));
        $dose = collect($step)->search(fn (string $sql) => str_starts_with($sql, 'insert into "admission_doses"'));
        $this->assertTrue($vitals !== false && $vitals < $dose, "The reading is written after the checks and before its dose:\n".implode("\n", $step));
        // Both insulin orders of the same name are held, in id order, in that one statement.
        $this->assertSame(2, AdmissionOrder::where('title', 'Inj Sample insulin')->count());
    }

    public function test_a_dose_recorded_on_the_medicine_chart_holds_its_orders_first_too_insulin_or_any_medicine(): void
    {
        $scale = $this->scale();
        $this->write(['title' => 'Inj Sample insulin', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'dose_each_time' => true]);
        $plain = $this->write(['title' => 'Inj Sample ceftriaxone 1 g', 'dose' => '1 g', 'route' => 'IV', 'frequency' => 'BD', 'slots' => ['06:00', '22:00'], 'prn' => false, 'stat' => false]);
        $this->travelTo('2026-11-29 06:10');
        foreach ([
            [$scale, ['status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']],
            [$plain, ['status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29']],
            [$plain, ['status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'confirm_repeat' => true]],
        ] as [$order, $body]) {
            $this->steps = [];
            $this->recording = true;
            $this->postJson("{$this->url}/orders/{$order}/doses", $body)->assertCreated();
            $this->recording = false;
            $step = collect($this->steps)->first(fn (array $s) => collect($s)->contains(fn (string $sql) => str_starts_with($sql, 'insert into "admission_doses"')));
            $this->assertNotNull($step);
            $this->assertMatchesRegularExpression(self::ORDER_HELD, $step[0], "The dose's step read something before holding the orders:\n".implode("\n", $step));
        }
        // The second dose of the same time was asked about first, holding the same rows: nothing was written then.
        $this->steps = [];
        $this->recording = true;
        $this->postJson("{$this->url}/orders/{$plain}/doses", ['status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29'])->assertStatus(422)->assertJsonValidationErrors('confirm_repeat');
        $this->recording = false;
        $this->assertMatchesRegularExpression(self::ORDER_HELD, $this->steps[0][0]);
        $this->assertSame(3, AdmissionDose::count());
    }

    public function test_the_diabetic_chart_reads_each_reading_with_its_insulin_and_the_insulin_given_on_its_own_never_paired_by_time(): void
    {
        $this->travelTo('2026-11-28 20:00');
        $scale = $this->scale();
        $older = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample older scale', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'dose_each_time' => true, 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
        $drip = $this->write(['title' => 'Inj Sample insulin drip', 'dose' => '50 units in 50 ml', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'drug', 'insulin' => true]);
        $this->travelTo('2026-11-28 21:55');
        $this->round(['blood_sugar' => 240, 'insulin' => ['order_id' => $scale, 'status' => 'given', 'slot' => '22:00', 'slot_on' => '2026-11-28', 'dose_given' => '6 units']])->assertCreated();
        $this->travelTo('2026-11-28 22:30');
        $this->postJson("{$this->url}/orders/{$drip}/doses", ['status' => 'given', 'rate' => '5 ml/hr'])->assertCreated();
        $this->travelTo('2026-11-29 00:30');
        $this->postJson("{$this->url}/doses/".AdmissionDose::where('admission_order_id', $drip)->value('id').'/rate', ['rate' => '3 ml/hr'])->assertOk();
        // Given on the medicine chart, five minutes after a reading: its own row, never paired by time.
        $this->travelTo('2026-11-29 02:00');
        $this->round(['blood_sugar_mark' => 'HI'])->assertCreated();
        $this->travelTo('2026-11-29 02:05');
        $this->postJson("{$this->url}/orders/{$older->id}/doses", ['status' => 'given', 'slot' => 'PRN', 'remarks' => 'GRBS HI', 'dose_given' => '10 units'])->assertCreated();

        $sheet = $this->getJson("{$this->url}/sugar")->assertOk()->json();
        $this->assertSame([true, '2026-11-29 02:05'], [$sheet['open'], $sheet['now']]);
        $this->assertSame(['2026-11-28 21:55', '2026-11-29 02:00', '2026-11-29 02:05'], array_column($sheet['rows'], 'at'));
        [$first, $hi, $own] = $sheet['rows'];
        $this->assertSame([240, null, 'Sample Nurse A', 'insulin', '6 units', null, false], [$first['grbs'], $first['grbs_mark'], $first['by']['name'], $first['insulin'][0]['group'], $first['insulin'][0]['dose_given'], $first['insulin'][0]['dose'], $first['removable']]);
        $this->assertArrayNotHasKey('drips', $first);
        $this->assertSame([null, 'HI', [], true], [$hi['grbs'], $hi['grbs_mark'], $hi['insulin'], $hi['removable']]);
        // The drip running at the HI reading: at the rate it ran then, since its change, never in units.
        $this->assertSame([['Inj Sample insulin drip', '3 ml/hr', '2026-11-29 00:30', 'Sample Nurse A']], array_map(fn (array $d) => [$d['title'], $d['rate'], $d['since'], $d['by']['name']], $hi['drips']));
        $this->assertSame([null, 'not_marked', '10 units', 'GRBS HI'], [$own['vital_id'], $own['insulin'][0]['group'], $own['insulin'][0]['dose_given'], $own['insulin'][0]['remarks']]);
        // By calendar day.
        $this->assertSame(['2026-11-28 21:55'], array_column($this->getJson("{$this->url}/sugar?from=2026-11-28&to=2026-11-28")->json('rows'), 'at'));
        // The drip's bottle is on the IV chart, not here.
        $this->assertNotContains($drip, collect($sheet['rows'])->flatMap(fn (array $r) => array_column($r['insulin'], 'order_id'))->all());
    }

    public function test_the_diabetic_chart_sends_each_insulin_drip_running_now_with_its_rate_and_its_orders_stop(): void
    {
        $this->travelTo('2026-11-28 20:00');
        $drip = $this->write(['title' => 'Inj Sample insulin drip', 'dose' => '50 units in 50 ml', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'drug', 'insulin' => true]);
        // Not insulin drips: a bottle of fluid, and a medicine run in that is not marked insulin.
        $saline = $this->write(['title' => 'IVF Sample NS 500 ml', 'dose' => '500 ml', 'route' => 'IV', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $other = $this->write(['title' => 'Inj Sample pantoprazole drip', 'dose' => '80 mg in 50 ml', 'route' => 'IV', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'drug', 'insulin' => false]);
        $this->assertSame([], $this->getJson("{$this->url}/sugar")->assertOk()->json('running'));

        $this->travelTo('2026-11-28 22:00');
        foreach ([[$drip, '5 ml/hr'], [$saline, '100 ml/hr'], [$other, '10 ml/hr']] as [$order, $rate]) {
            $this->postJson("{$this->url}/orders/{$order}/doses", ['status' => 'given', 'rate' => $rate])->assertCreated();
        }
        $bottle = (int) AdmissionDose::where('admission_order_id', $drip)->value('id');
        $running = fn () => $this->getJson("{$this->url}/sugar")->assertOk()->json('running');
        $this->assertSame([['dose_id' => $bottle, 'order_id' => $drip, 'title' => 'Inj Sample insulin drip', 'rate' => '5 ml/hr', 'since' => '2026-11-28 22:00', 'by' => ['id' => $this->nurse->id, 'name' => 'Sample Nurse A'], 'started_at' => '2026-11-28 22:00', 'stopped_at' => null, 'stopped_by' => null]], $running());

        // Its rate changed by another nurse: the rate it runs at now, since when, and who set it.
        $nurseB = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
        $this->travelTo('2026-11-29 00:30');
        Sanctum::actingAs($nurseB);
        $this->postJson("{$this->url}/doses/{$bottle}/rate", ['rate' => '3 ml/hr'])->assertOk();
        Sanctum::actingAs($this->nurse);
        $now = $running()[0];
        $this->assertSame(['3 ml/hr', '2026-11-29 00:30', 'Sample Nurse B', '2026-11-28 22:00'], [$now['rate'], $now['since'], $now['by']['name'], $now['started_at']]);

        // The doctor stops the order while the bottle runs: said, with who stopped it, until it is recorded as finished.
        $this->travelTo('2026-11-29 03:10');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$drip}/stop")->assertOk();
        Sanctum::actingAs($this->nurse);
        $this->assertSame(['2026-11-29 03:10', ['id' => $this->doctor->id, 'name' => 'Dr Sample Doctor']], [$running()[0]['stopped_at'], $running()[0]['stopped_by']]);
        $this->travelTo('2026-11-29 03:30');
        $this->postJson("{$this->url}/doses/{$bottle}/end")->assertOk();
        $this->assertSame([], $running());
    }

    public function test_a_medicine_recorded_under_another_medicine_is_never_said_to_be_decided_at_each_time(): void
    {
        $this->travelTo('2026-11-28 20:00');
        // Written before the mark: a premixed insulin at a fixed dose, the insulin mark left empty.
        $premix = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample premix', 'dose' => '18 units', 'route' => 'SC', 'frequency' => 'BD', 'slots' => ['06:00', '18:00'], 'prn' => false, 'stat' => false, 'dose_each_time' => false, 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
        // A new order the doctor left unticked for insulin.
        $tablet = $this->write(['title' => 'Tab Sample-glipizide 5 mg', 'dose' => '5 mg', 'route' => 'Oral', 'frequency' => 'OD', 'slots' => ['06:00'], 'prn' => false, 'stat' => false, 'dose_each_time' => false, 'insulin' => false]);
        // Written before the mark with its dose decided at each time: "not marked insulin", as the owner said.
        $older = AdmissionOrder::create(['admission_id' => $this->case->id, 'kind' => 'medicine', 'title' => 'Inj Sample older scale', 'route' => 'SC', 'frequency' => 'TDS', 'slots' => ['06:00', '14:00', '22:00'], 'prn' => false, 'stat' => false, 'dose_each_time' => true, 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
        $this->travelTo('2026-11-29 06:10');
        $this->round(['blood_sugar' => 180, 'insulin' => ['order_id' => $premix->id, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29']])->assertCreated();
        $this->round(['blood_sugar' => 210, 'insulin' => ['order_id' => $tablet, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29']])->assertCreated();
        $this->round(['blood_sugar' => 230, 'insulin' => ['order_id' => $older->id, 'status' => 'given', 'slot' => '06:00', 'slot_on' => '2026-11-29', 'dose_given' => '6 units']])->assertCreated();

        $insulin = collect($this->getJson("{$this->url}/sugar")->assertOk()->json('rows'))->flatMap(fn (array $r) => $r['insulin']);
        $this->assertSame(
            [['Inj Sample premix', 'other', '18 units'], ['Tab Sample-glipizide 5 mg', 'other', '5 mg'], ['Inj Sample older scale', 'not_marked', '6 units']],
            $insulin->map(fn (array $i) => [$i['title'], $i['group'], $i['dose_given'] ?? $i['dose']])->all(),
        );
    }

    public function test_the_diabetes_is_chosen_with_use_kept_as_a_pointer_and_read_live_with_the_regular_medicines(): void
    {
        $patient = $this->case->patient_id;
        $item = fn (array $more) => PatientHealthItem::create($more + ['patient_id' => $patient, 'kind' => 'condition', 'is_active' => true, 'created_by' => $this->doctor->id, 'updated_by' => $this->doctor->id]);
        $foot = $item(['title' => 'Sample diabetic foot ulcer']);
        $diabetes = $item(['title' => 'Type 2 diabetes', 'since' => '2018']);
        $item(['title' => 'Sample hypertension']);
        $item(['title' => 'Sample old asthma', 'is_active' => false]);
        $item(['kind' => 'medication', 'title' => 'Tab Sample metformin 500mg', 'detail' => '1-0-1 after food']);
        $stranger = PatientHealthItem::create(['patient_id' => Patient::factory()->create()->id, 'kind' => 'condition', 'title' => 'Type 1 diabetes', 'is_active' => true]);

        $sheet = $this->getJson("{$this->url}/sugar")->assertOk()->json();
        // Nothing is chosen for the nurse; the conditions naming diabetes come first.
        $this->assertNull($sheet['dm']['since']);
        $this->assertSame(['Sample diabetic foot ulcer', 'Type 2 diabetes', 'Sample hypertension'], array_column($sheet['dm']['conditions'], 'title'));
        $this->assertSame([true, true, false], array_column($sheet['dm']['conditions'], 'names_diabetes'));
        $this->assertSame([['Tab Sample metformin 500mg', '1-0-1 after food', 'Dr Sample Doctor']], array_map(fn (array $h) => [$h['title'], $h['detail'], $h['changed_by']], $sheet['dm']['home']));

        $this->putJson("{$this->url}/sugar/dm", ['item_id' => $stranger->id])->assertStatus(422)->assertJsonPath('errors.item_id.0', 'Choose one of the patient’s ongoing conditions on the health summary.');
        $this->putJson("{$this->url}/sugar/dm", ['item_id' => $diabetes->id])->assertOk()->assertJsonPath('dm.since.title', 'Type 2 diabetes')->assertJsonPath('dm.since.since', '2018');
        $this->assertSame($diabetes->id, $this->case->fresh()->dm_item_id);
        // A pointer, read live: a change on the health summary shows at once.
        $diabetes->update(['since' => '2017']);
        $this->assertSame('2017', $this->getJson("{$this->url}/sugar")->json('dm.since.since'));
        // Gone or no longer active: read as none chosen.
        $diabetes->update(['is_active' => false]);
        $this->assertNull($this->getJson("{$this->url}/sugar")->json('dm.since'));
        $this->putJson("{$this->url}/sugar/dm", ['item_id' => $foot->id])->assertOk();
        $this->putJson("{$this->url}/sugar/dm", ['item_id' => null])->assertOk()->assertJsonPath('dm.since', null);
        $this->putJson("{$this->url}/sugar/dm", [])->assertStatus(422)->assertJsonValidationErrors('item_id');

        // A login that may not read the health summary sees no block and may not choose; nor may the desk.
        $chartOnly = User::factory()->create(['role' => 'nurse', 'permissions' => ['canConsult' => false, 'canViewClinical' => false]]);
        Sanctum::actingAs($chartOnly);
        $this->assertNull($this->getJson("{$this->url}/sugar")->assertOk()->json('dm'));
        $this->putJson("{$this->url}/sugar/dm", ['item_id' => $foot->id])->assertForbidden();
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("{$this->url}/sugar")->assertForbidden();
    }
}
