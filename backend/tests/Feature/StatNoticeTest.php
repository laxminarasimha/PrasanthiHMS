<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionOrder;
use App\Models\Bed;
use App\Models\Branch;
use App\Models\Patient;
use App\Models\User;
use App\Support\PhoneNotice;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Exceptions;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Schema;
use Laravel\Sanctum\Sanctum;
use Tests\Concerns\FakePhone;
use Tests\TestCase;

/**
 * The phone notice for a STAT medicine: the ward's nurses who have notices on are told the patient and the bed, never
 * the medicine, the dose, the route or why; nobody hears of an order they wrote themselves; and a notice that fails
 * never fails the order. Made-up staff, patients and medicines throughout.
 */
class StatNoticeTest extends TestCase
{
    use FakePhone, RefreshDatabase;

    private Branch $here;

    private Admission $case;

    private string $orders;

    private User $doctor;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 09:40');
        $this->here = Branch::create(['name' => 'Sample Hospital']);
        Http::fake(['*' => Http::response('', 201)]);
        $this->doctor = $this->user('doctor', ['name' => 'Dr Sample Doctor']);
        $bed = Bed::create(['ward' => 'General Ward', 'bed_no' => '4', 'daily_charge' => 800]);
        $this->case = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $bed->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted']);
        $this->orders = "/api/ipd/admissions/{$this->case->id}/chart/orders";
    }

    private function user(string $role, array $more = []): User
    {
        return User::factory()->create($more + ['role' => $role, 'branch_id' => $this->here->id]);
    }

    private function withPhone(User $user): User
    {
        $this->switchOn($user, $this->phoneOf($user));

        return $user;
    }

    private function phoneOf(User $user): string
    {
        return 'https://fcm.googleapis.com/fcm/send/sample-ward-phone-'.$user->id;
    }

    /** @return list<array<string, mixed>> */
    private function told(User $user): array
    {
        return $this->sentTo($this->phoneOf($user));
    }

    private function stat(array $more = []): array
    {
        return $more + ['kind' => 'medicine', 'title' => 'Inj Sample Ceftriaxone', 'dose' => '1 g', 'route' => 'IV', 'frequency' => 'STAT', 'stat' => true, 'slots' => [], 'instructions' => 'Sample reason for the dose'];
    }

    public function test_a_stat_tells_the_wards_nurses_the_patient_and_bed_and_nobody_else(): void
    {
        $writer = $this->withPhone($this->doctor);
        $other = $this->withPhone($this->user('doctor'));
        $admin = $this->withPhone($this->user('admin'));
        $nurseA = $this->withPhone($this->user('nurse'));
        $nurseB = $this->withPhone($this->user('nurse'));
        $unticked = $this->withPhone($this->user('nurse', ['permissions' => ['canChartIpd' => false]]));
        $noIpd = $this->withPhone($this->user('nurse', ['permissions' => ['canWorkIpd' => false]]));
        $desk = $this->withPhone($this->user('frontdesk'));
        $deskCharting = $this->withPhone($this->user('frontdesk', ['permissions' => ['canChartIpd' => true]]));
        $this->user('nurse'); // no phone switched on

        $this->assertSame(['stat', 'task', 'leave', 'expense', 'test'], PhoneNotice::kindsFor($deskCharting));
        $this->assertNotContains('stat', PhoneNotice::kindsFor($unticked));
        $this->assertNotContains('stat', PhoneNotice::kindsFor($noIpd));

        Sanctum::actingAs($writer);
        $this->postJson($this->orders, $this->stat())->assertCreated();
        $id = $this->case->id;
        $expected = [['title' => 'STAT medicine ordered', 'body' => 'Sample Patient · General Ward · Bed 4', 'url' => "/ipd/{$id}?tab=charts&part=medicines", 'tag' => "stat-{$id}", 'kind' => 'stat']];
        $this->assertSame($expected, $this->told($nurseA));
        $this->assertSame($expected, $this->told($nurseB));
        $this->assertSame($expected, $this->told($deskCharting));
        foreach ([$writer, $other, $admin, $unticked, $noIpd, $desk] as $person) {
            $this->assertSame([], $this->told($person));
        }
        $this->assertNothingPrivate($this->told($nurseA), ['Ceftriaxone', '1 g', 'IV', 'Sample reason']);

        // Other orders tell nobody; nor does a page not refreshed, unless it writes "Stat".
        $this->postJson($this->orders, ['kind' => 'medicine', 'title' => 'Inj Sample BD', 'frequency' => 'BD'])->assertCreated();
        $this->postJson($this->orders, ['kind' => 'instruction', 'title' => 'Sample instruction, STAT'])->assertCreated();
        $this->assertCount(1, $this->told($nurseA));
        $this->postJson($this->orders, ['kind' => 'medicine', 'title' => 'Inj Sample Older Page', 'frequency' => 'Stat'])->assertCreated();
        $this->assertCount(2, $this->told($nurseA));
    }

    public function test_a_stat_taken_by_telephone_tells_the_other_nurses_and_not_the_one_who_wrote_it(): void
    {
        $nurseA = $this->withPhone($this->user('nurse'));
        $nurseB = $this->withPhone($this->user('nurse'));

        Sanctum::actingAs($nurseA);
        $this->postJson($this->orders, $this->stat(['telephone_doctor_id' => $this->doctor->id]))->assertCreated();
        $this->assertSame([], $this->told($nurseA));
        $this->assertCount(1, $this->told($nurseB));
        $this->assertTrue(AdmissionOrder::firstOrFail()->stat);
    }

    public function test_a_notice_that_fails_never_fails_the_order(): void
    {
        $this->withPhone($this->user('nurse'));
        Exceptions::fake();
        Schema::drop('push_subscriptions');

        Sanctum::actingAs($this->doctor);
        $this->postJson($this->orders, $this->stat())->assertCreated();
        Exceptions::assertReported(QueryException::class);
        $this->assertSame(1, AdmissionOrder::count());
    }

    private function assertNothingPrivate(array $notices, array $words): void
    {
        foreach ($notices as $notice) {
            foreach ($words as $word) {
                $this->assertStringNotContainsString($word, $notice['title'].' '.$notice['body']);
            }
        }
    }
}
