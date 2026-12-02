<?php

namespace App\Support;

use App\Models\Setting;

/**
 * Critical (panic) values of the lab: a result so far out of range that the patient's doctor must be told at once,
 * and the lab records whom it told. The list is the hospital's own, edited under Lab → Preferences; it starts from
 * the limits commonly used by Indian hospital labs for adults, for the doctor in charge of the lab to check.
 *
 * A limit belongs to a reading by its name ("potassium" is in "Serum Potassium (K+)"; a word is matched from its start, so "platelet" fits
 * "Platelets"), the first line that fits; a
 * reading on urine or a ratio is never one of these. Kept apart from the report templates on purpose: changing a
 * limit changes no template and no report already made.
 */
class CriticalValues
{
    public const SETTING = 'critical_values';

    /** Words in a reading's name that make it another reading altogether. */
    private const NOT_THESE = '/urine|urinary|spot|ratio|clearance|post glucose|glucose load|\bmch|hba1c|glycos|ioni[sz]ed|fluid|csf/i';

    /** `match`: words, any of which is in the reading's name. `low` / `high`: critical below / above (null: no such limit). */
    public const DEFAULTS = [
        ['name' => 'Haemoglobin', 'match' => 'haemoglobin, hemoglobin', 'low' => 5, 'high' => 20, 'unit' => 'g/dL'],
        ['name' => 'Total WBC count', 'match' => 'wbc, leucocyte count, leukocyte count', 'low' => 2000, 'high' => 50000, 'unit' => 'cells/cu mm'],
        ['name' => 'Platelet count', 'match' => 'platelet', 'low' => 0.2, 'high' => 10, 'unit' => 'lakhs/cu mm'],
        ['name' => 'Sodium', 'match' => 'sodium', 'low' => 120, 'high' => 160, 'unit' => 'mmol/L'],
        ['name' => 'Potassium', 'match' => 'potassium', 'low' => 2.5, 'high' => 6.5, 'unit' => 'mmol/L'],
        ['name' => 'Blood sugar', 'match' => 'blood sugar, plasma glucose, blood glucose', 'low' => 50, 'high' => 450, 'unit' => 'mg/dL'],
        ['name' => 'Serum creatinine', 'match' => 'creatinine', 'low' => null, 'high' => 7.5, 'unit' => 'mg/dL'],
        ['name' => 'Blood urea nitrogen', 'match' => 'urea nitrogen, bun', 'low' => null, 'high' => 100, 'unit' => 'mg/dL'],
        ['name' => 'Blood urea', 'match' => 'blood urea, serum urea', 'low' => null, 'high' => 200, 'unit' => 'mg/dL'],
        ['name' => 'Serum calcium', 'match' => 'calcium', 'low' => 6.5, 'high' => 13, 'unit' => 'mg/dL'],
        ['name' => 'Serum magnesium', 'match' => 'magnesium', 'low' => 1, 'high' => 4.7, 'unit' => 'mg/dL'],
        ['name' => 'Total bilirubin', 'match' => 'bilirubin total, total bilirubin', 'low' => null, 'high' => 15, 'unit' => 'mg/dL'],
        ['name' => 'INR', 'match' => 'inr', 'low' => null, 'high' => 5, 'unit' => ''],
    ];

    /**
     * @return list<array{name: string, match: string, low: ?float, high: ?float, unit: string}>
     */
    public static function list(): array
    {
        $kept = Setting::find('lab')?->value[self::SETTING] ?? null;

        return array_values(is_array($kept) ? $kept : self::DEFAULTS);
    }

    /**
     * @return array<string, mixed>
     */
    public static function rules(): array
    {
        return [
            self::SETTING => ['sometimes', 'array', 'max:80'],
            self::SETTING.'.*.name' => ['required', 'string', 'max:80'],
            self::SETTING.'.*.match' => ['required', 'string', 'max:255'],
            self::SETTING.'.*.low' => ['nullable', 'numeric', 'min:0', 'max:99999999'],
            self::SETTING.'.*.high' => ['nullable', 'numeric', 'min:0', 'max:99999999'],
            self::SETTING.'.*.unit' => ['nullable', 'string', 'max:30'],
        ];
    }

    /** The list as kept: a line with neither limit says nothing and is dropped. */
    public static function clean(array $rows): array
    {
        return collect($rows)->filter(fn ($r) => ($r['low'] ?? null) !== null || ($r['high'] ?? null) !== null)->map(fn ($r) => [
            'name' => trim($r['name']), 'match' => trim($r['match']),
            'low' => ($r['low'] ?? null) === null ? null : (float) $r['low'], 'high' => ($r['high'] ?? null) === null ? null : (float) $r['high'],
            'unit' => trim($r['unit'] ?? ''),
        ])->values()->all();
    }

    /**
     * Whether a value typed for a reading is critical: "below 2.5" / "above 6.5", or null. A value that is not a
     * number (Nil, Positive) is never critical here.
     *
     * @param  list<array<string, mixed>>|null  $list
     */
    public static function check(string $parameter, ?string $value, ?array $list = null): ?string
    {
        $typed = str_replace(',', '', trim((string) $value));
        if (! is_numeric($typed) || preg_match(self::NOT_THESE, $parameter)) {
            return null;
        }
        $name = mb_strtolower($parameter);
        foreach ($list ?? self::list() as $line) {
            $words = array_filter(array_map(fn ($w) => mb_strtolower(trim($w)), explode(',', (string) $line['match'])));
            $fits = collect($words)->contains(fn ($w) => preg_match('/(?<![a-z])'.preg_quote($w, '/').'/u', $name) === 1);
            if (! $fits) {
                continue;
            }
            $n = self::inUnitOf((float) $typed, (string) ($line['unit'] ?? ''));
            if ($line['low'] !== null && $n < (float) $line['low']) {
                return 'below '.self::plain((float) $line['low']);
            }
            if ($line['high'] !== null && $n > (float) $line['high']) {
                return 'above '.self::plain((float) $line['high']);
            }

            return null;
        }

        return null;
    }

    /**
     * Counts are typed two ways: platelets as 2.4 (lakhs) or 240000, white cells as 7300 or 7.3 (thousands). The value
     * is read in the unit of its limit, so neither way raises a false alarm.
     */
    private static function inUnitOf(float $n, string $unit): float
    {
        if (stripos($unit, 'lakh') !== false && $n >= 1000) {
            return $n / 100000;
        }
        if (preg_match('/cells/i', $unit) && $n < 200) {
            return $n * 1000;
        }

        return $n;
    }

    private static function plain(float $n): string
    {
        return rtrim(rtrim(number_format($n, 2, '.', ''), '0'), '.');
    }
}
