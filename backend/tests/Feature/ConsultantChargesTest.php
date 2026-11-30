<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\AdmissionCharge;
use App\Models\Branch;
use App\Models\DayClose;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * What the patient is charged for a consultant's visit in the ward: the line that goes on the IPD bill by itself when
 * the ward writes the visit down, follows which visit is the first, and comes off with the visit.
 */
class ConsultantChargesTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;

    private User $nurse;

    private User $visiting;

    private Admission $admission;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-24 11:00:00');
        $here = Branch::create(['name' => 'Sample Hospital']);
        $user = fn (string $role, array $more = []) => User::factory()->create($more + ['role' => $role, 'branch_id' => $here->id]);
        $this->admin = $user('admin', ['name' => 'Owner']);
        $this->nurse = $user('nurse', ['name' => 'Ward Nurse']);
        $this->visiting = $user('doctor', ['name' => 'Dr Visiting']);
        $this->admission = Admission::create(['branch_id' => $here->id, 'patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => $user('doctor', ['name' => 'Dr Own Case'])->id, 'admitted_at' => '2026-11-20 09:00', 'status' => 'admitted', 'created_by' => $this->admin->id]);
        Sanctum::actingAs($this->nurse);
    }

    private function add(string $date, ?User $doctor = null)
    {
        return $this->postJson("/api/ipd/admissions/{$this->admission->id}/consultant-visits", ['doctor_id' => ($doctor ?? $this->visiting)->id, 'visited_on' => $date]);
    }

    /** The visits' lines on the IPD bill, oldest day first: [day, what it says, amount]. */
    private function lines(): array
    {
        return AdmissionCharge::where('admission_id', $this->admission->id)->where('source_type', 'consultant_visit')->orderBy('charged_on')->orderBy('id')->get()
            ->map(fn (AdmissionCharge $c) => [$c->charged_on->format('Y-m-d'), $c->description, (float) $c->amount])->all();
    }

    private function total(): float
    {
        return (float) $this->admission->fresh()->total;
    }

    public function test_a_visit_goes_on_the_ipd_bill_by_itself_the_first_at_one_amount_and_later_days_at_another(): void
    {
        $first = $this->add('2026-11-21')->assertCreated()->assertJsonPath('charge.on_bill', true)->assertJsonPath('charge.amount', 1000)->json('id');
        $this->add('2026-11-22')->assertCreated()->assertJsonPath('charge.amount', 500);
        $this->assertSame([['2026-11-21', 'Consultant visit · Dr Visiting (first visit)', 1000.0], ['2026-11-22', 'Consultant visit · Dr Visiting (later visit)', 500.0]], $this->lines());
        $this->assertSame(1500.0, $this->total());
        $line = AdmissionCharge::where('source_id', $first)->where('source_type', 'consultant_visit')->firstOrFail();
        $this->assertSame(['Consultant visit', $this->nurse->id, 1.0], [$line->category, $line->created_by, $line->quantity]);
        // The ward sees what each visit is charged, though not what the consultant is paid for it.
        $shown = $this->getJson("/api/ipd/admissions/{$this->admission->id}/consultant-visits")->assertOk()->assertJsonPath('charges.on_bill', true)->json('visits');
        $this->assertSame([[true, 1000, false], [true, 500, false]], array_map(fn ($v) => [$v['charge']['on_bill'], $v['charge']['amount'], array_key_exists('fee', $v)], $shown));

        // Another consultant's first visit to the same patient is a first visit of their own.
        $this->add('2026-11-22', User::factory()->create(['role' => 'doctor', 'name' => 'Dr Second']))->assertCreated()->assertJsonPath('charge.amount', 1000);
        $this->assertSame(2500.0, $this->total());
    }

    public function test_the_lines_follow_which_visit_is_the_first_and_a_visit_taken_off_takes_its_line_with_it(): void
    {
        $this->add('2026-11-22')->assertCreated();
        $this->add('2026-11-23')->assertCreated();
        // A visit written afterwards for an earlier day becomes the first: the one that was first is now a later day's.
        $earliest = $this->add('2026-11-21')->assertCreated()->assertJsonPath('charge.amount', 1000)->json('id');
        $this->assertSame([['2026-11-21', 'Consultant visit · Dr Visiting (first visit)', 1000.0], ['2026-11-22', 'Consultant visit · Dr Visiting (later visit)', 500.0], ['2026-11-23', 'Consultant visit · Dr Visiting (later visit)', 500.0]], $this->lines());
        $this->assertSame(2000.0, $this->total());

        // Taken off: its line leaves the bill (kept on record as removed), and the next day's becomes the first visit.
        $this->postJson("/api/consultant-visits/{$earliest}/cancel", ['reason' => 'Written down for the wrong patient'])->assertOk();
        $this->assertSame([['2026-11-22', 'Consultant visit · Dr Visiting (first visit)', 1000.0], ['2026-11-23', 'Consultant visit · Dr Visiting (later visit)', 500.0]], $this->lines());
        $this->assertSame(1500.0, $this->total());
        $gone = AdmissionCharge::withTrashed()->where('source_id', $earliest)->where('source_type', 'consultant_visit')->firstOrFail();
        $this->assertSame([true, $this->nurse->id], [$gone->trashed(), $gone->deleted_by]);
    }

    public function test_an_approved_or_numbered_bill_is_left_as_it_is(): void
    {
        $visit = $this->add('2026-11-21')->assertCreated()->json('id');
        // The bill is approved: a new visit is still written down (the consultant is paid for it), but stays off the bill, and says why.
        $this->admission->forceFill(['bill_approved_at' => now(), 'bill_approved_by' => $this->admin->id])->save();
        $late = $this->add('2026-11-22')->assertCreated()->assertJsonPath('charge.on_bill', false)->assertJsonPath('charge.blocked', 'the IPD bill has been approved')->json('id');
        $this->assertSame(1000.0, $this->total());
        $this->postJson("/api/consultant-visits/{$late}/bill")->assertStatus(422)->assertJsonValidationErrors('bill');
        // Nor is a visit that is on the approved bill taken off.
        $this->postJson("/api/consultant-visits/{$visit}/cancel", ['reason' => 'Entered twice'])->assertStatus(422)->assertJsonValidationErrors('visit');
        $this->assertCount(1, $this->lines());

        // Approval withdrawn: the visit left off is put on by hand, once.
        $this->admission->forceFill(['bill_approved_at' => null, 'bill_approved_by' => null])->save();
        $this->postJson("/api/consultant-visits/{$late}/bill")->assertOk()->assertJsonPath('charge.on_bill', true)->assertJsonPath('charge.amount', 500);
        $this->postJson("/api/consultant-visits/{$late}/bill")->assertOk();
        $this->assertSame([1500.0, 2], [$this->total(), count($this->lines())]);

        // On a numbered bill it stays as printed: the visit is not taken off until that bill is cancelled.
        Sanctum::actingAs($this->admin);
        $this->postJson("/api/ipd/admissions/{$this->admission->id}/bills", [])->assertSuccessful();
        $this->postJson("/api/consultant-visits/{$visit}/cancel", ['reason' => 'Entered twice'])->assertStatus(422)->assertJsonValidationErrors('visit');
        $this->assertSame(1500.0, $this->total());
    }

    public function test_the_hospital_sets_what_is_charged_and_may_leave_it_to_the_ward_to_put_on_the_bill(): void
    {
        Sanctum::actingAs($this->admin);
        // What the consultant is paid is saved as before, and what the patient is charged stays unless it is sent too.
        $this->putJson('/api/consultants/rates', ['first_visit' => 1200, 'later_visit' => 600])->assertOk()->assertJsonPath('charges.first_charge', 1000)->assertJsonPath('charges.on_bill', true);
        $this->putJson('/api/consultants/rates', ['first_visit' => 1200, 'later_visit' => 600, 'first_charge' => 1500, 'later_charge' => 700, 'on_bill' => false])->assertOk()
            ->assertJsonPath('first_visit', 1200)->assertJsonPath('charges.first_charge', 1500)->assertJsonPath('charges.later_charge', 700)->assertJsonPath('charges.on_bill', false);
        $this->getJson('/api/consultants?month=2026-11')->assertOk()->assertJsonPath('charges.on_bill', false)->assertJsonPath('rates.first_visit', 1200);

        // Switched off: the visit is written down with nothing on the bill, and the ward puts it on when it should be charged.
        Sanctum::actingAs($this->nurse);
        $visit = $this->add('2026-11-21')->assertCreated()->assertJsonPath('charge.on_bill', false)->assertJsonPath('charge.amount', 1500)->assertJsonPath('charge.blocked', null)->json('id');
        $this->assertSame(0.0, $this->total());
        $this->postJson("/api/consultant-visits/{$visit}/bill")->assertOk()->assertJsonPath('charge.on_bill', true);
        $this->assertSame([['2026-11-21', 'Consultant visit · Dr Visiting (first visit)', 1500.0]], $this->lines());

        // Taken off the bill by hand at the IPD desk, it is simply not on the bill: the visit stands, and can be put back.
        Sanctum::actingAs($this->admin);
        $line = AdmissionCharge::where('source_id', $visit)->where('source_type', 'consultant_visit')->firstOrFail();
        $this->deleteJson("/api/ipd/admissions/{$this->admission->id}/charges/{$line->id}")->assertSuccessful();
        $this->getJson("/api/ipd/admissions/{$this->admission->id}/consultant-visits")->assertJsonPath('visits.0.charge.on_bill', false);
        $this->postJson("/api/consultant-visits/{$visit}/bill")->assertOk();
        $this->assertSame(1500.0, $this->total());

        // A charge of nothing puts nothing on the bill.
        $this->putJson('/api/consultants/rates', ['first_visit' => 1200, 'later_visit' => 600, 'later_charge' => 0, 'on_bill' => true])->assertOk();
        $this->add('2026-11-22')->assertCreated()->assertJsonPath('charge.on_bill', false);
        $this->assertSame(1500.0, $this->total());
    }

    public function test_a_visit_of_a_day_whose_accounts_are_closed_is_charged_today_and_says_which_day_it_was(): void
    {
        DayClose::create(['day' => '2026-11-21', 'closed_by_name' => 'Admin', 'closed_at' => now(), 'expected_cash' => 0, 'counted_cash' => 0, 'variance' => 0, 'snapshot' => []]);
        $visit = $this->add('2026-11-21')->assertCreated()->assertJsonPath('charge.on_bill', true)->json('id');
        $line = AdmissionCharge::where('source_id', $visit)->where('source_type', 'consultant_visit')->firstOrFail();
        $this->assertSame(['2026-11-24', 'Visit of 21 Nov 2026', 1000.0], [$line->charged_on->format('Y-m-d'), $line->remarks, (float) $line->amount]);
    }
}
