<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\LabTestVersion;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Laravel\Sanctum\Sanctum;
use LogicException;
use Tests\TestCase;

/**
 * Lab report templates keep their versions: an edit writes the next version, a report says which version it was
 * made with, and a report already made never changes. The blood count is the worked example, in its older form
 * of 13 fields and its present form of 16.
 */
class LabTemplateVersionsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech', 'name' => 'Lab Person']));
    }

    public function test_a_tests_note_on_reading_it_is_kept_with_the_test_and_sent_with_its_orders_without_making_a_version(): void
    {
        $test = $this->postJson('/api/lab/tests', ['interpretation' => " Below 100 mg/dL: normal\n126 mg/dL or above: diabetes "] + $this->bloodCount($this->older()))->assertCreated()->assertJsonPath('version', 1)->json();
        $order = $this->order($test['id']);
        $this->getJson("/api/lab/orders/{$order['id']}")->assertOk()->assertJsonPath('items.0.interpretation', "Below 100 mg/dL: normal\n126 mg/dL or above: diabetes");

        // The note is the lab's words about the test, not part of a result: changing it makes no new version, and a
        // report already made shows the note as it stands now.
        $this->putJson("/api/lab/tests/{$test['id']}", ['interpretation' => 'Below 100 mg/dL: normal'] + $this->bloodCount($this->older()))->assertOk()->assertJsonPath('version', 1);
        $this->getJson("/api/lab/orders/{$order['id']}")->assertJsonPath('items.0.interpretation', 'Below 100 mg/dL: normal')->assertJsonPath('items.0.template_version', 1);
        // A screen opened before the note existed sends none: what is kept stays. Emptied, nothing is sent with the order.
        $this->putJson("/api/lab/tests/{$test['id']}", $this->bloodCount($this->older()))->assertOk();
        $this->assertSame('Below 100 mg/dL: normal', \App\Models\LabTest::find($test['id'])->interpretation);
        $this->putJson("/api/lab/tests/{$test['id']}", ['interpretation' => null] + $this->bloodCount($this->older()))->assertOk();
        $this->getJson("/api/lab/orders/{$order['id']}")->assertJsonPath('items.0.interpretation', null);
        // The lab can leave the notes off every print.
        $this->getJson('/api/lab/settings')->assertJsonPath('print_interpretation', true);
    }

    public function test_a_critical_value_is_not_reported_until_the_lab_says_whom_it_told_and_the_doctor_is_notified(): void
    {
        $test = $this->postJson('/api/lab/tests', ['name' => 'Serum Electrolytes', 'price' => 400, 'parameters' => [['name' => 'Serum Potassium (K+)', 'unit' => 'mmol/L', 'reference_range' => '3.5 - 5.1'], ['name' => 'Spot Urine Potassium', 'unit' => 'mmol/L', 'reference_range' => null]]])->assertCreated()->json();
        $order = $this->order($test['id']);
        $item = $order['items'][0];
        [$k, $urine] = [$item['results'][0]['id'], $item['results'][1]['id']];
        $send = fn (string $value, array $more = []) => $this->putJson("/api/lab/orders/{$order['id']}/items/{$item['id']}", ['complete' => true, 'results' => [['id' => $k, 'value' => $value, 'flag' => 'high'], ['id' => $urine, 'value' => '90', 'flag' => null]]] + $more);

        // The lab's list starts from the usual limits, and is its own to change.
        $this->getJson('/api/lab/settings')->assertOk()->assertJsonPath('critical_values.4.name', 'Potassium')->assertJsonPath('critical_values.4.high', 6.5);

        // 6.9 is above 6.5: refused until the lab says whom it told. A urine potassium of 90 is not a blood potassium.
        $send('6.9')->assertStatus(422)->assertJsonPath('errors.informed.0', 'Critical value: Serum Potassium (K+) 6.9 mmol/L, above 6.5. Tell the doctor now, and say whom you told.');
        $saved = $send('6.9', ['informed' => ' Dr Sample Rao, by phone '])->assertOk()->json('items.0');
        $this->assertSame(['Serum Potassium (K+) 6.9 mmol/L, above 6.5', 'Dr Sample Rao, by phone'], [$saved['critical_note'], $saved['critical_informed']]);
        $this->assertNotNull($saved['critical_informed_at']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'lab.critical']);

        // Corrected to a value that is not critical: the record goes with it. A draft (not reported) asks nothing.
        $this->putJson("/api/lab/orders/{$order['id']}/items/{$item['id']}", ['complete' => false, 'results' => [['id' => $k, 'value' => '6.9', 'flag' => 'high']]])->assertOk();
        $cleared = $send('4.4')->assertOk()->json('items.0');
        $this->assertNull($cleared['critical_note']);
        $this->assertNull($cleared['critical_informed']);

        // The hospital changes a limit: 6.9 is no longer critical once the limit is 7.
        $list = $this->getJson('/api/lab/settings')->json('critical_values');
        $list[4]['high'] = 7;
        $this->putJson('/api/lab/settings', ['print_sample_date' => true, 'print_approved_date' => true, 'approval_required' => false, 'allow_print_without_payment' => true, 'each_test_on_new_page' => false, 'letterhead_top_mm' => 40, 'letterhead_bottom_mm' => 20, 'critical_values' => $list])->assertOk()->assertJsonPath('critical_values.4.high', 7);
        $send('6.9')->assertOk();
    }

    public function test_counts_typed_either_way_are_read_in_the_unit_of_their_limit(): void
    {
        $check = fn (string $name, string $value) => \App\Support\CriticalValues::check($name, $value, \App\Support\CriticalValues::DEFAULTS);
        $this->assertSame([null, null, 'below 0.2', 'below 0.2'], [$check('Platelet Count', '2.4'), $check('Platelets', '240,000'), $check('Platelets Count', '0.15'), $check('Platelets', '15000')]);
        $this->assertSame([null, null, 'above 50000', 'below 2000'], [$check('Total WBC Count', '7,330'), $check('WBCs', '7.3'), $check('Total WBC Count', '62000'), $check('WBCs', '1.2')]);
        $this->assertSame(['below 5', null, null, null], [$check('Haemoglobin (Hb)', '4.6'), $check('Glycosylated Haemoglobin - HbA1c', '4.6'), $check('Mean Corpuscular Haemoglobin (MCH)', '4'), $check('Haemoglobin (Hb)', 'Nil')]);
        $this->assertSame(['above 450', 'below 50', null, 'above 100', 'above 200'], [$check('Random Blood Sugar - RBS', '512'), $check('Fasting Blood Sugar (FBS)', '42'), $check('Fasting Urine Sugar', '900'), $check('Blood Urea Nitrogen (BUN)', '120'), $check('Blood Urea', '240')]);
    }

    /** The blood count as it was: 13 fields under two headings. */
    private function older(): array
    {
        return [
            ['name' => 'Haemoglobin (Hb)', 'unit' => 'g/dL', 'reference_range' => 'Male : 14.0 - 17.0; Female : 12.0 - 15.0'],
            ['name' => 'Haematocrit (PCV)', 'unit' => '%', 'reference_range' => '36 - 52'],
            ['name' => 'Total Red Cell Count (RBC)', 'unit' => 'Million Cells/cu mm', 'reference_range' => '3.8 - 5.5'],
            ['name' => 'Total WBC Count', 'unit' => 'Cells/cu mm', 'reference_range' => '4,000 - 11,000'],
            ['name' => 'Platelets Count', 'unit' => 'lakh/cu mm', 'reference_range' => '1.50 - 4.10'],
            ['name' => 'Differential Count', 'is_heading' => true],
            ['name' => 'Neutrophils', 'unit' => '%', 'reference_range' => '40 - 75'],
            ['name' => 'Lymphocytes', 'unit' => '%', 'reference_range' => '20 - 40'],
            ['name' => 'Eosinophil', 'unit' => '%', 'reference_range' => '0 - 6'],
            ['name' => 'Monocytes', 'unit' => '%', 'reference_range' => '2 - 10'],
            ['name' => 'Basophils', 'unit' => '%', 'reference_range' => '0 - 2'],
            ['name' => 'Peripheral Blood Smear', 'is_heading' => true],
            ['name' => 'RBCs'],
            ['name' => 'WBCs'],
            ['name' => 'Platelets'],
        ];
    }

    /** The blood count as it is now: the same, with MCV, MCH and MCHC after the red cell count. 16 fields. */
    private function newer(): array
    {
        $fields = $this->older();
        array_splice($fields, 3, 0, [
            ['name' => 'MCV', 'unit' => 'fL', 'reference_range' => '83 - 101'],
            ['name' => 'MCH', 'unit' => 'pg', 'reference_range' => '27 - 32'],
            ['name' => 'MCHC', 'unit' => 'g/dL', 'reference_range' => '31.5 - 34.5'],
        ]);

        return $fields;
    }

    private function bloodCount(array $fields): array
    {
        return ['name' => 'Complete Blood Picture - CBP', 'department' => 'Haematology', 'sample_type' => 'Blood', 'price' => 300, 'parameters' => $fields];
    }

    private function order(int $testId): array
    {
        return $this->postJson('/api/lab/orders', ['patient_id' => Patient::factory()->create()->id, 'test_ids' => [$testId]])->assertCreated()->json();
    }

    /** Types a value into every field, reports the test and approves it. Returns the order as it then reads. */
    private function reportAndApprove(array $order): array
    {
        $item = $order['items'][0];
        $values = collect($item['results'])->where('is_heading', false)->values()->map(fn ($r, $i) => ['id' => $r['id'], 'value' => (string) (10 + $i)])->all();
        $this->putJson("/api/lab/orders/{$order['id']}/items/{$item['id']}", ['results' => $values, 'complete' => true, 'informed' => 'Sample doctor'])->assertOk(); // made-up values may be critical ones

        return $this->putJson("/api/lab/orders/{$order['id']}/items/{$item['id']}/approve", ['approved' => true])->assertOk()->json();
    }

    private function fields(array $order): array
    {
        return collect($order['items'][0]['results'])->where('is_heading', false)->pluck('parameter')->all();
    }

    public function test_an_approved_13_field_blood_count_stays_as_it_was_when_the_template_gains_three_fields(): void
    {
        $test = $this->postJson('/api/lab/tests', $this->bloodCount($this->older()))->assertCreated()->assertJsonPath('version', 1)->json();
        $before = $this->reportAndApprove($this->order($test['id']));
        $this->assertSame(1, $before['items'][0]['template_version']);
        $this->assertCount(13, $this->fields($before));
        $linesBefore = DB::table('lab_results')->orderBy('id')->get()->toArray();

        // The template is edited: three fields more. That is version 2; version 1 is left as it was.
        $this->putJson("/api/lab/tests/{$test['id']}", $this->bloodCount($this->newer()))->assertOk()->assertJsonPath('version', 2)->assertJsonCount(18, 'parameters');

        $versions = $this->getJson("/api/lab/tests/{$test['id']}/versions")->assertOk()->json();
        $this->assertSame([2, 1], array_column($versions, 'version'));
        $this->assertSame([true, false], array_column($versions, 'is_current'));
        $this->assertSame('Added: MCV, MCH, MCHC.', $versions[0]['change']);
        $this->assertSame('Lab Person', $versions[0]['by']);
        $this->assertCount(18, $versions[0]['parameters']);
        $this->assertCount(15, $versions[1]['parameters']);
        $this->assertNotContains('MCV', array_column($versions[1]['parameters'], 'name'));
        $this->assertSame(['reports' => 1, 'approved' => 1], ['reports' => $versions[1]['reports'], 'approved' => $versions[1]['approved']]);

        // The approved report: the same 13 fields, the same values, still saying version 1. Nothing was added for it.
        $after = $this->getJson("/api/lab/orders/{$before['id']}")->assertOk()->json();
        $this->assertSame(1, $after['items'][0]['template_version']);
        $this->assertSame($this->fields($before), $this->fields($after));
        $this->assertNotContains('MCV', $this->fields($after));
        $this->assertEquals($linesBefore, DB::table('lab_results')->where('lab_order_item_id', $before['items'][0]['id'])->orderBy('id')->get()->toArray());

        // The next blood count is made with version 2 and has all 16 fields, in the template's order.
        $next = $this->reportAndApprove($this->order($test['id']));
        $this->assertSame(2, $next['items'][0]['template_version']);
        $this->assertCount(16, $this->fields($next));
        $this->assertSame(['Total Red Cell Count (RBC)', 'MCV', 'MCH', 'MCHC', 'Total WBC Count'], array_slice($this->fields($next), 2, 5));
        $this->assertSame('31.5 - 34.5', collect($next['items'][0]['results'])->firstWhere('parameter', 'MCHC')['reference_range']);
    }

    public function test_only_a_change_to_what_the_report_reads_as_makes_a_new_version(): void
    {
        $test = $this->postJson('/api/lab/tests', $this->bloodCount($this->older()))->assertCreated()->json();

        // Price, department and whether it is offered are filing: still version 1.
        $this->putJson("/api/lab/tests/{$test['id']}", ['price' => 350, 'department' => 'Clinical Pathology', 'is_active' => false] + $this->bloodCount($this->older()))
            ->assertOk()->assertJsonPath('version', 1);
        $this->assertSame(1, LabTestVersion::where('lab_test_id', $test['id'])->count());

        // A unit, a normal range, the order of the fields, the name: each is a new version, and says what changed.
        $fields = $this->older();
        $fields[1]['reference_range'] = '36 - 50';
        $this->putJson("/api/lab/tests/{$test['id']}", $this->bloodCount($fields))->assertOk()->assertJsonPath('version', 2);
        [$fields[3], $fields[4]] = [$fields[4], $fields[3]];
        $this->putJson("/api/lab/tests/{$test['id']}", ['name' => 'Complete Blood Count'] + $this->bloodCount($fields))->assertOk()->assertJsonPath('version', 3);

        $changes = LabTestVersion::where('lab_test_id', $test['id'])->orderBy('version')->pluck('change')->all();
        $this->assertSame('The first version of this template.', $changes[0]);
        $this->assertSame('Changed: Haematocrit (PCV) (normal range).', $changes[1]);
        $this->assertSame('Renamed from “Complete Blood Picture - CBP”. Fields put in a different order.', $changes[2]);
    }

    public function test_a_version_once_written_down_cannot_be_changed_or_removed(): void
    {
        $test = $this->postJson('/api/lab/tests', $this->bloodCount($this->older()))->assertCreated()->json();
        $version = LabTestVersion::where('lab_test_id', $test['id'])->firstOrFail();

        try {
            $version->update(['parameters' => []]);
            $this->fail('A version was changed.');
        } catch (LogicException) {
            $this->assertCount(15, $version->fresh()->parameters);
        }
        try {
            $version->delete();
            $this->fail('A version was removed.');
        } catch (LogicException) {
            $this->assertNotNull($version->fresh());
        }
    }

    public function test_the_record_of_who_did_what_names_the_version(): void
    {
        $test = $this->postJson('/api/lab/tests', $this->bloodCount($this->older()))->assertCreated()->json();
        $this->putJson("/api/lab/tests/{$test['id']}", $this->bloodCount($this->newer()))->assertOk();
        $order = $this->reportAndApprove($this->order($test['id']));

        $said = AuditLog::whereIn('action', ['lab.template', 'lab.ordered', 'lab.approved'])->orderBy('id')->pluck('summary', 'action');
        $this->assertSame('Complete Blood Picture - CBP · version 2 · Added: MCV, MCH, MCHC.', $said['lab.template']);
        $this->assertSame("{$order['order_no']} · Complete Blood Picture - CBP (template version 2)", $said['lab.ordered']);
        $this->assertSame("{$order['order_no']} · Complete Blood Picture - CBP (template version 2)", $said['lab.approved']);
        $this->assertSame($order['patient']['id'], AuditLog::where('action', 'lab.approved')->value('patient_id'));
    }

    public function test_a_template_changed_outside_the_template_screen_is_noticed_at_the_next_order(): void
    {
        $test = $this->postJson('/api/lab/tests', $this->bloodCount($this->older()))->assertCreated()->json();
        $first = $this->order($test['id']);

        // A field put in straight into the database, as a correction script would.
        DB::table('lab_test_parameters')->insert(['lab_test_id' => $test['id'], 'name' => 'ESR', 'unit' => 'mm/hr', 'position' => 99, 'is_heading' => false]);

        $next = $this->order($test['id']);
        $this->assertSame([1, 2], [$first['items'][0]['template_version'], $next['items'][0]['template_version']]);
        $this->assertSame(['found', 'Added: ESR.'], array_values(LabTestVersion::where('lab_test_id', $test['id'])->where('version', 2)->first(['source', 'change'])->toArray()));
        // And a third order, with nothing changed in between, is still version 2.
        $this->assertSame(2, $this->order($test['id'])['items'][0]['template_version']);
    }

    public function test_reports_made_before_versions_were_kept_get_their_version_from_the_fields_they_hold(): void
    {
        // As the hospital's records stand today: two approved blood counts made on the 13-field template, the
        // template since given three more fields, one blood count made after that, and a test never ordered.
        $test = $this->postJson('/api/lab/tests', $this->bloodCount($this->older()))->assertCreated()->json();
        $old = [$this->reportAndApprove($this->order($test['id'])), $this->reportAndApprove($this->order($test['id']))];
        $this->putJson("/api/lab/tests/{$test['id']}", $this->bloodCount($this->newer()))->assertOk();
        $new = $this->reportAndApprove($this->order($test['id']));
        $unused = $this->postJson('/api/lab/tests', ['name' => 'ECG', 'kind' => 'text', 'price' => 200])->assertCreated()->json();

        $migration = require database_path('migrations/2026_12_05_100001_lab_templates_keep_versions.php');
        $migration->down(); // back to before versions existed: no version table, no version on any report
        $reportsBefore = DB::table('lab_results')->orderBy('id')->get()->toArray();
        $itemsBefore = DB::table('lab_order_items')->orderBy('id')->get()->toArray();

        ob_start();
        $migration->up();
        $said = (string) ob_get_clean();

        // Not one result line added, removed or altered, and nothing else about the reports changed.
        $this->assertEquals($reportsBefore, DB::table('lab_results')->orderBy('id')->get()->toArray());
        $this->assertEquals($itemsBefore, DB::table('lab_order_items')->orderBy('id')->get()->map(fn ($i) => (object) collect((array) $i)->except('template_version')->all())->toArray());

        // The two older reports are version 1, rebuilt from the 13 fields they hold; the template now is version 2.
        $versions = DB::table('lab_test_versions')->where('lab_test_id', $test['id'])->orderBy('version')->get();
        $this->assertSame([[1, 'reports'], [2, 'start']], $versions->map(fn ($v) => [(int) $v->version, $v->source])->all());
        $this->assertSame([13, 16], $versions->map(fn ($v) => count(array_filter(json_decode($v->parameters, true), fn ($p) => ! $p['is_heading'])))->all());
        $this->assertSame(
            [1, 1, 2],
            DB::table('lab_order_items')->whereIn('id', [$old[0]['items'][0]['id'], $old[1]['items'][0]['id'], $new['items'][0]['id']])->orderBy('id')->pluck('template_version')->map(fn ($v) => (int) $v)->all(),
        );
        $this->assertSame(2, (int) DB::table('lab_tests')->where('id', $test['id'])->value('version'));
        $this->assertSame(1, (int) DB::table('lab_tests')->where('id', $unused['id'])->value('version'));
        $this->assertStringContainsString('Complete Blood Picture - CBP: version 1 rebuilt from 2 earlier reports (13 fields)', $said);
        $this->assertStringContainsString('Complete Blood Picture - CBP: version 2 is the template now (16 fields)', $said);

        // The older report still reads with its 13 fields, and now says which version that was.
        $read = $this->getJson("/api/lab/orders/{$old[0]['id']}")->assertOk()->json();
        $this->assertSame(1, $read['items'][0]['template_version']);
        $this->assertSame($this->fields($old[0]), $this->fields($read));
        // And the next order carries on from version 2 without making a third.
        $this->assertSame(2, $this->order($test['id'])['items'][0]['template_version']);
        $this->assertSame(2, DB::table('lab_test_versions')->where('lab_test_id', $test['id'])->count());
    }
}
