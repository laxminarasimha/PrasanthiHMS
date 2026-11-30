<?php

namespace Tests\Feature;

use App\Http\Middleware\RecordActivity;
use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionDose;
use App\Models\AdmissionDoseRate;
use App\Models\AdmissionFluid;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\AdmissionScore;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Patient;
use App\Models\User;
use App\Support\ChartRound;
use App\Support\ChartRules;
use App\Support\DoseWriter;
use App\Support\NursingTimes;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Laravel\Sanctum\Sanctum;
use ReflectionClassConstant;
use ReflectionMethod;
use ReflectionParameter;
use Tests\TestCase;

/**
 * What the nursing chart's groundwork gives every part before any is built: its addresses, each routed and none
 * failing, whether its stub or its part answers it; what a removal from the chart records; the case's reopening time;
 * the marks a note's save can never touch; the rules written once; and the practice records cleared with the rest.
 * Nothing here is about a stub's own answer, so no part edits this file when it fills its controller: each part's
 * stubs are pinned by that part's own "not built yet" test, which it deletes then. Made-up staff, patients and
 * medicines throughout.
 */
class NursingChartSeamsTest extends TestCase
{
    use RefreshDatabase;

    private User $doctor;

    private User $nurse;

    private Admission $stay;

    protected function setUp(): void
    {
        parent::setUp();
        $this->travelTo('2026-11-29 09:30');
        $this->doctor = User::factory()->create(['role' => 'doctor', 'name' => 'Dr Sample Doctor']);
        $this->nurse = User::factory()->create(['role' => 'nurse', 'name' => 'Sample Nurse']);
        $this->stay = Admission::create([
            'patient_id' => Patient::factory()->create(['name' => 'Sample Patient'])->id, 'doctor_id' => $this->doctor->id,
            'bed_id' => Bed::create(['ward' => 'General Ward', 'bed_no' => '3', 'daily_charge' => 800])->id, 'admitted_at' => '2026-11-28 08:00', 'status' => 'admitted',
        ]);
    }

    private function order(array $more = []): AdmissionOrder
    {
        return AdmissionOrder::create($more + ['admission_id' => $this->stay->id, 'kind' => 'medicine', 'title' => 'Sample saline 500 ml', 'started_at' => '2026-11-28 09:00', 'ordered_by' => $this->doctor->id]);
    }

    private function dose(AdmissionOrder $order, array $more = []): AdmissionDose
    {
        return AdmissionDose::create($more + ['admission_order_id' => $order->id, 'given_at' => '2026-11-29 06:00', 'status' => 'given', 'given_by' => $this->nurse->id]);
    }

    private function note(array $marks = []): AdmissionNote
    {
        $note = AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 07:50', 'body' => 'Sample handover: settled overnight.', 'details' => ['bp' => '120/80'], 'created_by' => $this->nurse->id]);
        if ($marks !== []) {
            $note->forceFill($marks)->save();
        }

        return $note;
    }

    public function test_every_new_address_is_routed_and_none_fails(): void
    {
        $bottle = $this->dose($this->order(['infusion' => 'fluid']));
        $rate = AdmissionDoseRate::create(['admission_dose_id' => $bottle->id, 'changed_at' => '2026-11-29 07:00', 'rate' => '60 ml/hr', 'changed_by' => $this->nurse->id]);
        $score = AdmissionScore::create(['admission_id' => $this->stay->id, 'scored_at' => '2026-11-29 08:00', 'items' => [], 'total' => 0, 'band' => 'low', 'scored_by' => $this->nurse->id]);
        $note = $this->note();
        $chart = "/api/ipd/admissions/{$this->stay->id}/chart";
        $notes = "/api/ipd/admissions/{$this->stay->id}/notes/{$note->id}";
        $addresses = [
            ['get', "{$chart}/rounds"], ['post', "{$chart}/round"], ['delete', "{$chart}/rounds"],
            ['get', "{$chart}/iv"], ['post', "{$chart}/doses/{$bottle->id}/end"], ['delete', "{$chart}/doses/{$bottle->id}/end"],
            ['post', "{$chart}/doses/{$bottle->id}/intake"], ['post', "{$chart}/doses/{$bottle->id}/rate"], ['delete', "{$chart}/doses/{$bottle->id}/rates/{$rate->id}"],
            ['get', "{$chart}/sugar"], ['post', "{$chart}/sugar"], ['put', "{$chart}/sugar/dm"],
            ['get', "{$chart}/scores"], ['post', "{$chart}/scores"], ['delete', "{$chart}/scores/{$score->id}"],
            ['post', "{$notes}/handover"], ['delete', "{$notes}/handover"], ['post', "{$notes}/taken"], ['delete', "{$notes}/taken"],
            ['get', '/api/ipd/nursing-times'],
        ];
        // Found, with its method, and answered without failing: by its stub until its part is built, then by the part,
        // whatever the part answers an empty request with (a refusal, a list, a change made).
        Sanctum::actingAs($this->nurse);
        foreach ($addresses as [$method, $address]) {
            $status = $this->json(strtoupper($method), $address)->status();
            $this->assertNotContains($status, [404, 405, 500], strtoupper($method).' '.$address);
        }
        Sanctum::actingAs(User::factory()->create(['role' => 'admin']));
        $status = $this->putJson('/api/ipd/nursing-times', ['handover_times' => ['08:00', '20:00']])->status();
        $this->assertNotContains($status, [404, 405, 500], 'PUT /api/ipd/nursing-times');

        // A record named in an address that is not this one is not found, as on every other address.
        $this->postJson("{$chart}/doses/999999/end")->assertNotFound();
    }

    public function test_every_new_change_has_a_name_in_the_record_and_every_new_line_its_words(): void
    {
        $labels = (new ReflectionClassConstant(RecordActivity::class, 'LABELS'))->getValue();
        foreach ([
            'POST ipd/admissions/{admission}/chart/round', 'DELETE ipd/admissions/{admission}/chart/rounds',
            'DELETE ipd/admissions/{admission}/chart/vitals/{vital}', 'DELETE ipd/admissions/{admission}/chart/fluids/{fluid}',
            'POST ipd/admissions/{admission}/chart/doses/{dose}/end', 'DELETE ipd/admissions/{admission}/chart/doses/{dose}/end',
            'POST ipd/admissions/{admission}/chart/doses/{dose}/intake', 'POST ipd/admissions/{admission}/chart/doses/{dose}/rate',
            'DELETE ipd/admissions/{admission}/chart/doses/{dose}/rates/{rate}', 'POST ipd/admissions/{admission}/chart/sugar',
            'PUT ipd/admissions/{admission}/chart/sugar/dm', 'POST ipd/admissions/{admission}/chart/scores',
            'DELETE ipd/admissions/{admission}/chart/scores/{score}', 'POST ipd/admissions/{admission}/notes/{note}/handover',
            'DELETE ipd/admissions/{admission}/notes/{note}/handover', 'POST ipd/admissions/{admission}/notes/{note}/taken',
            'DELETE ipd/admissions/{admission}/notes/{note}/taken', 'PUT ipd/nursing-times',
        ] as $change) {
            $this->assertArrayHasKey($change, $labels, $change);
        }
        foreach (['ipd.round_removed', 'ipd.vitals_removed', 'ipd.fluid_removed', 'ipd.infusion_end_removed', 'ipd.rate_removed', 'ipd.score_removed', 'ipd.note_added', 'ipd.note_deleted', 'ipd.note_fall_changed', 'ipd.handover_untaken', 'setup.nursing_times'] as $action) {
            $this->assertArrayHasKey($action, AuditLog::ACTIONS, $action);
        }
    }

    public function test_removing_an_observations_entry_names_what_it_held_and_lets_go_of_what_pointed_at_it(): void
    {
        Sanctum::actingAs($this->nurse);
        $vital = AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 09:00', 'bp_systolic' => 120, 'bp_diastolic' => 80, 'pulse' => 84, 'temperature_f' => 99.1, 'notes' => 'Sample private words', 'recorded_by' => $this->nurse->id]);
        $fluid = AdmissionFluid::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 09:00', 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350, 'recorded_by' => $this->nurse->id, 'admission_vital_id' => $vital->id]);
        $note = $this->note(['admission_vital_id' => $vital->id]);
        $changed = $note->fresh()->updated_at;
        $this->travel(5)->minutes();
        $lines = AuditLog::count();

        $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/vitals/{$vital->id}")->assertOk()->assertJsonCount(0, 'vitals')->assertJsonCount(1, 'fluids');
        $line = AuditLog::latest('id')->first();
        $this->assertSame([1, 'ipd.vitals_removed'], [AuditLog::count() - $lines, $line->action]);
        $this->assertSame("IPD {$this->stay->ipd_no}: Removed an observations entry · 29 Nov 9:00 AM · BP 120/80 · P 84 · T 99.1°F", $line->summary);
        // The output and the note stay, no longer pointing at it; the note's "last changed" does not move.
        $this->assertNull($fluid->fresh()->admission_vital_id);
        $this->assertNull($note->fresh()->admission_vital_id);
        $this->assertEquals($changed, $note->fresh()->updated_at);

        $this->deleteJson("/api/ipd/admissions/{$this->stay->id}/chart/fluids/{$fluid->id}")->assertOk()->assertJsonCount(0, 'fluids');
        $line = AuditLog::latest('id')->first();
        $this->assertSame(['ipd.fluid_removed', "IPD {$this->stay->ipd_no}: Removed an intake / output entry · 29 Nov 9:00 AM · output · Urine 350 ml"], [$line->action, $line->summary]);
        $this->assertSame(2, AuditLog::count() - $lines);
    }

    public function test_reopening_a_case_keeps_when_it_was_reopened(): void
    {
        Sanctum::actingAs($this->doctor);
        $url = "/api/ipd/admissions/{$this->stay->id}";
        $this->postJson("{$url}/discharge", ['status' => 'discharged', 'discharged_at' => '2026-11-29 09:00'])->assertOk();
        $this->assertNull($this->stay->fresh()->reopened_at);
        $this->travelTo('2026-11-29 11:20');
        $this->postJson("{$url}/reopen", ['reason' => 'Closed by mistake'])->assertOk()->assertJsonPath('status', 'admitted')->assertJsonPath('reopened_at', '2026-11-29 11:20');
        $this->assertSame('2026-11-29 11:20', $this->stay->fresh()->reopened_at->format('Y-m-d H:i'));
    }

    public function test_a_notes_save_can_never_set_or_clear_its_handover_fall_or_round(): void
    {
        $vital = AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 07:45', 'pulse' => 84, 'recorded_by' => $this->nurse->id]);
        $marks = [
            'handover_for' => '2026-11-29 08:00', 'handover_kind' => 'shift', 'handover_at' => '2026-11-29 07:50', 'taken_by' => $this->doctor->id, 'taken_at' => '2026-11-29 08:05',
            'fell_at' => '2026-11-29 02:40', 'admission_vital_id' => $vital->id,
        ];
        $note = $this->note($marks);
        $note->forceFill(['taken_mark' => $note->fingerprint()])->save();
        // What the note says, read back from the database, gives the fingerprint it had when it was saved.
        $this->assertSame($note->taken_mark, AdmissionNote::findOrFail($note->id)->fingerprint());

        // A tab opened before the marks existed, and one that sends them: the text changes, the marks never.
        Sanctum::actingAs($this->nurse);
        $answer = $this->putJson("/api/ipd/admissions/{$this->stay->id}/notes/{$note->id}", [
            'noted_at' => '2026-11-29 07:50', 'body' => 'Sample handover: settled overnight. 10 AM antibiotic due.', 'details' => ['bp' => '120/80'],
            'handover_for' => null, 'taken_by' => null, 'taken_at' => null, 'taken_mark' => 'x', 'fell_at' => null, 'admission_vital_id' => null, 'handover_kind' => 'other',
        ])->assertOk()->json();
        $saved = AdmissionNote::findOrFail($note->id);
        $this->assertSame('Sample handover: settled overnight. 10 AM antibiotic due.', $saved->body);
        foreach ($marks as $column => $value) {
            $this->assertSame((string) $value, $saved->{$column} instanceof \DateTimeInterface ? $saved->{$column}->format('Y-m-d H:i') : (string) $saved->{$column}, $column);
        }
        $this->assertNotSame($saved->taken_mark, $saved->fingerprint());
        // What the note said when it was taken is compared on the server only.
        $sent = collect($answer)->firstWhere('id', $note->id);
        $this->assertArrayNotHasKey('taken_mark', $sent);
        $this->assertSame(['2026-11-29 08:00', 'shift', '2026-11-29 02:40'], [$sent['handover_for'], $sent['handover_kind'], $sent['fell_at']]);
    }

    public function test_the_chart_brings_each_bottles_end_intake_and_rate_changes_with_its_doses(): void
    {
        $bottle = $this->dose($this->order(['infusion' => 'fluid']), ['rate' => '100 ml/hr', 'ended_at' => '2026-11-29 09:10', 'ended_by' => $this->doctor->id, 'ended_entered_at' => '2026-11-29 09:12', 'volume_ml' => 500]);
        AdmissionDoseRate::create(['admission_dose_id' => $bottle->id, 'changed_at' => '2026-11-29 07:00', 'rate' => '60 ml/hr', 'changed_by' => $this->nurse->id]);
        $intake = AdmissionFluid::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 09:10', 'direction' => 'in', 'kind' => 'IV fluid', 'amount_ml' => 500, 'recorded_by' => $this->nurse->id, 'admission_dose_id' => $bottle->id]);
        Sanctum::actingAs($this->nurse);

        $dose = $this->getJson("/api/ipd/admissions/{$this->stay->id}/chart")->assertOk()->json('orders.0.doses.0');
        $this->assertSame(['Dr Sample Doctor', $intake->id, '60 ml/hr', 'Sample Nurse'], [$dose['ender']['name'], $dose['intake']['id'], $dose['rates'][0]['rate'], $dose['rates'][0]['changer']['name']]);
        $this->assertSame(['100 ml/hr', '2026-11-29 09:10', 500], [$dose['rate'], $dose['ended_at'], $dose['volume_ml']]);
    }

    public function test_the_row_sets_and_rules_written_once(): void
    {
        $vital = fn (array $readings) => AdmissionVital::create($readings + ['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 06:00']);
        $tpr = $vital(['pulse' => 84]);
        $bp = $vital(['bp_systolic' => 130, 'bp_diastolic' => 84]);
        $sugar = $vital(['blood_sugar' => 210]);
        $hi = $vital(['blood_sugar_mark' => 'HI']);
        $urine = $vital(['urine_ketones' => 'Trace']);
        $pain = $vital(['pain_score' => 4, 'pain_scale' => 'nrs']);
        $ids = fn ($query) => $query->orderBy('id')->pluck('id')->all();
        $this->assertSame([$tpr->id, $bp->id], $ids(AdmissionVital::tprRows()));
        $this->assertSame([$sugar->id, $hi->id, $urine->id], $ids(AdmissionVital::sugarRows()));
        $this->assertSame([$pain->id], $ids(AdmissionVital::painRows()));

        // The orders of the IV chart and of the diabetic chart, as the owner answered: never guessed from a name.
        $saline = $this->order(['infusion' => 'fluid']);
        $drip = $this->order(['title' => 'Sample insulin drip', 'infusion' => 'drug', 'insulin' => true]);
        $marked = $this->order(['title' => 'Sample insulin', 'insulin' => true]);
        $older = $this->order(['title' => 'Sample sliding scale', 'dose_each_time' => true]);
        $notInsulin = $this->order(['title' => 'Sample heparin by APTT', 'dose_each_time' => true, 'insulin' => false]);
        $plain = $this->order(['title' => 'Inj Sample 1g', 'route' => 'IV']);
        $this->assertSame([$saline->id, $drip->id], $ids(AdmissionOrder::infusions()));
        $this->assertSame([$marked->id, $older->id], $ids(AdmissionOrder::onDiabeticChart()));
        $this->assertSame([null, null, 'insulin', 'not_marked', null, null], array_map(fn (AdmissionOrder $o) => $o->fresh()->insulinGroup(), [$saline, $drip, $marked, $older, $notInsulin, $plain]));

        // A running bottle: started on an IV order, no end recorded; however old.
        $running = $this->dose($saline, ['given_at' => '2026-11-26 10:00']);
        $this->dose($saline, ['ended_at' => '2026-11-29 08:00']);
        $this->dose($saline, ['status' => 'held', 'remarks' => 'Sample reason']);
        $this->dose($plain);
        $insulin = $this->dose($marked, ['admission_vital_id' => $sugar->id, 'dose_given' => '6 units']);
        $this->assertCount(2, AdmissionDose::infusionStarts()->get());
        $this->assertSame([$running->id], $ids(AdmissionDose::running()));
        $this->assertSame([$running->id], $ids(AdmissionDose::running()->ofStay($this->stay->id)));
        $this->assertSame([], $ids(AdmissionDose::running()->ofStay([$this->stay->id + 1])));
        $this->assertSame([$sugar->id], AdmissionVital::linkedToDoses([$tpr->id, $sugar->id, $sugar->id, null]));
        $this->assertSame([], AdmissionVital::linkedToDoses([]));
        $this->assertSame($sugar->id, $insulin->vital->id);
        // A bottle of an order with no set times recorded as running a day is asked about: the 24 hours, written once.
        $this->assertSame(24, AdmissionDose::UNENDED_CHECK_HOURS);

        // A round charted by a note with no words of its own (its figures only), which the round's removal must not
        // leave saying nothing: text, or any box filled in, is words; spaces and empty boxes are not.
        $charted = function (AdmissionVital $round, ?string $body, ?array $details): void {
            AdmissionNote::create(['admission_id' => $this->stay->id, 'kind' => 'nursing', 'noted_at' => '2026-11-29 06:00', 'body' => $body, 'details' => $details, 'created_by' => $this->nurse->id])
                ->forceFill(['admission_vital_id' => $round->id])->save();
        };
        $figuresOnly = $vital(['pulse' => 90]);
        $withWords = $vital(['pulse' => 92]);
        $withABox = $vital(['pulse' => 94]);
        $charted($figuresOnly, null, null);
        $charted($figuresOnly, '  ', ['bp' => '', 'pulse' => null]);
        $charted($withWords, 'Sample: settled, sleeping.', null);
        $charted($withABox, null, ['bp' => '120/80']);
        $this->assertSame([$figuresOnly->id], AdmissionNote::wordlessLinking([$tpr->id, $withABox->id, $figuresOnly->id, $withWords->id, $figuresOnly->id, null]));
        $this->assertSame([], AdmissionNote::wordlessLinking([]));
        $this->assertSame([], AdmissionNote::wordlessLinking([null]));
        $this->assertSame(
            [false, false, false, true, true, true],
            [AdmissionNote::hasWords(null, null), AdmissionNote::hasWords(' ', []), AdmissionNote::hasWords('', ['bp' => ' ', 'spo2' => null]), AdmissionNote::hasWords('Settled', null), AdmissionNote::hasWords(null, ['pulse' => '84']), AdmissionNote::hasWords(null, ['spo2' => '0'])],
        );

        // The booklet's columns of intake and output.
        $this->assertSame(['iv', 'iv', 'oral_rt', 'oral_rt', null, 'output', 'others', 'others', null], [
            AdmissionFluid::columnOf('in', 'IV fluid'), AdmissionFluid::columnOf('in', 'Blood'), AdmissionFluid::columnOf('in', 'Oral'), AdmissionFluid::columnOf('in', 'Tube feed'),
            AdmissionFluid::columnOf('in', 'Other'), AdmissionFluid::columnOf('out', 'Urine'), AdmissionFluid::columnOf('out', 'Ryles tube'), AdmissionFluid::columnOf('out', 'Other'),
            AdmissionFluid::columnOf('out', 'Sample old kind'),
        ]);

        // The stay's latest Morse: by when it was scored, then the newest entry; another scale is not one.
        $score = fn (string $at, string $band, string $scale = 'morse') => AdmissionScore::create(['admission_id' => $this->stay->id, 'scale' => $scale, 'scored_at' => $at, 'items' => [], 'total' => 0, 'band' => $band]);
        $score('2026-11-29 08:00', 'low');
        $latest = $score('2026-11-29 09:00', 'high');
        $score('2026-11-28 20:00', 'moderate');
        $score('2026-11-29 09:20', 'low', 'braden');
        $this->assertSame($latest->id, $this->stay->fallRisk()->first()->id);
        $this->assertSame([$this->stay->id => $latest->id], Admission::with('fallRisk')->get()->mapWithKeys(fn (Admission $a) => [$a->id => $a->fallRisk?->id])->all());
    }

    public function test_an_entry_is_removed_only_while_the_stay_is_open_by_whoever_made_it_that_day(): void
    {
        $entry = AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 09:00', 'pulse' => 84, 'recorded_by' => $this->nurse->id]);
        $request = Request::create('/', 'DELETE');
        $request->setUserResolver(fn () => $this->nurse);
        $refused = function (callable $check): ?string {
            try {
                $check();
            } catch (ValidationException $e) {
                return $e->errors()['entry'][0] ?? null;
            }

            return null;
        };

        $this->assertNull($refused(fn () => ChartRules::mustBeRemovable($request, $this->stay, $entry, $entry->recorded_by)));
        $this->assertNotNull($refused(fn () => ChartRules::mustBeRemovable($request, $this->stay, $entry, $this->doctor->id)));
        $this->stay->forceFill(['status' => 'discharged', 'discharged_at' => '2026-11-29 09:20'])->save();
        $this->assertSame('This patient is no longer admitted, so nothing on the chart can be removed.', $refused(fn () => ChartRules::mustBeRemovable($request, $this->stay, $entry, $entry->recorded_by)));
        // The rule as it was, unchanged: it never asked whether the stay is open.
        $this->assertNull($refused(fn () => ChartRules::mustBeOwnAndRecent($request, $entry, $entry->recorded_by)));

        // Read from a given time: an infusion's end, entered after midnight for a bottle that ended before it.
        $this->assertNull($refused(fn () => ChartRules::mustBeOwnAndRecentAt($request, now()->setTime(0, 20), $this->nurse->id)));
        $this->assertNotNull($refused(fn () => ChartRules::mustBeOwnAndRecentAt($request, now()->subDay(), $this->nurse->id)));
        $this->assertNotNull($refused(fn () => ChartRules::mustBeOwnAndRecentAt($request, null, $this->nurse->id)));
    }

    public function test_the_php_seams_the_parts_share_keep_their_signatures(): void
    {
        $signature = function (string $class, string $method): string {
            $m = new ReflectionMethod($class, $method);
            $params = array_map(fn (ReflectionParameter $p) => ltrim((string) $p->getType(), '\\').' $'.$p->getName().($p->isDefaultValueAvailable() ? ' = '.var_export($p->getDefaultValue(), true) : ''), $m->getParameters());

            return ($m->isStatic() ? 'static ' : '').$method.'('.implode(', ', $params).'): '.ltrim((string) $m->getReturnType(), '\\');
        };

        // The dose writer is handed what storeDose reads before its step, so that it reads nothing before its lock.
        $this->assertSame(
            'static record(App\Models\Admission $admission, App\Models\AdmissionOrder $order, App\Models\User $by, array $data, array $sameIds, array $settings, ?int $vitalId = NULL, string $prefix = \'\'): App\Models\AdmissionDose',
            $signature(DoseWriter::class, 'record'),
        );
        $this->assertSame('static rules(App\Models\Admission $admission, string $prefix = \'\'): array', $signature(ChartRound::class, 'rules'));
        $this->assertSame('static write(App\Models\Admission $admission, App\Models\User $by, array $data, Carbon\CarbonInterface $at, string $prefix = \'\'): ?App\Models\AdmissionVital', $signature(ChartRound::class, 'write'));
        $this->assertSame(
            ['when', 'whenMessages', 'mustChart', 'mustBeAdmitted', 'mustBeOwnAndRecent', 'mustBeOwnAndRecentAt', 'mustBeRemovable'],
            array_map(fn (ReflectionMethod $m) => $m->getName(), (new \ReflectionClass(ChartRules::class))->getMethods(ReflectionMethod::IS_PUBLIC | ReflectionMethod::IS_STATIC)),
        );
        $this->assertSame('static toTake(App\Models\AdmissionNote $note, App\Models\User $user, Carbon\CarbonInterface $now, array $settings): bool', $signature(NursingTimes::class, 'toTake'));
    }

    public function test_the_practice_records_of_the_nursing_chart_are_cleared_with_the_rest(): void
    {
        $sample = User::factory()->create(['role' => 'nurse', 'email' => 'nurse@prasanthi.test']);
        AdmissionBed::create(['admission_id' => $this->stay->id, 'bed_id' => $this->stay->bed_id, 'ward' => 'General Ward', 'bed_no' => '3', 'from_at' => '2026-11-28 08:00', 'moved_by' => $sample->id]);
        $order = $this->order(['infusion' => 'fluid', 'ordered_by' => $sample->id]);
        $bottle = $this->dose($order, ['given_by' => $sample->id, 'ended_by' => $sample->id]);
        AdmissionDoseRate::create(['admission_dose_id' => $bottle->id, 'changed_at' => '2026-11-29 07:00', 'rate' => '60 ml/hr', 'changed_by' => $sample->id]);
        AdmissionVital::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 06:00', 'pulse' => 84, 'recorded_by' => $sample->id]);
        AdmissionFluid::create(['admission_id' => $this->stay->id, 'recorded_at' => '2026-11-29 06:00', 'direction' => 'out', 'kind' => 'Urine', 'amount_ml' => 350, 'recorded_by' => $sample->id]);
        AdmissionScore::create(['admission_id' => $this->stay->id, 'scored_at' => '2026-11-29 08:00', 'items' => [], 'total' => 0, 'band' => 'low', 'scored_by' => $sample->id]);

        $this->artisan('hms:clear-test-data --go')->expectsQuestion('This cannot be undone. Type CLEAR to delete these records from '.DB::connection()->getDatabaseName(), 'CLEAR')->assertExitCode(0);

        foreach (['admission_beds', 'admission_vitals', 'admission_fluids', 'admission_orders', 'admission_doses', 'admission_dose_rates', 'admission_scores', 'admissions'] as $table) {
            $this->assertSame(0, DB::table($table)->count(), $table);
        }
        $this->assertNull(User::find($sample->id));
    }
}
