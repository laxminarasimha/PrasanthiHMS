<?php

namespace Tests\Feature;

use App\Models\Appointment;
use App\Models\Bill;
use App\Models\DayClose;
use App\Models\LabOrder;
use App\Models\LabPackage;
use App\Models\LabTest;
use App\Models\Patient;
use App\Models\Payment;
use App\Models\Service;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class FrontDeskChargesTest extends TestCase
{
    use RefreshDatabase;

    public function test_services_and_lab_tests_are_billed_together_and_paid_in_one_step(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        $patient = Patient::factory()->create();
        $other = Patient::factory()->create();
        $visit = Appointment::create(['patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now()->format('Y-m-d H:i'), 'status' => 'arrived', 'token_no' => 1]);
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $dressing = Service::create(['name' => 'Dressing', 'type' => 'other', 'price' => 150, 'is_active' => true]);
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);
        $fbs = LabTest::create(['name' => 'FBS', 'price' => 80]);
        $fbs->parameters()->create(['name' => 'Fasting Blood Sugar']);
        $lft = LabTest::create(['name' => 'LFT', 'price' => 600]);
        $lft->parameters()->create(['name' => 'Bilirubin']);
        $package = LabPackage::create(['name' => 'Diabetes check', 'price' => 500, 'is_active' => true]);
        $package->tests()->sync([$fbs->id, $lft->id]);

        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id]]])->assertForbidden();

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk', 'permissions' => ['canChangePrice' => false]]));
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id])->assertStatus(422)->assertJsonValidationErrors('services');
        $this->postJson('/api/front-desk/charges', ['patient_id' => $other->id, 'appointment_id' => $visit->id, 'services' => [['service_id' => $ecg->id]]])->assertStatus(422)->assertJsonValidationErrors('appointment_id');

        // A price this person may not change stops the whole thing: no bill, no lab order.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'appointment_id' => $visit->id, 'services' => [['service_id' => $ecg->id], ['service_id' => $dressing->id, 'unit_price' => 50]], 'test_ids' => [$cbp->id]])
            ->assertStatus(422)->assertJsonValidationErrors('unit_price');
        $this->assertSame([0, 0], [Bill::count(), LabOrder::count()]);

        $saved = $this->postJson('/api/front-desk/charges', [
            'patient_id' => $patient->id, 'appointment_id' => $visit->id, 'referred_by' => 'Dr Rao',
            'services' => [['service_id' => $ecg->id], ['service_id' => $dressing->id, 'quantity' => 2, 'line_discount' => 50], ['description' => 'Injection charge', 'unit_price' => 40]], 'discount_reason' => 'Staff family', 'discount_allowed_by' => 'Dr Rao',
            'test_ids' => [$cbp->id, $fbs->id], 'package_ids' => [$package->id],
        ])->assertCreated()->assertJsonCount(2, 'made')->assertJsonCount(2, 'due')->json();

        // One services bill and one lab bill, as if each had been made on its own screen.
        [$services, $lab] = [Bill::find($saved['made'][0]), Bill::find($saved['made'][1])];
        $this->assertSame(['appointment', 590.0, 'lab', 850.0], [$services->kind, (float) $services->total, $lab->kind, (float) $lab->total]);
        $this->assertSame(['ECG', 'Dressing', 'Injection charge'], $services->items->pluck('description')->all());
        $order = LabOrder::first();
        $this->assertSame([$lab->id, 'Dr Rao', $visit->id, 3], [$order->bill_id, $order->referred_by, $order->appointment_id, $order->items()->count()]);
        // A test inside a chosen package is not charged again.
        $this->assertSame(['Diabetes check (package)', 'CBP'], $lab->items->pluck('description')->all());
        $this->assertEquals([590, 850], array_column($saved['due'], 'due'));
        $this->assertSame($order->order_no, $saved['due'][1]['order_no']);

        // One payment covers both bills, oldest first; each bill keeps its own receipt line.
        $ids = array_column($saved['due'], 'id');
        $pay = ['patient_id' => $patient->id, 'appointment_id' => $visit->id, 'bill_ids' => $ids, 'mode' => 'upi', 'reference' => 'UPI-1'];
        $this->postJson('/api/front-desk/collect', ['amount' => 2000] + $pay)->assertStatus(422)->assertJsonValidationErrors('amount');
        $this->postJson('/api/front-desk/collect', ['patient_id' => $other->id, 'amount' => 100] + $pay)->assertStatus(422)->assertJsonValidationErrors('bill_ids');
        $this->assertSame(0, Payment::count());
        $this->postJson('/api/front-desk/collect', ['amount' => 1000] + $pay)->assertOk()->assertJsonCount(1, 'due')->assertJsonPath('due.0.id', $lab->id)->assertJsonPath('due.0.due', 440);
        $this->assertSame([[$services->id, 590.0, 'upi', 'UPI-1'], [$lab->id, 410.0, 'upi', 'UPI-1']], Payment::orderBy('id')->get()->map(fn ($p) => [$p->bill_id, (float) $p->amount, $p->mode, $p->reference])->all());

        $this->getJson("/api/front-desk/due?patient_id={$patient->id}&appointment_id={$visit->id}")->assertOk()->assertJsonCount(1, 'due');
        $this->postJson('/api/front-desk/collect', ['amount' => 440, 'mode' => 'cash'] + $pay)->assertOk()->assertJsonCount(0, 'due');
        $this->assertSame([0.0, 0.0], [$services->fresh()->due, $lab->fresh()->due]);

        // Lab tests alone, for someone with no visit today: what is due is today's bills.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $other->id, 'test_ids' => [$cbp->id]])->assertCreated()->assertJsonCount(1, 'made')->assertJsonPath('due.0.kind', 'lab')->assertJsonPath('due.0.due', 350);
    }

    public function test_a_lab_test_done_more_than_once_is_billed_that_many_times_and_reported_each_time(): void
    {
        $patient = Patient::factory()->create();
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);
        $fbs = LabTest::create(['name' => 'FBS', 'price' => 80]);
        $fbs->parameters()->create(['name' => 'Fasting Blood Sugar']);
        $rbs = LabTest::create(['name' => 'RBS', 'price' => 60]);
        $rbs->parameters()->create(['name' => 'Random Blood Sugar']);
        $package = LabPackage::create(['name' => 'Sugar check', 'price' => 100, 'is_active' => true]);
        $package->tests()->sync([$fbs->id]);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'test_ids' => [$cbp->id], 'test_counts' => [$cbp->id => 40]])->assertStatus(422)->assertJsonValidationErrors("test_counts.{$cbp->id}");
        $this->assertSame(0, LabOrder::count());

        // CBP twice, RBS once (nothing said), and FBS three times with a package that already has it once.
        $saved = $this->postJson('/api/front-desk/charges', [
            'patient_id' => $patient->id, 'test_ids' => [$cbp->id, $fbs->id, $rbs->id], 'package_ids' => [$package->id],
            'test_counts' => [$cbp->id => 2, $fbs->id => 3],
        ])->assertCreated()->assertJsonCount(1, 'made')->json();

        $bill = Bill::find($saved['made'][0]);
        $this->assertSame(
            [['Sugar check (package)', 1, 100.0], ['CBP', 2, 700.0], ['FBS', 2, 160.0], ['RBS', 1, 60.0]],
            $bill->items->map(fn ($i) => [$i->description, (int) $i->quantity, (float) $i->amount])->all(),
        );
        $this->assertSame(1020.0, (float) $bill->total);

        // The lab has a line for each time, with its own results to fill, numbered where there is more than one.
        $items = LabOrder::first()->items()->with('results')->orderBy('id')->get();
        $this->assertSame(
            [['FBS', 1, 'Sugar check', 0.0], ['CBP', 1, null, 350.0], ['CBP', 2, null, 350.0], ['FBS', 2, null, 80.0], ['FBS', 3, null, 80.0], ['RBS', null, null, 60.0]],
            $items->map(fn ($i) => [$i->test_name, $i->repeat_no, $i->package_name, (float) $i->price])->all(),
        );
        $this->assertSame([1, 1, 1, 1, 1, 1], $items->map(fn ($i) => $i->results->count())->all());
        $this->assertSame(['CBP (1st)', 'CBP (2nd)', 'RBS'], [$items[1]->label(), $items[2]->label(), $items[5]->label()]);

        // The lab's own order screen takes the same counts.
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $order = $this->postJson('/api/lab/orders', ['patient_id' => $patient->id, 'test_ids' => [$rbs->id], 'test_counts' => [$rbs->id => 3]])->assertCreated()->json();
        $this->assertSame([1, 2, 3], array_column($order['items'], 'repeat_no'));
        $this->assertSame(180.0, (float) Bill::find($order['bill_id'])->total);
    }

    public function test_all_of_a_patients_bills_for_the_day_come_back_together(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample']);
        $patient = Patient::factory()->create();
        $other = Patient::factory()->create();
        $visit = Appointment::create(['patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now()->format('Y-m-d H:i'), 'status' => 'arrived', 'token_no' => 1]);
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        // Billed three times over the day: a service on the visit, a lab test on the visit, and a lab test with no visit.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'appointment_id' => $visit->id, 'services' => [['service_id' => $ecg->id, 'quantity' => 2]]])->assertCreated();
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'appointment_id' => $visit->id, 'test_ids' => [$cbp->id]])->assertCreated();
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'test_ids' => [$cbp->id]])->assertCreated();
        // Someone else's bill, and this patient's bill from another day, stay out of it.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $other->id, 'services' => [['service_id' => $ecg->id]]])->assertCreated();
        $old = Bill::create(['patient_id' => $patient->id, 'kind' => 'other']);
        $old->forceFill(['created_at' => now()->subDays(3)])->save();

        $day = $this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}")->assertOk()
            ->assertJsonCount(3, 'bills')->assertJsonPath('total', 1300)->assertJsonPath('paid', 0)->assertJsonPath('due', 1300)
            ->assertJsonPath('bills.0.items.0.description', 'ECG')->assertJsonPath('bills.0.items.0.quantity', 2)->assertJsonPath('bills.0.items.0.amount', 600)
            ->assertJsonPath('bills.0.doctor', 'Dr Sample')->assertJsonPath('bills.1.kind', 'lab')->assertJsonPath('bills.2.appointment_id', null)
            ->json();

        // One payment settles the lot, and the same page then shows it paid.
        $this->postJson('/api/front-desk/collect', ['patient_id' => $patient->id, 'bill_ids' => array_column($day['bills'], 'id'), 'amount' => 1300, 'mode' => 'upi'])->assertOk();
        $this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}&date=".now()->toDateString())->assertOk()
            ->assertJsonPath('paid', 1300)->assertJsonPath('due', 0)->assertJsonPath('bills.1.payments.0.mode', 'upi');
        $this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}&date=".now()->subDays(3)->toDateString())->assertOk()->assertJsonCount(1, 'bills');

        // A lab bill says which tests it is for and how far the lab has got; a services bill has none.
        $this->assertSame([[], 'CBP', 'booked', 350], [$day['bills'][0]['tests'], $day['bills'][1]['tests'][0]['name'], $day['bills'][1]['tests'][0]['stage'], $day['bills'][1]['tests'][0]['price']]);
        $this->assertNotNull($day['bills'][1]['lab_order_id']);
        // The advance the patient has left is sent with the day, to take more or use on these bills.
        $this->assertSame(0, (int) $day['deposit_balance']);
        // The day list counts a visit's lab tests from the same order.
        $this->getJson('/api/appointments?date='.now()->toDateString())->assertOk()->assertJsonCount(1, 'data.0.bills.1.lab_order.items');

        // What has been received from the patient, newest first: one line for each bill the payment was shared over.
        $this->getJson("/api/front-desk/payments?patient_id={$patient->id}")->assertOk()->assertJsonCount(3)
            ->assertJsonPath('0.type', 'payment')->assertJsonPath('0.mode', 'upi')->assertJsonPath('0.kind', 'lab')
            ->assertJsonPath('2.amount', 600)->assertJsonPath('2.bill_no', $day['bills'][0]['bill_no']);
        $this->getJson("/api/front-desk/payments?patient_id={$other->id}")->assertOk()->assertJsonCount(0);

        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));
        $this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}")->assertForbidden();
        $this->getJson("/api/front-desk/payments?patient_id={$patient->id}")->assertForbidden();
    }

    public function test_what_the_desk_adds_later_in_the_day_joins_the_same_bill_numbers(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        $patient = Patient::factory()->create();
        $visit = Appointment::create(['patient_id' => $patient->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now()->format('Y-m-d H:i'), 'status' => 'arrived', 'token_no' => 1]);
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $dressing = Service::create(['name' => 'Dressing', 'type' => 'other', 'price' => 150, 'is_active' => true]);
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);
        $fbs = LabTest::create(['name' => 'FBS', 'price' => 80]);
        $fbs->parameters()->create(['name' => 'Fasting Blood Sugar']);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $first = $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'appointment_id' => $visit->id, 'services' => [['service_id' => $ecg->id]], 'test_ids' => [$cbp->id]])->assertCreated()->json('made');
        // Paid in full, then more is asked for: it goes on the same two bills, which are then partly due.
        $this->postJson('/api/front-desk/collect', ['patient_id' => $patient->id, 'bill_ids' => $first, 'amount' => 650, 'mode' => 'cash'])->assertOk();
        $second = $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'appointment_id' => $visit->id, 'services' => [['service_id' => $dressing->id]], 'test_ids' => [$fbs->id, $cbp->id]])->assertCreated()->json('made');

        $this->assertSame($first, $second);
        $this->assertSame([2, 1], [Bill::count(), LabOrder::count()]);
        [$services, $lab] = [Bill::find($first[0]), Bill::find($first[1])];
        $this->assertSame(['ECG', 'Dressing'], $services->items->pluck('description')->all());
        $this->assertSame([450.0, 300.0, 150.0], [(float) $services->total, (float) $services->paid, (float) $services->due]);
        $this->assertSame([780.0, 350.0, 430.0], [(float) $lab->total, (float) $lab->paid, (float) $lab->due]);
        // The test asked for again is a second sample on the same order, numbered so the lab tells them apart.
        $this->assertSame(['CBP (1st)', 'CBP (2nd)', 'FBS'], LabOrder::firstOrFail()->items()->orderBy('test_name')->orderBy('repeat_no')->get()->map(fn ($i) => $i->label())->all());

        // With no visit, the same patient's additions make bills of their own, apart from the visit's.
        $walkIn = $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id]]])->assertCreated()->json('made');
        $this->assertNotSame($first[0], $walkIn[0]);
        // A cancelled bill is not added to: the next charge makes a new one.
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->postJson("/api/bills/{$walkIn[0]}/cancel", ['reason' => 'Entered twice'])->assertOk();
        $again = $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id]]])->assertCreated()->json('made');
        $this->assertNotSame($walkIn[0], $again[0]);
    }

    public function test_one_line_is_removed_from_a_bill_and_a_lab_test_leaves_the_lab_order_with_it(): void
    {
        $patient = Patient::factory()->create();
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $dressing = Service::create(['name' => 'Dressing', 'type' => 'other', 'price' => 150, 'is_active' => true]);
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);
        $fbs = LabTest::create(['name' => 'FBS', 'price' => 80]);
        $fbs->parameters()->create(['name' => 'Fasting Blood Sugar']);

        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        [$servicesId, $labId] = $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id], ['service_id' => $dressing->id]], 'test_ids' => [$cbp->id, $fbs->id], 'test_counts' => [$cbp->id => 2]])->assertCreated()->json('made');
        [$services, $lab] = [Bill::find($servicesId), Bill::find($labId)];
        $order = LabOrder::firstOrFail();
        $this->assertSame(3, $order->items()->count());

        // A service entered by mistake comes off its bill alone.
        $this->deleteJson("/api/bills/{$services->id}/items/".$services->items->firstWhere('description', 'Dressing')->id)->assertOk()->assertJsonPath('total', 300);

        // A test entered by mistake comes off the lab bill and off the lab's order, its result lines with it.
        $this->deleteJson("/api/bills/{$lab->id}/items/".$lab->items->firstWhere('description', 'FBS')->id)->assertOk()->assertJsonPath('total', 700);
        $this->assertSame(['CBP (1st)', 'CBP (2nd)'], $order->items()->orderBy('repeat_no')->get()->map(fn ($i) => $i->label())->all());

        // Once the lab has the sample, the test stays: a refund is the way then. And the last line is not removed: the bill is cancelled instead.
        $this->putJson("/api/lab/orders/{$order->id}/collect", ['all' => true])->assertOk();
        $this->deleteJson("/api/bills/{$lab->id}/items/".$lab->items()->first()->id)->assertStatus(422)->assertJsonValidationErrors('item');
        $this->assertSame(2, $order->items()->count());
    }

    public function test_a_lab_test_and_a_package_take_a_discount_of_their_own_when_they_are_added(): void
    {
        $patient = Patient::factory()->create();
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);
        $fbs = LabTest::create(['name' => 'FBS', 'price' => 80]);
        $fbs->parameters()->create(['name' => 'Fasting Blood Sugar']);
        $package = LabPackage::create(['name' => 'Diabetes check', 'price' => 500, 'is_active' => true]);
        $package->tests()->sync([$fbs->id]);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $ask = ['patient_id' => $patient->id, 'test_ids' => [$cbp->id], 'test_counts' => [$cbp->id => 2], 'package_ids' => [$package->id], 'test_discounts' => [$cbp->id => 100], 'package_discounts' => [$package->id => 50]];

        // A discount with no reason, or of more than the line is worth, saves nothing at all: no bill, no lab order.
        $this->postJson('/api/front-desk/charges', $ask)->assertStatus(422)->assertJsonValidationErrors(['discount_reason', 'discount_allowed_by']);
        $why = ['discount_reason' => 'Staff family', 'discount_allowed_by' => 'Dr Rao'];
        $this->postJson('/api/front-desk/charges', ['test_discounts' => [$cbp->id => 701]] + $ask + $why)->assertStatus(422)->assertJsonValidationErrors('test_discounts');
        $this->postJson('/api/front-desk/charges', ['package_discounts' => [$package->id => 501]] + $ask + $why)->assertStatus(422)->assertJsonValidationErrors('package_discounts');
        $this->assertSame([0, 0], [Bill::count(), LabOrder::count()]);

        // One reason covers the services bill and the lab bill made in the same step.
        [$servicesId, $labId] = $this->postJson('/api/front-desk/charges', $ask + $why + ['services' => [['service_id' => $ecg->id, 'line_discount' => 20]]])->assertCreated()->json('made');
        [$services, $lab] = [Bill::find($servicesId), Bill::find($labId)];
        $this->assertSame([280.0, 'Staff family', 'Dr Rao'], [(float) $services->total, $services->discount_reason, $services->discount_allowed_by]);
        // The package at 500 less 50; CBP twice at 350 less 100. The bill's own discount stays nil: these are on the lines.
        $this->assertSame([['Diabetes check (package)', 50.0, 450.0], ['CBP', 100.0, 600.0]], $lab->items->map(fn ($i) => [$i->description, (float) $i->discount, (float) $i->amount])->all());
        $this->assertSame([1050.0, 0.0, 'Staff family', 'Dr Rao'], [(float) $lab->total, (float) $lab->discount, $lab->discount_reason, $lab->discount_allowed_by]);
        // The lab's own list is as it would be with no discount: every test is still to be done.
        $this->assertSame(3, LabOrder::firstOrFail()->items()->count());

        // More added the same day joins the same lab bill; its reason is already known, so it is not asked again.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'test_ids' => [$cbp->id], 'test_discounts' => [$cbp->id => 30]])->assertCreated()->assertJsonPath('made.0', $labId);
        $this->assertSame(1370.0, (float) $lab->fresh()->total);
        // The day's bills tell the desk why each was discounted.
        $this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}")->assertOk()->assertJsonPath('bills.1.discount_reason', 'Staff family')->assertJsonPath('bills.1.items.1.discount', 100);

        // The lab's own order form may do the same; a ward's order may not: its discount is given on the IPD bill.
        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech']));
        $other = Patient::factory()->create();
        $this->postJson('/api/lab/orders', ['patient_id' => $other->id, 'test_ids' => [$cbp->id], 'test_discounts' => [$cbp->id => 50]] + $why)->assertCreated();
        $this->assertSame(300.0, (float) Bill::where('patient_id', $other->id)->firstOrFail()->total);
    }

    public function test_the_discount_on_a_line_already_on_a_bill_is_given_changed_and_taken_off(): void
    {
        $patient = Patient::factory()->create();
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'gst_percent' => 0, 'is_active' => true]);
        $dressing = Service::create(['name' => 'Dressing', 'type' => 'other', 'price' => 150, 'is_active' => true]);
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);

        Sanctum::actingAs($desk = User::factory()->create(['role' => 'frontdesk']));
        [$servicesId, $labId] = $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id], ['service_id' => $dressing->id, 'quantity' => 2]], 'test_ids' => [$cbp->id]])->assertCreated()->json('made');
        $services = Bill::find($servicesId);
        [$ecgLine, $dressingLine] = [$services->items->firstWhere('description', 'ECG'), $services->items->firstWhere('description', 'Dressing')];
        $cbpLine = Bill::find($labId)->items->first();
        $why = ['discount_reason' => 'Cannot afford', 'discount_allowed_by' => 'Dr Rao'];

        // Like every discount, it needs its reason and who allowed it, and cannot be more than the line.
        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 50])->assertStatus(422)->assertJsonValidationErrors(['discount_reason', 'discount_allowed_by']);
        $this->putJson("/api/bills/{$servicesId}/items/{$dressingLine->id}", ['line_discount' => 301] + $why)->assertStatus(422)->assertJsonValidationErrors('line_discount');
        // A line of another bill is not found on this one.
        $this->putJson("/api/bills/{$servicesId}/items/{$cbpLine->id}", ['line_discount' => 50] + $why)->assertNotFound();
        $this->assertSame(600.0, (float) $services->fresh()->total);

        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 50] + $why)->assertOk()->assertJsonPath('total', 550)->assertJsonPath('discount_reason', 'Cannot afford');
        $this->assertSame([50.0, 250.0], [(float) $ecgLine->fresh()->discount, (float) $ecgLine->fresh()->amount]);
        $this->assertDatabaseHas('audit_logs', ['action' => 'bill.discount', 'user_id' => $desk->id, 'subject_id' => $servicesId]);
        // A second discount on the same bill keeps the reason already given.
        $this->putJson("/api/bills/{$servicesId}/items/{$dressingLine->id}", ['line_discount' => 100])->assertOk()->assertJsonPath('total', 450);

        // Paid in full, then more is taken off: the difference goes back in the same step, or nothing changes.
        $this->postJson('/api/front-desk/collect', ['patient_id' => $patient->id, 'bill_ids' => [$servicesId], 'amount' => 450, 'mode' => 'upi'])->assertOk();
        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 120])->assertStatus(422)->assertJsonValidationErrors('line_discount');
        $this->assertSame(50.0, (float) $ecgLine->fresh()->discount);
        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 120, 'refund_excess' => true, 'refund_mode' => 'upi'])->assertOk()->assertJsonPath('total', 380)->assertJsonPath('paid', 380);
        $this->assertSame([70.0, 'upi'], [(float) Payment::where('type', 'refund')->firstOrFail()->amount, Payment::where('type', 'refund')->firstOrFail()->mode]);

        // Taken off again, the money is due once more; when the last discount goes, so does its reason.
        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 0])->assertOk()->assertJsonPath('total', 500)->assertJsonPath('discount_reason', 'Cannot afford');
        $this->putJson("/api/bills/{$servicesId}/items/{$dressingLine->id}", ['line_discount' => 0])->assertOk()->assertJsonPath('total', 600)->assertJsonPath('discount_reason', null);
        $this->assertSame(220.0, (float) $services->fresh()->due);

        // A lab test's line takes one the same way, by the lab's own staff too; other staff may not.
        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech']));
        $this->putJson("/api/bills/{$labId}/items/{$cbpLine->id}", ['line_discount' => 35] + $why)->assertOk()->assertJsonPath('total', 315);
        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 10] + $why)->assertForbidden();
        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));
        $this->putJson("/api/bills/{$labId}/items/{$cbpLine->id}", ['line_discount' => 0])->assertForbidden();

        // Nothing more on a cancelled bill.
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->postJson("/api/bills/{$labId}/cancel", ['reason' => 'Entered twice'])->assertOk();
        $this->putJson("/api/bills/{$labId}/items/{$cbpLine->id}", ['line_discount' => 0])->assertStatus(422)->assertJsonValidationErrors('bill');

        // Nor on a bill of a day that has been closed: what that day's bills were worth was counted in its closing.
        DayClose::create(['day' => today()->toDateString(), 'closed_by_name' => 'Admin', 'closed_at' => now(), 'expected_cash' => 0, 'counted_cash' => 0, 'variance' => 0, 'snapshot' => []]);
        $this->putJson("/api/bills/{$servicesId}/items/{$ecgLine->id}", ['line_discount' => 40] + $why)->assertStatus(423);
        $this->assertSame([0.0, 600.0, null], [(float) $ecgLine->fresh()->discount, (float) $services->fresh()->total, $services->fresh()->discount_reason]);
    }

    public function test_the_lab_takes_one_payment_for_several_lab_bills_but_not_for_other_bills(): void
    {
        $patient = Patient::factory()->create();
        $cbp = LabTest::create(['name' => 'CBP', 'price' => 350]);
        $cbp->parameters()->create(['name' => 'Haemoglobin']);
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'test_ids' => [$cbp->id]])->assertCreated();
        // Yesterday's lab bill: today's tests are a bill of their own (the same day's would join it).
        Bill::where('kind', 'lab')->firstOrFail()->forceFill(['created_at' => now()->subDay()])->save();
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'test_ids' => [$cbp->id]])->assertCreated();
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id]]])->assertCreated();
        $lab = Bill::where('kind', 'lab')->pluck('id')->all();
        $services = Bill::where('kind', '!=', 'lab')->value('id');

        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech']));
        // A services bill in the lot stops all of it: nothing is paid.
        $this->postJson('/api/lab/collect', ['patient_id' => $patient->id, 'bill_ids' => [...$lab, $services], 'amount' => 1000, 'mode' => 'cash'])->assertForbidden();
        $this->assertSame(0, Payment::count());

        $this->postJson('/api/lab/collect', ['patient_id' => $patient->id, 'bill_ids' => $lab, 'amount' => 700, 'mode' => 'upi'])->assertOk();
        $this->assertSame([350.0, 350.0], Bill::whereIn('id', $lab)->get()->map(fn (Bill $b) => (float) $b->paid)->all());
        $this->assertSame(0.0, (float) Bill::find($services)->paid);
    }

    public function test_lines_given_on_paper_are_noted_so_a_later_print_can_be_of_only_what_was_added(): void
    {
        $this->travelTo(now()->startOfDay()->addHours(9));
        $patient = Patient::factory()->create();
        $other = Patient::factory()->create();
        $ecg = Service::create(['name' => 'ECG', 'type' => 'other', 'price' => 300, 'is_active' => true]);
        $dressing = Service::create(['name' => 'Dressing', 'type' => 'other', 'price' => 150, 'is_active' => true]);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        // The morning's bill, and someone else's.
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $ecg->id]]])->assertCreated();
        $this->postJson('/api/front-desk/charges', ['patient_id' => $other->id, 'services' => [['service_id' => $ecg->id]]])->assertCreated();
        $morning = $this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}")->assertOk()->assertJsonPath('bills.0.items.0.printed_at', null)->json('bills.0.items.0');
        $this->assertNotNull($morning['added_at']);
        $theirs = Bill::where('patient_id', $other->id)->first()->items()->first();

        // Printing it notes the line; another patient's line sent with it is left alone.
        $changed = Bill::where('patient_id', $patient->id)->first()->items()->first()->updated_at;
        $this->postJson('/api/front-desk/bill-items/printed', ['patient_id' => $patient->id, 'item_ids' => [$morning['id'], $theirs->id]])->assertOk()->assertJsonPath('marked', 1);
        $this->assertNull($theirs->fresh()->printed_at);
        $this->assertEquals($changed, Bill::where('patient_id', $patient->id)->first()->items()->first()->updated_at);

        // In the evening a service is added: it alone is still to be given on paper.
        $this->travel(6)->hours();
        $this->postJson('/api/front-desk/charges', ['patient_id' => $patient->id, 'services' => [['service_id' => $dressing->id]]])->assertCreated();
        $lines = collect($this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}")->assertOk()->json('bills'))->flatMap(fn ($b) => $b['items']);
        $this->assertSame(['Dressing'], $lines->whereNull('printed_at')->pluck('description')->all());
        $first = $lines->firstWhere('description', 'ECG')['printed_at'];

        // A second print of everything keeps the time of the first print.
        $this->travel(1)->hours();
        $this->postJson('/api/front-desk/bill-items/printed', ['patient_id' => $patient->id, 'item_ids' => $lines->pluck('id')->all()])->assertOk()->assertJsonPath('marked', 1);
        $this->assertSame($first, collect($this->getJson("/api/front-desk/day-bills?patient_id={$patient->id}")->json('bills'))->flatMap(fn ($b) => $b['items'])->firstWhere('description', 'ECG')['printed_at']);

        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));
        $this->postJson('/api/front-desk/bill-items/printed', ['patient_id' => $patient->id, 'item_ids' => [$morning['id']]])->assertForbidden();
    }
}
