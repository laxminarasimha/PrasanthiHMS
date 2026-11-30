<?php

namespace Tests\Feature;

use App\Models\AdmissionCharge;
use App\Models\AdmissionPayment;
use App\Models\Bed;
use App\Models\Medicine;
use App\Models\Patient;
use App\Models\PharmacySale;
use App\Models\PharmacySaleItem;
use App\Models\StockBatch;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The inpatient bill printed as separate bills (2026-11-30): each pharmacy bill on the IPD bill printed as the counter
 * made it, beside the summary and the services bill. The case gives its pharmacy bills in full only when the print
 * asks, and reading them changes nothing.
 */
class IpdBillPrintTest extends TestCase
{
    use RefreshDatabase;

    private User $doctor;

    private Patient $patient;

    protected function setUp(): void
    {
        parent::setUp();
        $this->doctor = User::factory()->create(['role' => 'doctor']);
        $this->patient = Patient::factory()->create();
        Sanctum::actingAs($this->doctor);
    }

    private function stock(string $name, string $batch = 'B1'): StockBatch
    {
        return StockBatch::create([
            'medicine_id' => Medicine::create(['name' => $name, 'gst_percent' => 12, 'units_per_pack' => 10])->id,
            'batch_no' => $batch, 'expiry' => '2027-08-31', 'units_per_pack' => 10, 'packs' => 5, 'pack_price' => 15,
            'pack_mrp' => 50, 'unit_mrp' => 5, 'gst_percent' => 12, 'units_received' => 50, 'units_in_stock' => 50,
        ]);
    }

    private function admit(?Patient $patient = null): int
    {
        return $this->postJson('/api/ipd/admissions', [
            'patient_id' => ($patient ?? $this->patient)->id, 'doctor_id' => $this->doctor->id, 'bed_id' => Bed::create(['ward' => 'General', 'bed_no' => (string) random_int(1, 9999)])->id,
            'admitted_at' => now()->subDay()->format('Y-m-d H:i'),
        ])->assertCreated()->json('id');
    }

    /** @param list<array{0: StockBatch, 1: int}> $lines */
    private function sell(array $lines, ?int $admission, float $paid = 0, ?Patient $patient = null): array
    {
        $patient ??= $this->patient;

        return $this->postJson('/api/pharmacy/sales', [
            'patient_id' => $patient->id, 'customer_name' => $patient->name, 'paid' => $paid, 'payment_mode' => 'cash', 'admission_id' => $admission,
            'items' => array_map(fn ($line) => ['stock_batch_id' => $line[0]->id, 'quantity' => $line[1]], $lines),
        ])->assertCreated()->json();
    }

    public function test_the_case_gives_each_pharmacy_bill_in_full_only_when_the_print_asks(): void
    {
        $admission = $this->admit();
        $url = "/api/ipd/admissions/{$admission}";
        $cetirizine = $this->stock('Cetirizine 10mg Tablet', 'C-11');
        $pantoprazole = $this->stock('Pantoprazole 40mg Tablet', 'P-22');

        // Two bills for the ward: 70 straight onto the IPD bill, then 50 of which 20 was paid at the counter.
        $first = $this->sell([[$cetirizine, 10], [$pantoprazole, 4]], $admission);
        $second = $this->sell([[$cetirizine, 10]], $admission, 20);
        // Four tablets of the first come back: 20 comes off the IPD bill.
        $this->postJson("/api/pharmacy/sales/{$first['id']}/returns", ['refund_mode' => 'cash', 'items' => [['id' => $first['items'][0]['id'], 'quantity' => 4]]])->assertCreated();
        // A bill paid in full at the counter is not on the IPD bill, nor is another patient's.
        $this->sell([[$pantoprazole, 1]], null, 5);
        $other = Patient::factory()->create();
        $this->sell([[$pantoprazole, 2]], $this->admit($other), 0, $other);

        // The case as every screen reads it carries no pharmacy bills of its own.
        $this->assertArrayNotHasKey('pharmacy_bills', $this->getJson($url)->assertOk()->json());

        $before = [AdmissionCharge::count(), AdmissionPayment::count(), PharmacySale::count(), PharmacySaleItem::count(), PharmacySale::sum('ipd_transfer'), PharmacySale::sum('paid')];
        $case = $this->getJson("{$url}?pharmacy_bills=1")->assertOk()->assertJsonPath('total', 80)->assertJsonCount(2, 'pharmacy_bills')->json();
        // Reading them saves nothing.
        $this->assertEquals($before, [AdmissionCharge::count(), AdmissionPayment::count(), PharmacySale::count(), PharmacySaleItem::count(), PharmacySale::sum('ipd_transfer'), PharmacySale::sum('paid')]);

        [$one, $two] = $case['pharmacy_bills'];
        $this->assertSame([$first['bill_no'], $second['bill_no']], [$one['bill_no'], $two['bill_no']]);
        $this->assertSame($first['sold_at'], $one['sold_at']);
        // The first as the counter made it: 70, 20 of it taken back, the other 50 on the IPD bill, nothing paid at the counter.
        $this->assertEquals([70, 70, 0, 0, 20, 0, 50], [$one['subtotal'], $one['total'], $one['discount'], $one['round_off'], $one['returned'], $one['paid'], $one['ipd_transfer']]);
        $this->assertFalse($one['deleted']);
        $this->assertSame(['Cetirizine 10mg Tablet', 'Pantoprazole 40mg Tablet'], array_column($one['items'], 'name'));
        $this->assertSame(['C-11', 'P-22'], array_column($one['items'], 'batch'));
        $this->assertSame(['2027-08-31', '2027-08-31'], array_column($one['items'], 'expiry'));
        $this->assertEquals([10, 4], array_column($one['items'], 'quantity'));
        $this->assertEquals([4, 0], array_column($one['items'], 'returned'));
        $this->assertEquals([5, 5], array_column($one['items'], 'rate'));
        $this->assertEquals([12, 12], array_column($one['items'], 'gst_percent'));
        $this->assertEquals([0, 0], array_column($one['items'], 'discount_percent'));
        $this->assertEquals([50, 20], array_column($one['items'], 'amount'));
        $this->assertGreaterThan(0, $one['tax']);
        // The second: 20 at the counter, 30 on the IPD bill.
        $this->assertEquals([50, 20, 30], [$two['total'], $two['paid'], $two['ipd_transfer']]);

        // What the bills put on the IPD bill is what the case's pharmacy lines come to, the medicines returned included.
        $lines = collect($case['charges'])->whereIn('source_type', ['pharmacy', 'pharmacy_return']);
        $this->assertEquals(80, $lines->sum('amount'));
        $this->assertEquals($lines->sum('amount'), $one['ipd_transfer'] + $two['ipd_transfer']);
        $this->assertSame([$first['id'], $second['id']], $lines->pluck('source_id')->unique()->sort()->values()->all());
    }

    public function test_a_pharmacy_bill_taken_off_the_case_is_no_longer_listed(): void
    {
        $admission = $this->admit();
        $url = "/api/ipd/admissions/{$admission}";
        $sale = $this->sell([[$this->stock('Cetirizine 10mg Tablet'), 10]], $admission);
        $line = collect($this->getJson($url)->json('charges'))->firstWhere('source_id', $sale['id']);

        $this->getJson("{$url}?pharmacy_bills=1")->assertOk()->assertJsonCount(1, 'pharmacy_bills');
        $this->deleteJson("{$url}/charges/{$line['id']}")->assertOk()->assertJsonPath('total', 0);
        $this->getJson("{$url}?pharmacy_bills=1")->assertOk()->assertJsonCount(0, 'pharmacy_bills');
    }
}
