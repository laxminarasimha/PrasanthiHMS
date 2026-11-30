<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionNote;
use App\Models\AdmissionScore;
use App\Models\AuditLog;
use App\Models\PatientHealthItem;
use App\Models\User;
use App\Support\ChartRules;
use App\Support\DoseSlots;
use App\Support\NursingTimes;
use App\Support\WardNursing;
use Carbon\CarbonImmutable;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\ValidationException;

/**
 * The fall-risk score (Morse): the stay's scores, the scale as the booklet prints it, and the hints shown beside its
 * questions; a new score from all six answers, totalled and banded here, filed under what made it due (never asked of
 * the nurse); and a score made by mistake removed by who made it, the same day, while the patient is admitted. A
 * wrong score is put right by a new one: the latest counts.
 *
 * Nothing here holds the case or locks a row: a score stands on its own, and a double press is stopped on the screen.
 * The hints are shown, never ticked: what was recorded (a fall, a bottle running, the ongoing conditions) is only
 * offered for the nurse to weigh, and nothing unanswered is stored.
 */
class IpdScoreController extends Controller
{
    /** GET …/chart/scores: the scale, the stay's scores newest first, the hints and whether one is due. */
    public function index(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);

        return response()->json($this->scores($admission, $request->user()));
    }

    /** POST …/chart/scores: a score from its six answers, totalled and banded here. */
    public function store(Request $request, Admission $admission): JsonResponse
    {
        ChartRules::mustChart($request);
        ChartRules::mustBeAdmitted($admission);
        // Every refusal at once: the six answers (each under answers.{item}), the time and the remarks.
        $errors = Validator::make($request->all(), [
            'scored_at' => ['sometimes', ...ChartRules::when($admission)],
            'remarks' => ['nullable', 'string', 'max:255'],
        ], ChartRules::whenMessages('scored_at') + ['remarks.max' => 'Keep the remarks to 255 letters.'])->errors()->toArray();
        $answers = $request->input('answers');
        try {
            $scored = AdmissionScore::morse(is_array($answers) ? $answers : []);
        } catch (ValidationException $e) {
            $errors = $e->errors() + $errors;
        }
        if ($errors !== []) {
            throw ValidationException::withMessages($errors);
        }

        $at = $request->filled('scored_at') ? Carbon::parse((string) $request->input('scored_at')) : now();
        // What made it due, as the Ward view and To do say it; "other" when nothing did.
        $risk = DoseSlots::safely(fn () => WardNursing::fallRisk(collect([$admission]), $at, NursingTimes::settings())[$admission->id] ?? null, null);
        $remarks = trim((string) $request->input('remarks', ''));
        AdmissionScore::create([
            'admission_id' => $admission->id, 'scale' => 'morse', 'scored_at' => $at,
            'items' => $scored['items'], 'total' => $scored['total'], 'band' => $scored['band'],
            'occasion' => $risk['asked']['occasion'] ?? 'other', 'remarks' => $remarks === '' ? null : $remarks,
            'scored_by' => $request->user()->id,
        ]);

        return response()->json($this->scores($admission, $request->user()), 201);
    }

    /**
     * DELETE …/chart/scores/{score}: a score made by mistake removed, by who made it, the same day, while the patient is
     * admitted. One already removed (two tabs, a reply lost and sent again) is said to be, never "not found".
     */
    public function destroy(Request $request, Admission $admission, string $score): JsonResponse
    {
        ChartRules::mustChart($request);
        $entry = AdmissionScore::query()->where('admission_id', $admission->id)->whereKey((int) $score)->first();
        if (! $entry instanceof AdmissionScore) {
            throw ValidationException::withMessages(['entry' => 'This score has already been removed.']);
        }
        ChartRules::mustBeRemovable($request, $admission, $entry, $entry->scored_by === null ? null : (int) $entry->scored_by);
        $what = "IPD {$admission->ipd_no}: Removed a fall-risk score · ".$entry->scored_at->format('j M g:i A').' · '.(int) $entry->total.', '.self::bandLabel((string) $entry->band);
        $entry->delete();
        AuditLog::record('ipd.score_removed', $admission->patient_id, $admission, $what);

        return response()->json($this->scores($admission, $request->user()));
    }

    /**
     * What the fall-risk part shows: the scale, every score of the stay newest first, the hints and the questions asked
     * before a No, why one is due now, and whether the stay is open.
     *
     * @return array<string, mixed>
     */
    private function scores(Admission $admission, User $viewer): array
    {
        $now = CarbonImmutable::now();
        $today = $now->format('Y-m-d');
        $open = $admission->status === 'admitted';
        $rows = AdmissionScore::query()->where('admission_id', $admission->id)->where('scale', 'morse')->with('scorer:id,name')
            ->orderByDesc('scored_at')->orderByDesc('id')->get();
        // A reminder is for an admitted patient only.
        $risk = $open ? DoseSlots::safely(fn () => WardNursing::fallRisk(collect([$admission]), $now, NursingTimes::settings())[$admission->id] ?? null, null) : null;
        // What was recorded, offered beside the questions it bears on. Each read on its own: one that cannot be read
        // loses only its hint.
        $falls = DoseSlots::safely(fn () => AdmissionNote::query()->where('admission_notes.admission_id', $admission->id)->whereNotNull('admission_notes.fell_at')
            ->orderBy('admission_notes.fell_at')->pluck('admission_notes.fell_at')->map(fn ($at) => CarbonImmutable::parse($at))->values(), collect());
        $running = DoseSlots::safely(fn () => AdmissionDose::query()->running()->ofStay($admission->id)->with('order:id,title')->orderBy('given_at')->get(), collect());
        $conditions = $viewer->seesClinical()
            ? DoseSlots::safely(fn () => PatientHealthItem::query()->where('patient_id', $admission->patient_id)->where('kind', 'condition')->where('is_active', true)->count(), null)
            : null;

        return [
            'scale' => self::scale(),
            'scores' => $rows->map(fn (AdmissionScore $s) => [
                'id' => (int) $s->id,
                'scored_at' => $s->scored_at->format('Y-m-d H:i'),
                'items' => array_values(array_map(fn ($i) => ['key' => (string) ($i['key'] ?? ''), 'answer' => (string) ($i['answer'] ?? ''), 'points' => (int) ($i['points'] ?? 0)], is_array($s->items) ? $s->items : [])),
                'total' => (int) $s->total,
                'band' => (string) $s->band,
                'occasion' => $s->occasion,
                'remarks' => $s->remarks,
                'by' => $s->scorer ? ['id' => (int) $s->scorer->id, 'name' => (string) $s->scorer->name] : null,
                // As the server removes it: the patient admitted, its maker, the day it was made.
                'removable' => $open && $s->scored_by !== null && (int) $s->scored_by === (int) $viewer->id && $s->created_at !== null && $s->created_at->gte(today()),
            ])->values()->all(),
            'hints' => self::hints($rows, $falls, $running, $conditions, $today),
            'confirm_no' => self::confirmNo($falls, $running),
            'due' => $risk !== null && is_array($risk['asked'] ?? null) ? ['why' => $risk['asked']['why'], 'occasion' => $risk['asked']['occasion']] : null,
            'open' => $open,
            'now' => $now->format('Y-m-d H:i'),
        ];
    }

    /**
     * The booklet's scale as the screens and the print are sent it: each item with its answers and their points, and
     * the bands.
     *
     * @return array{items: list<array<string, mixed>>, bands: list<array<string, mixed>>}
     */
    private static function scale(): array
    {
        $items = [];
        foreach (AdmissionScore::MORSE as $key => $item) {
            $answers = [];
            foreach ($item['answers'] as $answer => [$label, $points]) {
                $answers[] = ['key' => $answer, 'label' => $label, 'points' => $points];
            }
            $items[] = ['key' => $key, 'label' => $item['label'], 'answers' => $answers];
        }

        return ['items' => $items, 'bands' => AdmissionScore::BANDS];
    }

    /**
     * The hints shown under their items, never ticked: a fall recorded this stay and the last score's answer (item 1),
     * the ongoing conditions on the health summary for those who may read it (item 2), a bottle recorded running (item
     * 4). Nothing hints the aid, the gait or the mental status: those are seen at the bedside.
     *
     * @param  Collection<int, AdmissionScore>  $rows
     * @param  Collection<int, CarbonImmutable>  $falls
     * @param  Collection<int, AdmissionDose>  $running
     * @return array<string, string>
     */
    private static function hints(Collection $rows, Collection $falls, Collection $running, ?int $conditions, string $today): array
    {
        $hints = [];
        $last = $rows->first();
        $lastFalls = $last instanceof AdmissionScore ? collect(is_array($last->items) ? $last->items : [])->firstWhere('key', 'falls') : null;
        $said = [];
        if ($falls->isNotEmpty()) {
            $said[] = 'Fell '.WardNursing::saidAt($falls->last(), $today).' (a nursing note)'.($falls->count() > 1 ? ', '.$falls->count().' falls recorded this stay' : '');
        }
        if (is_array($lastFalls) && isset(AdmissionScore::MORSE['falls']['answers'][$lastFalls['answer'] ?? ''])) {
            $said[] = 'last score: '.AdmissionScore::MORSE['falls']['answers'][$lastFalls['answer']][0];
        }
        if ($said !== []) {
            $hints['falls'] = ucfirst(implode(' · ', $said));
        }
        if ($conditions !== null && $conditions > 0) {
            $hints['secondary'] = $conditions.' ongoing condition'.($conditions === 1 ? '' : 's').' on the health summary';
        }
        if ($running->isNotEmpty()) {
            $first = $running->first();
            $hints['iv'] = 'Recorded running: '.($first->order?->title ?? 'a bottle').', started '.WardNursing::said(CarbonImmutable::instance($first->given_at), $today)
                .($running->count() > 1 ? ' and '.($running->count() - 1).' more' : '');
        }

        return $hints;
    }

    /**
     * The question asked once when No is chosen, the answer staying the nurse's: History of falls after a recorded fall,
     * and IV / heparin lock while a bottle of the stay is recorded running.
     *
     * @param  Collection<int, CarbonImmutable>  $falls
     * @param  Collection<int, AdmissionDose>  $running
     * @return array<string, string>
     */
    private static function confirmNo(Collection $falls, Collection $running): array
    {
        $ask = [];
        if ($falls->isNotEmpty()) {
            $ask['falls'] = 'A fall was recorded at '.$falls->last()->format('g:i A').' on '.$falls->last()->format('j M').'. Answer No?';
        }
        if ($running->isNotEmpty()) {
            $first = $running->first();
            $ask['iv'] = 'A bottle is recorded as running ('.($first->order?->title ?? 'an infusion').', started at '.$first->given_at->format('g:i A').' on '.$first->given_at->format('j M').'). Answer No?';
        }

        return $ask;
    }

    /** "High Risk", as the booklet's bands name them. */
    private static function bandLabel(string $band): string
    {
        return collect(AdmissionScore::BANDS)->firstWhere('key', $band)['label'] ?? $band;
    }
}
