<?php

namespace App\Support;

use App\Http\Controllers\Api\AdminController;
use App\Models\Setting;
use App\Models\User;
use Illuminate\Validation\ValidationException;

/**
 * The hospital's own wording of the admission desk's papers: the declaration by patient or attendant, and the general
 * consent. The English is filled in from the hospital's paper booklet to start with, and has to be read through once
 * in Setup ("check before first use"). The Telugu is entered by the hospital itself and stays empty until then: the
 * system never writes Telugu of its own, and a paper is issued in Telugu only once all of it is there.
 *
 * Words in braces are blanks the system fills when a paper is issued: {insurer}, {company}, {explained_by} and
 * {hospital}. A blank with nothing to fill it is printed as a line to write on by hand.
 *
 * Kept as one row in the settings, hospital-wide. A paper copies the wording when it is issued, so changing the
 * wording later never changes a paper already given.
 */
final class ConsentWording
{
    public const SETTING = 'consent_wording';

    public const KINDS = ['declaration', 'general'];

    public const LANGUAGES = ['en', 'te'];

    public const LABELS = ['declaration' => 'Declaration by patient / attendant', 'general' => 'General consent'];

    /** The blanks each paper may use. */
    public const BLANKS = ['declaration' => ['insurer', 'company', 'hospital'], 'general' => ['explained_by', 'hospital']];

    /** Blanks that must stay in their part, or a name would silently drop off a signed paper. */
    public const MUST_KEEP = ['declaration' => ['insurance' => 'insurer', 'company' => 'company'], 'general' => ['clauses' => 'explained_by']];

    /** What an empty blank prints as: a line to write on. */
    public const BLANK = '____________';

    /** The declaration's four lines, in the booklet's order, printed 1 to 4. The hospital words them; their number is fixed. */
    public const LINES = ['insurance', 'undertaking', 'company', 'direct'];

    /** Parts that may be left empty. */
    private const OPTIONAL = ['note'];

    /**
     * The booklet's own English, with the blanks in it. Check before first use. The Telugu has the same parts, empty.
     */
    public const DEFAULTS = [
        'declaration' => [
            'en' => [
                'title' => 'Declaration by patient / attendant',
                'insurance' => 'I am having a Medical / Health insurance policy issued by {insurer} (copy enclosed).',
                'undertaking' => 'I undertake to pay the hospital bill in full, if (a) the TPA rejects cashless treatment, or (b) the TPA does not respond till the time of discharge.',
                'company' => 'I am a Corporate credit patient referred by company {company}.',
                'direct' => 'I am a direct patient and shall pay the bill as per your terms, by cash or by Credit Card.',
                'note' => 'Note: After Registration / Admission no changes will be made in the above details.',
                'closing' => 'I hereby declare that the above information is correct.',
            ],
            'te' => ['title' => '', 'insurance' => '', 'undertaking' => '', 'company' => '', 'direct' => '', 'note' => '', 'closing' => ''],
        ],
        'general' => [
            'en' => [
                'title' => 'General consent',
                'intro' => 'I do hereby consent on behalf of self / the above-mentioned patient for the following:',
                'items' => [
                    'Investigation(s) by medical, nursing and technical staff of {hospital} as necessary for diagnosis and treatment.',
                    'Administration of medication by medical and nursing staff of {hospital} as necessary for treatment.',
                    "Transfer to any other hospital, as considered fit by our doctor, if essential for the patient's recovery.",
                ],
                'clauses' => [
                    'I/We agree, and shall make all others related to me / the patient agree, to abide by the rules and regulations of the hospital, including visiting hours, as conveyed by the hospital staff.',
                    'If the insurance company / TPA does not extend, denies or refuses to pay the hospital bill, in full or in part, I/the patient shall pay the entire / balance hospital bill by cash, demand draft or credit card.',
                    'I/We undertake full responsibility to clear all dues to the hospital, and to deposit a sufficient advance for emergency treatment when payment requisitions are made.',
                    'I/We certify that all the above has been read and explained to me in the language I understand by Sri / Ms. / Mrs. {explained_by} of {hospital}.',
                ],
                'closing' => 'I/We are signing this consent of my / our own free will, in a fully alert state of mind.',
            ],
            'te' => ['title' => '', 'intro' => '', 'items' => [], 'clauses' => [], 'closing' => ''],
        ],
    ];

    /**
     * The wording now, each kind in each language, with when it was last checked and by whom. A language once saved
     * replaces the starting wording as a whole, so a clause removed stays removed.
     *
     * @return array<string, array<string, mixed>>
     */
    public static function all(): array
    {
        $saved = self::saved();
        $out = [];
        foreach (self::KINDS as $kind) {
            foreach (self::LANGUAGES as $lang) {
                $mine = $saved[$kind][$lang] ?? null;
                $out[$kind][$lang] = is_array($mine) ? self::inOrder($kind, $lang, $mine + self::DEFAULTS[$kind][$lang]) : self::DEFAULTS[$kind][$lang];
            }
            $out[$kind]['checked_at'] = $saved[$kind]['checked_at'] ?? null;
            $out[$kind]['checked_by'] = $saved[$kind]['checked_by'] ?? null;
        }

        return $out;
    }

    /** Whether every part of this wording is there, so a paper can be issued in it. */
    public static function ready(string $kind, string $lang): bool
    {
        return self::complete($kind, self::all()[$kind][$lang]);
    }

    /**
     * The wording a paper is issued in. Telugu is refused until the hospital has entered all of it; the refusal is
     * given under $prefix.'language'.
     *
     * @return array<string, mixed>
     */
    public static function texts(string $kind, string $lang = 'en', string $prefix = ''): array
    {
        if ($lang !== 'en' && ! self::ready($kind, $lang)) {
            throw ValidationException::withMessages([$prefix.'language' => 'The Telugu wording of the '.lcfirst(self::LABELS[$kind]).' has not been entered yet. Enter it under Setup → Consent wording, or issue it in English.']);
        }

        return self::all()[$kind][$lang];
    }

    /** Whether someone has read the wording through and saved it in Setup at least once. */
    public static function checked(string $kind): bool
    {
        return self::all()[$kind]['checked_at'] !== null;
    }

    /** The hospital's name for the {hospital} blank: the name in Clinic details, else the branch's own name. */
    public static function hospital(): string
    {
        return Setting::group('clinic', AdminController::CLINIC_DEFAULTS)['name'] ?: (request()->user()?->branch?->name ?? config('app.name'));
    }

    /**
     * Fills the blanks. One with nothing to fill it becomes a line to write on by hand.
     *
     * @param  array<string, string|null>  $values
     */
    public static function fill(string $text, array $values): string
    {
        $pairs = [];
        foreach (['insurer', 'company', 'explained_by', 'hospital'] as $blank) {
            $value = trim((string) ($values[$blank] ?? ''));
            $pairs['{'.$blank.'}'] = $value === '' ? self::BLANK : $value;
        }

        return strtr($text, $pairs);
    }

    /**
     * What a paper keeps of its wording, the blanks filled: the shape of patient_documents.details. It is printed
     * from this, never from the wording in Setup. With no answers and nothing ticked, it is a paper to fill in by hand.
     *
     * @param  array<string, mixed>  $texts
     * @param  array<string, mixed>|null  $answers
     * @param  array<string, string|null>  $values  what fills the blanks
     * @param  list<string>  $ticked  the declaration lines ticked
     * @param  array{name: string, employee_no: string|null}|null  $staff
     * @return array<string, mixed>
     */
    public static function details(string $kind, array $texts, ?array $answers, array $values, array $ticked = [], ?array $staff = null, ?string $issuedAt = null): array
    {
        $values += ['hospital' => self::hospital()];
        $fill = fn (string $text) => self::fill($text, $values);
        $start = ['v' => 1, 'title' => $texts['title'], 'answers' => $answers];
        $end = ['staff' => $staff, 'issued_at' => $issuedAt, 'wording_checked' => self::checked($kind)];

        if ($kind === 'declaration') {
            return $start + [
                'lines' => array_map(fn (string $line) => ['key' => $line, 'text' => $fill($texts[$line]), 'ticked' => in_array($line, $ticked, true)], self::LINES),
                'note' => $fill($texts['note']),
                'closing' => $fill($texts['closing']),
            ] + $end;
        }

        return $start + [
            'intro' => $fill($texts['intro']),
            'items' => array_map($fill, $texts['items']),
            'clauses' => array_map($fill, $texts['clauses']),
            'closing' => $fill($texts['closing']),
        ] + $end;
    }

    /**
     * A paper not issued yet, as it would be printed now in English: nothing ticked, no answers and nobody named, for
     * filling in by hand.
     *
     * @return array<string, mixed>
     */
    public static function blank(string $kind): array
    {
        return self::details($kind, self::texts($kind), null, []);
    }

    /**
     * The rules for saving one kind's wording from Setup. The English is required (the note may be empty); the
     * Telugu may be left empty.
     *
     * @return array<string, list<string>>
     */
    public static function rules(string $kind): array
    {
        $rules = [];
        foreach (self::LANGUAGES as $lang) {
            $english = $lang === 'en';
            $rules[$lang] = [$english ? 'required' : 'nullable', 'array'];
            foreach (self::DEFAULTS[$kind]['en'] as $field => $default) {
                if (is_array($default)) {
                    $rules["{$lang}.{$field}"] = $english ? ['required', 'array', 'min:1', 'max:10'] : ['nullable', 'array', 'max:10'];
                    $rules["{$lang}.{$field}.*"] = [$english ? 'required' : 'nullable', 'string', 'max:1000'];

                    continue;
                }
                $max = $field === 'title' ? 150 : (in_array($field, ['note', 'closing'], true) ? 500 : 1000);
                $rules["{$lang}.{$field}"] = [$english && ! in_array($field, self::OPTIONAL, true) ? 'required' : 'nullable', 'string', 'max:'.$max];
            }
        }

        return $rules;
    }

    /** @return array<string, string> */
    public static function messages(): array
    {
        return [
            'en.required' => 'Write the English wording.',
            'en.*.required' => 'Write this part of the English wording.',
            'en.items.min' => 'Keep at least one line.',
            'en.clauses.min' => 'Keep at least one clause.',
            '*.items.max' => 'Up to 10 lines.',
            '*.clauses.max' => 'Up to 10 clauses.',
            'en.items.*.required' => 'Write this line, or remove it.',
            'en.clauses.*.required' => 'Write this clause, or remove it.',
            // Any part that is too long, in either language. The lists' own "Up to 10" above are found first.
            'max' => 'Keep this part to :max characters or fewer.',
        ];
    }

    /**
     * Checks the blanks in what is about to be saved: only the blanks the system fills, and the ones a name is printed
     * in kept where they are, in English and in the Telugu when it is entered. The Telugu is either all there or all
     * empty, never half done.
     *
     * @param  array<string, mixed>  $texts  {en: {...}, te: {...}} as validated
     */
    public static function checkBlanks(string $kind, array $texts): void
    {
        $errors = [];
        foreach (self::LANGUAGES as $lang) {
            $set = is_array($texts[$lang] ?? null) ? $texts[$lang] : [];
            if ($lang !== 'en') {
                if (self::empty($kind, $set)) {
                    continue;
                }
                if (! self::complete($kind, $set)) {
                    $errors[$lang] = 'Fill in every part of the Telugu wording, or leave all of it empty.';

                    continue;
                }
            }
            foreach (self::DEFAULTS[$kind]['en'] as $field => $default) {
                $list = is_array($default);
                $lines = $list ? (is_array($set[$field] ?? null) ? $set[$field] : []) : [$set[$field] ?? ''];
                foreach ($lines as $i => $line) {
                    preg_match_all('/\{([^{}]*)\}/', (string) $line, $found);
                    foreach ($found[1] as $word) {
                        if (! in_array($word, self::BLANKS[$kind], true)) {
                            $errors[$lang.'.'.$field.($list ? '.'.$i : '')] ??= '{'.$word.'} is not a blank the system fills. Use '.self::blankWords($kind).'.';
                        }
                    }
                }
                $keep = self::MUST_KEEP[$kind][$field] ?? null;
                if ($keep && ! collect($lines)->contains(fn ($line) => str_contains((string) $line, '{'.$keep.'}'))) {
                    $errors[$lang.'.'.$field] ??= self::keepMessage($keep);
                }
            }
        }
        if ($errors) {
            throw ValidationException::withMessages($errors);
        }
    }

    /**
     * Saves one kind's wording as checked by this person now: whoever saves it has read it. The Telugu is saved as
     * sent (all of it, or all of it empty); a save that does not send it at all keeps what the hospital entered.
     *
     * @param  array<string, mixed>  $texts  {en: {...}, te: {...}}, already checked
     */
    public static function save(string $kind, array $texts, User $by): void
    {
        $saved = Setting::find(self::SETTING)?->value ?? [];
        $saved[$kind] = [
            'en' => self::clean($kind, is_array($texts['en'] ?? null) ? $texts['en'] : []),
            'te' => is_array($texts['te'] ?? null) ? self::clean($kind, $texts['te']) : self::all()[$kind]['te'],
            'checked_at' => now()->format('Y-m-d H:i'),
            'checked_by' => $by->name,
        ];
        Setting::updateOrCreate(['key' => self::SETTING], ['value' => $saved]);
        app()->forgetInstance('consent.wording');
    }

    /**
     * The saved wording, read once per request: the case page reads it several times over.
     *
     * @return array<string, mixed>
     */
    private static function saved(): array
    {
        if (! app()->bound('consent.wording')) {
            app()->instance('consent.wording', Setting::find(self::SETTING)?->value ?? []);
        }

        return app('consent.wording');
    }

    /**
     * The wording for the Setup screen.
     *
     * @return array<string, array<string, mixed>>
     */
    public static function forScreen(): array
    {
        $all = self::all();
        $out = [];
        foreach (self::KINDS as $kind) {
            $out[$kind] = [
                'label' => self::LABELS[$kind],
                'en' => $all[$kind]['en'],
                'te' => $all[$kind]['te'],
                'te_ready' => self::complete($kind, $all[$kind]['te']),
                'checked_at' => $all[$kind]['checked_at'],
                'checked_by' => $all[$kind]['checked_by'],
                'blanks' => self::BLANKS[$kind],
            ];
        }

        return $out;
    }

    /**
     * For the case page: whether each kind's wording has been checked, and whether its Telugu is there.
     *
     * @return array<string, array{checked: bool, te_ready: bool}>
     */
    public static function state(): array
    {
        $all = self::all();
        $out = [];
        foreach (self::KINDS as $kind) {
            $out[$kind] = ['checked' => $all[$kind]['checked_at'] !== null, 'te_ready' => self::complete($kind, $all[$kind]['te'])];
        }

        return $out;
    }

    /** Every part there: every text but the note filled, and each list with at least one line and no empty line. */
    private static function complete(string $kind, array $texts): bool
    {
        foreach (self::DEFAULTS[$kind]['en'] as $field => $default) {
            $value = $texts[$field] ?? null;
            if (is_array($default)) {
                if (! is_array($value) || $value === [] || collect($value)->contains(fn ($line) => blank($line))) {
                    return false;
                }
            } elseif (! in_array($field, self::OPTIONAL, true) && blank($value)) {
                return false;
            }
        }

        return true;
    }

    /** Nothing written in any part. */
    private static function empty(string $kind, array $texts): bool
    {
        foreach (array_keys(self::DEFAULTS[$kind]['en']) as $field) {
            $value = $texts[$field] ?? null;
            $lines = is_array($value) ? $value : [$value];
            if (collect($lines)->contains(fn ($line) => filled($line))) {
                return false;
            }
        }

        return true;
    }

    /**
     * The parts in their own order, trimmed: an empty text as '', a list without empty lines.
     *
     * @return array<string, mixed>
     */
    private static function clean(string $kind, array $texts): array
    {
        $out = [];
        foreach (self::DEFAULTS[$kind]['en'] as $field => $default) {
            $value = $texts[$field] ?? null;
            $out[$field] = is_array($default)
                ? array_values(array_filter(array_map(fn ($line) => trim((string) $line), is_array($value) ? $value : []), fn (string $line) => $line !== ''))
                : trim((string) $value);
        }

        return $out;
    }

    /** @return array<string, mixed> the parts in their own order, so two versions compare part by part */
    private static function inOrder(string $kind, string $lang, array $texts): array
    {
        $out = [];
        foreach (array_keys(self::DEFAULTS[$kind][$lang]) as $field) {
            $out[$field] = $texts[$field];
        }

        return $out;
    }

    private static function blankWords(string $kind): string
    {
        $words = array_map(fn (string $b) => '{'.$b.'}', self::BLANKS[$kind]);
        $last = array_pop($words);

        return $words ? implode(', ', $words).' or '.$last : $last;
    }

    private static function keepMessage(string $blank): string
    {
        return match ($blank) {
            'insurer' => 'Keep {insurer} in this line: the insurer’s name is written there.',
            'company' => 'Keep {company} in this line: the company’s name is written there.',
            default => 'Keep {explained_by} in one of these clauses: the name of whoever explained the consent is written there.',
        };
    }
}
