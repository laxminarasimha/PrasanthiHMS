<?php

namespace App\Support;

use App\Models\Setting;

/**
 * The hospital's own changes to the complaint list the visit pad offers. The list itself is built into the pad (about
 * sixty complaints by system, each with what to ask and the usual answers); what is kept here is only what the
 * hospital has changed: complaints added or reworded (name, system, what to ask, usual answers) and built-in ones
 * taken off the list. A doctor's own complaints and questions still come on top of these.
 */
class ComplaintList
{
    public const SETTING = 'complaint_list';

    /**
     * @return array{complaints: list<array<string, mixed>>, hidden: list<string>}
     */
    public static function get(): array
    {
        $kept = Setting::find(self::SETTING)?->value ?? [];

        return ['complaints' => array_values($kept['complaints'] ?? []), 'hidden' => array_values($kept['hidden'] ?? [])];
    }

    /**
     * @return array<string, mixed>
     */
    public static function rules(): array
    {
        return [
            'complaints' => ['present', 'array', 'max:500'],
            'complaints.*.name' => ['required', 'string', 'max:80'],
            'complaints.*.system' => ['required', 'string', 'max:40'],
            'complaints.*.ask' => ['nullable', 'string', 'max:300'],
            'complaints.*.say' => ['present', 'array', 'max:40'],
            'complaints.*.say.*' => ['required', 'string', 'max:80'],
            'hidden' => ['present', 'array', 'max:500'],
            'hidden.*' => ['required', 'string', 'max:80'],
        ];
    }

    /**
     * Keeps the list as sent, whole. A complaint named twice is kept once, the later one; one that is both changed
     * and taken off is taken off.
     *
     * @param  array{complaints: array<int, array<string, mixed>>, hidden: array<int, string>}  $data
     * @return array{complaints: list<array<string, mixed>>, hidden: list<string>}
     */
    public static function keep(array $data): array
    {
        $key = fn (string $name) => mb_strtolower(trim($name));
        $hidden = collect($data['hidden'])->map(fn ($name) => trim($name))->filter()->unique($key)->values();
        $off = $hidden->map($key)->all();
        $complaints = collect($data['complaints'])->keyBy(fn ($c) => $key($c['name']))
            ->reject(fn ($c, $name) => in_array($name, $off, true))->values()
            ->map(fn ($c) => [
                'name' => trim($c['name']), 'system' => trim($c['system']), 'ask' => trim($c['ask'] ?? '') ?: null,
                'say' => array_values(array_unique(array_filter(array_map('trim', $c['say'])))),
            ]);
        Setting::updateOrCreate(['key' => self::SETTING], ['value' => ['complaints' => $complaints->all(), 'hidden' => $hidden->all()]]);

        return self::get();
    }
}
