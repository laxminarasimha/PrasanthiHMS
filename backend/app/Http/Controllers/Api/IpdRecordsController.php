<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionNote;
use App\Models\AdmissionPayment;
use App\Models\AdmissionVital;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\DischargeSummary;
use App\Models\IpdBillTemplate;
use App\Models\User;
use App\Support\ChartRound;
use App\Support\ChartRules;
use App\Support\DoseSlots;
use App\Support\Handover;
use App\Support\MoneyFigures;
use App\Support\NursingTimes;
use App\Support\PainScale;
use App\Support\PhoneNotice;
use App\Support\StaySummary;
use App\Support\ReportLinks;
use Carbon\CarbonImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/** The written record of a stay (notes and the discharge summary), bill templates, and the IPD reports. */
class IpdRecordsController extends Controller
{
    // ---- Clinical, nursing and operation notes ----

    /** The columns a note's figures, fall and handover are kept in: a database without them cannot keep that part. */
    private const NOTE_PARTS = [
        'round' => ['admission_vital_id'],
        'fell' => ['fell_at', 'fell_noted_at'],
        // A handover is given only where it can also be taken.
        'handover' => ['handover_for', 'handover_kind', 'handover_at', 'taken_by', 'taken_at', 'taken_mark'],
    ];

    /**
     * GET …/notes: every note of the stay, newest first, a bare list as every older screen and the phone app read it
     * (Handover::present()). Asked with ?with=handover (the notes' screen), the list comes under `notes`, with the
     * server's time, what a handover given now would be for (for a login that gives handovers, on a stay still
     * admitted) and the pain scale a note's figures offer first (for a login that charts).
     */
    public function notes(Request $request, Admission $admission): JsonResponse
    {
        $user = $request->user();
        if ($request->query('with') !== 'handover') {
            return response()->json(Handover::present($admission, $user));
        }
        $now = CarbonImmutable::instance(now());
        $settings = NursingTimes::settings();
        $open = $admission->status === 'admitted';

        return response()->json([
            'notes' => Handover::present($admission, $user, $now, $settings),
            'now' => $now->format('Y-m-d H:i'),
            'handover' => DoseSlots::safely(fn () => Handover::preview($admission, $user, $now, $settings), null),
            'pain_scale' => $open && $user->chartsIpd() ? DoseSlots::safely(fn () => $this->painScaleOffered($admission, $now), null) : null,
        ]);
    }

    /**
     * POST …/notes: a new note. Its time is the one sent, or the server's now when none is (the phone app, and a note
     * whose observations were taken "now"). A nursing note may also be given as the writer's handover (`handover`), may
     * record that the patient fell and when (`fell`, `fell_at`, asked of the nurse, never filled in), and, from a login
     * that charts while the patient is admitted, may chart a round of readings taken now (`round`: T, P, BP, RR, SpO₂
     * and pain; intake and output stay on the chart's form), written in the same step as the note, all or nothing.
     * A note that gives a handover, records a fall or charts a round writes its own audit line, never its text. On a
     * database not yet given the columns of those, such a note waits for them, with words; a plain note saves.
     */
    public function storeNote(Request $request, Admission $admission): JsonResponse
    {
        $user = $request->user();
        $now = CarbonImmutable::instance(now());
        $new = $this->newNote($request, $admission, $user, $now);

        [$note, $vital] = DB::transaction(function () use ($admission, $user, $new, $now) {
            $vital = $new['round'] !== null ? ChartRound::write($admission, $user, $new['round'], $new['at'], 'round.') : null;
            $note = $admission->notes()->make([
                'kind' => $new['kind'], 'noted_at' => $new['at']->startOfMinute(), 'body' => $new['body'], 'details' => $new['details'], 'created_by' => $user->id,
            ]);
            // Each mark set only when there is one, so a plain note saves as it always did.
            $marks = [];
            if ($vital !== null) {
                $marks['admission_vital_id'] = $vital->id;
            }
            if ($new['fell_at'] !== null) {
                // The fall, and when it was put on record: now.
                $marks += ['fell_at' => $new['fell_at'], 'fell_noted_at' => $now];
            }
            if ($new['filing'] !== null) {
                $marks += ['handover_for' => $new['filing']['for'], 'handover_kind' => $new['filing']['kind'], 'handover_at' => $now];
            }
            $note->forceFill($marks)->save();

            return [$note, $vital];
        });
        if ($vital !== null || $new['fell_at'] !== null || $new['filing'] !== null) {
            AuditLog::record('ipd.note_added', $admission->patient_id, $admission, Handover::addedWords($admission, $note, $vital));
        }

        return response()->json(Handover::present($admission, $user), 201);
    }

    /**
     * PUT …/notes/{note}: the note's time, text and boxes changed, by anyone who may write notes, as always; its kind
     * stays. Its handover marks and the round it charted are never changed here (a round is corrected on the chart),
     * and a note that charted a round may say nothing in words. The fall it records changes only when the change
     * says so (`fell` sent): a page opened before falls were recorded leaves it as it was. A fall set, moved or
     * cleared writes its own audit line, before and after. Checked and saved in one step that holds the note's row.
     */
    public function updateNote(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless((int) $note->admission_id === (int) $admission->id, 404);
        $user = $request->user();
        $now = CarbonImmutable::instance(now());
        $data = $request->validate([
            'kind' => ['sometimes', Rule::in(AdmissionNote::KINDS)],
            'noted_at' => ['required', 'date', 'before_or_equal:'.$now->addMinutes(5)->format('Y-m-d H:i:s')],
            'body' => ['nullable', 'string', 'max:20000'],
            'details' => ['nullable', 'array'],
            'details.*' => ['nullable', 'string', 'max:2000'],
            'fell' => ['nullable', 'boolean'],
            'fell_at' => ['nullable', 'date'],
            'round' => ['prohibited'],
        ], [
            'noted_at.before_or_equal' => 'A note cannot be dated in the future.',
            'round.prohibited' => 'Observations are corrected on the chart: remove the round there and record it again.',
        ]);
        $kind = (string) $note->kind;
        $details = $this->boxes($data, $kind);
        $body = $data['body'] ?? null;
        $fallSent = $request->has('fell') && $request->input('fell') !== null;
        // A fall set, moved or cleared on a database not yet given the fall's columns waits for them.
        $waiting = $fallSent ? self::waiting(['fell' => true]) : [];
        if ($waiting !== []) {
            throw ValidationException::withMessages($waiting);
        }

        [$saved, $before, $after] = DB::transaction(function () use ($note, $data, $kind, $details, $body, $fallSent, $admission, $now, $user) {
            // First the note's row is held and read again, so the round it charted is the one it charts now: a round
            // removed a moment ago no longer speaks for a note with no words, and a removal that comes now waits for
            // this save (then finds its words). Only the note is held, never the case.
            $held = AdmissionNote::query()->whereKey($note->id)->lockForUpdate()->first();
            abort_if($held === null, 404);
            // A note that charted a round says something already: its figures, read from the chart.
            $charted = $held->admission_vital_id !== null && DoseSlots::safely(fn () => AdmissionVital::query()->whereKey($held->admission_vital_id)->exists(), false);
            if (! AdmissionNote::hasWords($body, $details) && ! $charted) {
                throw ValidationException::withMessages(['body' => 'Write something in the note.']);
            }
            $before = $held->fell_at !== null ? CarbonImmutable::instance($held->fell_at) : null;
            $after = $before;
            if ($fallSent) {
                $after = filter_var($data['fell'], FILTER_VALIDATE_BOOLEAN) ? $this->fallTime($data, $admission, $kind, $now) : null;
            }

            $held->fill(['noted_at' => $data['noted_at'], 'body' => $body, 'details' => $details ?: null, 'updated_by' => $user->id]);
            if ($fallSent) {
                $held->forceFill(['fell_at' => $after]);
                // When the fall was put on record: now, for a fall this change records; kept when only its time is
                // corrected; gone with the fall.
                if ($after === null || $before === null) {
                    $held->forceFill(['fell_noted_at' => $after === null ? null : $now]);
                }
            }
            $held->save();

            return [$held, $before, $after];
        });
        if ($before?->format('Y-m-d H:i') !== $after?->format('Y-m-d H:i')) {
            AuditLog::record('ipd.note_fall_changed', $admission->patient_id, $admission, Handover::fallChangedWords($admission, $saved, $before, $after));
        }

        return response()->json(Handover::present($admission, $user));
    }

    /**
     * DELETE …/notes/{note}: removed, by anyone who may write notes, as always. The record of it names the note's kind,
     * time and author, the handover it was, the fall it recorded and the round it charted (which stays on the chart),
     * never its text. A handover deleted puts the patient back on "to write".
     */
    public function destroyNote(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless((int) $note->admission_id === (int) $admission->id, 404);
        $words = Handover::deletedWords($admission, $note);
        $note->delete();
        AuditLog::record('ipd.note_deleted', $admission->patient_id, $admission, $words);

        return response()->json(Handover::present($admission, $request->user()));
    }

    // ---- Nursing handovers: given by the outgoing nurse, taken by the incoming one ----

    /** POST …/notes/{note}/handover {handover_kind?}: one's own nursing note given as the handover. */
    public function giveHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless((int) $note->admission_id === (int) $admission->id, 404);
        $data = $request->validate(['handover_kind' => ['nullable', Rule::in(['shift', 'move'])]], ['handover_kind.in' => 'Choose the shift’s handover or the bed move.']);
        // On a database a release behind, as a new handover note is (the card shows the words under `note`).
        if (self::waiting(['handover' => true]) !== []) {
            throw ValidationException::withMessages(['note' => 'The chart is being updated: give this handover again in a few minutes.']);
        }
        Handover::give($admission, $note, $request->user(), $data['handover_kind'] ?? null, CarbonImmutable::instance(now()), NursingTimes::settings());

        return response()->json(Handover::present($admission, $request->user()));
    }

    /** DELETE …/notes/{note}/handover: the mark taken back by the one who gave it, before it is taken. */
    public function takeBackHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless((int) $note->admission_id === (int) $admission->id, 404);
        Handover::takeBack($note, $request->user());

        return response()->json(Handover::present($admission, $request->user()));
    }

    /** POST …/notes/{note}/taken {mark}: the handover taken by the next nurse, as her screen showed it. */
    public function takeHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless((int) $note->admission_id === (int) $admission->id, 404);
        $data = $request->validate(['mark' => ['required', 'string', 'size:64']], [
            'mark.required' => 'Read the note again, then press Taken.', 'mark.size' => 'Read the note again, then press Taken.', 'mark.string' => 'Read the note again, then press Taken.',
        ]);
        Handover::take($admission, $note, $request->user(), $data['mark'], CarbonImmutable::instance(now()), NursingTimes::settings());

        return response()->json(Handover::present($admission, $request->user()));
    }

    /** DELETE …/notes/{note}/taken: a Taken pressed by mistake taken back, by the one who pressed it. */
    public function untakeHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless((int) $note->admission_id === (int) $admission->id, 404);
        Handover::untake($admission, $note, $request->user(), CarbonImmutable::instance(now()), NursingTimes::settings());

        return response()->json(Handover::present($admission, $request->user()));
    }

    /**
     * A new note's fields, checked: its kind, time, text and boxes as before, and on a nursing note the handover tick,
     * the fall with its time and the round of figures. Every refusal is keyed as the form shows it, all at once; a part
     * the database cannot keep yet among them, under its own key.
     *
     * @return array{kind: string, at: CarbonImmutable, body: string|null, details: array<string, string>|null, round: array<string, mixed>|null, fell_at: CarbonImmutable|null, filing: array{kind: string, for: CarbonImmutable}|null}
     */
    private function newNote(Request $request, Admission $admission, User $user, CarbonImmutable $now): array
    {
        $round = $request->input('round');
        $withRound = is_array($round) && $round !== [];
        // Observations keep the chart's rule for their time: not before the admission, not in the future.
        $when = $withRound
            ? array_values(array_diff(ChartRules::when($admission), ['required']))
            : ['date', 'before_or_equal:'.$now->addMinutes(5)->format('Y-m-d H:i:s')];
        $rules = [
            'kind' => ['required', Rule::in(AdmissionNote::KINDS)],
            'noted_at' => ['nullable', ...$when],
            'body' => ['nullable', 'string', 'max:20000'],
            'details' => ['nullable', 'array'],
            'details.*' => ['nullable', 'string', 'max:2000'],
            'handover' => ['nullable', 'boolean'],
            'handover_kind' => ['nullable', Rule::in(['shift', 'move'])],
            'fell' => ['nullable', 'boolean'],
            'fell_at' => ['nullable', 'date'],
            'round' => ['nullable', 'array'],
        ];
        $messages = ['noted_at.before_or_equal' => 'A note cannot be dated in the future.', 'handover_kind.in' => 'Choose the shift’s handover or the bed move.'];
        $attributes = [];
        if ($withRound) {
            $rules += ChartRound::rules($admission, 'round.');
            $messages = ChartRules::whenMessages('noted_at') + $messages + ChartRound::messages('round.');
            $attributes = ChartRound::attributes('round.');
        }
        $data = $request->validate($rules, $messages, $attributes);

        $kind = (string) $data['kind'];
        $nursing = $kind === 'nursing';
        $body = $data['body'] ?? null;
        $details = $this->boxes($data, $kind);
        $problems = [];
        if ($withRound && ! $nursing) {
            $problems['round'] = 'Observations go on a nursing note.';
        } elseif ($withRound && ! $user->chartsIpd()) {
            $problems['round'] = 'Only those who chart record observations: write them in the note instead.';
        } elseif ($withRound && $admission->status !== 'admitted') {
            $problems['round'] = 'This patient is no longer admitted, so the chart is closed: save the note without observations.';
        }
        if (! AdmissionNote::hasWords($body, $details) && ! $withRound) {
            $problems['body'] = 'Write something in the note.';
        }
        $giving = filter_var($data['handover'] ?? false, FILTER_VALIDATE_BOOLEAN);
        if ($giving && ! $nursing) {
            $problems['handover'] = 'Only a nursing note is given as a handover.';
        } elseif ($giving && ! $user->onWard()) {
            $problems['handover'] = 'Handovers are given and taken by the ward’s nurses: save it as a nursing note.';
        } elseif ($giving && $admission->status !== 'admitted') {
            $problems['handover'] = 'This patient is no longer admitted: a handover is given only while the patient is in.';
        }
        $falling = filter_var($data['fell'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $fellAt = null;
        if ($falling) {
            try {
                $fellAt = $this->fallTime($data, $admission, $kind, $now);
            } catch (ValidationException $e) {
                $problems += array_map(fn ($messages) => $messages[0], $e->errors());
            }
        }
        $problems += self::waiting(['round' => $withRound, 'fell' => $falling, 'handover' => $giving]);
        if ($problems !== []) {
            throw ValidationException::withMessages($problems);
        }
        // Asked last, so a nurse choosing between the shift and the bed move has nothing else left to correct.
        $filing = $giving ? Handover::filing($admission, $now, NursingTimes::settings(), $data['handover_kind'] ?? null) : null;

        return [
            'kind' => $kind,
            'at' => filled($data['noted_at'] ?? null) ? CarbonImmutable::parse($data['noted_at']) : $now,
            'body' => $body,
            'details' => $details ?: null,
            'round' => $withRound && is_array($data['round'] ?? null) ? $data['round'] : null,
            'fell_at' => $fellAt,
            'filing' => $filing,
        ];
    }

    /**
     * The parts sent with a note (`round`, `fell`, `handover`) that the database cannot keep yet (code uploaded before
     * the sync, or a sync stopped halfway), each refused under its own key: the note waits, never saved without them,
     * while a plain note saves as always. The notes' columns are read once, and only when such a part is sent.
     *
     * @param  array<string, bool>  $sent
     * @return array<string, string>
     */
    private static function waiting(array $sent): array
    {
        $parts = array_keys(array_filter($sent));
        if ($parts === []) {
            return [];
        }
        $columns = array_map('strtolower', Schema::getColumnListing('admission_notes'));
        $missing = array_filter($parts, fn (string $part) => array_diff(self::NOTE_PARTS[$part], $columns) !== []);

        return array_fill_keys($missing, 'The chart is being updated: save this note again in a few minutes.');
    }

    /**
     * The boxes kept for a kind of note: only its own, and only those filled in. A nursing note's seven boxes are
     * still taken, as a page opened before they gave way to the chart's figures sends them.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, string>
     */
    private function boxes(array $data, string $kind): array
    {
        return array_filter(array_intersect_key($data['details'] ?? [], array_flip(AdmissionNote::DETAILS[$kind] ?? [])), 'filled');
    }

    /**
     * The time a nursing note says the patient fell: asked of the nurse, never taken from the note's own time; not
     * before the admission, not in the future, and not after the patient left.
     *
     * @param  array<string, mixed>  $data
     */
    private function fallTime(array $data, Admission $admission, string $kind, CarbonImmutable $now): CarbonImmutable
    {
        if ($kind !== 'nursing') {
            throw ValidationException::withMessages(['fell' => 'A fall is recorded on a nursing note.']);
        }
        if (blank($data['fell_at'] ?? null)) {
            throw ValidationException::withMessages(['fell_at' => 'Enter the time of the fall.']);
        }
        $at = CarbonImmutable::parse($data['fell_at'])->startOfMinute();
        if ($at->gt($now->addMinutes(5))) {
            throw ValidationException::withMessages(['fell_at' => 'The time of the fall cannot be in the future.']);
        }
        if ($at->lt($admission->admitted_at->copy()->startOfMinute())) {
            throw ValidationException::withMessages(['fell_at' => 'The fall cannot be before the patient was admitted.']);
        }
        if ($admission->discharged_at !== null && $at->gt($admission->discharged_at)) {
            throw ValidationException::withMessages(['fell_at' => 'The fall cannot be after the patient left.']);
        }

        return $at;
    }

    /** The pain scale a note's figures offer first: the one last used on this stay, else the one for the patient's age. */
    private function painScaleOffered(Admission $admission, CarbonImmutable $now): ?string
    {
        $last = AdmissionVital::query()->where('admission_id', $admission->id)->whereIn('pain_scale', AdmissionVital::PAIN_SCALES)
            ->orderByDesc('recorded_at')->orderByDesc('id')->value('pain_scale');

        return is_string($last) ? $last : PainScale::forStay($admission, $now);
    }

    // ---- Discharge summary ----

    public function summary(Admission $admission): JsonResponse
    {
        return response()->json($this->presentSummary($admission));
    }

    /** What the stay's own records offer for the summary: results, medicines given and operations, ready to add and edit. */
    public function summaryFromStay(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(StaySummary::for($admission, $request->user()->chartsIpd()));
    }

    public function saveSummary(Request $request, Admission $admission): JsonResponse
    {
        $rules = array_fill_keys(DischargeSummary::TEXTS, ['nullable', 'string', 'max:20000']);
        $data = $request->validate($rules + [
            'follow_up_on' => ['nullable', 'date'],
            'medicines' => ['nullable', 'array', 'max:40'],
            'medicines.*.medicine' => ['required', 'string', 'max:255'],
            'medicines.*.dose' => ['nullable', 'string', 'max:50'],
            'medicines.*.frequency' => ['nullable', 'string', 'max:50'],
            'medicines.*.timing' => ['nullable', 'string', 'max:30'],
            'medicines.*.duration' => ['nullable', 'string', 'max:50'],
            'medicines.*.instructions' => ['nullable', 'string', 'max:255'],
        ], ['medicines.*.medicine.required' => 'Enter the medicine name or remove the empty row.']);

        $summary = $admission->summary()->firstOrNew();
        if ($summary->approved_at) {
            throw ValidationException::withMessages(['summary' => 'This summary has been approved. Withdraw the approval to change it.']);
        }
        $summary->fill($data + ['medicines' => null]);
        $summary->prepared_by ??= $request->user()->id;
        $summary->save();

        return response()->json($this->presentSummary($admission));
    }

    /**
     * Hands the written summary to the doctor for approval. The doctor of the case is told on their phone (or, where
     * they cannot be, those who approve summaries), once: handing it over again, before an approval is withdrawn, tells
     * nobody a second time.
     */
    public function markSummaryReady(Request $request, Admission $admission): JsonResponse
    {
        $summary = $admission->summary;
        if (! $summary) {
            throw ValidationException::withMessages(['summary' => 'Write and save the summary first.']);
        }
        if ($summary->approved_at) {
            throw ValidationException::withMessages(['summary' => 'The summary is already approved.']);
        }
        // Marked in one step, so two people pressing at the same moment send the doctor one notice, not two.
        $marked = DischargeSummary::whereKey($summary->id)->whereNull('ready_at')->whereNull('approved_at')->update(['ready_at' => now(), 'ready_by' => $request->user()->id]);
        if ($marked === 1) {
            AuditLog::record('ipd.summary_ready', $admission->patient_id, $admission, 'IPD '.$admission->ipd_no.': discharge summary sent for approval');
            PhoneNotice::summaryReady($summary->fresh(), $admission, $request->user());
        }

        return response()->json($this->presentSummary($admission));
    }

    /** Approves the summary (locking it) or withdraws the approval. Withdrawn, it is no longer waiting for approval either. */
    public function approveSummary(Request $request, Admission $admission): JsonResponse
    {
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'You are not allowed to approve discharge summaries.');
        $data = $request->validate(['approved' => ['required', 'boolean']]);
        $summary = $admission->summary;
        if (! $summary) {
            throw ValidationException::withMessages(['summary' => 'Write and save the summary first.']);
        }
        $summary->update($data['approved'] ? ['approved_at' => now(), 'approved_by' => $request->user()->id] : ['approved_at' => null, 'approved_by' => null, 'ready_at' => null, 'ready_by' => null]);

        return response()->json($this->presentSummary($admission));
    }

    /**
     * The summary with the people who wrote, handed over and approved it, and whether the admission's doctor is the one
     * told when it is handed over (`doctor_hears`), so the screen names whoever really is. Before one is written, the
     * diagnosis and course are suggested from what the case already records, so the doctor is not starting blank.
     *
     * @return array<string, mixed>
     */
    private function presentSummary(Admission $admission): array
    {
        // The very check the notice is sent by, so the screen and the phone never disagree.
        $doctorHears = PhoneNotice::doctorHearsSummary($admission);
        $summary = $admission->summary()->with(['preparer:id,name', 'approver:id,name,signature_text', 'readier:id,name'])->first();
        if (! $summary) {
            return [
                'id' => null, 'diagnosis' => $admission->reason, 'course' => $admission->discharge_summary, 'medicines' => null,
                'approved_at' => null, 'follow_up_on' => null, 'ready_at' => null, 'ready_by' => null, 'doctor_hears' => $doctorHears,
            ];
        }
        $shown = $summary->toArray();
        unset($shown['readier']);

        return array_replace($shown, ['ready_by' => $summary->readier?->only(['id', 'name']), 'doctor_hears' => $doctorHears]);
    }

    // ---- Bill templates ----

    public function templates(): JsonResponse
    {
        return response()->json(IpdBillTemplate::orderBy('name')->get());
    }

    public function storeTemplate(Request $request): JsonResponse
    {
        return response()->json(IpdBillTemplate::create($this->templateData($request)), 201);
    }

    public function updateTemplate(Request $request, IpdBillTemplate $template): JsonResponse
    {
        $template->update($this->templateData($request, $template));

        return response()->json($template);
    }

    public function destroyTemplate(IpdBillTemplate $template): JsonResponse
    {
        $template->delete();

        return response()->json(null, 204);
    }

    /**
     * @return array<string, mixed>
     */
    private function templateData(Request $request, ?IpdBillTemplate $template = null): array
    {
        return $request->validate([
            'name' => ['required', 'string', 'max:255', Rule::unique('ipd_bill_templates')->ignore($template)],
            'items' => ['required', 'array', 'min:1', 'max:60'],
            'items.*.ipd_service_id' => ['required', 'distinct', 'exists:ipd_services,id'],
            'items.*.quantity' => ['required', 'numeric', 'gt:0', 'max:9999'],
        ], ['items.required' => 'Add at least one service to the template.', 'name.unique' => 'There is already a template with this name.']);
    }

    // ---- Reports ----

    public const REPORTS = ['cases' => 'Case report', 'beds' => 'Bed report', 'moves' => 'Bed history', 'payments' => 'Payment report'];

    /** Same shape as the pharmacy reports, so one screen shows them all. */
    public function report(Request $request, string $type): JsonResponse
    {
        abort_unless(isset(self::REPORTS[$type]), 404, 'There is no such report.');
        $range = $request->validate(['from' => ['nullable', 'date'], 'to' => ['nullable', 'date', 'after_or_equal:from']]);
        $from = Carbon::parse($range['from'] ?? today())->startOfDay();
        $to = Carbon::parse($range['to'] ?? $from)->endOfDay();
        abort_if($from->diffInDays($to) > 366, 422, 'Choose a range of one year or less.');

        [$columns, $rows] = $this->{$type}($from, $to);
        $rows = collect($rows)->values();
        $totals = [];
        foreach ($columns as $column) {
            if (in_array($column['type'], ['money', 'number'], true) && $column['total']) {
                $totals[$column['key']] = round((float) $rows->sum($column['key']), 2);
            }
        }

        return response()->json([
            'type' => $type, 'title' => self::REPORTS[$type], 'from' => $from->toDateString(), 'to' => $to->toDateString(),
            'columns' => $columns, 'rows' => ReportLinks::add(collect($rows)), 'totals' => $totals, 'reports' => self::REPORTS,
        ] + ($type === 'payments' ? ['received' => MoneyFigures::received('ipd', $from, $to)] : []));
    }

    private static function col(string $key, string $label, string $type = 'text', bool $total = true): array
    {
        return compact('key', 'label', 'type', 'total');
    }

    /** Stays that began in the period. */
    private function cases(Carbon $from, Carbon $to): array
    {
        $rows = Admission::whereBetween('admitted_at', [$from, $to])->with(['patient:id,title,name,uhid', 'doctor:id,name', 'bed:id,ward,bed_no'])->orderBy('admitted_at')->get()
            ->map(fn (Admission $a) => [
                'ipd_no' => $a->ipd_no, 'patient' => $a->patient->name, 'uhid' => $a->patient->uhid, 'doctor' => $a->doctor?->name,
                'admitted' => $a->admitted_at->format('Y-m-d H:i'), 'discharged' => $a->discharged_at?->format('Y-m-d H:i'),
                'bed' => $a->bed ? "{$a->bed->ward} {$a->bed->bed_no}" : null,
                'total' => $a->net, 'paid' => $a->paid, 'due' => max(0, $a->due), 'advance' => max(0, -$a->due), 'status' => ucfirst($a->status),
            ]);

        return [[
            self::col('ipd_no', 'IPD no.'), self::col('patient', 'Patient'), self::col('uhid', 'Patient ID'), self::col('doctor', 'Doctor'),
            self::col('admitted', 'Admitted'), self::col('discharged', 'Discharged'), self::col('bed', 'Bed'),
            self::col('total', 'Net bill', 'money'), self::col('paid', 'Paid', 'money'), self::col('due', 'Due', 'money'),
            self::col('advance', 'Advance left', 'money'), self::col('status', 'Status'),
        ], $rows];
    }

    /**
     * Each bed, who is in it now, and how much of the period it was in use. A patient who changed beds is counted
     * against each bed for the time they were in it.
     */
    private function beds(Carbon $from, Carbon $to): array
    {
        $end = $to->copy()->min(now());
        $days = max(1, (int) ceil($from->diffInHours($end) / 24));
        $stays = AdmissionBed::during($from, $end)->filter(fn (AdmissionBed $s) => $s->bed_id)->groupBy('bed_id');
        $current = Admission::where('status', 'admitted')->whereNotNull('bed_id')->with('patient:id,title,name')->get()->keyBy('bed_id');

        $rows = Bed::orderBy('ward')->orderBy('bed_no')->get()->map(function (Bed $bed) use ($stays, $current, $from, $end, $days) {
            $mine = $stays->get($bed->id, collect());
            $used = $mine->sum(fn (AdmissionBed $s) => max(0, $s->from_at->max($from)->diffInHours(($s->to_at ?? $end)->min($end)) / 24));
            $now = $current->get($bed->id);

            return [
                'ward' => $bed->ward, 'bed' => $bed->bed_no,
                'status' => ! $bed->is_active ? 'Not in use' : ($now ? 'Occupied' : 'Free'),
                'patient' => $now?->patient->name, 'ipd_no' => $now?->ipd_no, 'since' => $mine->firstWhere('to_at', null)?->from_at->format('Y-m-d H:i') ?? $now?->admitted_at->format('Y-m-d H:i'),
                'stays' => $mine->count(), 'days_used' => round($used, 1), 'usage' => min(100, round($used / $days * 100, 1)),
            ];
        });

        return [[
            self::col('ward', 'Ward'), self::col('bed', 'Bed'), self::col('status', 'Status'), self::col('patient', 'Allotted to'),
            self::col('ipd_no', 'IPD no.'), self::col('since', 'Allotted on'), self::col('stays', 'Stays', 'number'),
            self::col('days_used', 'Days used', 'number'), self::col('usage', 'Usage %', 'number', false),
        ], $rows];
    }

    /** Who was in which bed, and when: every move in the period, newest first. */
    private function moves(Carbon $from, Carbon $to): array
    {
        $ipd = Admission::query()->with('patient:id,title,name,uhid');
        // Newest first, and no more than the newest 2000. Each row's sort key is worked out once.
        $rows = AdmissionBed::during($from, $to, ['mover:id,name'])
            ->sortByDesc(fn (AdmissionBed $s) => [$s->from_at->getTimestamp(), $s->id])
            ->take(2000)->values();
        $cases = $ipd->whereIn('id', $rows->pluck('admission_id')->unique())->get()->keyBy('id');

        return [[
            self::col('ward', 'Ward'), self::col('bed', 'Bed'), self::col('patient', 'Patient'), self::col('ipd_no', 'IPD no.'),
            self::col('from', 'From'), self::col('until', 'Until'), self::col('days', 'Days', 'number'), self::col('by', 'Entered by'),
        ], $rows->map(fn (AdmissionBed $s) => [
            'ward' => $s->ward, 'bed' => $s->bed_no, 'patient' => $cases->get($s->admission_id)?->patient->name, 'ipd_no' => $cases->get($s->admission_id)?->ipd_no,
            'from' => $s->from_at->format('Y-m-d H:i'), 'until' => $s->to_at?->format('Y-m-d H:i') ?? 'Still there',
            'days' => round($s->from_at->diffInHours($s->to_at ?? now()) / 24, 1), 'by' => $s->mover?->name,
        ])];
    }

    /** Money taken or refunded on IPD cases in the period. Refunds show as negative amounts. */
    private function payments(Carbon $from, Carbon $to): array
    {
        $rows = AdmissionPayment::whereBetween('created_at', [$from, $to])->with(['receiver:id,name'])->orderBy('created_at')->get()
            ->map(function (AdmissionPayment $p) {
                $admission = Admission::with('patient:id,title,name')->find($p->admission_id);

                return [
                    'date' => $p->created_at->format('Y-m-d H:i'), 'ipd_no' => $admission?->ipd_no, 'patient' => $admission?->patient->name,
                    'type' => ucfirst($p->type), 'amount' => $p->type === 'refund' ? -1 * (float) $p->amount : (float) $p->amount,
                    'mode' => $p->mode, 'reference' => $p->reference, 'person' => $p->receiver?->name,
                ];
            });

        return [[
            self::col('date', 'Date'), self::col('ipd_no', 'IPD no.'), self::col('patient', 'Patient'), self::col('type', 'Type'),
            self::col('amount', 'Amount', 'money'), self::col('mode', 'Mode'), self::col('reference', 'Reference'), self::col('person', 'Collected by'),
        ], $rows];
    }
}
