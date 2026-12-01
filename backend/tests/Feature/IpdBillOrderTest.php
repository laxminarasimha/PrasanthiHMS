<?php

namespace Tests\Feature;

use App\Models\Bed;
use App\Models\Patient;
use App\Models\Setting;
use App\Models\User;
use App\Support\IpdBillOrder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The order of the lines on the inpatient final bill (2026-12-01): staff move a bill's lines on its print page, and
 * someone who can change Setup keeps that order for every bill. It comes with the case when the print asks for it,
 * sits with the billing preferences, and touches no bill, charge or payment.
 */
class IpdBillOrderTest extends TestCase
{
    use RefreshDatabase;

    private const BILL = ['bed', 'name:doctor visit', 'name:nursing charges', 'pharmacy', 'name:investigations'];

    private User $doctor;

    protected function setUp(): void
    {
        parent::setUp();
        $this->doctor = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($this->doctor);
    }

    private function admit(): int
    {
        return $this->postJson('/api/ipd/admissions', [
            'patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'bed_id' => Bed::create(['ward' => 'General', 'bed_no' => '1'])->id,
            'admitted_at' => now()->subDay()->format('Y-m-d H:i'),
        ])->assertCreated()->json('id');
    }

    public function test_each_move_puts_a_line_past_its_neighbour_on_the_bill_and_nothing_else_moves(): void
    {
        $up = fn (string $line) => ['line' => $line, 'way' => 'up'];
        $down = fn (string $line) => ['line' => $line, 'way' => 'down'];
        // Nothing kept yet and nothing moved: the bill's order as it is.
        $this->assertSame(self::BILL, IpdBillOrder::moved([], self::BILL, []));

        // A bill without an operation: nursing moved up past the doctor's visit. The operation's line stays after the
        // doctor's visit, where it was, for the next bill that has one.
        $kept = ['bed', 'name:doctor visit', 'name:surgeon charges', 'name:nursing charges', 'pharmacy'];
        $bill = ['bed', 'name:doctor visit', 'name:nursing charges', 'pharmacy'];
        $this->assertSame(['bed', 'name:nursing charges', 'name:doctor visit', 'name:surgeon charges', 'pharmacy'], IpdBillOrder::moved($kept, $bill, [$up('name:nursing charges')]));
        // The same two lines changed round by moving the doctor's visit down instead: it goes just after nursing.
        $this->assertSame(['bed', 'name:surgeon charges', 'name:nursing charges', 'name:doctor visit', 'pharmacy'], IpdBillOrder::moved($kept, $bill, [$down('name:doctor visit')]));

        // A line the order does not have yet joins at the end, where the bill showed it, and moves from there.
        $this->assertSame(
            ['bed', 'name:ambulance', 'name:doctor visit', 'pharmacy'],
            IpdBillOrder::moved(['bed', 'name:doctor visit', 'pharmacy'], ['bed', 'name:doctor visit', 'pharmacy', 'name:ambulance'], [$up('name:ambulance'), $up('name:ambulance')]),
        );
        // A move past either end, or of a line not on the bill, does nothing.
        $this->assertSame(self::BILL, IpdBillOrder::moved(self::BILL, self::BILL, [$up('bed'), $down('name:investigations'), $up('name:not here'), ['line' => 'pharmacy']]));
        // Each line once, words only.
        $this->assertSame(['bed', 'pharmacy'], IpdBillOrder::moved(['bed', 'bed', '', 7], ['pharmacy', 'pharmacy'], []));

        // Past the most it remembers, the last lines that are not on this bill are let go; the bill's lines all stay.
        $kept = array_map(fn (int $n) => "name:service $n", range(0, IpdBillOrder::MOST - 1));
        $order = IpdBillOrder::moved($kept, ['name:service 5', 'name:new one'], [$up('name:new one')]);
        $this->assertCount(IpdBillOrder::MOST, $order);
        $this->assertSame(['name:service 4', 'name:new one', 'name:service 5'], array_slice($order, 4, 3));
        $this->assertNotContains('name:service '.(IpdBillOrder::MOST - 1), $order);
    }

    public function test_setup_staff_keep_a_bills_order_for_every_bill_and_the_print_reads_it_with_the_case(): void
    {
        $id = $this->admit();
        $this->getJson("/api/ipd/admissions/$id")->assertOk()->assertJsonMissingPath('bill_order');
        $this->getJson("/api/ipd/admissions/$id?bill_order=1&pharmacy_bills=1")->assertOk()->assertJsonPath('bill_order', [])->assertJsonPath('pharmacy_bills', []);

        // Nursing moved up past the doctor's visit on one bill, and kept.
        $kept = ['bed', 'name:nursing charges', 'name:doctor visit', 'pharmacy', 'name:investigations'];
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => self::BILL, 'moves' => [['line' => 'name:nursing charges', 'way' => 'up']]])
            ->assertOk()->assertExactJson(['ipd_bill_order' => $kept]);
        $this->getJson("/api/ipd/admissions/$id?bill_order=1")->assertOk()->assertJsonPath('bill_order', $kept);
        $this->getJson('/api/billing-preferences')->assertOk()->assertJsonPath('ipd_bill_order', $kept);

        // Another bill's move is made in that order, not over it: the ambulance, new, goes up past nursing.
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => ['bed', 'name:nursing charges', 'name:ambulance'], 'moves' => [['line' => 'name:ambulance', 'way' => 'up']]])
            ->assertOk()->assertJsonPath('ipd_bill_order', ['bed', 'name:ambulance', 'name:nursing charges', 'name:doctor visit', 'pharmacy', 'name:investigations']);

        // Saving the billing preferences under Setup leaves it as it is.
        $this->putJson('/api/billing-preferences', ['default_payment_mode' => 'upi', 'pay_timing' => 'before'])->assertOk()->assertJsonPath('default_payment_mode', 'upi');
        $this->getJson("/api/ipd/admissions/$id?bill_order=1")->assertJsonPath('bill_order.1', 'name:ambulance');

        // Back to the usual order, for every bill; the other preferences stay.
        $this->deleteJson('/api/billing-preferences/ipd-bill-order')->assertOk()->assertExactJson(['ipd_bill_order' => []]);
        $this->getJson("/api/ipd/admissions/$id?bill_order=1")->assertJsonPath('bill_order', []);
        $this->getJson('/api/billing-preferences')->assertJsonPath('default_payment_mode', 'upi')->assertJsonPath('ipd_bill_order', []);
    }

    public function test_only_staff_who_can_change_setup_keep_an_order_and_reading_it_saves_nothing(): void
    {
        $id = $this->admit();
        $this->getJson("/api/ipd/admissions/$id?bill_order=1")->assertOk();
        $this->assertNull(Setting::find('billing'));

        Sanctum::actingAs(User::factory()->create(['role' => 'nurse']));
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => self::BILL, 'moves' => [['line' => 'pharmacy', 'way' => 'up']]])->assertForbidden();
        $this->deleteJson('/api/billing-preferences/ipd-bill-order')->assertForbidden();
        $this->assertNull(Setting::find('billing'));
    }

    public function test_an_order_names_each_line_once_and_each_move_up_or_down(): void
    {
        $move = [['line' => 'pharmacy', 'way' => 'up']];
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => [], 'moves' => $move])->assertUnprocessable()->assertJsonValidationErrors('lines');
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => ['bed', 'bed'], 'moves' => $move])->assertUnprocessable()->assertJsonValidationErrors('lines.0');
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => array_map(fn (int $n) => "name:$n", range(0, IpdBillOrder::MOST)), 'moves' => $move])->assertUnprocessable()->assertJsonValidationErrors('lines');
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => self::BILL, 'moves' => []])->assertUnprocessable()->assertJsonValidationErrors('moves');
        $this->putJson('/api/billing-preferences/ipd-bill-order', ['lines' => self::BILL, 'moves' => [['line' => 'pharmacy', 'way' => 'left']]])->assertUnprocessable()->assertJsonValidationErrors('moves.0.way');
        $this->assertNull(Setting::find('billing'));
    }
}
