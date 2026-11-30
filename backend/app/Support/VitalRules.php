<?php

namespace App\Support;

/**
 * The ranges a bedside reading must keep within, and how they are said when one does not: written once, for the
 * observations form, the round, the sugar round and whatever charts observations next. Moved here from
 * IpdChartController::storeVitals as they were. A prefix keys them under a part of a larger form ('round.').
 */
final class VitalRules
{
    /**
     * @return array<string, list<string>>
     */
    public static function rules(string $prefix = ''): array
    {
        return [
            "{$prefix}temperature_f" => ['nullable', 'numeric', 'between:85,112'],
            "{$prefix}pulse" => ['nullable', 'integer', 'between:20,250'],
            "{$prefix}bp_systolic" => ['nullable', 'integer', 'between:40,300', "required_with:{$prefix}bp_diastolic"],
            "{$prefix}bp_diastolic" => ['nullable', 'integer', 'between:20,200', "required_with:{$prefix}bp_systolic"],
            "{$prefix}resp_rate" => ['nullable', 'integer', 'between:4,80'],
            "{$prefix}spo2" => ['nullable', 'integer', 'between:40,100'],
            "{$prefix}blood_sugar" => ['nullable', 'integer', 'between:10,1500'],
            "{$prefix}pain_score" => ['nullable', 'integer', 'between:0,10'],
        ];
    }

    /**
     * @return array<string, string>
     */
    public static function messages(string $prefix = ''): array
    {
        return ["{$prefix}bp_systolic.required_with" => 'Enter both blood pressure values.', "{$prefix}bp_diastolic.required_with" => 'Enter both blood pressure values.'];
    }

    /**
     * The readings' names in a refusal ("The pulse field must be between 20 and 250.").
     *
     * @return array<string, string>
     */
    public static function attributes(string $prefix = ''): array
    {
        return [
            "{$prefix}temperature_f" => 'temperature', "{$prefix}spo2" => 'SpO₂', "{$prefix}resp_rate" => 'respiratory rate', "{$prefix}blood_sugar" => 'blood sugar', "{$prefix}pain_score" => 'pain score',
        ];
    }
}
