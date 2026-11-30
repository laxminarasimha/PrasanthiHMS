<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionFluid;
use App\Models\AdmissionVital;
use App\Models\User;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * A round at the bedside, written once for the round form (POST …/chart/round) and for a nursing note that charts its
 * figures (POST …/notes with round): the rules of its fields under a prefix, and the writing of its vitals row and the
 * intake and output written with it, inside the caller's database step. It locks nothing and never holds the case:
 * the repeat question and one press at a time on the screen cover a round sent twice, and the rare same-second race
 * leaves a duplicate its maker can remove.
 *
 * A round's readings are T, P, BP, RR and SpO₂; its pain on the 0-10 scale or as the five FLACC items, whose total the
 * server works out; its intake and output up to ten entries, each of a kind on the chart's list, 0 ml ("Nil") only
 * for an output. A nursing note's round (prefix "round.") carries readings and pain only: intake and output are
 * recorded on the chart's form. Nothing is worked out for the nurse: no reading, kind or scale is filled in here.
 */
final class ChartRound
{
    /** How close in time a round repeating the same readings, or the same entry, is asked about first. */
    public const REPEAT_MINUTES = 15;

    /** The most intake and output entries one round takes. */
    public const MOST_FLUIDS = 10;

    /**
     * Validation rules for a round's fields under a prefix ('' or 'round.'), for this stay. The time is the caller's:
     * the round's own "recorded_at", or the note's.
     *
     * @return array<string, mixed>
     */
    public static function rules(Admission $admission, string $prefix = ''): array
    {
        $taken = array_flip(array_map(fn (string $reading) => $prefix.$reading, [...AdmissionVital::TPR_READINGS, 'pain_score']));
        $rules = array_intersect_key(VitalRules::rules($prefix), $taken) + [
            "{$prefix}pain_scale" => ['nullable', Rule::in(AdmissionVital::PAIN_SCALES)],
            "{$prefix}pain_detail" => ['nullable', 'array'],
            "{$prefix}confirm_repeat" => ['nullable', 'boolean'],
        ];
        foreach (AdmissionVital::FLACC_ITEMS as $item) {
            $rules["{$prefix}pain_detail.{$item}"] = ['nullable', 'integer', 'between:0,2'];
        }
        if ($prefix === '') {
            return $rules + [
                'notes' => ['nullable', 'string', 'max:255'],
                'fluids' => ['nullable', 'array', 'max:'.self::MOST_FLUIDS],
                'fluids.*' => ['array'],
                'fluids.*.direction' => ['required', Rule::in(['in', 'out'])],
                'fluids.*.kind' => ['required', 'string', 'max:30'],
                'fluids.*.amount_ml' => ['required', 'integer', 'between:0,10000'],
                'fluids.*.notes' => ['nullable', 'string', 'max:255'],
            ];
        }

        // A nursing note's figures are readings taken now; its words are the note's own.
        return $rules + ["{$prefix}fluids" => ['prohibited'], "{$prefix}notes" => ['prohibited']];
    }

    /**
     * How the rules are said when a field breaks one.
     *
     * @return array<string, string>
     */
    public static function messages(string $prefix = ''): array
    {
        $messages = VitalRules::messages($prefix) + [
            "{$prefix}pain_scale.in" => 'Choose the pain scale: 0 to 10, or FLACC.',
            "{$prefix}pain_detail.array" => 'Choose 0, 1 or 2 for each FLACC item.',
            "{$prefix}fluids.prohibited" => 'Intake and output are recorded on the chart’s TPR and I/O form, not on a note.',
            "{$prefix}notes.prohibited" => 'Write the words in the note itself.',
            "{$prefix}fluids.max" => 'One round takes at most '.self::MOST_FLUIDS.' intake and output entries: record the rest as another round.',
            "{$prefix}fluids.*.direction.required" => 'Say whether it went in or came out.',
            "{$prefix}fluids.*.direction.in" => 'Say whether it went in or came out.',
            "{$prefix}fluids.*.kind.required" => 'Choose what it was.',
            "{$prefix}fluids.*.amount_ml.required" => 'Enter the amount in millilitres.',
            "{$prefix}fluids.*.amount_ml.integer" => 'Enter the amount in whole millilitres.',
            "{$prefix}fluids.*.amount_ml.between" => 'Enter the amount in millilitres, up to 10,000.',
        ];
        foreach (AdmissionVital::FLACC_ITEMS as $item) {
            $words = 'Choose 0, 1 or 2 for '.PainScale::itemName($item).'.';
            $messages["{$prefix}pain_detail.{$item}.integer"] = $words;
            $messages["{$prefix}pain_detail.{$item}.between"] = $words;
        }

        return $messages;
    }

    /**
     * The readings' names in a refusal.
     *
     * @return array<string, string>
     */
    public static function attributes(string $prefix = ''): array
    {
        return VitalRules::attributes($prefix) + ["{$prefix}bp_systolic" => 'systolic BP', "{$prefix}bp_diastolic" => 'diastolic BP'];
    }

    /**
     * Writes the round inside the caller's step: the vitals row (when any reading is given) and its intake and output
     * rows, linked to it only when it carries a TPR reading. Throws a ValidationException keyed under $prefix: nothing
     * entered, a repeat to confirm, a wrong kind.
     *
     * The repeat question is asked only when the round repeats the same readings of a round within 15 minutes of its
     * time (every reading it carries the same; anyone's), or the same intake or output (direction, kind and amount):
     * a recheck with a different figure saves at once. Sent again with confirm_repeat, it is saved.
     *
     * @param  array<string, mixed>  $data  the round's fields, validated by rules() (without the prefix)
     */
    public static function write(Admission $admission, User $by, array $data, CarbonInterface $at, string $prefix = ''): ?AdmissionVital
    {
        $at = CarbonImmutable::instance($at)->startOfMinute();
        $readings = [];
        foreach (AdmissionVital::TPR_READINGS as $reading) {
            $value = $data[$reading] ?? null;
            if ($value !== null && $value !== '') {
                $readings[$reading] = $reading === 'temperature_f' ? round((float) $value, 1) : (int) $value;
            }
        }
        $pain = self::pain($data, $prefix);
        $fluids = $prefix === '' ? self::fluids(is_array($data['fluids'] ?? null) ? $data['fluids'] : [], $prefix) : [];
        if ($readings === [] && $pain === [] && $fluids === []) {
            throw ValidationException::withMessages(["{$prefix}readings" => $prefix === '' ? 'Enter at least one reading, a pain score, or an amount in or out.' : 'Enter at least one reading.']);
        }
        if (! filter_var($data['confirm_repeat'] ?? false, FILTER_VALIDATE_BOOLEAN)) {
            self::mustNotRepeat($admission, $readings, $fluids, $at, $prefix);
        }

        // The round's note goes with its readings; with intake or output alone (no TPR reading to carry it), with the
        // first of those, so the row that shows them shows it too. Never in two places.
        $note = $prefix === '' && filled($data['notes'] ?? null) ? trim((string) $data['notes']) : null;
        $noteOnFluid = $note !== null && $readings === [] && $fluids !== [];
        $vital = null;
        if ($readings !== [] || $pain !== []) {
            $vital = AdmissionVital::create($readings + $pain + [
                'admission_id' => $admission->id, 'recorded_at' => $at, 'recorded_by' => $by->id, 'notes' => $noteOnFluid ? null : $note,
            ]);
        }
        // Intake and output are tied to the round only when it is a TPR round; with pain alone they are their own row.
        $link = $vital !== null && $readings !== [] ? $vital->id : null;
        // Code uploaded before the database was given the link saves them unlinked, as the older forms did.
        $linked = $link !== null && $fluids !== [] && Schema::hasColumn('admission_fluids', 'admission_vital_id') ? ['admission_vital_id' => $link] : [];
        foreach ($fluids as $i => $fluid) {
            $notes = $fluid['notes'];
            if ($noteOnFluid && $i === array_key_first($fluids)) {
                $notes = mb_substr(implode(' · ', array_filter([$note, $notes], 'filled')), 0, 255);
            }
            AdmissionFluid::create([
                'admission_id' => $admission->id, 'recorded_at' => $at, 'recorded_by' => $by->id, 'direction' => $fluid['direction'],
                'kind' => $fluid['kind'], 'amount_ml' => $fluid['amount_ml'], 'notes' => $notes,
            ] + $linked);
        }

        return $vital;
    }

    /**
     * A round as the record of its removal names it: "29 Nov 10:00 AM · BP 120/80 · P 84 · T 99.1°F · pain 4 ·
     * intake IV fluid 500 ml · output Urine nil". Never a note's words.
     *
     * @param  Collection<int, AdmissionFluid>  $fluids
     */
    public static function words(?AdmissionVital $vital, Collection $fluids): string
    {
        $at = $vital?->recorded_at ?? $fluids->first()?->recorded_at;
        $parts = [$at ? $at->format('j M g:i A') : null];
        if ($vital !== null) {
            $parts[] = self::readingWords(array_filter($vital->only(AdmissionVital::TPR_READINGS), fn ($v) => $v !== null));
            $parts[] = $vital->pain_score !== null ? 'pain '.$vital->pain_score.($vital->pain_scale === 'flacc' ? ' (FLACC)' : '') : null;
        }
        foreach ($fluids as $fluid) {
            $parts[] = self::fluidWords($fluid->direction, (string) $fluid->kind, (int) $fluid->amount_ml);
        }

        return implode(' · ', array_filter($parts, fn ($part) => filled($part)));
    }

    /**
     * The round's pain: on the numeric scale its score; on FLACC the five items, whose total the server works out (a
     * total sent with them is refused). A score sent alone, as an older page sends it, is kept with no scale said.
     *
     * Code uploaded before the database was given the scale keeps a 0-10 score as such a page's. A FLACC total kept
     * so would read as a 0-10 score: it is refused, to be recorded again once the database has its columns.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private static function pain(array $data, string $prefix): array
    {
        $scale = filled($data['pain_scale'] ?? null) ? $data['pain_scale'] : null;
        $score = isset($data['pain_score']) && $data['pain_score'] !== '' ? (int) $data['pain_score'] : null;
        $detail = array_filter(is_array($data['pain_detail'] ?? null) ? $data['pain_detail'] : [], fn ($points) => $points !== null && $points !== '');

        if ($scale === 'flacc') {
            if ($score !== null) {
                throw ValidationException::withMessages(["{$prefix}pain_score" => 'On FLACC the score is the total of its five items: choose the items, not the score.']);
            }
            $total = PainScale::flaccTotal($detail, $prefix);
            if (! Schema::hasColumns('admission_vitals', ['pain_scale', 'pain_detail'])) {
                throw ValidationException::withMessages(["{$prefix}pain_scale" => 'The chart is being updated: record this FLACC score again in a few minutes.']);
            }

            return ['pain_scale' => 'flacc', 'pain_score' => $total, 'pain_detail' => PainScale::flaccDetail($detail)];
        }
        if ($detail !== []) {
            throw ValidationException::withMessages(["{$prefix}pain_detail" => $scale === 'nrs' ? 'The FLACC items go with the FLACC scale only.' : 'Choose the pain scale for these FLACC items.']);
        }
        if ($scale === 'nrs') {
            if ($score === null) {
                throw ValidationException::withMessages(["{$prefix}pain_score" => 'Choose the pain score, 0 to 10.']);
            }

            return (Schema::hasColumn('admission_vitals', 'pain_scale') ? ['pain_scale' => 'nrs'] : []) + ['pain_score' => $score];
        }

        return $score === null ? [] : ['pain_score' => $score];
    }

    /**
     * The round's intake and output: each of a kind on the chart's list for its direction, and 0 ml only for an output
     * (Nil, sent by its own chip; an intake not measured is left out).
     *
     * @param  array<array-key, mixed>  $lines
     * @return array<array-key, array{direction: string, kind: string, amount_ml: int, notes: string|null}>
     */
    private static function fluids(array $lines, string $prefix): array
    {
        $out = [];
        $wrong = [];
        foreach ($lines as $i => $line) {
            $direction = (string) ($line['direction'] ?? '');
            $kind = trim((string) ($line['kind'] ?? ''));
            $amount = (int) ($line['amount_ml'] ?? 0);
            if (! in_array($kind, AdmissionFluid::KINDS[$direction] ?? [], true)) {
                $wrong["{$prefix}fluids.{$i}.kind"] = 'Choose what it was from the chart’s list.';
            }
            if ($amount === 0 && $direction !== 'out') {
                $wrong["{$prefix}fluids.{$i}.amount_ml"] = 'Enter the amount taken in, in millilitres; leave it empty if it was not measured.';
            }
            $out[$i] = ['direction' => $direction, 'kind' => $kind, 'amount_ml' => $amount, 'notes' => filled($line['notes'] ?? null) ? trim((string) $line['notes']) : null];
        }
        if ($wrong !== []) {
            throw ValidationException::withMessages($wrong);
        }

        return $out;
    }

    /**
     * @param  array<string, int|float>  $readings
     * @param  array<array-key, array{direction: string, kind: string, amount_ml: int, notes: string|null}>  $fluids
     */
    private static function mustNotRepeat(Admission $admission, array $readings, array $fluids, CarbonImmutable $at, string $prefix): void
    {
        $near = [$at->subMinutes(self::REPEAT_MINUTES), $at->addMinutes(self::REPEAT_MINUTES)];
        if ($readings !== []) {
            $same = AdmissionVital::query()->where('admission_id', $admission->id)->whereBetween('recorded_at', $near)->with('recorder:id,name')
                ->orderBy('recorded_at')->orderBy('id')->get()
                ->first(fn (AdmissionVital $v) => collect($readings)->every(fn ($value, $reading) => self::same($reading, $v->getAttribute($reading), $value)));
            if ($same !== null) {
                throw ValidationException::withMessages(["{$prefix}confirm_repeat" => self::readingWords($readings).' was recorded at '.self::spoken($same->recorded_at, $at).' by '.($same->recorder?->name ?? 'someone').'. Record this round too only if it was measured again.']);
            }
        }
        if ($fluids !== []) {
            $entries = AdmissionFluid::query()->where('admission_id', $admission->id)->whereBetween('recorded_at', $near)->with('recorder:id,name')
                ->orderBy('recorded_at')->orderBy('id')->get();
            foreach ($fluids as $line) {
                $same = $entries->first(fn (AdmissionFluid $f) => $f->direction === $line['direction'] && trim((string) $f->kind) === $line['kind'] && (int) $f->amount_ml === $line['amount_ml']);
                if ($same !== null) {
                    throw ValidationException::withMessages(["{$prefix}confirm_repeat" => ucfirst(self::fluidWords($line['direction'], $line['kind'], $line['amount_ml'])).' was recorded at '.self::spoken($same->recorded_at, $at).' by '.($same->recorder?->name ?? 'someone').'. Record this round too only if it is another entry, not the same one again.']);
                }
            }
        }
    }

    private static function same(string $reading, mixed $stored, int|float $value): bool
    {
        if ($stored === null) {
            return false;
        }

        return $reading === 'temperature_f' ? round((float) $stored, 1) === round((float) $value, 1) : (int) $stored === (int) $value;
    }

    /**
     * "BP 160/100 · P 84 · RR 18 · T 99.1°F · SpO₂ 98%".
     *
     * @param  array<string, int|float|null>  $readings
     */
    private static function readingWords(array $readings): string
    {
        $bp = isset($readings['bp_systolic']) || isset($readings['bp_diastolic']) ? 'BP '.($readings['bp_systolic'] ?? '–').'/'.($readings['bp_diastolic'] ?? '–') : null;
        $temperature = isset($readings['temperature_f']) ? 'T '.rtrim(rtrim(number_format((float) $readings['temperature_f'], 1, '.', ''), '0'), '.').'°F' : null;

        return implode(' · ', array_filter([
            $bp,
            isset($readings['pulse']) ? "P {$readings['pulse']}" : null,
            isset($readings['resp_rate']) ? "RR {$readings['resp_rate']}" : null,
            $temperature,
            isset($readings['spo2']) ? "SpO₂ {$readings['spo2']}%" : null,
        ]));
    }

    /** "intake Oral 200 ml", "output Urine nil". */
    private static function fluidWords(string $direction, string $kind, int $amount): string
    {
        return ($direction === 'out' ? 'output ' : 'intake ').$kind.' '.($amount === 0 ? 'nil' : "{$amount} ml");
    }

    /** When something was recorded, said against the round's own time: "10:05 AM", or "29 Nov 11:55 PM" on another day. */
    private static function spoken(CarbonInterface $recorded, CarbonImmutable $at): string
    {
        return $recorded->toDateString() === $at->toDateString() ? $recorded->format('g:i A') : $recorded->format('j M g:i A');
    }
}
