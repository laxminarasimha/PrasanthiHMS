<?php

namespace Tests\Feature;

use App\Http\Controllers\Api\DoctorLibraryController as Library;
use App\Models\Appointment;
use App\Models\Patient;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class DoctorPadExtrasTest extends TestCase
{
    use RefreshDatabase;

    public function test_each_doctor_keeps_their_own_complaints_and_what_they_give_for_a_diagnosis(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        $other = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($doctor);
        $this->getJson('/api/doctor/library')->assertOk()->assertJsonPath('pad_lists', ['complaints' => [], 'diagnosis_sets' => [], 'part_texts' => []]);

        $sent = [
            'complaints' => [
                ['name' => 'Heel pain', 'system' => '', 'ask' => 'Morning or evening? After walking?', 'say' => ['worse in the morning', 'worse in the morning', 'after long standing']],
                ['name' => 'heel pain ', 'system' => 'Bones and joints', 'ask' => null, 'say' => ['first steps']],
            ],
            'diagnosis_sets' => [
                ['diagnosis' => 'Migraine, unspecified', 'tests_advised' => null, 'advice' => 'Avoid missing meals', 'medicines' => [['medicine' => 'Sample Tablet 500mg', 'dose' => '1 tablet', 'frequency' => 'SOS', 'timing' => null, 'duration' => '5 days', 'instructions' => null, 'id' => 9]]],
            ],
        ];
        $kept = $this->putJson('/api/doctor/pad-lists', $sent)->assertOk()->json();
        // Named twice, kept once: the later one.
        $this->assertSame([['name' => 'heel pain', 'system' => 'Bones and joints', 'ask' => null, 'say' => ['first steps']]], $kept['complaints']);
        $this->assertSame('Sample Tablet 500mg', $kept['diagnosis_sets'][0]['medicines'][0]['medicine']);
        $this->assertArrayNotHasKey('id', $kept['diagnosis_sets'][0]['medicines'][0]);
        $this->getJson('/api/doctor/library')->assertJsonPath('pad_lists.diagnosis_sets.0.advice', 'Avoid missing meals');

        // A text kept for one part of the pad: one of a name for a part, the later one; a part that is not words is refused.
        $texts = [['part' => 'advice', 'name' => 'Diabetic diet', 'text' => 'No sugar'], ['part' => 'advice', 'name' => 'diabetic diet ', 'text' => " No sugar or sweets\nWalk daily "], ['part' => 'assessment_plan', 'name' => 'Diabetic diet', 'text' => 'Review with sugars']];
        $kept = $this->putJson('/api/doctor/pad-lists', $sent + ['part_texts' => $texts])->assertOk()->json();
        $this->assertSame([['part' => 'advice', 'name' => 'diabetic diet', 'text' => "No sugar or sweets\nWalk daily"], ['part' => 'assessment_plan', 'name' => 'Diabetic diet', 'text' => 'Review with sugars']], $kept['part_texts']);
        // A screen opened before these texts existed sends none: what is kept stays.
        $this->assertCount(2, $this->putJson('/api/doctor/pad-lists', $sent)->assertOk()->json('part_texts'));
        $this->getJson('/api/doctor/library')->assertJsonPath('pad_lists.part_texts.1.text', 'Review with sugars');
        $this->putJson('/api/doctor/pad-lists', $sent + ['part_texts' => [['part' => 'vitals', 'name' => 'x', 'text' => 'y']]])->assertStatus(422);

        // A complaint needs its name; each doctor's lists are their own; the desk has none.
        $this->putJson('/api/doctor/pad-lists', ['complaints' => [['name' => '', 'say' => []]], 'diagnosis_sets' => []])->assertStatus(422);
        Sanctum::actingAs($other);
        $this->getJson('/api/doctor/library')->assertJsonPath('pad_lists.complaints', []);
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->putJson('/api/doctor/pad-lists', ['complaints' => [], 'diagnosis_sets' => []])->assertForbidden();
    }

    public function test_the_hospital_changes_the_pads_complaint_list_and_every_doctor_gets_it(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->getJson('/api/doctor/library')->assertOk()->assertJsonPath('hospital_complaints', ['complaints' => [], 'hidden' => []]);
        // Only someone who manages setup changes the hospital's list.
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->putJson('/api/complaint-list', ['complaints' => [], 'hidden' => []])->assertForbidden();

        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $sent = [
            'complaints' => [
                ['name' => 'Heel pain', 'system' => 'Bones and joints', 'ask' => ' Morning or evening? ', 'say' => ['worse in the morning', 'worse in the morning', ' after long standing ']],
                ['name' => 'heel pain', 'system' => 'Bones and joints', 'ask' => null, 'say' => ['first steps']],
                ['name' => 'Fever', 'system' => 'General', 'ask' => 'How many days?', 'say' => []],
                ['name' => 'Snake bite', 'system' => 'General', 'ask' => null, 'say' => []],
            ],
            'hidden' => ['Snake bite', 'Hiccups', 'hiccups '],
        ];
        $kept = $this->putJson('/api/complaint-list', $sent)->assertOk()->json();
        // Named twice, kept once (the later); one both changed and taken off is taken off.
        $this->assertSame([
            ['name' => 'heel pain', 'system' => 'Bones and joints', 'ask' => null, 'say' => ['first steps']],
            ['name' => 'Fever', 'system' => 'General', 'ask' => 'How many days?', 'say' => []],
        ], $kept['complaints']);
        $this->assertSame(['Snake bite', 'Hiccups'], $kept['hidden']);
        $this->putJson('/api/complaint-list', ['complaints' => [['name' => 'x', 'system' => '', 'say' => []]], 'hidden' => []])->assertStatus(422);

        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->getJson('/api/doctor/library')->assertJsonPath('hospital_complaints.complaints.1.ask', 'How many days?')->assertJsonPath('hospital_complaints.hidden.1', 'Hiccups');
        $this->getJson('/api/complaint-list')->assertOk()->assertJsonCount(2, 'complaints');
    }

    public function test_the_pad_is_told_what_each_line_of_a_prescription_comes_to(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->postJson('/api/doctor/rx-quantities', ['lines' => [
            ['dose' => '1 tablet', 'frequency' => '1-0-1', 'duration' => '5 days', 'timing' => 'After food', 'instructions' => null],
            ['dose' => '1 tablet', 'frequency' => 'SOS', 'duration' => '5 days', 'timing' => null, 'instructions' => null],
            ['dose' => '5 ml', 'frequency' => '1-1-1', 'duration' => '3 days'],
        ]])->assertOk()->assertJsonPath('0.quantity', 10)->assertJsonPath('1', null)->assertJsonPath('2', null)->assertJsonCount(3);

        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->postJson('/api/doctor/rx-quantities', ['lines' => []])->assertForbidden();
    }

    public function test_each_doctor_keeps_their_own_order_of_pad_sections(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($doctor);
        $this->getJson('/api/doctor/library')->assertOk()->assertJsonPath('pad_section_order', Library::PAD_ORDER);

        $wanted = ['vitals', 'complaints', 'prescription', 'quick_notes', 'history', 'past_medication', 'general_exam', 'systemic_exam', 'diagnosis', 'assessment_plan', 'tests', 'results', 'advice', 'follow_up'];
        $order = $this->putJson('/api/doctor/pad-sections', ['hidden' => ['history'], 'order' => $wanted])
            ->assertOk()->assertJsonPath('pad_hidden_sections', ['history'])->assertJsonPath('pad_section_order', $wanted)->json('pad_section_order');

        // A list that leaves parts out still gives back every part exactly once.
        $partial = $this->putJson('/api/doctor/pad-sections', ['hidden' => ['history'], 'order' => ['prescription', 'vitals']])->assertOk()->json('pad_section_order');
        $this->assertEqualsCanonicalizing(Library::PAD_ORDER, $partial);
        $this->assertLessThan(array_search('vitals', $partial), array_search('prescription', $partial));
        $this->putJson('/api/doctor/pad-sections', ['hidden' => ['history'], 'order' => $wanted])->assertOk();
        $this->getJson('/api/doctor/library')->assertJsonPath('pad_section_order', $order);

        // Hiding a section later does not disturb the order.
        $this->putJson('/api/doctor/pad-sections', ['hidden' => []])->assertOk()->assertJsonPath('pad_section_order', $order);
        $this->putJson('/api/doctor/pad-sections', ['hidden' => [], 'order' => ['vitals', 'nonsense']])->assertStatus(422);

        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->getJson('/api/doctor/library')->assertJsonPath('pad_section_order', Library::PAD_ORDER);
    }

    public function test_results_from_outside_reports_can_be_typed_into_the_visit(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($doctor);
        $visit = Appointment::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now(), 'status' => 'arrived']);
        $url = "/api/appointments/{$visit->id}/consultation";

        $this->putJson($url, ['investigations' => [['name' => 'HbA1c', 'result' => '7.2 %', 'date' => now()->subDays(3)->toDateString()], ['name' => 'Chest X-ray', 'result' => 'Normal']]])
            ->assertOk()->assertJsonCount(2, 'consultation.investigations')
            ->assertJsonPath('consultation.investigations.0.name', 'HbA1c')->assertJsonPath('consultation.investigations.1.date', null);

        // Saving other parts of the pad leaves them alone; an empty list clears them.
        $this->putJson($url, ['complaints' => 'Tiredness'])->assertOk()->assertJsonCount(2, 'consultation.investigations');
        $this->putJson($url, ['investigations' => [['result' => '5']]])->assertStatus(422);
        $this->putJson($url, ['investigations' => [['name' => 'TSH', 'date' => now()->addDay()->toDateString()]]])->assertStatus(422);
        $this->putJson($url, ['investigations' => []])->assertOk()->assertJsonPath('consultation.investigations', null);
    }

    public function test_finishing_a_visit_with_telugu_advice_keeps_the_doctors_library_whole(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($doctor);
        $visit = Appointment::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now(), 'status' => 'arrived']);
        // 'అ' holds the byte 0x85, which a byte-wise line break pattern takes for a line break of its own.
        $advice = "అన్నం తిన్న తర్వాత మందులు వేసుకోండి\r\nరోజూ నడవండి";

        $this->putJson("/api/appointments/{$visit->id}/consultation", ['complete' => true, 'diagnosis' => 'అలర్జీ', 'advice' => $advice])->assertOk();

        $phrases = \App\Models\RememberedPhrase::where('doctor_id', $doctor->id)->orderBy('id')->pluck('text', 'id')->values()->all();
        $this->assertSame(['అలర్జీ', 'అన్నం తిన్న తర్వాత మందులు వేసుకోండి', 'రోజూ నడవండి'], $phrases);
        foreach ($phrases as $phrase) {
            $this->assertTrue(mb_check_encoding($phrase, 'UTF-8'));
        }
        $this->getJson('/api/doctor/library')->assertOk();
    }

    public function test_a_doctor_sets_their_own_prescription_lists_translations_and_medicine_library(): void
    {
        $doctor = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($doctor);
        $this->getJson('/api/doctor/library')->assertOk()->assertJsonPath('rx_settings.print_language', 'en')->assertJsonPath('rx_settings.timings.0', 'After food');

        $settings = ['frequencies' => ['1-0-1', 'Weekly twice'], 'timings' => ['After food', 'With milk'], 'print_language' => 'both',
            'translations' => [['phrase' => 'After food', 'translation' => 'భోజనం తర్వాత'], ['phrase' => 'after food', 'translation' => 'duplicate']], 'capitalize_name' => true];
        $this->putJson('/api/doctor/rx-settings', ['print_language' => 'klingon'] + $settings)->assertStatus(422);
        $this->putJson('/api/doctor/rx-settings', ['frequencies' => []] + $settings)->assertStatus(422);
        $this->putJson('/api/doctor/rx-settings', $settings)->assertOk()->assertJsonCount(1, 'translations')->assertJsonPath('frequencies.1', 'Weekly twice');

        // Whoever prints the prescription gets this doctor's print choices with the visit.
        $visit = Appointment::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now(), 'status' => 'arrived']);
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("/api/appointments/{$visit->id}/consultation")->assertOk()
            ->assertJsonPath('rx_print.print_language', 'both')->assertJsonPath('rx_print.translations.0.translation', 'భోజనం తర్వాత')->assertJsonPath('rx_print.capitalize_name', true);
        $this->putJson('/api/doctor/rx-settings', $settings)->assertForbidden();

        // The medicines library: add, change and remove how a medicine is usually given.
        Sanctum::actingAs($doctor);
        $id = $this->postJson('/api/doctor/medicine-defaults', ['medicine' => 'Sample Tablet 500mg', 'dose' => '1 tablet', 'frequency' => '1-0-1'])->assertCreated()->json('id');
        $this->postJson('/api/doctor/medicine-defaults', ['medicine' => 'Sample Tablet 500mg', 'duration' => '5 days'])->assertCreated()->assertJsonPath('id', $id);
        $this->putJson("/api/doctor/medicine-defaults/{$id}", ['medicine' => 'Sample Tablet 500mg', 'timing' => 'With milk'])->assertOk()->assertJsonPath('timing', 'With milk');
        $this->getJson('/api/doctor/library')->assertJsonCount(1, 'medicine_defaults')->assertJsonPath('medicine_defaults.0.id', $id);

        Sanctum::actingAs(User::factory()->create(['role' => 'doctor']));
        $this->deleteJson("/api/doctor/medicine-defaults/{$id}")->assertForbidden();
        Sanctum::actingAs($doctor);
        $this->deleteJson("/api/doctor/medicine-defaults/{$id}")->assertNoContent();
    }

    public function test_print_layout_and_seal_travel_with_the_visit(): void
    {
        \Illuminate\Support\Facades\Storage::fake('local');
        $doctor = User::factory()->create(['role' => 'doctor']);
        Sanctum::actingAs($doctor);
        $library = $this->getJson('/api/doctor/library')->assertOk()->assertJsonPath('rx_settings.print.font_size_pt', 11)->assertJsonPath('rx_settings.print.columns.dose', true)->assertJsonPath('has_seal', false)->json('rx_settings');

        $this->putJson('/api/doctor/rx-settings', ['print' => ['font_size_pt' => 40]] + $library)->assertStatus(422);
        $this->putJson('/api/doctor/rx-settings', ['print' => ['sections' => ['nonsense' => true]]] + $library)->assertStatus(422);
        // Only some choices are sent; the others keep their usual values.
        $this->putJson('/api/doctor/rx-settings', ['print' => ['letterhead' => true, 'margin_top_mm' => 45, 'font_size_pt' => 12, 'columns' => ['dose' => false], 'sections' => ['history' => false]]] + $library)
            ->assertOk()->assertJsonPath('print.letterhead', true)->assertJsonPath('print.margin_top_mm', 45)->assertJsonPath('print.margin_side_mm', 12)
            ->assertJsonPath('print.columns.dose', false)->assertJsonPath('print.columns.frequency', true)->assertJsonPath('print.sections.history', false)->assertJsonPath('print.sections.advice', true);

        $this->post('/api/doctor/seal', ['file' => \Illuminate\Http\UploadedFile::fake()->create('seal.pdf', 10, 'application/pdf')], ['Accept' => 'application/json'])->assertStatus(422);
        $this->post('/api/doctor/seal', ['file' => \Illuminate\Http\UploadedFile::fake()->image('seal.png', 300, 120)], ['Accept' => 'application/json'])->assertOk()->assertJsonPath('has_seal', true);

        $visit = Appointment::create(['patient_id' => Patient::factory()->create()->id, 'doctor_id' => $doctor->id, 'scheduled_at' => now(), 'status' => 'arrived']);
        Sanctum::actingAs(User::factory()->create(['role' => 'frontdesk']));
        $this->getJson("/api/appointments/{$visit->id}/consultation")->assertOk()->assertJsonPath('rx_print.print.letterhead', true)->assertJsonPath('rx_print.print.margin_top_mm', 45);
        $this->get("/api/users/{$doctor->id}/seal")->assertOk()->assertHeader('Content-Type', 'image/png');
        $this->post('/api/doctor/seal', ['file' => \Illuminate\Http\UploadedFile::fake()->image('seal.png')], ['Accept' => 'application/json'])->assertForbidden();

        Sanctum::actingAs($doctor);
        $this->post('/api/doctor/seal', [], ['Accept' => 'application/json'])->assertOk()->assertJsonPath('has_seal', false);
        $this->assertSame([], \Illuminate\Support\Facades\Storage::disk('local')->allFiles('staff-seals'));
    }
}
