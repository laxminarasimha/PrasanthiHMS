<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use App\Support\StaySummary;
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
 * The IV chart on the ward: an order the doctor marks as given as an infusion, its bottles started with their rate,
 * finished with the volume that went in and offered to the intake (never added by itself), a rate changed on the
 * running bottle, an end taken back by who recorded it, a bottle still running after its order was stopped, and the
 * rows the IV sheet reads. Every step that writes a bottle holds its order row, then the bottle, before anything else.
 * Made-up staff, patients and fluids throughout. A TDS order's times are 6 AM, 2 PM and 10 PM.
 */
class IpdInfusionTest extends TestCase
{
    use RefreshDatabase;

    /** An order row held: MySQL's "for update", marked in the statement here because SQLite has no row locks. */
    private const ORDER_HELD = '#^select .+ from "admission_orders" where .+ /\* for update \*/$#';

    private const DOSE_HELD = '#^select .+ from "admission_doses" where .+ /\* for update \*/$#';

    private User $doctor;

    private User $nurse;

    private User $other;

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
        $this->other = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse B']);
        Sanctum::actingAs($this->nurse);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800]);
        $id = $this->postJson('/api/ipd/admissions', ['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-28 08:00', 'reason' => 'Dehydration'])->assertCreated()->json('id');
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

    /** The doctor writes an order; the new order's id. */
    private function write(array $body, ?User $as = null): int
    {
        Sanctum::actingAs($as ?? $this->doctor);
        $id = (int) collect($this->postJson("{$this->url}/orders", $body + ['kind' => 'medicine', 'title' => 'IVF Sample NS 500 ml', 'dose' => '500 ml', 'route' => 'IV'])->assertCreated()->json('orders'))->max('id');
        Sanctum::actingAs($this->nurse);

        return $id;
    }

    private function tds(array $more = []): int
    {
        return $this->write($more + ['frequency' => 'TDS', 'slots' => ['06:00', '14:00', '22:00'], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
    }

    private function start(int $order, array $body, ?User $as = null): TestResponse
    {
        Sanctum::actingAs($as ?? $this->nurse);

        return $this->postJson("{$this->url}/orders/{$order}/doses", $body + ['status' => 'given']);
    }

    private function bottleOf(int $order): AdmissionDose
    {
        return AdmissionDose::where('admission_order_id', $order)->latest('id')->firstOrFail();
    }

    /** The statements of each database step the request ran, in order. */
    private function stepsOf(callable $send): TestResponse
    {
        $this->steps = [];
        $this->recording = true;
        try {
            return $send();
        } finally {
            $this->recording = false;
        }
    }

    // ---- The order (owner answers 6 and 7) ----

    public function test_the_doctor_marks_an_order_given_as_an_infusion_and_insulin_never_guessed_from_its_name(): void
    {
        Sanctum::actingAs($this->doctor);
        $post = fn (array $body) => $this->postJson("{$this->url}/orders", $body + ['kind' => 'medicine', 'title' => 'Sample order', 'frequency' => 'SOS', 'prn' => true, 'slots' => []]);

        $fluid = AdmissionOrder::findOrFail(collect($post(['infusion' => 'fluid'])->assertCreated()->json('orders'))->max('id'));
        $drip = AdmissionOrder::findOrFail(collect($post(['title' => 'Inj Sample insulin drip', 'dose' => '50 units in 50 ml', 'infusion' => 'drug', 'insulin' => true])->assertCreated()->json('orders'))->max('id'));
        $plain = AdmissionOrder::findOrFail(collect($post(['title' => 'IVF Sample NS 500 ml'])->assertCreated()->json('orders'))->max('id'));
        $no = AdmissionOrder::findOrFail(collect($post(['title' => 'Inj Sample heparin', 'insulin' => false])->assertCreated()->json('orders'))->max('id'));
        $this->assertSame([['fluid', null], ['drug', true], [null, null], [null, false]], array_map(fn (AdmissionOrder $o) => [$o->infusion, $o->insulin], [$fluid, $drip, $plain, $no]));

        // The medicine chart says how each was marked.
        $orders = collect($this->getJson($this->url)->json('mar.orders'))->keyBy('id');
        $this->assertSame([['fluid', null], ['drug', true], [null, null], [null, false]], array_map(fn (AdmissionOrder $o) => [$orders[$o->id]['infusion'], $orders[$o->id]['insulin']], [$fluid, $drip, $plain, $no]));

        // Refused: on an instruction; with a dose decided at each time; insulin in a bottle of IV fluid; a mark not known.
        $instruction = fn (array $body) => $this->postJson("{$this->url}/orders", $body + ['kind' => 'instruction', 'title' => 'Sample: keep the drip site clean']);
        $instruction(['infusion' => 'fluid'])->assertStatus(422)->assertJsonPath('errors.infusion.0', 'Only a medicine is given as an infusion.');
        $instruction(['insulin' => true])->assertStatus(422)->assertJsonPath('errors.insulin.0', 'Only a medicine is marked insulin.');
        $instruction([])->assertCreated();
        $this->assertSame([null, null], [AdmissionOrder::where('kind', 'instruction')->value('infusion'), AdmissionOrder::where('kind', 'instruction')->value('insulin')]);
        $post(['infusion' => 'drug', 'dose_each_time' => true])->assertStatus(422)->assertJsonValidationErrors('infusion');
        $post(['infusion' => 'fluid', 'insulin' => true])->assertStatus(422)->assertJsonPath('errors.insulin.0', 'An insulin drip is given as a medicine run in: choose that, with its strength in Dose (for example 50 units in 50 ml).');
        $post(['infusion' => 'push'])->assertStatus(422)->assertJsonPath('errors.infusion.0', 'Choose IV fluid, or a medicine run in.');

        // A telephone order may be an infusion, written down by the nurse.
        $to = $this->write(['frequency' => 'SOS', 'prn' => true, 'slots' => [], 'infusion' => 'fluid', 'telephone_doctor_id' => $this->doctor->id], $this->nurse);
        $this->assertSame(['fluid', $this->doctor->id], [AdmissionOrder::find($to)->infusion, AdmissionOrder::find($to)->telephone_doctor_id]);
    }

    // ---- Starting a bottle ----

    public function test_a_bottle_is_started_in_its_time_with_its_rate_as_set_and_never_one_worked_out(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->assertSame(['100 ml/hr', null, '06:00'], [$bottle->rate, $bottle->ended_at, $bottle->slot]);

        // The rate is a number and its unit, only on a bottle started; and none is ever filled in.
        $plain = $this->write(['title' => 'Inj Sample 1g', 'frequency' => 'SOS', 'prn' => true, 'slots' => []]);
        foreach (['100', '100 ml', 'fast', '0 ml/hr', '100 units/hr'] as $wrong) {
            $this->start($order, ['slot' => '14:00', 'slot_on' => '2026-11-29', 'rate' => $wrong, 'confirm_repeat' => true])->assertStatus(422)->assertJsonPath('errors.rate.0', 'Write the rate as a number and ml/hr or drops/min, for example 100 ml/hr.');
        }
        $this->start($plain, ['remarks' => 'Fever', 'slot' => 'PRN', 'rate' => '100 ml/hr'])->assertStatus(422)->assertJsonPath('errors.rate.0', 'A rate is written only when a bottle of an order given as an infusion is started.');
        $this->start($order, ['status' => 'held', 'remarks' => 'Nil by mouth', 'slot' => '14:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertStatus(422)->assertJsonValidationErrors('rate');
        $this->assertSame(1, AdmissionDose::count());
        // drops/min is taken too.
        $this->travelTo('2026-11-29 14:00');
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$this->url}/doses/{$bottle->id}/end")->assertOk();
        $this->start($order, ['slot' => '14:00', 'slot_on' => '2026-11-29', 'rate' => '20 drops/min'])->assertCreated();
        $this->assertSame('20 drops/min', $this->bottleOf($order)->rate);
    }

    public function test_a_medicine_run_in_may_be_given_and_finished_in_one_entry(): void
    {
        $drug = $this->write(['title' => 'Inj Sample paracetamol 1 g in 100 ml', 'dose' => '1 g', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'infusion' => 'drug']);
        $fluid = $this->tds();
        $this->travelTo('2026-11-29 10:40');
        $this->start($drug, ['slot' => 'PRN', 'remarks' => 'Fever 101', 'given_at' => '2026-11-29 10:00', 'ended_at' => '2026-11-29 10:30'])->assertCreated();
        $run = $this->bottleOf($drug);
        $this->assertSame(['2026-11-29 10:30', $this->nurse->id, '2026-11-29 10:40'], [$run->ended_at->format('Y-m-d H:i'), $run->ended_by, $run->ended_entered_at->format('Y-m-d H:i')]);

        $this->start($drug, ['slot' => 'PRN', 'remarks' => 'Fever 101', 'given_at' => '2026-11-29 10:35', 'ended_at' => '2026-11-29 10:20', 'confirm_repeat' => true])->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'It cannot have finished before it was started at 10:35 AM.');
        $this->start($fluid, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 06:05', 'ended_at' => '2026-11-29 10:30'])->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'A bottle of fluid is ended with Finished once it has run.');
        $this->start($drug, ['slot' => 'PRN', 'remarks' => 'Fever', 'ended_at' => '2026-11-29 11:30', 'confirm_repeat' => true])->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'The time cannot be in the future.');
    }

    public function test_a_second_bottle_while_one_runs_is_asked_in_words_for_a_bottle_and_saved_once_confirmed_the_older_pages_way_too(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();

        // At 1:30 PM the 2 PM is held while the 6 AM bottle runs; a tab not refreshed posts a start for it anyway.
        $this->travelTo('2026-11-29 13:30');
        $this->start($order, ['slot' => '14:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 13:25'], $this->other)->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'A bottle of IVF Sample NS 500 ml is still recorded as running since 6:05 AM (started by Sample Nurse A): record Finished for it first, or record this one only if a second line was really started.')
            ->assertJsonMissingValidationErrors('given_at');
        // The same fluid under another order, too.
        $again = $this->write(['frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $this->start($again, ['given_at' => '2026-11-29 13:25'])->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'A bottle of IVF Sample NS 500 ml under IVF Sample NS 500 ml is still recorded as running since 6:05 AM (started by Sample Nurse A): record Finished for it first, or record this one only if a second line was really started.');
        // Confirmed as a second line, as a Stage 2 page confirms: saved, and two bottles run.
        $this->start($order, ['slot' => '14:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 13:25', 'confirm_repeat' => true], $this->other)->assertCreated();
        $this->assertSame(2, AdmissionDose::where('admission_order_id', $order)->whereNull('ended_at')->count());
    }

    public function test_a_replaced_bag_is_finished_first_then_started_in_the_same_time_as_its_replacement(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated();
        $first = $this->bottleOf($order);
        $this->travelTo('2026-11-29 10:30');
        $this->postJson("{$this->url}/doses/{$first->id}/end", ['volume_ml' => 300])->assertOk();

        // The leaking bag replaced at 10:35: asked in words for a bag, never filed as "given early" for 2 PM.
        $this->travelTo('2026-11-29 10:35');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertStatus(422)
            ->assertJsonPath('errors.confirm_repeat.0', 'A bottle for 6 AM ran 6:05 AM to 10:30 AM. Record this one as its replacement?');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'confirm_repeat' => true])->assertCreated();
        $replacement = $this->bottleOf($order);
        $this->assertSame(['06:00', '2026-11-29'], [$replacement->slot, $replacement->slot_on->toDateString()]);
        // The 2 PM is held by the replacement while it runs.
        $two = collect(collect($this->getJson($this->url)->json('mar.days'))->firstWhere('date', '2026-11-29')['rows'])->firstWhere('order_id', $order)['cells']['14:00'];
        $this->assertSame(['covered', true, $replacement->id], [$two['state'], $two['running'], $two['covered_by']['dose_id']]);
    }

    // ---- Finished ----

    public function test_finished_records_the_end_and_the_volume_and_adds_it_to_the_intake_only_when_asked(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);

        $this->travelTo('2026-11-29 11:00');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['to_intake' => true])->assertStatus(422)->assertJsonPath('errors.volume_ml.0', 'Enter the volume that went in, to add it to the intake.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 06:00'])->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'It cannot have finished before it was started at 6:05 AM.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 11:20'])->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'The time cannot be in the future.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['volume_ml' => 0])->assertStatus(422)->assertJsonValidationErrors('volume_ml');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['kind' => 'Oral', 'volume_ml' => 500, 'to_intake' => true])->assertStatus(422)->assertJsonValidationErrors('kind');

        // Left as offered: the end, no volume, nothing on the intake.
        $chart = $this->postJson("{$this->url}/doses/{$bottle->id}/end")->assertOk()->json();
        $bottle->refresh();
        $this->assertSame(['2026-11-29 11:00', $this->nurse->id, null, 0], [$bottle->ended_at->format('Y-m-d H:i'), $bottle->ended_by, $bottle->volume_ml, AdmissionFluid::count()]);
        $this->assertSame('2026-11-29 11:00', collect($chart['orders'])->firstWhere('id', $order)['doses'][0]['ended_at']);
        $this->postJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'This bottle’s end was already recorded at 11:00 AM by Sample Nurse A.');

        // A blood bag finished with its volume, added to the intake as blood at the time it finished.
        $blood = $this->write(['title' => 'Sample packed red cells 1 unit', 'dose' => '350 ml', 'frequency' => 'STAT', 'stat' => true, 'slots' => [], 'prn' => false, 'infusion' => 'fluid']);
        $this->start($blood, ['slot' => 'STAT'])->assertCreated();
        $bag = $this->bottleOf($blood);
        $this->travelTo('2026-11-29 14:00');
        $this->postJson("{$this->url}/doses/{$bag->id}/end", ['ended_at' => '2026-11-29 13:45', 'volume_ml' => 350, 'to_intake' => true, 'kind' => 'Blood'])->assertOk();
        $intake = AdmissionFluid::where('admission_dose_id', $bag->id)->firstOrFail();
        $this->assertSame(['in', 'Blood', 350, '2026-11-29 13:45', $this->nurse->id], [$intake->direction, $intake->kind, $intake->amount_ml, $intake->recorded_at->format('Y-m-d H:i'), $intake->recorded_by]);
        $this->assertSame(350, $bag->fresh()->volume_ml);
    }

    public function test_a_bottle_goes_on_the_intake_once_however_its_posts_cross(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        // An intake row already pointing at the bottle (another tap's, committed first): the unique key refuses the
        // second, and the end goes with it, so nothing half-done is kept.
        AdmissionFluid::create(['admission_id' => $this->case->id, 'recorded_at' => '2026-11-29 08:00', 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500, 'admission_dose_id' => $bottle->id]);
        $this->travelTo('2026-11-29 11:00');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['volume_ml' => 500, 'to_intake' => true])->assertStatus(422)->assertJsonPath('errors.to_intake.0', 'Already on the intake.');
        $this->assertNull($bottle->fresh()->ended_at);
        $this->assertSame(1, AdmissionFluid::where('admission_dose_id', $bottle->id)->count());
    }

    public function test_a_bottle_running_at_discharge_is_finished_up_to_the_discharge_and_no_later(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->travelTo('2026-11-29 15:00');
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 14:00'])->assertOk();
        Sanctum::actingAs($this->nurse);

        $this->postJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonPath('errors.ended_at.0', 'The patient went home at 29 Nov 2:00 PM: enter the time the bottle finished, up to then.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 14:30'])->assertStatus(422)->assertJsonValidationErrors('ended_at');
        // Nothing else is written on the closed chart: no rate, no new bottle.
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '60 ml/hr'])->assertStatus(422)->assertJsonValidationErrors('admission');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 13:50', 'volume_ml' => 450, 'to_intake' => true])->assertOk();
        $this->assertSame(['2026-11-29 13:50', 450], [$bottle->fresh()->ended_at->format('Y-m-d H:i'), AdmissionFluid::where('admission_dose_id', $bottle->id)->value('amount_ml')]);
    }

    public function test_an_end_is_taken_back_by_who_recorded_it_on_the_day_it_was_entered_while_nothing_of_it_is_on_the_intake(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 22:05');
        $this->start($order, ['slot' => '22:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        // Finished at 11:50 PM, entered at 12:20 AM.
        $this->travelTo('2026-11-30 00:20');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 23:50', 'volume_ml' => 500])->assertOk();

        $this->travelTo('2026-11-30 00:30');
        Sanctum::actingAs($this->other);
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonPath('errors.entry.0', 'An entry can be removed only on the day it was made, by the person who made it.');
        Sanctum::actingAs($this->nurse);
        $lines = AuditLog::count();
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertOk();
        $bottle->refresh();
        $this->assertSame([null, null, null, null], [$bottle->ended_at, $bottle->ended_by, $bottle->ended_entered_at, $bottle->volume_ml]);
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame(['ipd.infusion_end_removed', "IPD {$this->case->ipd_no}: Took back a bottle’s end · IVF Sample NS 500 ml · started 29 Nov 10:05 PM · end 29 Nov 11:50 PM · 500 ml"], [$line->action, $line->summary]);
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This bottle has no end recorded.');

        // Ended again and put on the intake: not taken back until that intake entry is removed.
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 23:50', 'volume_ml' => 500, 'to_intake' => true])->assertOk();
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.');
        // The next day, it stays.
        $this->deleteJson("{$this->url}/fluids/".AdmissionFluid::where('admission_dose_id', $bottle->id)->value('id'))->assertOk();
        $this->travelTo('2026-12-01 08:00');
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonValidationErrors('entry');
    }

    public function test_an_end_put_on_the_intake_after_discharge_is_taken_back_with_that_intake_by_who_entered_both_that_day(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->travelTo('2026-11-29 15:00');
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 14:00'])->assertOk();
        Sanctum::actingAs($this->nurse);
        // Finished at 1:50 PM, 1,500 ml typed for 500, and "Also add to intake".
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 13:50', 'volume_ml' => 1500, 'to_intake' => true])->assertOk();
        $intake = AdmissionFluid::where('admission_dose_id', $bottle->id)->firstOrFail();

        // The IV sheet and the medicine chart offer the end back to who entered it, saying its intake goes with it.
        $cellOf = fn () => collect(collect($this->getJson($this->url)->assertOk()->json('mar.days'))->firstWhere('date', '2026-11-29')['rows'])->firstWhere('order_id', $order)['cells']['06:00']['doses'][0];
        $row = $this->getJson("{$this->url}/iv")->assertOk()->json('rows.0');
        $this->assertSame([true, true], [$row['end_removable'], $row['end_takes_intake'] ?? null]);
        $this->assertSame([true, true], [$cellOf()['end_removable'], $cellOf()['end_takes_intake'] ?? null]);

        // Without the flag, as before: refused. Another nurse, or the next day: refused, and not offered.
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.');
        Sanctum::actingAs($this->other);
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end", ['with_intake' => true])->assertStatus(422)->assertJsonPath('errors.entry.0', 'An entry can be removed only on the day it was made, by the person who made it.');
        $this->assertSame([false, false], [$this->getJson("{$this->url}/iv")->json('rows.0.end_removable'), $this->getJson("{$this->url}/iv")->json('rows.0.end_takes_intake')]);
        $this->assertSame([false, false], [$cellOf()['end_removable'], $cellOf()['end_takes_intake'] ?? null]);
        Sanctum::actingAs($this->nurse);
        $this->travelTo('2026-11-30 08:00');
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end", ['with_intake' => true])->assertStatus(422)->assertJsonValidationErrors('entry');
        $this->assertSame([false, false], [$this->getJson("{$this->url}/iv")->json('rows.0.end_removable'), $this->getJson("{$this->url}/iv")->json('rows.0.end_takes_intake')]);
        $this->assertNotNull($bottle->fresh()->ended_at);

        // That day, with the flag: the end and its intake go together, in one step that holds the order, then the bottle.
        $this->travelTo('2026-11-29 15:30');
        $lines = AuditLog::count();
        $this->stepsOf(fn () => $this->deleteJson("{$this->url}/doses/{$bottle->id}/end", ['with_intake' => true])->assertOk());
        $step = collect($this->steps)->first(fn (array $s) => preg_match('#"admission_(doses|fluids)"#', implode(' ', $s)) === 1);
        $this->assertMatchesRegularExpression(self::ORDER_HELD, $step[0]);
        $this->assertMatchesRegularExpression(self::DOSE_HELD, $step[1]);
        $bottle->refresh();
        $this->assertSame([null, null, null, null], [$bottle->ended_at, $bottle->ended_by, $bottle->ended_entered_at, $bottle->volume_ml]);
        $this->assertSame([0, null], [AdmissionFluid::where('admission_dose_id', $bottle->id)->count(), AdmissionFluid::find($intake->id)]);
        $this->assertSame(1, AuditLog::count() - $lines);
        $line = AuditLog::latest('id')->first();
        $this->assertSame(
            ['ipd.infusion_end_removed', "IPD {$this->case->ipd_no}: Took back a bottle’s end · IVF Sample NS 500 ml · started 29 Nov 6:05 AM · end 29 Nov 1:50 PM · 1500 ml · with its intake entry, IV fluid 1500 ml"],
            [$line->action, $line->summary],
        );
        // Finished again with the volume that went in, up to the discharge.
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 13:50', 'volume_ml' => 500, 'to_intake' => true])->assertOk();
        $this->assertSame(500, AdmissionFluid::where('admission_dose_id', $bottle->id)->value('amount_ml'));
    }

    public function test_an_intake_entry_another_nurse_made_from_the_bottle_keeps_the_end_with_it(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->travelTo('2026-11-29 11:00');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['volume_ml' => 500])->assertOk();
        Sanctum::actingAs($this->other);
        $this->postJson("{$this->url}/doses/{$bottle->id}/intake")->assertOk();

        Sanctum::actingAs($this->nurse);
        $row = $this->getJson("{$this->url}/iv")->assertOk()->json('rows.0');
        $this->assertSame([false, false], [$row['end_removable'], $row['end_takes_intake'] ?? null]);
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/end", ['with_intake' => true])->assertStatus(422)->assertJsonPath('errors.entry.0', 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.');
        $this->assertSame([true, 1], [$bottle->fresh()->ended_at !== null, AdmissionFluid::where('admission_dose_id', $bottle->id)->count()]);
    }

    public function test_a_finished_bottle_is_added_to_the_intake_later_once_with_one_volume(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $first = $this->bottleOf($order);
        $this->postJson("{$this->url}/doses/{$first->id}/intake", ['volume_ml' => 500])->assertStatus(422)->assertJsonPath('errors.to_intake.0', 'Record Finished first: a bottle goes on the intake once it has finished.');
        $this->travelTo('2026-11-29 11:00');
        $this->postJson("{$this->url}/doses/{$first->id}/end", ['volume_ml' => 500])->assertOk();

        // The volume Finished recorded, and no other.
        $this->postJson("{$this->url}/doses/{$first->id}/intake", ['volume_ml' => 450])->assertStatus(422)->assertJsonPath('errors.volume_ml.0', 'Finished recorded 500 ml for this bottle: add that, or take the end back and record it again.');
        $this->postJson("{$this->url}/doses/{$first->id}/intake")->assertOk();
        $this->assertSame([500, '2026-11-29 11:00'], [AdmissionFluid::where('admission_dose_id', $first->id)->value('amount_ml'), AdmissionFluid::where('admission_dose_id', $first->id)->first()->recorded_at->format('Y-m-d H:i')]);
        $this->postJson("{$this->url}/doses/{$first->id}/intake")->assertStatus(422)->assertJsonPath('errors.to_intake.0', 'Already on the intake.');

        // Finished with no volume: the volume sent is kept on the bottle too, so the two charts never differ.
        $this->start($order, ['slot' => '14:00', 'slot_on' => '2026-11-29', 'given_at' => '2026-11-29 11:05'])->assertCreated();
        $second = $this->bottleOf($order);
        $this->travelTo('2026-11-29 16:00');
        $this->postJson("{$this->url}/doses/{$second->id}/end")->assertOk();
        $this->postJson("{$this->url}/doses/{$second->id}/intake")->assertStatus(422)->assertJsonPath('errors.volume_ml.0', 'Enter the volume that went in.');
        $this->postJson("{$this->url}/doses/{$second->id}/intake", ['volume_ml' => 480])->assertOk();
        $this->assertSame([480, 480], [$second->fresh()->volume_ml, AdmissionFluid::where('admission_dose_id', $second->id)->value('amount_ml')]);

        // On a closed case, only a bottle that ended by the discharge.
        $this->travelTo('2026-11-29 19:05');
        $this->start($order, ['slot' => '22:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $third = $this->bottleOf($order);
        $this->travelTo('2026-11-29 20:00');
        $this->postJson("{$this->url}/doses/{$third->id}/end", ['volume_ml' => 200])->assertOk();
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 19:30'])->assertOk();
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$this->url}/doses/{$third->id}/intake")->assertStatus(422)->assertJsonPath('errors.to_intake.0', 'This patient has gone home, and this bottle finished after that: it is not added to the intake here.');
    }

    // ---- Rate changes ----

    public function test_a_rate_change_is_an_entry_on_the_running_bottle_removed_only_by_its_maker_that_day(): void
    {
        $order = $this->tds();
        $plain = $this->write(['title' => 'Inj Sample 1g', 'frequency' => 'SOS', 'prn' => true, 'slots' => []]);
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->start($plain, ['slot' => 'PRN', 'remarks' => 'Pain'])->assertCreated();
        $push = $this->bottleOf($plain);

        $this->travelTo('2026-11-29 11:00');
        $this->postJson("{$this->url}/doses/{$push->id}/rate", ['rate' => '60 ml/hr'])->assertStatus(422)->assertJsonPath('errors.entry.0', 'Only a bottle started of an order given as an infusion has an end, a rate or an intake.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => 'slower'])->assertStatus(422)->assertJsonPath('errors.rate.0', 'Write the rate as a number and ml/hr or drops/min, for example 100 ml/hr.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '60 ml/hr', 'changed_at' => '2026-11-29 06:00'])->assertStatus(422)->assertJsonPath('errors.changed_at.0', 'The rate cannot have changed before the bottle was started at 6:05 AM.');
        $chart = $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '60 ml/hr'])->assertOk()->json();
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '80 ml/hr', 'changed_at' => '2026-11-29 10:00'])->assertStatus(422)->assertJsonPath('errors.changed_at.0', 'The rate was last changed at 11:00 AM: enter a time after that.');
        $entry = AdmissionDoseRate::firstOrFail();
        $this->assertSame(['60 ml/hr', '2026-11-29 11:00', $this->nurse->id], [$entry->rate, $entry->changed_at->format('Y-m-d H:i'), $entry->changed_by]);
        // The chart's entry for the bottle carries it; nothing is worked out from it.
        $cell = collect(collect($chart['mar']['days'])->firstWhere('date', '2026-11-29')['rows'])->firstWhere('order_id', $order)['cells']['06:00'];
        $this->assertSame([['id' => $entry->id, 'at' => '2026-11-29 11:00', 'rate' => '60 ml/hr', 'by' => ['id' => $this->nurse->id, 'name' => 'Sample Nurse A'], 'removable' => true]], $cell['doses'][0]['rates']);
        $this->assertSame('100 ml/hr', $cell['doses'][0]['rate']);

        // Removed by another: refused. By its maker: gone, with its own line; asked again, it says so.
        Sanctum::actingAs($this->other);
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/rates/{$entry->id}")->assertStatus(422)->assertJsonValidationErrors('entry');
        Sanctum::actingAs($this->nurse);
        $lines = AuditLog::count();
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/rates/{$entry->id}")->assertOk();
        $this->assertSame([0, 1, 'ipd.rate_removed'], [AdmissionDoseRate::count(), AuditLog::count() - $lines, AuditLog::latest('id')->value('action')]);
        $this->assertSame("IPD {$this->case->ipd_no}: Removed an infusion rate change · IVF Sample NS 500 ml · 60 ml/hr from 29 Nov 11:00 AM", AuditLog::latest('id')->value('summary'));
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/rates/{$entry->id}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This rate change was already removed.');

        // Once the bottle has ended, its rates stay as recorded.
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '40 ml/hr'])->assertOk();
        $this->postJson("{$this->url}/doses/{$bottle->id}/end")->assertOk();
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '20 ml/hr'])->assertStatus(422)->assertJsonPath('errors.rate.0', 'This bottle has finished, so its rate stays as recorded. Start a new bottle at the new rate.');
        $this->deleteJson("{$this->url}/doses/{$bottle->id}/rates/".AdmissionDoseRate::value('id'))->assertStatus(422)->assertJsonPath('errors.entry.0', 'This bottle has finished, so its rate changes stay as recorded.');
    }

    public function test_a_stopped_orders_running_bottle_takes_no_rate_change_after_the_stop_but_one_made_before_it(): void
    {
        $this->travelTo('2026-11-28 21:00');
        $drip = $this->write(['title' => 'Inj Sample insulin drip', 'dose' => '50 units in 50 ml', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'drug', 'insulin' => true]);
        $this->travelTo('2026-11-28 22:00');
        $this->start($drip, ['rate' => '5 ml/hr'])->assertCreated();
        $bottle = $this->bottleOf($drip);
        // The doctor stops the drip at 3:10 AM for a low sugar; the bottle is still recorded as running.
        $this->travelTo('2026-11-29 03:10');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$drip}/stop")->assertOk();
        Sanctum::actingAs($this->nurse);

        $this->travelTo('2026-11-29 03:20');
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '2 ml/hr'])->assertStatus(422)
            ->assertJsonPath('errors.rate.0', 'This order was stopped at 3:10 AM: take the bottle down and record Finished.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '2 ml/hr', 'changed_at' => '2026-11-29 03:15'])->assertStatus(422)->assertJsonValidationErrors('rate');
        $this->assertSame(0, AdmissionDoseRate::count());
        // A change made before the stop and entered late is kept; the bottle is still finished as usual.
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '3 ml/hr', 'changed_at' => '2026-11-29 02:00'])->assertOk();
        $this->assertSame(['3 ml/hr'], AdmissionDoseRate::pluck('rate')->all());
        $this->postJson("{$this->url}/doses/{$bottle->id}/end")->assertOk();
    }

    public function test_finished_is_never_timed_before_the_bottles_last_rate_change(): void
    {
        $order = $this->write(['frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $this->travelTo('2026-11-29 09:00');
        $this->start($order, ['rate' => '100 ml/hr'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->travelTo('2026-11-29 11:00');
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '60 ml/hr'])->assertOk();

        // An end typed before the change already recorded would leave the IV sheet a rate after the end: refused.
        $this->travelTo('2026-11-29 11:30');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 10:30'])->assertStatus(422)
            ->assertJsonPath('errors.ended_at.0', 'The rate was changed at 11:00 AM: it cannot have finished before that.');
        $this->assertNull($bottle->fresh()->ended_at);
        // At the change itself, or after it: recorded.
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 11:00'])->assertOk();
        $this->assertSame('2026-11-29 11:00', $bottle->fresh()->ended_at->format('Y-m-d H:i'));
    }

    public function test_a_closed_cases_bottle_whose_rate_was_changed_after_the_discharge_time_says_the_way_to_finish_it(): void
    {
        $order = $this->write(['frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $this->travelTo('2026-11-29 09:00');
        $this->start($order, ['rate' => '100 ml/hr'])->assertCreated();
        $bottle = $this->bottleOf($order);
        // The rate was changed at 2:30 PM while the patient was in; the discharge, entered at 3 PM, was timed 2:00 PM.
        $this->travelTo('2026-11-29 14:30');
        $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '60 ml/hr'])->assertOk();
        $this->travelTo('2026-11-29 15:00');
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 14:00'])->assertOk();
        Sanctum::actingAs($this->nurse);

        // Whatever time is entered, before the discharge time or after it, the nurse is told the way out.
        $words = 'The rate was changed at 2:30 PM, after the discharge time (2:00 PM): a doctor corrects the discharge time first, then record Finished.';
        foreach ([[], ['ended_at' => '2026-11-29 13:50'], ['ended_at' => '2026-11-29 14:00'], ['ended_at' => '2026-11-29 14:45']] as $sent) {
            $this->postJson("{$this->url}/doses/{$bottle->id}/end", $sent)->assertStatus(422)->assertJsonPath('errors.ended_at.0', $words);
        }
        $this->assertNull($bottle->fresh()->ended_at);

        // Once a doctor has put the discharge time right, Finished is recorded, up to it.
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge-time", ['discharged_at' => '2026-11-29 14:50', 'reason' => 'Sample: left at 2:50 PM'])->assertOk();
        Sanctum::actingAs($this->nurse);
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 14:55'])->assertStatus(422)
            ->assertJsonPath('errors.ended_at.0', 'The patient went home at 29 Nov 2:50 PM: enter the time the bottle finished, up to then.');
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['ended_at' => '2026-11-29 14:45'])->assertOk();
        $this->assertSame('2026-11-29 14:45', $bottle->fresh()->ended_at->format('Y-m-d H:i'));
    }

    // ---- Removals ----

    public function test_a_bottle_on_the_intake_and_a_reading_an_insulin_dose_was_decided_on_are_not_removed_first_and_nothing_once_the_stay_is_closed(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['volume_ml' => 100, 'to_intake' => true])->assertOk();
        $this->deleteJson("{$this->url}/doses/{$bottle->id}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This bottle’s volume is on the intake: remove that intake entry on the TPR and I/O chart first.');
        // The chart says so too.
        $cell = collect(collect($this->getJson($this->url)->json('mar.days'))->firstWhere('date', '2026-11-29')['rows'])->firstWhere('order_id', $order)['cells']['06:00'];
        $this->assertSame([false, false], [$cell['doses'][0]['removable'], $cell['doses'][0]['intake_addable']]);
        $intake = AdmissionFluid::where('admission_dose_id', $bottle->id)->value('id');
        $this->deleteJson("{$this->url}/fluids/{$intake}")->assertOk();
        $this->deleteJson("{$this->url}/doses/{$bottle->id}")->assertOk();

        // A reading an insulin dose names, and one a nursing note with no words posted.
        $insulin = $this->write(['title' => 'Inj Sample insulin', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'insulin' => true]);
        $this->postJson("{$this->url}/sugar", ['blood_sugar' => 286, 'insulin' => ['order_id' => $insulin, 'status' => 'given', 'slot' => 'PRN', 'remarks' => 'GRBS 286 mg/dL']])->assertCreated();
        $reading = AdmissionVital::latest('id')->firstOrFail();
        $this->deleteJson("{$this->url}/vitals/{$reading->id}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'An insulin dose was recorded for this reading: remove the insulin entry first.');
        $round = AdmissionVital::create(['admission_id' => $this->case->id, 'recorded_at' => '2026-11-29 06:00', 'pulse' => 84, 'recorded_by' => $this->nurse->id]);
        AdmissionNote::create(['admission_id' => $this->case->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 06:00', 'body' => null, 'created_by' => $this->nurse->id])->forceFill(['admission_vital_id' => $round->id])->save();
        $this->deleteJson("{$this->url}/vitals/{$round->id}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This round was saved with a nursing note that has no words: delete the note, or add words to it, first.');
        $this->deleteJson("{$this->url}/doses/".AdmissionDose::where('admission_order_id', $insulin)->value('id'))->assertOk();
        $this->deleteJson("{$this->url}/vitals/{$reading->id}")->assertOk();

        // Gone home: an entry made today, by its maker, is no longer taken off the chart.
        $fluid = AdmissionFluid::create(['admission_id' => $this->case->id, 'recorded_at' => '2026-11-29 06:00', 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 300, 'recorded_by' => $this->nurse->id]);
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'confirm_repeat' => true])->assertCreated();
        $late = $this->bottleOf($order);
        Sanctum::actingAs($this->doctor);
        $this->postJson("/api/ipd/admissions/{$this->case->id}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 06:05'])->assertOk();
        Sanctum::actingAs($this->nurse);
        foreach (["doses/{$late->id}", "fluids/{$fluid->id}", "vitals/{$round->id}"] as $entry) {
            $this->deleteJson("{$this->url}/{$entry}")->assertStatus(422)->assertJsonPath('errors.entry.0', 'This patient is no longer admitted, so nothing on the chart can be removed.');
        }
    }

    // ---- Holding the rows ----

    public function test_every_step_that_writes_a_bottle_holds_its_order_row_first_and_then_the_bottle(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $first = fn (array $steps) => array_map(fn (array $s) => $s[0] ?? '', $steps);

        $this->stepsOf(fn () => $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated());
        $this->assertMatchesRegularExpression(self::ORDER_HELD, $first($this->steps)[0]);
        $bottle = $this->bottleOf($order);

        $this->travelTo('2026-11-29 09:00');
        foreach ([
            fn () => $this->postJson("{$this->url}/doses/{$bottle->id}/rate", ['rate' => '60 ml/hr'])->assertOk(),
            fn () => $this->deleteJson("{$this->url}/doses/{$bottle->id}/rates/".AdmissionDoseRate::value('id'))->assertOk(),
            fn () => $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['volume_ml' => 200])->assertOk(),
            fn () => $this->deleteJson("{$this->url}/doses/{$bottle->id}/end")->assertOk(),
            fn () => $this->postJson("{$this->url}/doses/{$bottle->id}/end", ['volume_ml' => 200])->assertOk(),
            fn () => $this->postJson("{$this->url}/doses/{$bottle->id}/intake")->assertOk(),
            fn () => $this->deleteJson("{$this->url}/fluids/".AdmissionFluid::value('id'))->assertOk(),
            fn () => $this->deleteJson("{$this->url}/doses/{$bottle->id}")->assertOk(),
        ] as $i => $send) {
            $this->stepsOf($send);
            $steps = array_values(array_filter($this->steps, fn (array $s) => $s !== [] && preg_match('#"admission_(doses|dose_rates|fluids)"#', implode(' ', $s)) && ! str_starts_with($s[0], 'delete from "admission_fluids"')));
            if ($i === 6) {
                continue;
            }
            $this->assertNotEmpty($steps, "Request {$i} wrote nothing in a step.");
            $this->assertMatchesRegularExpression(self::ORDER_HELD, $steps[0][0], "Request {$i}'s step read something before holding the order:\n".implode("\n", $steps[0]));
            $this->assertMatchesRegularExpression(self::DOSE_HELD, $steps[0][1], "Request {$i}'s step did not hold the bottle second:\n".implode("\n", $steps[0]));
        }
    }

    public function test_a_finished_bottle_put_on_the_intake_between_a_removals_check_and_its_step_is_seen_and_refuses_it(): void
    {
        $order = $this->tds();
        $this->travelTo('2026-11-29 06:05');
        $this->start($order, ['slot' => '06:00', 'slot_on' => '2026-11-29'])->assertCreated();
        $bottle = $this->bottleOf($order);
        // Another nurse presses Finished with "Also add to intake" just after this removal was routed (the dose read by
        // its address), before its step: the step, holding the rows, sees the intake and refuses.
        $done = false;
        DB::listen(function (QueryExecuted $query) use (&$done, $bottle) {
            if (! $done && DB::transactionLevel() === $this->base && (int) ($query->bindings[0] ?? 0) === $bottle->id
                && preg_match('#^select \* from "admission_doses" where "(admission_doses"\.")?id" = \? limit 1$#', $query->sql)) {
                $done = true;
                $bottle->forceFill(['ended_at' => '2026-11-29 06:30', 'ended_by' => $this->other->id, 'ended_entered_at' => now(), 'volume_ml' => 100])->save();
                AdmissionFluid::create(['admission_id' => $this->case->id, 'recorded_at' => '2026-11-29 06:30', 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 100, 'recorded_by' => $this->other->id, 'admission_dose_id' => $bottle->id]);
            }
        });
        $this->deleteJson("{$this->url}/doses/{$bottle->id}")->assertStatus(422)->assertJsonValidationErrors('entry');
        $this->assertTrue($done);
        $this->assertNotNull(AdmissionDose::find($bottle->id));
    }

    // ---- What is read ----

    public function test_the_iv_sheet_lists_every_bottle_with_its_rates_end_volume_and_intake_and_what_may_be_done(): void
    {
        $this->travelTo('2026-11-28 21:00');
        $fluid = $this->tds();
        $drug = $this->write(['title' => 'Inj Sample paracetamol infusion', 'dose' => '1 g in 100 ml', 'frequency' => 'SOS', 'prn' => true, 'slots' => [], 'infusion' => 'drug']);
        $this->write(['title' => 'Inj Sample 1g', 'frequency' => 'SOS', 'prn' => true, 'slots' => []]);
        $this->travelTo('2026-11-28 22:05');
        $this->start($fluid, ['slot' => '22:00', 'slot_on' => '2026-11-28', 'rate' => '100 ml/hr', 'remarks' => 'Left hand cannula'])->assertCreated();
        $this->travelTo('2026-11-29 05:00');
        $this->postJson("{$this->url}/doses/{$this->bottleOf($fluid)->id}/end", ['volume_ml' => 500, 'to_intake' => true])->assertOk();
        $this->travelTo('2026-11-29 06:05');
        $this->start($fluid, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated();
        $this->travelTo('2026-11-29 09:00');
        $this->postJson("{$this->url}/doses/{$this->bottleOf($fluid)->id}/rate", ['rate' => '60 ml/hr'])->assertOk();
        $this->start($drug, ['slot' => 'PRN', 'remarks' => 'Fever', 'given_at' => '2026-11-29 08:00', 'ended_at' => '2026-11-29 08:30'])->assertCreated();
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$drug}/stop")->assertOk();

        Sanctum::actingAs($this->nurse);
        $lines = AuditLog::count();
        $sheet = $this->getJson("{$this->url}/iv")->assertOk()->json();
        $this->assertSame($lines, AuditLog::count());
        $this->assertSame([true, '2026-11-29 09:00'], [$sheet['open'], $sheet['now']]);
        $this->assertSame(['2026-11-28 22:05', '2026-11-29 06:05', '2026-11-29 08:00'], array_column($sheet['rows'], 'started_at'));
        [$night, $morning, $run] = $sheet['rows'];
        $this->assertSame(['fluid', 'IVF Sample NS 500 ml', '500 ml', 'Left hand cannula', '100 ml/hr', '2026-11-29 05:00', 500, 'Sample Nurse A'], [$night['side'], $night['title'], $night['dose'], $night['remarks'], $night['rate'], $night['ended_at'], $night['volume_ml'], $night['ended_by']['name']]);
        $this->assertNotNull($night['intake_id']);
        // Ended and put on the intake by this nurse this morning: the end may be taken back, its intake entry with it.
        $this->assertSame([false, true, true, false], [$night['removable'], $night['end_removable'], $night['end_takes_intake'], $night['intake_addable']]);
        $this->assertSame([null, ['60 ml/hr'], true, true], [$morning['ended_at'], array_column($morning['rates'], 'rate'), $morning['removable'], $morning['rates'][0]['removable']]);
        $this->assertSame(['drug', '2026-11-29 08:30', true, true], [$run['side'], $run['ended_at'], $run['end_removable'], $run['intake_addable']]);
        $this->assertSame(['2026-11-29 09:00', 'Dr Sample Doctor'], [$run['order_stopped']['at'], $run['order_stopped']['by']['name']]);
        // By start day; another login may do nothing with them.
        $this->assertSame(['2026-11-28 22:05'], array_column($this->getJson("{$this->url}/iv?from=2026-11-28&to=2026-11-28")->assertOk()->json('rows'), 'started_at'));
        $this->getJson("{$this->url}/iv?from=2026-11-29&to=2026-11-28")->assertStatus(422)->assertJsonValidationErrors('from');
        Sanctum::actingAs($this->other);
        $other = $this->getJson("{$this->url}/iv")->assertOk()->json('rows');
        $this->assertSame([false, false, false, true], [$other[1]['removable'], $other[1]['rates'][0]['removable'], $other[2]['end_removable'], $other[2]['intake_addable']]);
        // Read by those who read the chart only.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("{$this->url}/iv")->assertForbidden();
        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech']));
        $this->getJson("{$this->url}/iv")->assertOk();
    }

    public function test_the_ward_names_a_stopped_orders_bottle_still_running_and_an_untimed_orders_bottle_until_each_is_finished(): void
    {
        $tds = $this->tds();
        $drip = $this->write(['title' => 'IVF Sample RL 500 ml', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $plain = $this->write(['title' => 'Inj Sample Paracetamol', 'frequency' => '6 hourly', 'slots' => [], 'prn' => false, 'stat' => false]);
        $this->travelTo('2026-11-28 10:30');
        $this->start($drip, ['rate' => '80 ml/hr'])->assertCreated();
        $this->travelTo('2026-11-29 06:05');
        $this->start($tds, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated();
        $this->travelTo('2026-11-29 09:00');
        $this->postJson("{$this->url}/doses/{$this->bottleOf($tds)->id}/rate", ['rate' => '60 ml/hr'])->assertOk();

        // Running 22 h 30 min: since when, and when the ward is asked to check it.
        $bed = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0');
        $untimed = collect($bed['untimed'])->keyBy('order_id');
        $this->assertSame(['order_id' => $drip, 'title' => 'IVF Sample RL 500 ml', 'frequency' => 'continuous', 'last_given_at' => '2026-11-28 10:30', 'about_next' => null, 'running_since' => '2026-11-28 10:30', 'check_from' => '2026-11-29 10:30'], $untimed[$drip]);
        // A medicine that is not a bottle reads as it always has.
        $this->assertSame(['order_id', 'title', 'frequency', 'last_given_at', 'about_next'], array_keys($untimed[$plain]));
        $this->assertArrayNotHasKey('bottles_stopped', $bed);
        // At 25 hours it is still named, with the same times, until Finished.
        $this->travelTo('2026-11-29 11:30');
        $this->assertSame('2026-11-29 10:30', collect($this->getJson('/api/ipd/ward')->json('beds.0.untimed'))->firstWhere('order_id', $drip)['check_from']);

        // The doctor stops the TDS order while its bottle runs: the bed names it until Finished is recorded.
        Sanctum::actingAs($this->doctor);
        $chart = $this->postJson("{$this->url}/orders/{$tds}/stop")->assertOk()->json();
        $this->assertNull(collect($chart['orders'])->firstWhere('id', $tds)['doses'][0]['ended_at']);
        Sanctum::actingAs($this->nurse);
        $bed = $this->getJson('/api/ipd/ward')->assertOk()->json('beds.0');
        $this->assertSame([[
            'dose_id' => $this->bottleOf($tds)->id, 'order_id' => $tds, 'title' => 'IVF Sample NS 500 ml', 'started_at' => '2026-11-29 06:05',
            'rate' => '60 ml/hr', 'stopped_at' => '2026-11-29 11:30', 'stopped_by' => 'Dr Sample Doctor',
        ]], $bed['bottles_stopped']);
        $this->assertSame(['failed', 'bottles_stopped', 'to_confirm', 'nursing'], array_slice(array_keys($bed), -4));
        $this->postJson("{$this->url}/doses/{$this->bottleOf($tds)->id}/end", ['volume_ml' => 300])->assertOk();
        $this->postJson("{$this->url}/doses/{$this->bottleOf($drip)->id}/end")->assertOk();
        $bed = $this->getJson('/api/ipd/ward')->json('beds.0');
        $this->assertArrayNotHasKey('bottles_stopped', $bed);
        $this->assertSame(['order_id', 'title', 'frequency', 'last_given_at', 'about_next'], array_keys(collect($bed['untimed'])->firstWhere('order_id', $drip)));
    }

    public function test_to_do_names_a_stopped_orders_bottle_and_a_day_old_bottle_until_finished_takes_both_away(): void
    {
        $tds = $this->tds();
        $drip = $this->write(['title' => 'IVF Sample RL 500 ml', 'frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $this->travelTo('2026-11-28 10:30');
        $this->start($drip, ['rate' => '80 ml/hr'])->assertCreated();
        $this->travelTo('2026-11-29 06:05');
        $this->start($tds, ['slot' => '06:00', 'slot_on' => '2026-11-29', 'rate' => '100 ml/hr'])->assertCreated();
        $this->travelTo('2026-11-29 11:30');
        Sanctum::actingAs($this->doctor);
        $this->postJson("{$this->url}/orders/{$tds}/stop")->assertOk();

        // The nurse's medicines line, for this patient: both bottles said, and the line presses (A3, A4).
        $line = function (): ?array {
            Sanctum::actingAs($this->nurse);

            return collect($this->getJson('/api/todo')->assertOk()->json('waiting'))->flatMap(fn ($s) => collect($s['items'])->mapWithKeys(fn ($i) => [$s['key'].'.'.$i['key'] => $i]))->get('ipd.medicines_due');
        };
        $row = fn (): ?array => collect($line()['rows'] ?? [])->first(fn (array $r) => str_contains((string) $r['to'], "/ipd/{$this->case->id}?"));
        $this->assertTrue($line()['urgent']);
        $before = $row();
        $this->assertNotNull($before);
        $this->assertStringContainsString('Stopped at 11:30 AM by Dr Sample Doctor while running (since 6:05 AM): IVF Sample NS 500 ml, take it down, then record Finished', $before['detail']);
        $this->assertStringContainsString('No end recorded since yesterday 10:30 AM (25 h): IVF Sample RL 500 ml, check it', $before['detail']);

        // Finished on each: both leave the line.
        $this->postJson("{$this->url}/doses/{$this->bottleOf($tds)->id}/end", ['volume_ml' => 300])->assertOk();
        $this->assertStringNotContainsString('take it down', (string) ($row()['detail'] ?? ''));
        $this->postJson("{$this->url}/doses/{$this->bottleOf($drip)->id}/end")->assertOk();
        $after = (string) ($row()['detail'] ?? '');
        $this->assertStringNotContainsString('take it down', $after);
        $this->assertStringNotContainsString('No end recorded', $after);
    }

    public function test_the_going_home_medicines_leave_the_bottles_out(): void
    {
        $this->tds();
        $this->write(['title' => 'Tab Sample 5mg', 'dose' => '5 mg', 'route' => 'Oral', 'frequency' => 'OD', 'slots' => ['10:00'], 'prn' => false, 'stat' => false]);
        $summary = StaySummary::for($this->case, true);
        $this->assertSame(['Tab Sample 5mg'], array_column($summary['medicines'], 'medicine'));
        $this->assertStringContainsString('IVF Sample NS 500 ml', $summary['treatment_given']);
    }

    public function test_the_chart_is_read_in_the_same_queries_with_two_finished_bottles_or_ten(): void
    {
        $order = $this->write(['frequency' => 'continuous', 'slots' => [], 'prn' => false, 'stat' => false, 'infusion' => 'fluid']);
        $bottles = function (int $count) use ($order) {
            for ($i = 0; $i < $count; $i++) {
                $dose = AdmissionDose::create(['admission_order_id' => $order, 'given_at' => '2026-11-28 '.sprintf('%02d', 9 + $i).':00', 'status' => 'given', 'given_by' => $this->nurse->id, 'rate' => '100 ml/hr', 'ended_at' => '2026-11-28 '.sprintf('%02d', 9 + $i).':50', 'ended_by' => $this->other->id, 'ended_entered_at' => '2026-11-28 '.sprintf('%02d', 9 + $i).':55', 'volume_ml' => 100]);
                AdmissionDoseRate::create(['admission_dose_id' => $dose->id, 'changed_at' => '2026-11-28 '.sprintf('%02d', 9 + $i).':20', 'rate' => '60 ml/hr', 'changed_by' => $this->other->id]);
                AdmissionFluid::create(['admission_id' => $this->case->id, 'recorded_at' => '2026-11-28 '.sprintf('%02d', 9 + $i).':50', 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 100, 'recorded_by' => $this->nurse->id, 'admission_dose_id' => $dose->id]);
            }
        };
        $queries = function (string $address) {
            DB::flushQueryLog();
            DB::enableQueryLog();
            $this->getJson($address)->assertOk();
            DB::disableQueryLog();

            return count(DB::getQueryLog());
        };
        $bottles(2);
        $few = [$queries($this->url), $queries("{$this->url}/iv")];
        $bottles(8);
        $this->assertSame($few, [$queries($this->url), $queries("{$this->url}/iv")]);
    }
}
