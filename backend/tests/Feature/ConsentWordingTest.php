<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Models\Setting;
use App\Models\User;
use App\Support\ConsentWording;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * The wording of the admission desk's papers: the booklet's English to start with, to be checked before first use;
 * the Telugu left for the hospital to enter, never written by the system; changed only by those who manage setup,
 * with the blanks where names are printed kept in place. Made-up staff and placeholder words throughout.
 */
class ConsentWordingTest extends TestCase
{
    use RefreshDatabase;

    /** One paper's whole wording as Setup sends it, with some parts changed. */
    private function wording(string $kind, array $en = [], ?array $te = null): array
    {
        return ['en' => $en + ConsentWording::DEFAULTS[$kind]['en']] + ($te === null ? [] : ['te' => $te]);
    }

    public function test_the_booklets_english_is_there_to_start_and_the_telugu_is_left_to_the_hospital(): void
    {
        $this->travelTo('2026-11-24 10:00:00');
        Sanctum::actingAs(User::factory()->create(['role' => 'nurse']));
        $wording = $this->getJson('/api/consent-wording')->assertOk()->json();
        $this->assertSame(['declaration', 'general'], array_keys($wording));

        // Word for word from the booklet, with a blank wherever it leaves a line to write on.
        $declaration = $wording['declaration'];
        $this->assertSame('Declaration by patient / attendant', $declaration['label']);
        $this->assertSame([
            'title' => 'Declaration by patient / attendant',
            'insurance' => 'I am having a Medical / Health insurance policy issued by {insurer} (copy enclosed).',
            'undertaking' => 'I undertake to pay the hospital bill in full, if (a) the TPA rejects cashless treatment, or (b) the TPA does not respond till the time of discharge.',
            'company' => 'I am a Corporate credit patient referred by company {company}.',
            'direct' => 'I am a direct patient and shall pay the bill as per your terms, by cash or by Credit Card.',
            'note' => 'Note: After Registration / Admission no changes will be made in the above details.',
            'closing' => 'I hereby declare that the above information is correct.',
        ], $declaration['en']);
        $general = $wording['general'];
        $this->assertSame('General consent', $general['label']);
        $this->assertSame('I do hereby consent on behalf of self / the above-mentioned patient for the following:', $general['en']['intro']);
        $this->assertSame([
            'Investigation(s) by medical, nursing and technical staff of {hospital} as necessary for diagnosis and treatment.',
            'Administration of medication by medical and nursing staff of {hospital} as necessary for treatment.',
            "Transfer to any other hospital, as considered fit by our doctor, if essential for the patient's recovery.",
        ], $general['en']['items']);
        $this->assertCount(4, $general['en']['clauses']);
        $this->assertSame('I/We certify that all the above has been read and explained to me in the language I understand by Sri / Ms. / Mrs. {explained_by} of {hospital}.', $general['en']['clauses'][3]);
        $this->assertSame('I/We are signing this consent of my / our own free will, in a fully alert state of mind.', $general['en']['closing']);
        $this->assertSame(['insurer', 'company', 'hospital'], $declaration['blanks']);
        $this->assertSame(['explained_by', 'hospital'], $general['blanks']);

        // Not read through yet ("check before first use"), and every Telugu part empty until the hospital enters it.
        foreach (['declaration', 'general'] as $kind) {
            $this->assertSame([null, null, false], [$wording[$kind]['checked_at'], $wording[$kind]['checked_by'], $wording[$kind]['te_ready']]);
            $this->assertSame(array_keys($wording[$kind]['en']), array_keys($wording[$kind]['te']));
            foreach ($wording[$kind]['te'] as $part) {
                $this->assertContains($part, ['', []]);
            }
        }
        // No Telugu script anywhere the system starts the wording from, or in the new code around it.
        $this->assertDoesNotMatchRegularExpression('/[\x{0C00}-\x{0C7F}]/u', (string) json_encode(ConsentWording::DEFAULTS, JSON_UNESCAPED_UNICODE));
        foreach (['Support/ConsentWording.php', 'Support/AdmissionPapers.php', 'Support/PatientParticulars.php', 'Support/StayLabOrders.php', 'Http/Controllers/Api/IpdBookletController.php'] as $file) {
            $this->assertDoesNotMatchRegularExpression('/[\x{0C00}-\x{0C7F}]/u', (string) file_get_contents(app_path($file)), $file);
        }

        // Read by any staff login that may see the screens; not by a login that opens only its own record.
        Sanctum::actingAs(User::factory()->create(['role' => 'lab_tech']));
        $this->getJson('/api/consent-wording')->assertOk();
        Sanctum::actingAs(User::factory()->create(['role' => 'staff', 'email' => null, 'phone' => '9000000101', 'password' => Hash::make('482915'), 'sign_in_with' => 'pin']));
        $this->getJson('/api/consent-wording')->assertForbidden();
    }

    public function test_consent_wording_is_set_up_by_those_who_manage_setup(): void
    {
        $this->travelTo('2026-11-24 10:00:00');
        foreach (['nurse', 'frontdesk', 'lab_tech', 'pharmacist'] as $role) {
            Sanctum::actingAs(User::factory()->create(['role' => $role]));
            $this->putJson('/api/consent-wording/declaration', $this->wording('declaration'))->assertForbidden();
        }

        Sanctum::actingAs(User::factory()->create(['role' => 'manager', 'name' => 'Sample Manager']));
        $this->putJson('/api/consent-wording/consent', $this->wording('declaration'))->assertNotFound();
        $this->putJson('/api/consent-wording/declaration', [])->assertStatus(422)->assertJsonValidationErrors(['en' => 'Write the English wording.']);
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', ['closing' => '']))->assertStatus(422)->assertJsonValidationErrors(['en.closing' => 'Write this part of the English wording.']);

        // The blanks a name is printed in stay where they are; a blank the system does not fill is refused.
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', ['insurance' => 'I have a policy (copy enclosed).']))->assertStatus(422)
            ->assertJsonValidationErrors(['en.insurance' => 'Keep {insurer} in this line: the insurer’s name is written there.']);
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', ['company' => 'Referred by {company} of {nonsense}.']))->assertStatus(422)
            ->assertJsonValidationErrors(['en.company' => '{nonsense} is not a blank the system fills. Use {insurer}, {company} or {hospital}.']);
        $clauses = ConsentWording::DEFAULTS['general']['en']['clauses'];
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => array_slice($clauses, 0, 3)]))->assertStatus(422)
            ->assertJsonValidationErrors(['en.clauses' => 'Keep {explained_by} in one of these clauses: the name of whoever explained the consent is written there.']);
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['items' => ['Treatment by the staff of {insurer}.']]))->assertStatus(422)
            ->assertJsonValidationErrors(['en.items.0' => '{insurer} is not a blank the system fills. Use {explained_by} or {hospital}.']);
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => [$clauses[0], '', $clauses[3]]]))->assertStatus(422)
            ->assertJsonValidationErrors(['en.clauses.1' => 'Write this clause, or remove it.']);
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => array_fill(0, 11, $clauses[3])]))->assertStatus(422)
            ->assertJsonValidationErrors(['en.clauses' => 'Up to 10 clauses.']);
        // The Telugu is all there or not there at all, and keeps its blanks too.
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', [], ['insurance' => 'Sample te policy {insurer}']))->assertStatus(422)
            ->assertJsonValidationErrors(['te' => 'Fill in every part of the Telugu wording, or leave all of it empty.']);
        $te = ['title' => 'Sample te heading', 'insurance' => 'Sample te policy', 'undertaking' => 'Sample te undertaking', 'company' => 'Sample te company {company}', 'direct' => 'Sample te direct', 'note' => 'Sample te note', 'closing' => 'Sample te closing'];
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', [], $te))->assertStatus(422)->assertJsonValidationErrors('te.insurance');
        $this->assertNull(Setting::find(ConsentWording::SETTING));
        $this->assertSame(0, AuditLog::count());

        // Saved: a clause taken out stays out, and saving counts as having read it through.
        $fewer = [$clauses[0], $clauses[2], $clauses[3]];
        $saved = $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => $fewer]))->assertOk()->json();
        $this->assertSame($fewer, $saved['general']['en']['clauses']);
        $this->assertSame(['2026-11-24 10:00', 'Sample Manager'], [$saved['general']['checked_at'], $saved['general']['checked_by']]);
        $this->assertNull($saved['declaration']['checked_at']);
        $this->assertSame($fewer, $this->getJson('/api/consent-wording')->json('general.en.clauses'));
        $line = AuditLog::where('action', 'setup.consent_wording')->sole();
        $this->assertSame('General consent: Changed: English wording', $line->summary);
        $this->assertSame('Changed the consent wording', AuditLog::words($line)['action']);

        // Saved again as it is, with its parts sent in another order: read and checked again, nothing changed.
        $this->travel(1)->hours();
        $this->putJson('/api/consent-wording/general', ['en' => array_reverse($this->wording('general', ['clauses' => $fewer])['en'], true)])->assertOk()
            ->assertJsonPath('general.checked_at', '2026-11-24 11:00');
        $this->assertSame('General consent: read and marked as checked', AuditLog::where('action', 'setup.consent_wording')->latest('id')->value('summary'));

        // The Telugu, entered by the hospital (here, made-up words in Latin letters), is its own change.
        $teGeneral = ['title' => 'Sample te heading', 'intro' => 'Sample te opening', 'items' => ['Sample te item {hospital}'], 'clauses' => ['Sample te clause {explained_by}'], 'closing' => 'Sample te closing'];
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => $fewer], $teGeneral))->assertOk()
            ->assertJsonPath('general.te_ready', true)->assertJsonPath('general.te.items', ['Sample te item {hospital}']);
        $this->assertSame('General consent: Changed: Telugu wording', AuditLog::where('action', 'setup.consent_wording')->latest('id')->value('summary'));
        // A save that sends only the English keeps the Telugu the hospital entered; one that sends it empty clears it.
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => $fewer]))->assertOk()
            ->assertJsonPath('general.te_ready', true)->assertJsonPath('general.te.title', 'Sample te heading');
        $empty = ['title' => '', 'intro' => '', 'items' => [''], 'clauses' => [], 'closing' => ''];
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['clauses' => $fewer], $empty))->assertOk()
            ->assertJsonPath('general.te_ready', false)->assertJsonPath('general.te', ['title' => '', 'intro' => '', 'items' => [], 'clauses' => [], 'closing' => '']);
        $this->assertSame('General consent: Changed: Telugu wording', AuditLog::where('action', 'setup.consent_wording')->latest('id')->value('summary'));

        // A doctor manages setup too, and may save it.
        Sanctum::actingAs(User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample']));
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration'))->assertOk()->assertJsonPath('declaration.checked_by', 'Dr Sample');
        $this->assertSame('Declaration by patient / attendant: read and marked as checked', AuditLog::where('action', 'setup.consent_wording')->latest('id')->value('summary'));
    }

    public function test_a_part_that_is_too_long_is_refused_in_plain_words_and_one_at_the_limit_saves(): void
    {
        Sanctum::actingAs(User::factory()->create(['role' => 'manager']));
        $plain = fn (int $max) => "Keep this part to {$max} characters or fewer.";

        // One character over: refused under the box, saying how long it may be, in English or in the hospital's Telugu.
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['closing' => str_repeat('a', 501)]))->assertStatus(422)
            ->assertJsonValidationErrors(['en.closing' => $plain(500)])->assertJsonMissingValidationErrors(['en.intro', 'en.title']);
        $teGeneral = ['title' => 'Sample te heading', 'intro' => 'Sample te opening', 'items' => ['Sample te item {hospital}'], 'clauses' => ['Sample te clause {explained_by}'], 'closing' => str_repeat('b', 501)];
        $this->putJson('/api/consent-wording/general', $this->wording('general', [], $teGeneral))->assertStatus(422)->assertJsonValidationErrors(['te.closing' => $plain(500)]);
        $this->putJson('/api/consent-wording/declaration', $this->wording('declaration', ['title' => str_repeat('c', 151)]))->assertStatus(422)->assertJsonValidationErrors(['en.title' => $plain(150)]);
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['items' => [str_repeat('d', 1001)]]))->assertStatus(422)->assertJsonValidationErrors(['en.items.0' => $plain(1000)]);
        // A list with too many lines keeps its own words.
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['items' => array_fill(0, 11, 'A line of {hospital}.')]))->assertStatus(422)->assertJsonValidationErrors(['en.items' => 'Up to 10 lines.']);
        $this->assertNull(Setting::find(ConsentWording::SETTING));

        // At the limit, it saves.
        $this->putJson('/api/consent-wording/general', $this->wording('general', ['closing' => str_repeat('a', 500)]))->assertOk()->assertJsonPath('general.en.closing', str_repeat('a', 500));
    }
}
