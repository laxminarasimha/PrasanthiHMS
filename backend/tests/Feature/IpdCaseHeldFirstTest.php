<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionCharge;
use App\Models\Bed;
use App\Models\IpdService;
use App\Models\LabTest;
use App\Models\Medicine;
use App\Models\Patient;
use App\Models\PharmacySale;
use App\Models\StockBatch;
use App\Models\User;
use App\Support\BedCharges;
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
 * Live billing runs on MySQL, which answers every plain read in a database step as of the first of them (repeatable
 * read). A step that read anything before holding the IPD case could total the case from lines as they were before
 * another request's line was saved, and leave the stored total short. So every step that changes a case holds the
 * case before anything else; SQLite has no such snapshots, so these tests look at the order of the statements.
 */
class IpdCaseHeldFirstTest extends TestCase
{
    use RefreshDatabase;

    /** The case, read held: MySQL's "for update", marked in the statement here because SQLite has no row locks. */
    private const HOLD = '#^select .+ from "admissions" where "admissions"\."id" = \? limit 1 /\* for update \*/$#';

    /** Statements that change a case: its money, its numbered bills, or its bed history. */
    private const CHANGE = '#^(insert into|update|delete from) "(admissions|admission_charges|admission_payments|admission_bills|admission_beds)"#';

    /** The test's own transaction level; the request's steps begin one above it. */
    private int $base;

    private bool $recording = false;

    private bool $inStep = false;

    /** @var list<array{in_step: bool, statements: list<array{0: string, 1: array<int, mixed>}>}> */
    private array $steps = [];

    private User $doctor;

    private Bed $bed;

    private Patient $patient;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-03-10 09:00:00');
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->doctor = User::factory()->create(['role' => 'doctor']);
        $this->bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '1', 'daily_charge' => 800]);
        $this->patient = Patient::factory()->create();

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
                $this->steps[] = ['in_step' => true, 'statements' => []];
                $this->inStep = true;
            }
        });
        Event::listen([TransactionCommitted::class, TransactionRolledBack::class], function ($event) {
            if ($event->connection->transactionLevel() === $this->base) {
                $this->inStep = false;
            }
        });
        DB::listen(function (QueryExecuted $query) {
            if (! $this->recording) {
                return;
            }
            // A statement outside any step is saved on its own, as a step of its own.
            if (! $this->inStep) {
                $this->steps[] = ['in_step' => false, 'statements' => []];
            }
            $this->steps[array_key_last($this->steps)]['statements'][] = [$query->sql, $query->bindings];
        });
    }

    private function admit(array $with = []): int
    {
        return $this->postJson('/api/ipd/admissions', $with + [
            'patient_id' => $this->patient->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $this->bed->id,
            'admitted_at' => now()->format('Y-m-d H:i'), 'reason' => 'Fever for evaluation',
        ])->assertCreated()->json('id');
    }

    private function stock(string $name): StockBatch
    {
        return StockBatch::create([
            'medicine_id' => Medicine::create(['name' => $name, 'gst_percent' => 12, 'units_per_pack' => 10])->id,
            'batch_no' => 'B1', 'expiry' => now()->addYear(), 'units_per_pack' => 10, 'packs' => 5, 'pack_price' => 15,
            'pack_mrp' => 50, 'unit_mrp' => 5, 'gst_percent' => 12, 'units_received' => 50, 'units_in_stock' => 50,
        ]);
    }

    /**
     * Sends the request and checks every database step in it that changes the case: the case is the first thing the
     * step reads, held, so whatever the step reads after it (the totals among them) is as of now. A step that changes two
     * cases (a swap of beds) holds both before anything else, in the order given.
     *
     * @param  int|list<int>  $cases
     */
    private function heldFirst(int|array $cases, callable $send): TestResponse
    {
        $this->steps = [];
        $this->recording = true;
        try {
            $response = $send();
        } finally {
            $this->recording = false;
        }

        $changing = array_values(array_filter($this->steps, fn (array $step) => collect($step['statements'])->contains(fn (array $s) => preg_match(self::CHANGE, $s[0]))));
        $this->assertNotEmpty($changing, 'The request changed nothing on the case: '.$response->getContent());
        foreach ($changing as $step) {
            $this->assertTrue($step['in_step'], "The case was changed outside a database step:\n".$this->show($step));
            foreach (array_values((array) $cases) as $i => $case) {
                [$sql, $bindings] = $step['statements'][$i];
                $this->assertMatchesRegularExpression(self::HOLD, $sql, "The step read something before holding the case:\n".$this->show($step));
                $this->assertSame($case, (int) $bindings[0], "The step held another case:\n".$this->show($step));
            }
        }

        return $response;
    }

    /**
     * Another screen's save, made right after the request was routed: after it read the row named in its address, before
     * its step began. MySQL would show the request that save too, from the first read of its step on.
     */
    private function meanwhile(string $table, int $id, callable $save): void
    {
        $done = false;
        DB::listen(function (QueryExecuted $query) use (&$done, $table, $id, $save) {
            if (! $done && DB::transactionLevel() === $this->base && (int) ($query->bindings[0] ?? 0) === $id
                && preg_match('#^select \* from "'.$table.'" where "('.$table.'"\.")?id" = \? limit 1$#', $query->sql)) {
                $done = true;
                $save();
            }
        });
    }

    /**
     * In the first step of the last request that began with the case held, the first statement after the hold (a request
     * under MoneyInOneStep holds it twice: there, and again as the writer reads it as it is now).
     */
    private function afterHold(): string
    {
        $step = collect($this->steps)->first(fn (array $s) => $s['in_step'] && preg_match(self::HOLD, $s['statements'][0][0]))['statements'];

        return collect($step)->first(fn (array $s) => ! preg_match(self::HOLD, $s[0]))[0];
    }

    private function show(array $step): string
    {
        return collect($step['statements'])->map(fn (array $s, int $i) => sprintf('%3d  %s', $i + 1, $s[0]))->take(12)->implode("\n");
    }

    public function test_the_pharmacy_counter_holds_the_case_before_its_checks_read_anything(): void
    {
        $case = $this->admit();
        $batch = $this->stock('Cetirizine 10mg Tablet');

        $sale = $this->heldFirst($case, fn () => $this->postJson('/api/pharmacy/sales', [
            'patient_id' => $this->patient->id, 'customer_name' => $this->patient->name, 'paid' => 0, 'payment_mode' => 'cash', 'admission_id' => $case,
            'items' => [['stock_batch_id' => $batch->id, 'quantity' => 10]],
        ]))->assertCreated()->assertJsonPath('ipd_transfer', 50)->json();

        // Before the hold came first, the checks of who the patient is and which batch was sold were read before it.
        $first = collect($this->steps)->firstWhere('in_step', true)['statements'];
        $this->assertMatchesRegularExpression(self::HOLD, $first[0][0]);
        $this->assertStringContainsString('"patients"', $first[1][0]);
        $this->assertEquals(50, Admission::find($case)->total);

        // Medicines taken back come off the case's bill: the case is held before the bill or its medicines are read.
        $this->heldFirst($case, fn () => $this->postJson("/api/pharmacy/sales/{$sale['id']}/returns", [
            'refund_mode' => 'cash', 'items' => [['id' => $sale['items'][0]['id'], 'quantity' => 4]],
        ]))->assertCreated()->assertJsonPath('ipd_transfer', 30);
        $this->assertEquals(30, Admission::find($case)->total);
    }

    public function test_a_lab_order_from_the_case_holds_it_before_its_checks_read_anything(): void
    {
        $case = $this->admit();
        $test = LabTest::create(['name' => 'CBP', 'price' => 300]);
        $test->parameters()->create(['name' => 'Haemoglobin', 'unit' => 'g/dL', 'reference_range' => '12 - 16']);

        $this->heldFirst($case, fn () => $this->postJson('/api/lab/orders', [
            'patient_id' => $this->patient->id, 'test_ids' => [$test->id], 'admission_id' => $case,
        ]))->assertCreated();
        $this->assertEquals(300, Admission::find($case)->total);
    }

    public function test_every_change_at_the_ipd_desk_holds_the_case_first(): void
    {
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case}";
        $service = IpdService::create(['name' => 'Dressing', 'category' => 'Procedure', 'price' => 200]);

        // A charge from the price list: the check that the service exists reads it, after the case is held.
        $charges = $this->heldFirst($case, fn () => $this->postJson("{$url}/charges", [
            'ipd_service_id' => $service->id, 'charged_on' => today()->toDateString(), 'quantity' => 2, 'unit_price' => 200,
        ]))->assertCreated()->assertJsonPath('total', 400)->json('charges');
        $dressing = $charges[0]['id'];
        $this->heldFirst($case, fn () => $this->putJson("{$url}/charges/{$dressing}", ['charged_on' => today()->toDateString(), 'quantity' => 3, 'unit_price' => 200]))
            ->assertOk()->assertJsonPath('total', 600);

        $template = $this->postJson('/api/ipd/templates', ['name' => 'Daily care', 'items' => [['ipd_service_id' => $service->id, 'quantity' => 1]]])->assertCreated()->json('id');
        $this->heldFirst($case, fn () => $this->postJson("{$url}/templates/{$template}"))->assertCreated()->assertJsonPath('total', 800);

        // Bills of other counters moved onto the case.
        $test = LabTest::create(['name' => 'CBP', 'price' => 300]);
        $labBill = $this->postJson('/api/lab/orders', ['patient_id' => $this->patient->id, 'test_ids' => [$test->id]])->assertCreated()->json('bill_id');
        $this->heldFirst($case, fn () => $this->postJson("{$url}/transfer", ['type' => 'bill', 'id' => $labBill]))->assertCreated()->assertJsonPath('total', 1100);
        // The bill being moved is held right after the case, before anything is read, so money taken on it at the counter is counted.
        $this->assertMatchesRegularExpression('#^select \* from "bills" where "bills"\."id" = \? limit 1 /\* for update \*/$#', $this->afterHold());
        $sale = $this->postJson('/api/pharmacy/sales', [
            'patient_id' => $this->patient->id, 'customer_name' => $this->patient->name, 'paid' => 0, 'payment_mode' => 'cash',
            'items' => [['stock_batch_id' => $this->stock('Paracetamol 650mg Tablet')->id, 'quantity' => 10]],
        ])->assertCreated()->json('id');
        $this->heldFirst($case, fn () => $this->postJson("{$url}/transfer", ['type' => 'pharmacy', 'id' => $sale]))->assertCreated()->assertJsonPath('total', 1150);
        $this->assertMatchesRegularExpression('#^select \* from "pharmacy_sales" where "pharmacy_sales"\."id" = \? limit 1 /\* for update \*/$#', $this->afterHold());

        // Money: an advance, its mode corrected, a refund, and an entry deleted.
        $advance = $this->heldFirst($case, fn () => $this->postJson("{$url}/payments", ['type' => 'advance', 'amount' => 1000, 'mode' => 'cash']))
            ->assertCreated()->assertJsonPath('paid', 1000)->json('payments.0.id');
        $this->heldFirst($case, fn () => $this->putJson("{$url}/payments/{$advance}", ['mode' => 'upi', 'reason' => 'Paid by PhonePe']))->assertOk();
        $refund = $this->heldFirst($case, fn () => $this->postJson("{$url}/payments", ['type' => 'refund', 'amount' => 100, 'mode' => 'cash']))
            ->assertCreated()->assertJsonPath('paid', 900)->json('payments.1.id');
        $this->heldFirst($case, fn () => $this->deleteJson("{$url}/payments/{$refund}"))->assertOk()->assertJsonPath('paid', 1000);

        // A numbered bill, and its cancelling.
        $bill = $this->heldFirst($case, fn () => $this->postJson("{$url}/bills"))->assertCreated()->json('bills.0.id');
        $this->heldFirst($case, fn () => $this->deleteJson("{$url}/bills/{$bill}"))->assertOk()->assertJsonCount(0, 'bills');

        // A line taken off: the lab bill gets its amount back.
        $lab = collect($this->getJson($url)->json('charges'))->firstWhere('source_type', 'bill')['id'];
        $this->heldFirst($case, fn () => $this->deleteJson("{$url}/charges/{$lab}"))->assertOk()->assertJsonPath('total', 850);
        $this->assertMatchesRegularExpression('#^select \* from "bills" where "bills"\."id" = \? limit 1 /\* for update \*/$#', $this->afterHold());
        $this->assertEquals(850, Admission::find($case)->total);

        // The pharmacy line goes with the medicines taken back since; its pharmacy bill is held second.
        $items = PharmacySale::find($sale)->items()->get();
        $this->postJson("/api/pharmacy/sales/{$sale}/returns", ['refund_mode' => 'cash', 'items' => [['id' => $items[0]->id, 'quantity' => 2]]])->assertCreated();
        $this->assertEquals(840, Admission::find($case)->total);
        $pharmacy = collect($this->getJson($url)->json('charges'))->firstWhere('source_type', 'pharmacy')['id'];
        $this->heldFirst($case, fn () => $this->deleteJson("{$url}/charges/{$pharmacy}"))->assertOk()->assertJsonPath('total', 800);
        $this->assertMatchesRegularExpression('#^select \* from "pharmacy_sales" where "pharmacy_sales"\."id" = \? limit 1 /\* for update \*/$#', $this->afterHold());
    }

    public function test_the_case_screens_own_saves_hold_the_case_first(): void
    {
        $this->putJson('/api/ipd/bed-charging', ['auto' => true])->assertOk();
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case}";
        $icu = Bed::create(['ward' => 'ICU', 'bed_no' => '1', 'daily_charge' => 3000]);
        $this->getJson($url)->assertOk()->assertJsonPath('total', 800);

        $this->heldFirst($case, fn () => $this->putJson($url, ['discount' => 100]))->assertOk()->assertJsonPath('discount', 100);
        $this->travel(25)->hours();
        // A bed move settles the old bed's day first; the move itself was put first in PR 203.
        $this->heldFirst($case, fn () => $this->putJson($url, ['bed_id' => $icu->id]))->assertOk()->assertJsonPath('total', 1600);
        $this->heldFirst($case, fn () => $this->putJson($url, ['auto_bed_charge' => false]))->assertOk();
        $this->putJson($url, ['auto_bed_charge' => true])->assertOk();
        $this->heldFirst($case, fn () => $this->putJson($url, ['is_day_care' => true]))->assertOk()->assertJsonPath('is_day_care', true);
        $this->putJson($url, ['is_day_care' => false])->assertOk();

        $this->travel(24)->hours();
        $this->heldFirst($case, fn () => $this->postJson("{$url}/discharge", ['status' => 'discharged', 'discharged_at' => now()->format('Y-m-d H:i')]))
            ->assertOk()->assertJsonPath('total', 4600);
        // The time corrected to a day earlier takes the last day's bed charge off again.
        $this->heldFirst($case, fn () => $this->postJson("{$url}/discharge-time", ['discharged_at' => now()->subHours(23)->format('Y-m-d H:i'), 'reason' => 'Entered a day late']))
            ->assertOk()->assertJsonPath('total', 1600);
        $this->assertEquals(1600, Admission::find($case)->total);

        // Reopening takes the case and then the bed, in the order a bed move does.
        $reopened = $this->heldFirst($case, fn () => $this->postJson("{$url}/reopen", ['reason' => 'Closed by mistake']))->assertOk()->assertJsonPath('status', 'admitted');
        $this->assertMatchesRegularExpression('#^select \* from "beds" where "beds"\."id" = \? limit 1 /\* for update \*/$#', $this->afterHold());
        $this->assertSame($icu->id, $reopened->json('bed_id'));
    }

    public function test_the_bed_boards_moves_hold_the_cases_first(): void
    {
        $this->putJson('/api/ipd/bed-charging', ['auto' => true])->assertOk();
        $icu = Bed::create(['ward' => 'ICU', 'bed_no' => '1', 'daily_charge' => 3000]);
        $spare = Bed::create(['ward' => 'General Ward', 'bed_no' => '2', 'daily_charge' => 800]);
        $first = $this->admit();
        $this->patient = Patient::factory()->create();
        $second = $this->admit(['bed_id' => $icu->id]);
        $this->travel(25)->hours();

        // A move dropped on a free bed: the case first, then the bed, as on the case page.
        $this->heldFirst($first, fn () => $this->putJson("/api/ipd/admissions/{$first}", ['bed_id' => $spare->id, 'bed_from' => $this->bed->id]))
            ->assertOk()->assertJsonPath('total', 1600);
        $this->assertMatchesRegularExpression('#^select \* from "beds" where "beds"\."id" = \? limit 1 /\* for update \*/$#', $this->afterHold());

        // A swap holds both cases, the lower number first, before reading anything; the day begun in the old beds is
        // charged before either moves.
        $this->heldFirst([$first, $second], fn () => $this->postJson("/api/ipd/admissions/{$second}/swap-bed", ['with' => $first, 'bed_from' => $icu->id, 'with_bed_from' => $spare->id]))->assertOk();
        $this->assertSame([$icu->id, $spare->id], [Admission::find($first)->bed_id, Admission::find($second)->bed_id]);
        $this->assertEquals([1600, 6000], [Admission::find($first)->total, Admission::find($second)->total]);

        // Dropped the other way round (the lower number dragged), the lower number is still held first.
        $this->heldFirst([$first, $second], fn () => $this->postJson("/api/ipd/admissions/{$first}/swap-bed", ['with' => $second, 'bed_from' => $icu->id, 'with_bed_from' => $spare->id]))->assertOk();
        $this->assertSame([$spare->id, $icu->id], [Admission::find($first)->bed_id, Admission::find($second)->bed_id]);
    }

    public function test_the_daily_bed_charge_holds_the_case_before_it_reads_its_settings(): void
    {
        $this->putJson('/api/ipd/bed-charging', ['auto' => true])->assertOk();
        $case = $this->admit();
        $this->getJson("/api/ipd/admissions/{$case}")->assertOk()->assertJsonPath('total', 800);

        // A new day of stay, charged as the case is opened, and as the list of cases is opened.
        $this->travel(25)->hours();
        $this->heldFirst($case, fn () => $this->getJson("/api/ipd/admissions/{$case}"))->assertOk()->assertJsonPath('total', 1600);
        $this->travel(24)->hours();
        $this->heldFirst($case, fn () => $this->getJson('/api/ipd/admissions'))->assertOk();
        $this->assertEquals(2400, Admission::find($case)->total);
    }

    public function test_a_return_from_a_bill_put_on_the_case_after_the_request_was_sent_is_refused_and_can_be_sent_again(): void
    {
        $case = $this->admit();
        $sale = $this->postJson('/api/pharmacy/sales', [
            'patient_id' => $this->patient->id, 'customer_name' => $this->patient->name, 'paid' => 0, 'payment_mode' => 'cash',
            'items' => [['stock_batch_id' => $this->stock('Cetirizine 10mg Tablet')->id, 'quantity' => 10]],
        ])->assertCreated()->json();
        $return = fn () => $this->postJson("/api/pharmacy/sales/{$sale['id']}/returns", ['refund_mode' => 'cash', 'items' => [['id' => $sale['items'][0]['id'], 'quantity' => 4]]]);

        // The IPD desk moves the bill onto the case just after the return was sent: the bill was read before, off any IPD bill.
        $moved = false;
        $this->meanwhile('pharmacy_sales', $sale['id'], function () use (&$moved, $case, $sale) {
            $moved = true;
            AdmissionCharge::forceCreate(['admission_id' => $case, 'description' => "Pharmacy bill {$sale['bill_no']}", 'category' => 'Pharmacy', 'charged_on' => today(), 'quantity' => 1,
                'unit_price' => 50, 'amount' => 50, 'source_type' => 'pharmacy', 'source_id' => $sale['id']]);
            PharmacySale::whereKey($sale['id'])->increment('ipd_transfer', 50);
            Admission::find($case)->recalculate();
        });
        $return()->assertStatus(422)->assertJsonValidationErrors('items');
        $this->assertTrue($moved);
        $this->assertEquals(50, Admission::find($case)->total);
        $this->assertEquals(0, PharmacySale::find($sale['id'])->returned);

        // Sent again, the case is held first and the medicines come off its bill.
        $this->heldFirst($case, $return)->assertCreated()->assertJsonPath('ipd_transfer', 30);
        $this->assertEquals(30, Admission::find($case)->total);
    }

    public function test_a_bed_sent_as_it_was_never_undoes_a_move_saved_a_moment_before(): void
    {
        $case = $this->admit();
        $two = Bed::create(['ward' => 'General Ward', 'bed_no' => '2', 'daily_charge' => 800]);
        $other = Patient::factory()->create();

        // Another screen moves the patient to bed 2 just after this request was routed, and someone else is admitted into bed 1.
        $this->meanwhile('admissions', $case, function () use ($case, $two, $other) {
            $moved = Admission::find($case);
            $moved->update(['bed_id' => $two->id]);
            BedCharges::moveTo($moved, $two->id, now());
            Admission::create(['patient_id' => $other->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $this->bed->id, 'admitted_at' => now(), 'status' => 'admitted']);
        });
        // This request carries the bed the patient was in when it was sent: not a move, so nothing is written over the move.
        $this->putJson("/api/ipd/admissions/{$case}", ['bed_id' => $this->bed->id])->assertOk()->assertJsonPath('bed_id', $two->id);
        $this->assertSame(1, Admission::where('bed_id', $this->bed->id)->where('status', 'admitted')->count());
        $this->assertSame([$this->bed->id, $two->id], AdmissionBed::where('admission_id', $case)->orderBy('id')->pluck('bed_id')->all());
    }

    public function test_a_discount_or_bed_choice_sent_as_it_was_never_undoes_one_saved_a_moment_before(): void
    {
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case}";
        $this->postJson("{$url}/charges", ['description' => 'Dressing', 'charged_on' => today()->toDateString(), 'quantity' => 1, 'unit_price' => 1000])->assertCreated();

        $this->meanwhile('admissions', $case, fn () => Admission::whereKey($case)->update(['discount' => 200, 'auto_bed_charge' => false]));
        $this->putJson($url, ['discount' => 0, 'auto_bed_charge' => true])->assertOk()->assertJsonPath('discount', 200)->assertJsonPath('auto_bed_charge', false);

        // A value that does change is saved as before.
        $this->putJson($url, ['discount' => 300])->assertOk()->assertJsonPath('discount', 300);
    }
}
