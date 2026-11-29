<?php

namespace App\Support;

use App\Models\AuditLog;
use App\Models\Patient;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * The patient information record of the admission booklet, kept on the patient: the care-of person and how they are
 * related, the mother's name, marital status, occupation, religion, nationality and the address. One set of rules for
 * the registration form and for the IPD case, which fills these in without the whole registration form. Nothing here
 * is ever filled in by itself: a blank stays empty.
 */
final class PatientParticulars
{
    public const MESSAGES = [
        'pincode.regex' => 'Enter a 6-digit PIN code.',
        'care_of_relation.in' => 'Choose S/o, W/o, D/o or C/o.',
        'marital_status.in' => 'Choose single, married, divorced or widowed.',
    ];

    /**
     * The rules for each detail. With a prefix they apply to a nested part of a request ("patient."); with $sometimes a
     * detail that is not sent is left as it is.
     *
     * @return array<string, list<mixed>>
     */
    public static function rules(string $prefix = '', bool $sometimes = false): array
    {
        $rules = [
            'care_of' => ['nullable', 'string', 'max:255'],
            'care_of_relation' => ['nullable', Rule::in(Patient::CARE_OF_RELATIONS)],
            'mother_name' => ['nullable', 'string', 'max:255'],
            'marital_status' => ['nullable', Rule::in(Patient::MARITAL_STATUSES)],
            'occupation' => ['nullable', 'string', 'max:255'],
            'religion' => ['nullable', 'string', 'max:50'],
            'nationality' => ['nullable', 'string', 'max:50'],
            'address' => ['nullable', 'string', 'max:255'],
            'city' => ['nullable', 'string', 'max:255'],
            'pincode' => ['nullable', 'string', 'regex:/^[0-9]{6}$/'],
        ];
        $out = [];
        foreach ($rules as $key => $rule) {
            $out[$prefix.$key] = $sometimes ? ['sometimes', ...$rule] : $rule;
        }

        return $out;
    }

    /** @return array<string, string> the messages, for details under the same prefix as their rules */
    public static function messages(string $prefix = ''): array
    {
        $out = [];
        foreach (self::MESSAGES as $key => $message) {
            $out[$prefix.$key] = $message;
        }

        return $out;
    }

    /**
     * S/o, W/o, D/o or C/o means nothing without the name after it, whether the name is sent now or already saved. A
     * name with no relation stays allowed: it reads as "C/o".
     *
     * @param  array<string, mixed>  $data
     */
    public static function relationNeedsName(array $data, ?Patient $patient, string $prefix = ''): void
    {
        $relation = array_key_exists('care_of_relation', $data) ? $data['care_of_relation'] : $patient?->care_of_relation;
        $name = array_key_exists('care_of', $data) ? $data['care_of'] : $patient?->care_of;
        if (filled($relation) && blank($name)) {
            throw ValidationException::withMessages([$prefix.'care_of' => "Write the name that goes with {$relation}, or clear {$relation}."]);
        }
    }

    /**
     * Saves only these details of the patient: never the name, sex, mobile, age or date of birth, the referring doctor,
     * or whether the registration is temporary. The change goes in the patient's activity log, after what it is about
     * ("From IPD IP00012: "). Gives what was written there, or null when nothing changed.
     *
     * @param  array<string, mixed>  $data
     */
    public static function write(Patient $patient, array $data, string $context = ''): ?string
    {
        $data = array_intersect_key($data, array_flip(Patient::PARTICULARS));
        if ($data === []) {
            return null;
        }
        $labels = array_intersect_key(Patient::LABELS, array_flip(Patient::PARTICULARS));

        return DB::transaction(function () use ($patient, $data, $labels, $context) {
            // Held until saved, so two screens saving at once are taken one after the other.
            $locked = Patient::whereKey($patient->id)->lockForUpdate()->firstOrFail();
            $before = $locked->only(array_keys($labels));
            $locked->update($data);
            $patient->setRawAttributes($locked->getAttributes(), true);
            $summary = AuditLog::changed($labels, $before, $locked->only(array_keys($labels)));
            if ($summary) {
                AuditLog::record('patient.updated', $locked->id, $locked, $context.$summary);
            }

            return $summary;
        });
    }
}
