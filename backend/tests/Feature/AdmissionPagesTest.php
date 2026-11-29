<?php

namespace Tests\Feature;

use App\Models\AdminEntry;
use App\Models\Admission;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Branch;
use App\Models\Patient;
use App\Models\PatientDocument;
use App\Models\ReferralDoctor;
use App\Models\Setting;
use App\Models\User;
use App\Support\ConsentWording;
use App\Workforce\Models\Employee;
use App\Workforce\Support\Tenant;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The admission pages of the booklet, filled at the admission desk: the payment declaration and the general consent
 * as papers issued once and cancelled with a reason, the patient's particulars and the stay's facts (whether the
 * attendant lives at the patient's address among them), the referring doctor, the MLC mark, the room of each bed, and
 * the marks that the pages were printed and signed and filed. Made-up patients, staff and names throughout.
 */
class AdmissionPagesTest extends TestCase
{
    use RefreshDatabase;

    private User $desk;

    private User $doctor;

    private Bed $bed;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-24 10:00:00');
        $branch = Branch::create(['name' => 'Sample Branch']);
        Setting::updateOrCreate(['key' => 'clinic'], ['value' => ['name' => 'Sample Hospital']]);
        $this->desk = User::factory()->create(['role' => 'frontdesk', 'name' => 'Sample Desk', 'branch_id' => $branch->id]);
        Tenant::run($branch->id, fn () => Employee::create(['employee_no' => 'E1001', 'name' => 'Sample Desk', 'user_id' => $this->desk->id, 'joined_on' => '2025-01-01', 'weekly_off' => ['sun']]));
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Rao', 'department' => 'General Medicine']);
        $this->bed = Bed::create(['ward' => 'General Ward', 'room' => '12', 'bed_no' => '3', 'daily_charge' => 800]);
        Sanctum::actingAs($this->desk);
    }

    /** @return array<string, mixed> the case as the screen gets it */
    private function admit(array $overrides = []): array
    {
        return $this->postJson('/api/ipd/admissions', $overrides + [
            'patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'bed_id' => $this->bed->id,
            'admitted_at' => '2026-11-24 09:00', 'reason' => 'Fever for evaluation',
        ])->assertCreated()->json();
    }

    /** The whole wording of one paper as Setup sends it, with some parts changed. */
    private function wording(string $kind, array $en = [], ?array $te = null): array
    {
        return ['en' => $en + ConsentWording::DEFAULTS[$kind]['en']] + ($te === null ? [] : ['te' => $te]);
    }

    public function test_admitting_records_the_payment_declaration_once_and_never_sets_who_pays_the_bill(): void
    {
        AdminEntry::create(['kind' => 'payer', 'name' => 'Sample Insurance Co']);

        // Insurance: lines 1 and 2 ticked, the insurer's name in its blank, the company's left to write on.
        $case = $this->admit(['is_mlc' => false, 'declaration' => ['payment' => 'insurance', 'insurer' => 'Sample Insurance Co', 'policy_copy' => true]]);
        $this->assertNull($case['payer_id']);
        $paper = $case['papers']['declaration'];
        $this->assertMatchesRegularExpression('/^DC\d{5}$/', $paper['doc_no']);
        $this->assertSame(['declaration', 'Declaration by patient / attendant', 'en', '2026-11-24'], [$paper['kind'], $paper['title'], $paper['language'], $paper['issued_on']]);
        $this->assertSame(['id' => $this->desk->id, 'name' => 'Sample Desk'], $paper['issuer']);
        $details = $paper['details'];
        $this->assertSame(1, $details['v']);
        $this->assertSame('Declaration by patient / attendant', $details['title']);
        $this->assertSame(['payment' => 'insurance', 'insurer' => 'Sample Insurance Co', 'company' => null, 'policy_copy' => true], $details['answers']);
        $this->assertSame(['insurance', 'undertaking', 'company', 'direct'], array_column($details['lines'], 'key'));
        $this->assertSame([true, true, false, false], array_column($details['lines'], 'ticked'));
        $this->assertSame('I am having a Medical / Health insurance policy issued by Sample Insurance Co (copy enclosed).', $details['lines'][0]['text']);
        $this->assertSame('I am a Corporate credit patient referred by company ____________.', $details['lines'][2]['text']);
        $this->assertSame('Note: After Registration / Admission no changes will be made in the above details.', $details['note']);
        $this->assertSame('I hereby declare that the above information is correct.', $details['closing']);
        $this->assertSame(['name' => 'Sample Desk', 'employee_no' => 'E1001'], $details['staff']);
        $this->assertSame('2026-11-24 09:00', $details['issued_at']);
        $this->assertFalse($details['wording_checked']);
        // The general consent is still to be issued: its page is there to print and fill in by hand.
        $this->assertSame(['general'], array_keys($case['papers']['blank']));

        $document = PatientDocument::where('kind', 'declaration')->sole();
        $this->assertNull($document->doctor_id);
        $this->assertSame($case['id'], $document->admission_id);
        $this->assertSame('en', $document->language);
        $this->assertStringStartsWith('[x] 1. I am having a Medical / Health insurance policy issued by Sample Insurance Co', $document->body);
        $this->assertStringContainsString('[x] 2. I undertake to pay the hospital bill in full, if (a) the TPA rejects cashless treatment', $document->body);
        $this->assertStringContainsString('[ ] 4. I am a direct patient', $document->body);

        // The record says the patient was admitted, then the paper: the usual "Admitted a patient" is not lost.
        $lines = AuditLog::where('patient_id', $case['patient_id'])->orderBy('id')->get();
        $this->assertSame(['ipd.admitted', 'paper.issued'], $lines->pluck('action')->all());
        $this->assertSame("IPD {$case['ipd_no']}: admitted under Dr Rao · General Ward · Room 12 · Bed 3 · MLC: no", $lines[0]->summary);
        $this->assertSame('Admitted a patient', AuditLog::words($lines[0])['action']);
        $this->assertSame("{$paper['doc_no']} Declaration by patient / attendant · IPD {$case['ipd_no']} · Insurance: Sample Insurance Co (policy copy received)", $lines[1]->summary);
        $this->assertSame('Issued an admission paper', AuditLog::words($lines[1])['action']);
        $this->assertSame(0, AuditLog::where('action', 'change')->count());

        // Company credit ticks line 3 only; what belongs to the other answers is not kept.
        $company = $this->admit(['bed_id' => null, 'declaration' => ['payment' => 'company', 'company' => 'Sample Works Ltd', 'insurer' => 'Not this one', 'policy_copy' => true]]);
        $answers = $company['papers']['declaration']['details'];
        $this->assertSame(['payment' => 'company', 'insurer' => null, 'company' => 'Sample Works Ltd', 'policy_copy' => null], $answers['answers']);
        $this->assertSame([false, false, true, false], array_column($answers['lines'], 'ticked'));
        $this->assertSame('I am a Corporate credit patient referred by company Sample Works Ltd.', $answers['lines'][2]['text']);
        $this->assertSame('I am having a Medical / Health insurance policy issued by ____________ (copy enclosed).', $answers['lines'][0]['text']);
        $this->assertStringEndsWith('Company credit: Sample Works Ltd', AuditLog::where('action', 'paper.issued')->latest('id')->value('summary'));

        // Paying directly ticks line 4 only.
        $direct = $this->admit(['bed_id' => null, 'declaration' => ['payment' => 'direct', 'insurer' => 'x', 'company' => 'y', 'policy_copy' => true]]);
        $this->assertSame(['payment' => 'direct', 'insurer' => null, 'company' => null, 'policy_copy' => null], $direct['papers']['declaration']['details']['answers']);
        $this->assertSame([false, false, false, true], array_column($direct['papers']['declaration']['details']['lines'], 'ticked'));
        $this->assertStringEndsWith('Paying directly', AuditLog::where('action', 'paper.issued')->latest('id')->value('summary'));

        // Not answered: no paper, and a page to fill in by hand with nothing ticked and nobody named.
        $none = $this->admit(['bed_id' => null]);
        $this->assertNull($none['papers']['declaration']);
        $blank = $none['papers']['blank']['declaration'];
        $this->assertNull($blank['answers']);
        $this->assertSame([false, false, false, false], array_column($blank['lines'], 'ticked'));
        $this->assertNull($blank['staff']);
        $this->assertNull($blank['issued_at']);
        $this->assertSame('I am having a Medical / Health insurance policy issued by ____________ (copy enclosed).', $blank['lines'][0]['text']);

        // An answer that is not complete is refused, and nothing is admitted.
        $refused = fn (array $declaration) => $this->postJson('/api/ipd/admissions', [
            'patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'admitted_at' => '2026-11-24 09:30', 'declaration' => $declaration,
        ])->assertStatus(422);
        $refused(['payment' => 'company'])->assertJsonValidationErrors(['declaration.company' => 'Name the company the patient is on credit with.']);
        $refused(['payment' => 'insurance'])->assertJsonValidationErrors(['declaration.insurer' => 'Name the insurance company or TPA, as on the policy.']);
        $refused(['payment' => 'cheque'])->assertJsonValidationErrors(['declaration.payment' => 'Choose how the bill will be paid.']);
        $refused(['policy_copy' => true])->assertJsonValidationErrors(['declaration.payment' => 'Choose how the bill will be paid.']);
        $this->assertSame(4, Admission::count());
        $this->assertSame(3, PatientDocument::count());
        // Who pays the bill was never set from a declaration.
        $this->assertSame(0, Admission::whereNotNull('payer_id')->count());
    }

    public function test_a_declaration_is_recorded_again_only_after_the_old_one_is_cancelled_with_a_reason(): void
    {
        $case = $this->admit(['declaration' => ['payment' => 'direct']]);
        $url = "/api/ipd/admissions/{$case['id']}";
        $first = $case['papers']['declaration'];

        $this->postJson("{$url}/papers/declaration", ['payment' => 'insurance', 'insurer' => 'Sample Health'])->assertStatus(422)
            ->assertJsonValidationErrors(['kind' => "This stay already has a declaration by patient / attendant, {$first['doc_no']}. Cancel it, with the reason, to record it again."]);

        // Cancelled only with a reason, and only once; it stays on record.
        $this->postJson("{$url}/papers/{$first['id']}/cancel", [])->assertStatus(422)->assertJsonValidationErrors(['reason' => 'Say why it is being cancelled.']);
        $papers = $this->postJson("{$url}/papers/{$first['id']}/cancel", ['reason' => 'They have a policy after all'])->assertOk()->json('papers');
        $this->assertNull($papers['declaration']);
        $this->assertSame([[
            'id' => $first['id'], 'doc_no' => $first['doc_no'], 'kind' => 'declaration', 'cancel_reason' => 'They have a policy after all',
            'cancelled_at' => '2026-11-24 10:00', 'canceller' => ['id' => $this->desk->id, 'name' => 'Sample Desk'],
        ]], $papers['cancelled']);
        $this->assertArrayHasKey('declaration', $papers['blank']);
        $this->postJson("{$url}/papers/{$first['id']}/cancel", ['reason' => 'Again'])->assertStatus(422)->assertJsonValidationErrors(['reason' => 'This paper was already cancelled.']);
        $cancelled = AuditLog::where('action', 'paper.cancelled')->sole();
        $this->assertSame("{$first['doc_no']} Declaration by patient / attendant · IPD {$case['ipd_no']} · Reason: They have a policy after all", $cancelled->summary);
        $this->assertSame('Cancelled an admission paper', AuditLog::words($cancelled)['action']);

        // Recorded again under a new number, dated today; the old one is kept, cancelled.
        $again = $this->postJson("{$url}/papers/declaration", ['payment' => 'insurance', 'insurer' => 'Sample Health', 'policy_copy' => false])->assertCreated()->json('papers.declaration');
        $this->assertNotSame($first['doc_no'], $again['doc_no']);
        $this->assertSame(['2026-11-24', '2026-11-24 10:00'], [$again['issued_on'], $again['details']['issued_at']]);
        $this->assertStringEndsWith('Insurance: Sample Health (policy copy not yet received)', AuditLog::where('action', 'paper.issued')->latest('id')->value('summary'));
        $this->assertNotNull(PatientDocument::find($first['id'])->cancelled_at);
        $this->assertSame(2, PatientDocument::where('admission_id', $case['id'])->count());

        // Another stay's paper, or a doctor's certificate of this stay, is not cancelled from here.
        $other = $this->admit(['bed_id' => null, 'declaration' => ['payment' => 'direct']]);
        $this->postJson("{$url}/papers/{$other['papers']['declaration']['id']}/cancel", ['reason' => 'Wrong stay'])->assertNotFound();
        $certificate = PatientDocument::create(['patient_id' => $case['patient_id'], 'admission_id' => $case['id'], 'kind' => 'medical', 'title' => 'Medical certificate', 'body' => 'Advised rest for three days from today.', 'issued_on' => today(), 'doctor_id' => $this->doctor->id]);
        $this->postJson("{$url}/papers/{$certificate->id}/cancel", ['reason' => 'Not a paper'])->assertNotFound();
        $this->assertNull($certificate->fresh()->cancelled_at);

        // A paper of a stay is dated from its admission day to today.
        $earlier = $this->admit(['bed_id' => null, 'admitted_at' => '2026-11-22 08:00']);
        $paperUrl = "/api/ipd/admissions/{$earlier['id']}/papers/declaration";
        $this->postJson($paperUrl, ['payment' => 'direct', 'issued_on' => '2026-11-21'])->assertStatus(422)->assertJsonValidationErrors(['issued_on' => 'A paper of this stay cannot be dated before the admission on 22 Nov 2026.']);
        $this->postJson($paperUrl, ['payment' => 'direct', 'issued_on' => '2026-11-25'])->assertStatus(422)->assertJsonValidationErrors(['issued_on' => 'A paper cannot be dated in the future.']);
        $late = $this->postJson($paperUrl, ['payment' => 'direct', 'issued_on' => '2026-11-23'])->assertCreated()->json('papers.declaration');
        $this->assertSame(['2026-11-23', '2026-11-23'], [$late['issued_on'], $late['details']['issued_at']]);

        // Frozen: choosing who pays the bill, or changing the wording in Setup, leaves the paper as it was issued.
        $issued = $this->getJson($url)->assertOk()->json('papers.declaration.details');
        $payer = AdminEntry::create(['kind' => 'payer', 'name' => 'Sample Health'])->id;
        $this->putJson($url, ['payer_id' => $payer])->assertOk()->assertJsonPath('payer_id', $payer);
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', ['undertaking' => 'A changed undertaking line.']))->assertOk();
        Sanctum::actingAs($this->desk);
        $this->assertSame($issued, $this->getJson($url)->json('papers.declaration.details'));
        $this->assertStringContainsString('TPA rejects cashless treatment', PatientDocument::find($again['id'])->body);
        // A page not issued yet takes the wording as it is now.
        $this->assertSame('A changed undertaking line.', $this->admit(['bed_id' => null])['papers']['blank']['declaration']['lines'][1]['text']);
    }

    public function test_particulars_go_to_the_patient_and_stay_facts_to_the_admission(): void
    {
        $patient = Patient::factory()->create(['name' => 'Sample Patient', 'mobile' => '9000000009', 'date_of_birth' => '1980-05-01', 'dob_estimated' => true, 'referred_by' => 'Dr Sample Referrer']);
        $case = $this->admit(['patient_id' => $patient->id]);
        $url = "/api/ipd/admissions/{$case['id']}/particulars";

        $saved = $this->putJson($url, [
            'patient' => [
                'care_of' => 'Sample Father', 'care_of_relation' => 'S/o', 'mother_name' => 'Sample Mother', 'marital_status' => 'Married', 'religion' => 'Hindu', 'nationality' => 'Indian',
                // Never changed from here: who the patient is, their age, their other number, their referral.
                'name' => 'Not Changed Here', 'mobile' => '9111111111', 'mobile_alt' => '9222222222', 'date_of_birth' => '2000-01-01', 'referred_by' => 'Dr Other', 'is_temporary' => true,
            ],
            'stay' => ['attendant_name' => 'Sample Uncle', 'attendant_relation' => 'Uncle', 'attendant_phone' => '9000000001', 'department' => 'Orthopaedics', 'doctor_id' => 999],
        ])->assertOk()->json();

        $kept = $patient->fresh();
        $this->assertSame(['Sample Father', 'S/o', 'Sample Mother', 'Married', 'Hindu', 'Indian'], [$kept->care_of, $kept->care_of_relation, $kept->mother_name, $kept->marital_status, $kept->religion, $kept->nationality]);
        $this->assertSame(['Sample Patient', '9000000009', null, '1980-05-01', true, 'Dr Sample Referrer', false], [$kept->name, $kept->mobile, $kept->mobile_alt, $kept->date_of_birth->toDateString(), $kept->dob_estimated, $kept->referred_by, $kept->is_temporary]);
        $stay = Admission::find($case['id']);
        $this->assertSame(['Sample Uncle', 'Uncle', '9000000001', 'Orthopaedics', $this->doctor->id], [$stay->attendant_name, $stay->attendant_relation, $stay->attendant_phone, $stay->department, $stay->doctor_id]);
        // Nothing of the patient is copied onto the stay.
        $this->assertNull($stay->referred_by);
        $this->assertSame(['S/o', 'Sample Mother', 'Orthopaedics', 'Uncle'], [$saved['patient']['care_of_relation'], $saved['patient']['mother_name'], $saved['department'], $saved['attendant_relation']]);
        $this->assertSame("From IPD {$case['ipd_no']}: Changed: Care of, Care-of relation, Mother’s name, Marital status, Religion, Nationality", AuditLog::where('action', 'patient.updated')->sole()->summary);
        $this->assertSame("IPD {$case['ipd_no']}: Changed: Attendant name, Attendant phone, Attendant relation, Department", AuditLog::where('action', 'ipd.updated')->sole()->summary);

        // What is refused, with the words the screen shows under the box.
        $this->putJson($url, ['patient' => ['care_of' => null]])->assertStatus(422)->assertJsonValidationErrors(['patient.care_of' => 'Write the name that goes with S/o, or clear S/o.']);
        $this->putJson($url, ['patient' => ['marital_status' => 'Engaged']])->assertStatus(422)->assertJsonValidationErrors(['patient.marital_status' => 'Choose single, married, divorced or widowed.']);
        $this->putJson($url, ['patient' => ['pincode' => '12']])->assertStatus(422)->assertJsonValidationErrors(['patient.pincode' => 'Enter a 6-digit PIN code.']);
        $this->putJson($url, ['patient' => ['care_of_relation' => 'F/o']])->assertStatus(422)->assertJsonValidationErrors(['patient.care_of_relation' => 'Choose S/o, W/o, D/o or C/o.']);
        $this->putJson($url, ['stay' => ['attendant_relation' => str_repeat('x', 31)]])->assertStatus(422)->assertJsonValidationErrors('stay.attendant_relation');
        $this->assertSame('Sample Father', $patient->fresh()->care_of);

        // Only what is sent changes; the name of the change is all the record keeps.
        $this->putJson($url, ['patient' => ['mother_name' => 'Sample Mother Two', 'pincode' => '520002']])->assertOk()
            ->assertJsonPath('patient.mother_name', 'Sample Mother Two')->assertJsonPath('patient.pincode', '520002')->assertJsonPath('patient.care_of', 'Sample Father');
        $this->assertSame("From IPD {$case['ipd_no']}: Changed: PIN code, Mother’s name", AuditLog::where('action', 'patient.updated')->latest('id')->value('summary'));
        // The name and its relation cleared together; an empty box is saved as nothing.
        $this->putJson($url, ['patient' => ['care_of' => '', 'care_of_relation' => '']])->assertOk()->assertJsonPath('patient.care_of', null)->assertJsonPath('patient.care_of_relation', null);

        // A save that changes nothing is still written down, as such.
        $this->putJson($url, ['stay' => ['department' => 'Orthopaedics']])->assertOk();
        $this->assertSame("Saved the admission details with no change · {$case['ipd_no']}", AuditLog::where('action', 'change')->latest('id')->value('summary'));
        $this->assertSame(1, AuditLog::where('action', 'ipd.updated')->count());
    }

    public function test_the_referring_doctor_is_kept_on_the_stay_in_the_lists_spelling_and_the_patients_is_only_offered(): void
    {
        ReferralDoctor::create(['direction' => 'by', 'name' => 'Dr Ravi Kumar', 'phone' => '9000000002', 'specialization' => 'Cardiology', 'place' => 'Sampletown']);

        $case = $this->admit(['referred_by' => 'ravi kumar']);
        $this->assertSame('Dr Ravi Kumar', $case['referred_by']);
        $this->assertNotNull($case['referral_doctor_id']);
        $this->assertSame(['id' => $case['referral_doctor_id'], 'name' => 'Dr Ravi Kumar', 'phone' => '9000000002', 'specialization' => 'Cardiology', 'place' => 'Sampletown'], $case['referral_doctor']);
        // An empty department is the doctor's own, and is not copied onto the stay.
        $this->assertNull($case['department']);
        $this->assertSame('General Medicine', $case['doctor']['department']);
        $this->assertSame(['id' => $this->desk->id, 'name' => 'Sample Desk'], $case['creator']);

        // The patient's own referral is only offered on the screen: the stay does not take it.
        $referred = Patient::factory()->create(['referred_by' => 'Dr Somebody']);
        $other = $this->admit(['patient_id' => $referred->id, 'bed_id' => null]);
        $this->assertNull($other['referred_by']);
        $this->assertNull($other['referral_doctor']);
        $this->assertSame('Dr Somebody', $other['patient']['referred_by']);

        // Typed on the case later, a name that is not on the list is kept as typed.
        $this->putJson("/api/ipd/admissions/{$other['id']}", ['referred_by' => 'Dr Not Listed', 'department' => 'Cardiology'])->assertOk()
            ->assertJsonPath('referred_by', 'Dr Not Listed')->assertJsonPath('referral_doctor_id', null)->assertJsonPath('department', 'Cardiology');
        $this->assertSame("IPD {$other['ipd_no']}: Changed: Department, Referred by", AuditLog::where('action', 'ipd.updated')->sole()->summary);
        $this->putJson("/api/ipd/admissions/{$other['id']}", ['referred_by' => 'RAVI KUMAR'])->assertOk()->assertJsonPath('referred_by', 'Dr Ravi Kumar')->assertJsonPath('referral_doctor.phone', '9000000002');
    }

    public function test_mlc_is_marked_at_admission_and_changed_later_only_with_a_reason(): void
    {
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case['id']}";
        $this->assertNull($case['is_mlc']);
        $this->assertNull($case['mlc_changer']);
        $this->assertStringEndsWith('MLC: not marked', AuditLog::where('action', 'ipd.admitted')->sole()->summary);

        // Not answered at admission: the first answer needs no reason.
        $this->postJson("{$url}/mlc", [])->assertStatus(422)->assertJsonValidationErrors(['is_mlc' => 'Say whether this is a medico-legal case (MLC).']);
        $this->postJson("{$url}/mlc", ['is_mlc' => true])->assertOk()->assertJsonPath('is_mlc', true)->assertJsonPath('mlc_change_reason', null)
            ->assertJsonPath('mlc_changed_at', '2026-11-24 10:00')->assertJsonPath('mlc_changer', ['id' => $this->desk->id, 'name' => 'Sample Desk']);
        $this->postJson("{$url}/mlc", ['is_mlc' => true])->assertStatus(422)->assertJsonValidationErrors(['is_mlc' => 'This case is already marked MLC.']);
        // Changing an answer needs the reason, which is kept.
        $this->postJson("{$url}/mlc", ['is_mlc' => false])->assertStatus(422)->assertJsonValidationErrors(['reason' => 'Say why the MLC mark is being changed.']);
        $this->postJson("{$url}/mlc", ['is_mlc' => false, 'reason' => 'Police said not needed'])->assertOk()->assertJsonPath('is_mlc', false)->assertJsonPath('mlc_change_reason', 'Police said not needed');
        $this->postJson("{$url}/mlc", ['is_mlc' => false, 'reason' => 'Again'])->assertStatus(422)->assertJsonValidationErrors(['is_mlc' => 'This case is already marked as not MLC.']);
        $this->assertSame([
            "IPD {$case['ipd_no']}: marked MLC",
            "IPD {$case['ipd_no']}: changed from MLC to not MLC. Reason: Police said not needed",
        ], AuditLog::where('action', 'ipd.mlc')->orderBy('id')->pluck('summary')->all());
        $this->assertSame('Marked or changed MLC', AuditLog::words(AuditLog::where('action', 'ipd.mlc')->first())['action']);

        // The case's own edit does not change it.
        $this->putJson($url, ['is_mlc' => true])->assertOk()->assertJsonPath('is_mlc', false);
        $this->assertFalse(Admission::find($case['id'])->is_mlc);

        // Answered at admission: a change needs a reason from the start.
        $answered = $this->admit(['bed_id' => null, 'is_mlc' => true]);
        $this->assertTrue($answered['is_mlc']);
        $this->assertNull($answered['mlc_changer']);
        $this->assertStringEndsWith('MLC: yes', AuditLog::where('action', 'ipd.admitted')->latest('id')->value('summary'));
        $this->postJson("/api/ipd/admissions/{$answered['id']}/mlc", ['is_mlc' => false])->assertStatus(422)->assertJsonValidationErrors('reason');
    }

    public function test_the_general_consent_keeps_who_explained_it_and_who_signed_as_printed(): void
    {
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case['id']}";

        $this->postJson("{$url}/papers/general", [])->assertStatus(422)
            ->assertJsonValidationErrors(['signer' => 'Say who signs: the patient, or someone for the patient.', 'explained_by' => 'Write who explained the consent.']);
        $this->postJson("{$url}/papers/general", ['signer' => 'someone', 'explained_by' => 'Sample Explainer'])->assertStatus(422)->assertJsonValidationErrors('signer');
        $this->postJson("{$url}/papers/general", ['signer' => 'representative', 'explained_by' => 'Sample Explainer'])->assertStatus(422)->assertJsonValidationErrors([
            'representative.name' => 'Write the name of the person signing for the patient.', 'representative.relation' => 'Say how they are related to the patient.',
        ]);
        $this->postJson("{$url}/papers/general", ['signer' => 'representative', 'explained_by' => 'Sample Explainer', 'representative' => ['name' => 'Sample Son', 'relation' => 'Son', 'age' => 150]])
            ->assertStatus(422)->assertJsonValidationErrors('representative.age');

        // Signed by the patient and explained by the person at the desk, however the name is typed: tied to their login.
        // A representative sent with it is not kept: the patient signs for themself.
        $general = $this->postJson("{$url}/papers/general", ['signer' => 'patient', 'explained_by' => 'SAMPLE DESK', 'representative' => ['name' => 'Not Kept', 'relation' => 'Son']])
            ->assertCreated()->json('papers.general');
        $this->assertMatchesRegularExpression('/^GC\d{5}$/', $general['doc_no']);
        $this->assertSame(['general', 'General consent', 'en'], [$general['kind'], $general['title'], $general['language']]);
        $details = $general['details'];
        $this->assertSame(['signer' => 'patient', 'representative' => null, 'explained_by' => 'SAMPLE DESK', 'explained_by_id' => $this->desk->id], $details['answers']);
        $this->assertSame('I do hereby consent on behalf of self / the above-mentioned patient for the following:', $details['intro']);
        $this->assertCount(3, $details['items']);
        $this->assertSame('Investigation(s) by medical, nursing and technical staff of Sample Hospital as necessary for diagnosis and treatment.', $details['items'][0]);
        $this->assertCount(4, $details['clauses']);
        $this->assertSame('I/We certify that all the above has been read and explained to me in the language I understand by Sri / Ms. / Mrs. SAMPLE DESK of Sample Hospital.', $details['clauses'][3]);
        $this->assertSame('I/We are signing this consent of my / our own free will, in a fully alert state of mind.', $details['closing']);
        $this->assertSame(['name' => 'Sample Desk', 'employee_no' => 'E1001'], $details['staff']);
        $this->assertSame('2026-11-24 10:00', $details['issued_at']);
        $body = PatientDocument::find($general['id'])->body;
        $this->assertStringStartsWith('1. I do hereby consent on behalf of self', $body);
        $this->assertStringContainsString("\n a. Investigation(s)", $body);
        $this->assertStringContainsString("\n5. I/We certify", $body);
        $this->assertSame("{$general['doc_no']} General consent · IPD {$case['ipd_no']} · Signed by the patient · explained by SAMPLE DESK", AuditLog::where('action', 'paper.issued')->sole()->summary);
        // Only the declaration, never recorded for this stay, is left to print blank.
        $this->assertSame(['declaration'], array_keys($this->getJson($url)->json('papers.blank')));

        // Once for a stay.
        $this->postJson("{$url}/papers/general", ['signer' => 'patient', 'explained_by' => 'Sample Explainer'])->assertStatus(422)->assertJsonValidationErrors('kind');

        // Signed for the patient by someone else and explained by another person: kept as written, tied to no login.
        $this->postJson("{$url}/papers/{$general['id']}/cancel", ['reason' => 'The son signs instead'])->assertOk();
        $this->putJson("{$url}/particulars", ['stay' => ['attendant_name' => 'Sample Son', 'attendant_relation' => 'Son', 'attendant_phone' => '9000000003']])->assertOk();
        $second = $this->postJson("{$url}/papers/general", [
            'signer' => 'representative', 'explained_by' => 'Sample Explainer',
            'representative' => ['name' => 'Sample Son', 'relation' => 'Son', 'age' => 45, 'gender' => 'male', 'phone' => '9000000003'],
        ])->assertCreated()->json('papers.general');
        $signedBy = ['signer' => 'representative', 'representative' => ['name' => 'Sample Son', 'relation' => 'Son', 'age' => 45, 'gender' => 'male', 'address' => null, 'phone' => '9000000003'], 'explained_by' => 'Sample Explainer', 'explained_by_id' => null];
        $this->assertSame($signedBy, $second['details']['answers']);
        $this->assertStringEndsWith('Signed by Sample Son (Son) for the patient · explained by Sample Explainer', AuditLog::where('action', 'paper.issued')->latest('id')->value('summary'));

        // The attendant changed afterwards: the paper keeps who signed it.
        $this->putJson("{$url}/particulars", ['stay' => ['attendant_name' => 'Sample Daughter', 'attendant_relation' => 'Daughter']])->assertOk()
            ->assertJsonPath('papers.general.details.answers', $signedBy)->assertJsonPath('attendant_name', 'Sample Daughter');
    }

    public function test_signed_and_filed_records_who_and_when_and_names_what_changed_after(): void
    {
        $case = $this->admit(['is_mlc' => false, 'attendant_name' => 'Sample Son', 'attendant_relation' => 'Son', 'attendant_phone' => '9000000003', 'declaration' => ['payment' => 'direct']]);
        $url = "/api/ipd/admissions/{$case['id']}";
        $this->assertSame([null, null, null, null, []], [$case['papers']['printed_at'], $case['papers']['printed_by'], $case['papers']['signed_at'], $case['papers']['signed_by'], $case['papers']['changed_since_signing']]);

        // Printed: said by the print page, and written down by the usual line.
        $this->postJson("{$url}/papers/printed")->assertNoContent();
        $this->assertSame("Printed the admission pages · {$case['ipd_no']}", AuditLog::where('action', 'change')->latest('id')->value('summary'));
        $shown = $this->getJson($url)->assertOk()->json('papers');
        $this->assertSame(['2026-11-24 10:00', ['id' => $this->desk->id, 'name' => 'Sample Desk']], [$shown['printed_at'], $shown['printed_by']]);

        $this->travel(5)->minutes();
        $signed = $this->postJson("{$url}/papers/signed", ['signed' => true])->assertOk()->assertJsonMissingPath('papers_signed_hashes')->json();
        $this->assertSame(['2026-11-24 10:05', ['id' => $this->desk->id, 'name' => 'Sample Desk'], []], [$signed['papers']['signed_at'], $signed['papers']['signed_by'], $signed['papers']['changed_since_signing']]);
        $this->assertSame('2026-11-24 10:05', $signed['papers_signed_at']);
        $this->assertSame("IPD {$case['ipd_no']}: admission papers signed and filed", AuditLog::where('action', 'ipd.papers_signed')->sole()->summary);
        $this->postJson("{$url}/papers/signed", ['signed' => true])->assertStatus(422)->assertJsonValidationErrors(['signed' => 'These papers are already marked signed and filed.']);
        $this->getJson('/api/ipd/admissions')->assertOk()->assertJsonMissingPath('0.papers_signed_hashes');

        // A change since is named part by part. A move to another bed is not one: beds change during a stay.
        $this->putJson("{$url}/particulars", ['stay' => ['attendant_phone' => '9000000004']])->assertOk()->assertJsonPath('papers.changed_since_signing', ['Attendant']);
        $this->postJson("{$url}/mlc", ['is_mlc' => true, 'reason' => 'Police case after all'])->assertOk()->assertJsonPath('papers.changed_since_signing', ['Attendant', 'MLC']);
        $icu = Bed::create(['ward' => 'ICU', 'room' => '2', 'bed_no' => '1', 'daily_charge' => 3000]);
        $this->putJson($url, ['bed_id' => $icu->id])->assertOk()->assertJsonPath('bed.ward', 'ICU')->assertJsonPath('papers.changed_since_signing', ['Attendant', 'MLC']);

        // Signed and filed again: nothing changed since, and the record says it was again.
        $this->postJson("{$url}/papers/signed", ['signed' => true])->assertOk()->assertJsonPath('papers.changed_since_signing', []);
        $this->assertSame("IPD {$case['ipd_no']}: admission papers signed and filed again, after a change", AuditLog::where('action', 'ipd.papers_signed')->latest('id')->value('summary'));

        // The patient's details, the department and a cancelled paper are each a change too, in the order of the pages.
        $this->putJson("{$url}/particulars", ['patient' => ['address' => '2 Sample Street'], 'stay' => ['department' => 'Cardiology']])->assertOk()
            ->assertJsonPath('papers.changed_since_signing', ['Patient details', 'Doctor and department']);
        $this->postJson("{$url}/papers/{$case['papers']['declaration']['id']}/cancel", ['reason' => 'Paying by insurance now'])->assertOk()
            ->assertJsonPath('papers.changed_since_signing', ['Patient details', 'Doctor and department', 'Payment declaration']);

        // Taken back only with the reason.
        $this->postJson("{$url}/papers/signed", ['signed' => false])->assertStatus(422)->assertJsonValidationErrors(['reason' => 'Say why the mark is being taken back.']);
        $this->postJson("{$url}/papers/signed", ['signed' => false, 'reason' => 'Filed in the wrong case'])->assertOk()
            ->assertJsonPath('papers.signed_at', null)->assertJsonPath('papers.signed_by', null)->assertJsonPath('papers.changed_since_signing', []);
        $this->assertSame("IPD {$case['ipd_no']}: signed-and-filed mark taken back. Reason: Filed in the wrong case", AuditLog::where('action', 'ipd.papers_unsigned')->sole()->summary);
        $this->assertNull(Admission::find($case['id'])->papers_signed_hashes);
        $this->postJson("{$url}/papers/signed", ['signed' => false, 'reason' => 'Again'])->assertStatus(422)->assertJsonValidationErrors(['signed' => 'These papers are not marked signed and filed.']);
    }

    public function test_the_desk_and_the_ward_write_the_admission_papers_and_the_lab_and_the_pharmacy_cannot(): void
    {
        $case = $this->admit(['declaration' => ['payment' => 'direct']]);
        $url = "/api/ipd/admissions/{$case['id']}";
        $paper = $case['papers']['declaration']['id'];
        $writes = [
            ['putJson', "{$url}/particulars", ['stay' => ['attendant_name' => 'Sample Son']]],
            ['postJson', "{$url}/papers/declaration", ['payment' => 'direct']],
            ['postJson', "{$url}/papers/general", ['signer' => 'patient', 'explained_by' => 'Sample Explainer']],
            ['postJson', "{$url}/papers/{$paper}/cancel", ['reason' => 'Made by mistake']],
            ['postJson', "{$url}/papers/printed", []],
            ['postJson', "{$url}/papers/signed", ['signed' => true]],
            ['postJson', "{$url}/mlc", ['is_mlc' => true]],
            ['postJson', '/api/ipd/admissions', ['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'admitted_at' => '2026-11-24 09:30', 'declaration' => ['payment' => 'direct']]],
            ['putJson', '/api/consent-wording/declaration', $this->wording('declaration')],
            ['postJson', '/api/ipd/beds', ['ward' => 'General Ward', 'room' => '15', 'bed_no' => '9']],
        ];
        $ownRecord = User::factory()->create(['role' => 'staff', 'email' => null, 'phone' => '9000000101', 'password' => Hash::make('482915'), 'sign_in_with' => 'pin']);
        foreach ([User::factory()->create(['role' => 'lab_tech']), User::factory()->create(['role' => 'pharmacist']), $ownRecord] as $login) {
            Sanctum::actingAs($login);
            foreach ($writes as [$method, $path, $body]) {
                $this->{$method}($path, $body)->assertForbidden();
            }
        }
        // Nothing was written by any of them.
        $stay = Admission::find($case['id']);
        $this->assertSame([1, 1, null, null, null], [Admission::count(), PatientDocument::count(), $stay->papers_printed_at, $stay->papers_signed_at, $stay->is_mlc]);
        $this->assertNull(PatientDocument::find($paper)->cancelled_at);
        $this->assertNull(Setting::find(ConsentWording::SETTING));

        // Reading the case stays as it is, but the lab and the pharmacy are not shown the papers.
        foreach (['lab_tech', 'pharmacist'] as $role) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->getJson($url)->assertOk()->assertJsonPath('ipd_no', $case['ipd_no'])->assertJsonPath('papers', null);
        }
        // An own-record login opens nothing but its own record.
        Sanctum::actingAs($ownRecord);
        $this->getJson($url)->assertForbidden();

        // The desk, the ward and the doctors see them, and the desk and the ward write them; the wording is for setup.
        foreach (['frontdesk', 'nurse', 'doctor', 'manager'] as $role) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->getJson($url)->assertOk()->assertJsonPath('papers.declaration.id', $paper);
        }
        Sanctum::actingAs(User::factory()->create(['role' => 'nurse']));
        $this->postJson("{$url}/papers/general", ['signer' => 'patient', 'explained_by' => 'Sample Nurse'])->assertCreated();
        $this->postJson("{$url}/mlc", ['is_mlc' => false])->assertOk();
        foreach (['frontdesk', 'nurse'] as $role) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->putJson('/api/consent-wording/declaration', $this->wording('declaration'))->assertForbidden();
        }
    }

    public function test_the_case_lists_what_is_blank_on_the_pages_and_carries_the_allergies(): void
    {
        $patient = Patient::factory()->create(['allergies' => 'Penicillin', 'preferred_language' => 'Telugu']);
        $case = $this->admit(['patient_id' => $patient->id]);
        $url = "/api/ipd/admissions/{$case['id']}/particulars";

        $this->assertSame('Penicillin', $case['patient']['allergies']);
        $this->assertSame('Telugu', $case['patient']['preferred_language']);
        foreach (['date_of_birth', 'age_label', 'mobile_alt', 'pincode', 'care_of', 'care_of_relation', 'mother_name', 'marital_status', 'occupation', 'religion', 'nationality', 'referred_by'] as $key) {
            $this->assertArrayHasKey($key, $case['patient']);
        }
        // Blank on the pages, and where it is filled in. The attendant's relation, address and phone are asked once there is an attendant.
        $missing = $case['papers']['missing'];
        $this->assertSame(['care_of', 'mother_name', 'marital_status', 'occupation', 'religion', 'nationality', 'address', 'attendant_name'], array_column($missing, 'key'));
        $this->assertSame(['key' => 'mother_name', 'label' => 'Mother’s name', 'where' => 'patient'], $missing[1]);
        $this->assertSame(['key' => 'attendant_name', 'label' => 'Attendant', 'where' => 'stay'], $missing[7]);
        $this->assertSame(['declaration' => ['checked' => false, 'te_ready' => false], 'general' => ['checked' => false, 'te_ready' => false]], $case['papers']['wording']);

        // A care-of name asks for its relation; an attendant asks for theirs, their address and their phone.
        $missing = $this->putJson($url, [
            'patient' => ['care_of' => 'Sample Guardian', 'mother_name' => 'Sample Mother', 'marital_status' => 'Single', 'occupation' => 'Teacher', 'religion' => 'Hindu', 'nationality' => 'Indian', 'address' => '1 Main Road'],
            'stay' => ['attendant_name' => 'Sample Friend'],
        ])->assertOk()->json('papers.missing');
        $this->assertSame([
            ['key' => 'care_of_relation', 'label' => 'S/o, W/o or D/o', 'where' => 'patient'],
            ['key' => 'attendant_relation', 'label' => 'Attendant’s relation', 'where' => 'stay'],
            ['key' => 'attendant_address', 'label' => 'Attendant’s address', 'where' => 'stay'],
            ['key' => 'attendant_phone', 'label' => 'Attendant’s phone', 'where' => 'stay'],
        ], $missing);
        $this->putJson($url, ['patient' => ['care_of_relation' => 'C/o'], 'stay' => ['attendant_relation' => 'Friend', 'attendant_phone' => '9000000005', 'attendant_same_address' => true]])->assertOk()->assertJsonPath('papers.missing', []);
    }

    public function test_whether_the_attendant_lives_at_the_patients_address_is_an_answer_and_a_stay_never_asked_is_asked_for_the_address(): void
    {
        // Admitted with "Lives at the patient's address" ticked: an answer kept on the stay, and the address is not asked for.
        $ticked = $this->admit(['is_mlc' => false, 'attendant_name' => 'Sample Son', 'attendant_relation' => 'Son', 'attendant_phone' => '9000000003', 'attendant_same_address' => true]);
        $this->assertTrue($ticked['attendant_same_address']);
        $this->assertNull($ticked['attendant_address']);
        $this->assertTrue(Admission::find($ticked['id'])->attendant_same_address);
        $this->assertNotContains('attendant_address', array_column($ticked['papers']['missing'], 'key'));

        // A stay where nobody was asked, as every stay admitted before the question was: the address is asked for, never
        // taken to be the patient's.
        $asked = $this->admit(['bed_id' => null, 'attendant_name' => 'Sample Neighbour', 'attendant_phone' => '9000000004']);
        $this->assertNull($asked['attendant_same_address']);
        $this->assertNull(Admission::find($asked['id'])->attendant_same_address);
        $this->assertSame([
            ['key' => 'attendant_relation', 'label' => 'Attendant’s relation', 'where' => 'stay'],
            ['key' => 'attendant_address', 'label' => 'Attendant’s address', 'where' => 'stay'],
        ], array_values(array_filter($asked['papers']['missing'], fn (array $m) => $m['where'] === 'stay')));

        // Not at the patient's address and none written yet: still asked. "Not asked" and "no" are two answers in the record.
        $url = "/api/ipd/admissions/{$asked['id']}";
        $missing = $this->putJson("{$url}/particulars", ['stay' => ['attendant_same_address' => false]])->assertOk()->assertJsonPath('attendant_same_address', false)->json('papers.missing');
        $this->assertContains('attendant_address', array_column($missing, 'key'));
        $this->assertSame("IPD {$asked['ipd_no']}: Changed: Attendant at the patient’s address", AuditLog::where('action', 'ipd.updated')->latest('id')->value('summary'));
        $this->assertSame(0, AuditLog::where('action', 'change')->count());
        // Their own address written: nothing more is asked.
        $this->putJson("{$url}/particulars", ['stay' => ['attendant_relation' => 'Neighbour', 'attendant_address' => '4 Sample Lane, Sampletown']])->assertOk()
            ->assertJsonPath('attendant_address', '4 Sample Lane, Sampletown')->assertJsonPath('papers.missing', fn (array $m) => ! in_array('attendant_address', array_column($m, 'key'), true));
        // Taken back to "not asked" from the case's own edit: named as well.
        $this->putJson($url, ['attendant_address' => null, 'attendant_same_address' => null])->assertOk()->assertJsonPath('attendant_same_address', null);
        $this->assertSame("IPD {$asked['ipd_no']}: Changed: Attendant address, Attendant at the patient’s address", AuditLog::where('action', 'ipd.updated')->latest('id')->value('summary'));
        $this->assertContains('attendant_address', array_column($this->getJson($url)->json('papers.missing'), 'key'));

        // Changed after the pages were signed: the attendant's part has changed.
        $signed = "/api/ipd/admissions/{$ticked['id']}";
        $this->postJson("{$signed}/papers/signed", ['signed' => true])->assertOk()->assertJsonPath('papers.changed_since_signing', []);
        $this->putJson("{$signed}/particulars", ['stay' => ['attendant_same_address' => false]])->assertOk()->assertJsonPath('papers.changed_since_signing', ['Attendant']);

        // Only yes, no or empty, at admission and on the case.
        $this->putJson("{$url}/particulars", ['stay' => ['attendant_same_address' => 'perhaps']])->assertStatus(422)->assertJsonValidationErrors('stay.attendant_same_address');
        $this->postJson('/api/ipd/admissions', [
            'patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'admitted_at' => '2026-11-24 09:30', 'attendant_same_address' => 'perhaps',
        ])->assertStatus(422)->assertJsonValidationErrors('attendant_same_address');
    }

    public function test_a_temporary_patients_age_and_sex_are_asked_for_through_the_registration(): void
    {
        // Booked in a rush with only a name and a mobile number, then admitted.
        $patient = $this->postJson('/api/patients/temporary', ['name' => 'Sample Rush Patient', 'mobile' => '9000000011'])->assertCreated()->json();
        $case = $this->admit(['patient_id' => $patient['id']]);
        $url = "/api/ipd/admissions/{$case['id']}";
        $this->assertTrue($case['patient']['is_temporary']);
        $this->assertSame(['key' => 'age_sex', 'label' => 'Age / Sex (complete the registration)', 'where' => 'patient'], $case['papers']['missing'][0]);

        // The case cannot fill it in: its particulars never change who the patient is or their age.
        $this->putJson("{$url}/particulars", ['patient' => ['occupation' => 'Farmer', 'gender' => 'female', 'date_of_birth' => '1990-01-01', 'is_temporary' => false]])->assertOk()
            ->assertJsonPath('patient.is_temporary', true)->assertJsonPath('papers.missing.0.key', 'age_sex');

        // Completing the registration does, and then it is no longer asked.
        $this->putJson("/api/patients/{$patient['id']}", ['name' => 'Sample Rush Patient', 'gender' => 'female', 'age' => 34, 'mobile' => '9000000011'])->assertOk()->assertJsonPath('is_temporary', false);
        $after = $this->getJson($url)->assertOk()->json();
        $this->assertFalse($after['patient']['is_temporary']);
        $this->assertNotContains('age_sex', array_column($after['papers']['missing'], 'key'));

        // A registered patient is never asked it.
        $registered = $this->admit(['bed_id' => null]);
        $this->assertFalse($registered['patient']['is_temporary']);
        $this->assertNotContains('age_sex', array_column($registered['papers']['missing'], 'key'));
    }

    public function test_a_room_is_kept_with_the_bed_and_with_each_bed_of_the_stay(): void
    {
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case['id']}";
        $this->assertSame('12', $case['bed']['room']);
        $this->assertSame('12', $case['bed_stays'][0]['room']);
        // The list of cases carries the room and the MLC mark.
        $this->getJson('/api/ipd/admissions')->assertOk()->assertJsonPath('0.bed.room', '12')->assertJsonPath('0.bed.bed_no', '3')->assertJsonPath('0.is_mlc', null);

        // Moved to an open ward bed with no room; where the patient was is kept as it was.
        $open = Bed::create(['ward' => 'General Ward', 'bed_no' => '7', 'daily_charge' => 800]);
        $moved = $this->putJson($url, ['bed_id' => $open->id])->assertOk()->json();
        $this->assertNull($moved['bed']['room']);
        $this->assertNull($moved['bed_stays'][1]['room']);
        $this->assertSame('12', $moved['bed_stays'][0]['room']);

        // A room renumbered later does not rewrite the history; a save that leaves the room out keeps it.
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $this->putJson("/api/ipd/beds/{$this->bed->id}", ['ward' => 'General Ward', 'bed_no' => '3', 'room' => '14', 'daily_charge' => 800])->assertOk()->assertJsonPath('room', '14');
        $this->putJson("/api/ipd/beds/{$this->bed->id}", ['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800])->assertOk()->assertJsonPath('room', '14');
        $this->getJson($url)->assertJsonPath('bed_stays.0.room', '12');
        $beds = collect($this->getJson('/api/ipd/beds')->assertOk()->json())->keyBy('bed_no');
        $this->assertSame(['14', null], [$beds['3']['room'], $beds['7']['room']]);
        $this->postJson('/api/ipd/beds', ['ward' => 'General Ward', 'room' => str_repeat('1', 31), 'bed_no' => '9'])->assertStatus(422)->assertJsonValidationErrors('room');

        // Beds are part of the setup: not for the desk.
        Sanctum::actingAs($this->desk);
        $this->postJson('/api/ipd/beds', ['ward' => 'General Ward', 'room' => '15', 'bed_no' => '9'])->assertForbidden();
    }

    public function test_a_room_given_to_a_bed_in_setup_is_written_on_the_bed_history_of_the_patient_in_it_now_and_nowhere_else(): void
    {
        // Beds with no room yet, as on the day rooms are first typed in.
        $five = Bed::create(['ward' => 'General Ward', 'bed_no' => '5', 'daily_charge' => 800]);
        $six = Bed::create(['ward' => 'General Ward', 'bed_no' => '6', 'daily_charge' => 800]);
        $seven = Bed::create(['ward' => 'General Ward', 'bed_no' => '7', 'daily_charge' => 800]);
        // One patient was in bed 5 and has moved to bed 7; another is in bed 5 now; a third is in bed 6.
        $moved = $this->admit(['bed_id' => $five->id, 'admitted_at' => '2026-11-23 09:00']);
        $this->putJson("/api/ipd/admissions/{$moved['id']}", ['bed_id' => $seven->id])->assertOk();
        $now = $this->admit(['bed_id' => $five->id, 'admitted_at' => '2026-11-24 10:00']);
        $beside = $this->admit(['bed_id' => $six->id]);
        $this->assertNull($now['bed_stays'][0]['room']);
        $room = fn (array $case, int $stay) => $this->getJson("/api/ipd/admissions/{$case['id']}")->assertOk()->json("bed_stays.{$stay}.room");
        $roomLines = fn () => AuditLog::where('action', 'ipd.updated')->where('summary', 'like', '%to the bed history%');

        // Bed 5 is given room 12: the patient lying in it now has it on their bed history, and their admission pages print it.
        $admin = User::factory()->create(['role' => 'admin', 'name' => 'Sample Admin']);
        Sanctum::actingAs($admin);
        $this->putJson("/api/ipd/beds/{$five->id}", ['ward' => 'General Ward', 'room' => '12', 'bed_no' => '5', 'daily_charge' => 800])->assertOk()->assertJsonPath('room', '12');
        $this->assertSame('12', $room($now, 0));
        $this->getJson("/api/ipd/admissions/{$now['id']}")->assertJsonPath('bed.room', '12');
        // The bed a patient has left keeps its history as it was, and other beds are not touched.
        $this->assertSame([null, null], [$room($moved, 0), $room($moved, 1)]);
        $this->assertNull($room($beside, 0));

        // Written down on the patient's record, by whoever saved the bed, and the bed's own change is written down as before.
        $line = $roomLines()->sole();
        $this->assertSame([$now['patient_id'], 'Admission', $now['id'], $admin->id], [$line->patient_id, $line->subject_type, $line->subject_id, $line->user_id]);
        $this->assertSame("IPD {$now['ipd_no']}: Room 12 added to the bed history: General Ward · Bed 5 was given that room in Setup", $line->summary);
        $this->assertSame('Changed an IPD case', AuditLog::words($line)['action']);
        $this->assertSame('Changed: ipd / beds · 5', AuditLog::where('action', 'change')->latest('id')->value('summary'));

        // A room recorded there stays as it was: renumbered, cleared, or saved again, nothing more is written.
        $this->putJson("/api/ipd/beds/{$five->id}", ['ward' => 'General Ward', 'room' => '14', 'bed_no' => '5', 'daily_charge' => 800])->assertOk();
        $this->putJson("/api/ipd/beds/{$five->id}", ['ward' => 'General Ward', 'room' => null, 'bed_no' => '5', 'daily_charge' => 800])->assertOk()->assertJsonPath('room', null);
        $this->assertSame('12', $room($now, 0));
        // A save that leaves the room out writes nothing either.
        $this->putJson("/api/ipd/beds/{$six->id}", ['ward' => 'General Ward', 'bed_no' => '6', 'daily_charge' => 900])->assertOk();
        $this->assertNull($room($beside, 0));
        $this->assertSame(1, $roomLines()->count());

        // A stay that has ended keeps its history as it was, even for the bed it ended in.
        Sanctum::actingAs($this->desk);
        $this->postJson("/api/ipd/admissions/{$moved['id']}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-24 10:00'])->assertOk();
        Sanctum::actingAs($admin);
        $this->putJson("/api/ipd/beds/{$seven->id}", ['ward' => 'General Ward', 'room' => '16', 'bed_no' => '7', 'daily_charge' => 800])->assertOk();
        $this->assertSame([null, null], [$room($moved, 0), $room($moved, 1)]);
        // The patient in bed 6 is given its room when bed 6 is.
        $this->putJson("/api/ipd/beds/{$six->id}", ['ward' => 'General Ward', 'room' => '15', 'bed_no' => '6', 'daily_charge' => 900])->assertOk();
        $this->assertSame('15', $room($beside, 0));
        $this->assertSame(2, $roomLines()->count());
    }

    public function test_telugu_is_issued_only_once_the_hospital_has_entered_all_of_it(): void
    {
        $case = $this->admit();
        $url = "/api/ipd/admissions/{$case['id']}";

        $this->postJson("{$url}/papers/declaration", ['payment' => 'direct', 'language' => 'te'])->assertStatus(422)->assertJsonValidationErrors([
            'language' => 'The Telugu wording of the declaration by patient / attendant has not been entered yet. Enter it under Setup → Consent wording, or issue it in English.',
        ]);
        $this->postJson("{$url}/papers/general", ['signer' => 'patient', 'explained_by' => 'Sample Explainer', 'language' => 'te'])->assertStatus(422)
            ->assertJsonValidationErrors(['language' => 'The Telugu wording of the general consent has not been entered yet.']);
        $this->postJson("{$url}/papers/declaration", ['payment' => 'direct', 'language' => 'fr'])->assertStatus(422)->assertJsonValidationErrors(['language' => 'Choose English or Telugu.']);
        // At admission too: nothing is admitted.
        $this->postJson('/api/ipd/admissions', [
            'patient_id' => Patient::factory()->create()->id, 'doctor_id' => $this->doctor->id, 'admitted_at' => '2026-11-24 09:30', 'declaration' => ['payment' => 'direct', 'language' => 'te'],
        ])->assertStatus(422)->assertJsonValidationErrors('declaration.language');
        $this->assertSame([1, 0], [Admission::count(), PatientDocument::count()]);

        // The hospital enters its own Telugu (here, made-up words in Latin letters), keeping the blanks where names go.
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $te = ['title' => 'Sample te heading', 'insurance' => 'Sample te policy line {insurer}', 'undertaking' => 'Sample te undertaking', 'company' => 'Sample te company {company}', 'direct' => 'Sample te direct', 'note' => '', 'closing' => 'Sample te closing'];
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', [], ['title' => 'Sample te heading']))->assertStatus(422)
            ->assertJsonValidationErrors(['te' => 'Fill in every part of the Telugu wording, or leave all of it empty.']);
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', [], $te))->assertOk()->assertJsonPath('declaration.te_ready', true)->assertJsonPath('general.te_ready', false);

        // Issued in Telugu: printed under the Telugu heading; listed and logged under its English name.
        Sanctum::actingAs($this->desk);
        $paper = $this->postJson("{$url}/papers/declaration", ['payment' => 'company', 'company' => 'Sample Works Ltd', 'language' => 'te'])->assertCreated()->json('papers.declaration');
        $this->assertSame(['te', 'Sample te heading', 'Declaration by patient / attendant'], [$paper['language'], $paper['details']['title'], $paper['title']]);
        $this->assertSame('Sample te company Sample Works Ltd', $paper['details']['lines'][2]['text']);
        $this->assertSame('', $paper['details']['note']);
        $this->assertTrue($paper['details']['wording_checked']);
        $this->assertSame('te', PatientDocument::find($paper['id'])->language);
        $this->assertSame(['checked' => true, 'te_ready' => true], $this->getJson($url)->json('papers.wording.declaration'));
        // The general consent has no Telugu yet.
        $this->postJson("{$url}/papers/general", ['signer' => 'patient', 'explained_by' => 'Sample Explainer', 'language' => 'te'])->assertStatus(422)->assertJsonValidationErrors('language');
    }
}
