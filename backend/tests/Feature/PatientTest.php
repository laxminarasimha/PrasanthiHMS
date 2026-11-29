<?php

namespace Tests\Feature;

use App\Models\Admission;
use App\Models\Appointment;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\PatientAccountMember;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class PatientTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
    }

    public function test_patient_can_be_registered_with_an_age(): void
    {
        $response = $this->postJson('/api/patients', [
            'name' => 'Sample Patient', 'gender' => 'male', 'age' => 40, 'mobile' => '9123456780',
        ])->assertCreated();

        $response->assertJsonPath('age', 40)->assertJsonPath('dob_estimated', true);
        $this->assertMatchesRegularExpression('/^\d{6}\d{4,}$/', $response->json('uhid'));
    }

    public function test_patient_can_be_registered_with_a_date_of_birth(): void
    {
        $this->postJson('/api/patients', [
            'name' => 'Sample Patient', 'gender' => 'female', 'date_of_birth' => '1990-05-20', 'mobile' => '9123456780',
        ])->assertCreated()->assertJsonPath('dob_estimated', false)->assertJsonPath('date_of_birth', '1990-05-20');
    }

    public function test_required_fields_and_mobile_format_are_checked(): void
    {
        $this->postJson('/api/patients', ['name' => '', 'mobile' => '123'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['name', 'gender', 'mobile', 'age']);
    }

    public function test_patients_can_be_searched_by_name_mobile_or_number(): void
    {
        $target = Patient::factory()->create(['name' => 'Lakshmi Devi', 'mobile' => '9555500001']);
        Patient::factory(3)->create(['name' => 'Someone Else', 'mobile' => '9111100000']);

        $this->getJson('/api/patients?q=laksh')->assertOk()->assertJsonCount(1, 'data');
        $this->getJson('/api/patients?q=95555')->assertOk()->assertJsonCount(1, 'data');
        $this->getJson('/api/patients?q='.$target->fresh()->uhid)->assertOk()->assertJsonCount(1, 'data');
        $this->getJson('/api/patients')->assertOk()->assertJsonCount(4, 'data');
    }

    public function test_patients_list_says_when_each_patient_was_last_seen(): void
    {
        $seen = Patient::factory()->create(['name' => 'Seen Before']);
        Patient::factory()->create(['name' => 'Never Seen']);
        $doctor = User::factory()->create(['role' => 'doctor']);
        $visit = fn (string $when, string $status) => Appointment::create(['patient_id' => $seen->id, 'doctor_id' => $doctor->id, 'scheduled_at' => $when, 'status' => $status]);
        $visit(now()->subDays(9)->format('Y-m-d 10:00'), 'reviewed');
        $visit(now()->subDays(2)->format('Y-m-d 11:00'), 'reviewed');
        $visit(now()->subDay()->format('Y-m-d 11:00'), 'cancelled'); // a cancelled visit is not a visit
        $visit(now()->subDay()->format('Y-m-d 12:00'), 'booked'); // nor one the patient never came for
        $visit(now()->addDays(3)->format('Y-m-d 11:00'), 'booked'); // nor one still to come

        $list = collect($this->getJson('/api/patients')->assertOk()->json('data'))->keyBy('name');
        $this->assertStringStartsWith(now()->subDays(2)->format('Y-m-d 11:00'), $list['Seen Before']['last_visit_at']);
        $this->assertNull($list['Never Seen']['last_visit_at']);
    }

    public function test_patient_details_can_be_updated(): void
    {
        $patient = Patient::factory()->create();

        $this->putJson("/api/patients/{$patient->id}", [
            'name' => 'Renamed', 'gender' => 'male', 'date_of_birth' => '1980-01-01', 'mobile' => '9000011111', 'city' => 'Guntur',
        ])->assertOk()->assertJsonPath('name', 'Renamed')->assertJsonPath('city', 'Guntur');
    }

    public function test_the_booklets_particulars_are_kept_and_a_blank_stays_empty(): void
    {
        $basics = ['name' => 'Sample Patient', 'gender' => 'male', 'age' => 40, 'mobile' => '9123456780'];
        $id = $this->postJson('/api/patients', $basics + [
            'care_of' => 'Sample Father', 'care_of_relation' => 'S/o', 'mother_name' => 'Sample Mother', 'marital_status' => 'Married', 'religion' => 'Hindu', 'nationality' => 'Indian',
        ])->assertCreated()->assertJsonPath('care_of', 'Sample Father')->assertJsonPath('care_of_relation', 'S/o')->assertJsonPath('mother_name', 'Sample Mother')
            ->assertJsonPath('marital_status', 'Married')->assertJsonPath('religion', 'Hindu')->assertJsonPath('nationality', 'Indian')->json('id');
        $this->getJson("/api/patients/{$id}")->assertOk()->assertJsonPath('mother_name', 'Sample Mother')->assertJsonPath('care_of_relation', 'S/o');

        // Nothing is filled in by itself: not the relation from the sex, not "Indian", not "Married".
        $this->postJson('/api/patients', ['name' => 'Another Patient', 'gender' => 'female', 'age' => 30, 'mobile' => '9123456781', 'title' => 'Mrs'])->assertCreated()
            ->assertJsonPath('care_of_relation', null)->assertJsonPath('marital_status', null)->assertJsonPath('nationality', null)->assertJsonPath('religion', null);

        // An emptied box is saved as nothing; what is not sent is left as it is.
        $this->putJson("/api/patients/{$id}", $basics + ['religion' => '', 'nationality' => '   '])->assertOk()
            ->assertJsonPath('religion', null)->assertJsonPath('nationality', null)->assertJsonPath('mother_name', 'Sample Mother')->assertJsonPath('care_of_relation', 'S/o');
        $this->assertSame('Changed: Religion, Nationality', AuditLog::where('patient_id', $id)->where('action', 'patient.updated')->latest('id')->value('summary'));

        // Saved again with nothing changed: written down as such, not as a change.
        $this->putJson("/api/patients/{$id}", $basics)->assertOk();
        $this->assertSame(1, AuditLog::where('patient_id', $id)->where('action', 'patient.updated')->count());
        $this->assertSame('Saved patient details with no change', AuditLog::where('patient_id', $id)->where('action', 'change')->latest('id')->value('summary'));

        // Only how they found us and the tag changed: named in the form's own words, and never written down as "no change".
        $this->putJson("/api/patients/{$id}", $basics + ['channel' => 'Referral', 'tag' => 'Staff family'])->assertOk()->assertJsonPath('channel', 'Referral')->assertJsonPath('tag', 'Staff family');
        $this->assertSame('Changed: How they found us, Tag', AuditLog::where('patient_id', $id)->where('action', 'patient.updated')->latest('id')->value('summary'));
        $this->assertSame(1, AuditLog::where('patient_id', $id)->where('action', 'change')->count());
        $this->putJson("/api/patients/{$id}", $basics + ['channel' => 'Referral', 'tag' => 'VIP'])->assertOk();
        $this->assertSame('Changed: Tag', AuditLog::where('patient_id', $id)->where('action', 'patient.updated')->latest('id')->value('summary'));
        $this->assertSame(1, AuditLog::where('patient_id', $id)->where('action', 'change')->count());
    }

    public function test_relation_and_marital_status_are_one_of_the_choices_the_screens_are_given(): void
    {
        // The same lists as frontend/src/patientDetails.ts, in the same order; a test there pins its copy.
        $this->assertSame(['S/o', 'W/o', 'D/o', 'C/o'], Patient::CARE_OF_RELATIONS);
        $this->assertSame(['Single', 'Married', 'Divorced', 'Widowed'], Patient::MARITAL_STATUSES);
        $this->assertSame(['Spouse', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Grandparent', 'Other'], PatientAccountMember::RELATIONS);

        $basics = ['name' => 'Sample Patient', 'gender' => 'female', 'age' => 40, 'mobile' => '9123456780'];
        $this->postJson('/api/patients', $basics + ['care_of' => 'Sample Name', 'care_of_relation' => 'F/o'])->assertStatus(422)->assertJsonValidationErrors(['care_of_relation' => 'Choose S/o, W/o, D/o or C/o.']);
        $this->postJson('/api/patients', $basics + ['marital_status' => 'Engaged'])->assertStatus(422)->assertJsonValidationErrors(['marital_status' => 'Choose single, married, divorced or widowed.']);
        $this->postJson('/api/patients', $basics + ['care_of_relation' => 'W/o'])->assertStatus(422)->assertJsonValidationErrors(['care_of' => 'Write the name that goes with W/o, or clear W/o.']);
        $this->postJson('/api/patients', $basics + ['pincode' => '5200'])->assertStatus(422)->assertJsonValidationErrors(['pincode' => 'Enter a 6-digit PIN code.']);
        $this->postJson('/api/patients', $basics + ['religion' => str_repeat('x', 51)])->assertStatus(422)->assertJsonValidationErrors('religion');

        // A name alone reads as "C/o"; nothing is guessed for its relation.
        $this->postJson('/api/patients', $basics + ['care_of' => 'Sample Guardian'])->assertCreated()->assertJsonPath('care_of_relation', null);
        $id = $this->postJson('/api/patients', $basics + ['care_of' => 'Sample Husband', 'care_of_relation' => 'W/o', 'marital_status' => 'Widowed'])->assertCreated()
            ->assertJsonPath('marital_status', 'Widowed')->json('id');
        // The name already saved counts for a relation sent alone; taking the name away leaves the relation with nothing.
        $this->putJson("/api/patients/{$id}", $basics + ['care_of_relation' => 'C/o'])->assertOk()->assertJsonPath('care_of_relation', 'C/o')->assertJsonPath('care_of', 'Sample Husband');
        $this->putJson("/api/patients/{$id}", $basics + ['care_of' => ''])->assertStatus(422)->assertJsonValidationErrors(['care_of' => 'Write the name that goes with C/o, or clear C/o.']);
    }

    public function test_a_patient_in_a_bed_is_offered_with_the_bed_named_as_everywhere(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        $bed = Bed::create(['ward' => 'General Ward', 'room' => '12', 'bed_no' => '3', 'daily_charge' => 800]);
        $case = Admission::create(['patient_id' => Patient::factory()->create(['name' => 'In A Bed'])->id, 'doctor_id' => $doctor->id, 'bed_id' => $bed->id, 'admitted_at' => now()->subDay(), 'status' => 'admitted']);

        $this->assertSame("Admitted · {$case->ipd_no} · General Ward · Room 12 · Bed 3", $this->getJson('/api/patients/recent')->assertOk()->json('0.recent.why'));
    }

    public function test_saving_the_form_again_keeps_an_estimated_birth_date(): void
    {
        $form = ['name' => 'Sample Patient', 'gender' => 'male', 'age' => 40, 'age_unit' => 'years', 'mobile' => '9123456780'];
        $patient = $this->postJson('/api/patients', $form)->assertCreated()->assertJsonPath('dob_estimated', true)->json();

        // Months later the form is saved again with the age it still shows: the birth date worked out first stays.
        $this->travel(11)->months();
        $this->putJson("/api/patients/{$patient['id']}", $form + ['mother_name' => 'Sample Mother'])->assertOk()
            ->assertJsonPath('date_of_birth', $patient['date_of_birth'])->assertJsonPath('dob_estimated', true)->assertJsonPath('age', 40);
        $this->assertSame('Changed: Mother’s name', AuditLog::where('patient_id', $patient['id'])->where('action', 'patient.updated')->latest('id')->value('summary'));

        // A different age is worked out afresh.
        $this->putJson("/api/patients/{$patient['id']}", ['age' => 45] + $form)->assertOk()->assertJsonPath('age', 45)->assertJsonPath('dob_estimated', true);
        $this->assertSame('Changed: Date of birth', AuditLog::where('patient_id', $patient['id'])->where('action', 'patient.updated')->latest('id')->value('summary'));
        // A date of birth typed in is taken as given.
        $this->putJson("/api/patients/{$patient['id']}", ['date_of_birth' => '1990-05-20'] + array_diff_key($form, ['age' => 1, 'age_unit' => 1]))->assertOk()
            ->assertJsonPath('date_of_birth', '1990-05-20')->assertJsonPath('dob_estimated', false);
    }

    public function test_a_patient_is_found_however_the_name_or_number_is_typed(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        Patient::factory()->create(['title' => 'Mrs', 'name' => 'K. Lakshmi  Devi', 'mobile' => '9876543210', 'mobile_alt' => '9123456780', 'existing_id' => 'HP-4411']);
        Patient::factory()->create(['name' => 'Lakshmi Narayana', 'mobile' => '9000000001']);
        Patient::factory()->create(['name' => 'Ravi Kumar', 'mobile' => '9000000002']);
        $find = fn (string $q) => array_column($this->getJson('/api/patients?q='.urlencode($q))->assertOk()->json('data'), 'name');

        $this->assertSame(['K. Lakshmi  Devi'], $find('Lakshmi Devi'));       // extra spaces in the stored name
        $this->assertSame(['K. Lakshmi  Devi'], $find('Mrs Lakshmi Devi'));   // with the title
        $this->assertSame(['K. Lakshmi  Devi'], $find('devi lakshmi'));       // the other way round
        $this->assertSame(['K. Lakshmi  Devi'], $find('K Lakshmi Devi'));     // initial without the dot
        $this->assertCount(2, $find('lakshmi'));
        $this->assertSame(['Ravi Kumar'], $find('Mr. Ravi Kumar'));
        $this->assertSame(['K. Lakshmi  Devi'], $find('98765 43210'));        // number with a space
        $this->assertSame(['K. Lakshmi  Devi'], $find('+91 9876543210'));
        $this->assertSame(['K. Lakshmi  Devi'], $find('9123456780'));         // the other number
        $this->assertSame(['K. Lakshmi  Devi'], $find('HP-4411'));            // the old system's ID
        $this->assertSame([], $find('Lakshmi Kumar'));                        // every word must fit one person
        $this->assertSame([], $find('100%'));
    }

    public function test_the_patients_recently_in_the_hospital_are_offered_those_here_now_first(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'pharmacist']));
        $doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample']);
        $visit = fn (string $name, string $status, $when) => tap(Patient::factory()->create(['name' => $name]), fn (Patient $p) => Appointment::create([
            'patient_id' => $p->id, 'doctor_id' => $doctor->id, 'scheduled_at' => $when, 'status' => $status, 'token_no' => 1,
        ]));

        $waiting = $visit('Waiting Now', 'arrived', now()->startOfDay()->addHours(9));
        $seenToday = $visit('Seen Today', 'reviewed', now()->startOfDay()->addHours(10));
        $yesterday = $visit('Seen Yesterday', 'reviewed', now()->subDay()->startOfDay()->addHours(11));
        $visit('Long Ago', 'reviewed', now()->subDays(6));
        $visit('Cancelled Today', 'cancelled', now()->startOfDay()->addHours(8));
        $admitted = Patient::factory()->create(['name' => 'In A Bed']);
        Admission::create(['patient_id' => $admitted->id, 'doctor_id' => $doctor->id, 'admitted_at' => now()->subDays(4), 'status' => 'admitted']);
        Patient::factory()->create(['name' => 'Never Came']);

        $list = $this->getJson('/api/patients/recent')->assertOk()->json();
        $names = array_column($list, 'name');
        // Here now (waiting, or in a bed) before those who have left; then the latest first.
        $this->assertSame(['Waiting Now', 'In A Bed', 'Seen Today', 'Seen Yesterday'], $names);
        $this->assertSame('Waiting · Dr Sample', $list[0]['recent']['why']);
        $this->assertTrue($list[1]['recent']['here']);
        $this->assertStringStartsWith('Admitted · ', $list[1]['recent']['why']);
        $this->assertSame($seenToday->uhid, $list[2]['uhid']);
        $this->assertNotNull($list[2]['age_label']);
        $this->assertSame([$waiting->id, $admitted->id, $seenToday->id, $yesterday->id], array_column($list, 'id'));
    }
}
