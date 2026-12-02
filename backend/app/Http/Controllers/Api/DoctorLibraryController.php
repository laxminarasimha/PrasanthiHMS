<?php

namespace App\Http\Controllers\Api;

use App\Enums\Role;
use App\Http\Controllers\Controller;
use App\Models\Consultation;
use App\Models\MedicineDefault;
use App\Models\PrescriptionTemplate;
use App\Models\RememberedPhrase;
use App\Models\RxGroup;
use App\Models\User;
use App\Support\ComplaintList;
use App\Models\Patient;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\Rule;

/**
 * A doctor's own shortcuts: phrases they have typed before, sets of medicines, whole-visit
 * templates and how they usually dose each medicine. Each doctor has a separate library.
 */
class DoctorLibraryController extends Controller
{
    public const PHRASE_KINDS = ['complaint', 'diagnosis', 'advice'];

    /** The parts of the visit pad a doctor may switch off. */
    public const PAD_SECTIONS = ['quick_notes', 'history', 'past_medication', 'general_exam', 'systemic_exam', 'assessment_plan', 'tests', 'results', 'refer_to'];

    /** Every part of the visit pad that can be moved, in the standard order. */
    public const PAD_ORDER = ['quick_notes', 'vitals', 'complaints', 'history', 'past_medication', 'general_exam', 'systemic_exam', 'diagnosis', 'assessment_plan', 'tests', 'results', 'prescription', 'advice', 'follow_up'];

    /**
     * A doctor's saved order, with any part it does not mention put back where it normally sits.
     *
     * @param  array<int, string>|null  $saved
     * @return array<int, string>
     */
    public static function padOrder(?array $saved): array
    {
        $order = array_values(array_intersect($saved ?? [], self::PAD_ORDER));
        foreach (self::PAD_ORDER as $index => $key) {
            if (! in_array($key, $order, true)) {
                // After the nearest earlier part that is present, or first.
                $before = collect(array_slice(self::PAD_ORDER, 0, $index))->reverse()->first(fn ($k) => in_array($k, $order, true));
                array_splice($order, $before === null ? 0 : array_search($before, $order, true) + 1, 0, [$key]);
            }
        }

        return $order;
    }

    /** Completed consultations in a date range: the doctor's own, or everyone's for other roles. */
    public function consults(Request $request): JsonResponse
    {
        $range = $request->validate(['from' => ['nullable', 'date'], 'to' => ['nullable', 'date', 'after_or_equal:from'], 'q' => ['nullable', 'string', 'max:100']]);
        $to = Carbon::parse($range['to'] ?? today())->endOfDay();
        $from = Carbon::parse($range['from'] ?? $to->copy()->subMonth())->startOfDay();
        $term = trim((string) ($range['q'] ?? ''));
        $user = $request->user();

        return response()->json(
            Consultation::whereBetween('completed_at', [$from, $to])
                ->when($user->role === Role::Doctor, fn ($q) => $q->where('doctor_id', $user->id))
                ->when($term !== '', fn ($q) => $q->whereHas('patient', fn ($p) => $p->where('name', 'like', "%{$term}%")
                    ->orWhere('mobile', 'like', "{$term}%")->orWhere(fn ($id) => Patient::idStarts($id, $term))))
                ->with(['patient:id,uhid,title,name,gender,date_of_birth,mobile', 'doctor:id,name'])
                ->latest('completed_at')->limit(500)
                ->get(['id', 'appointment_id', 'patient_id', 'doctor_id', 'diagnosis', 'follow_up_on', 'completed_at'])
        );
    }

    public function show(Request $request): JsonResponse
    {
        $doctorId = $this->owner($request);

        return response()->json([
            'doctor_id' => $doctorId,
            'phrases' => RememberedPhrase::where('doctor_id', $doctorId)->orderByDesc('uses')->orderBy('text')->limit(1500)->get()->groupBy('kind'),
            'rx_groups' => RxGroup::where('doctor_id', $doctorId)->orderBy('name')->get(),
            'templates' => PrescriptionTemplate::where('doctor_id', $doctorId)->orderBy('name')->get(),
            'medicine_defaults' => MedicineDefault::where('doctor_id', $doctorId)->orderBy('medicine')->get(['id', 'medicine', 'dose', 'frequency', 'timing', 'duration', 'instructions', 'uses']),
            'rx_settings' => (User::find($doctorId) ?? new User)->rxSettings(),
            'has_seal' => filled(User::find($doctorId)?->seal_path),
            'pad_hidden_sections' => User::find($doctorId)?->pad_hidden_sections ?? [],
            'pad_sections' => self::PAD_SECTIONS,
            'pad_section_order' => self::padOrder(User::find($doctorId)?->pad_section_order),
            'pad_lists' => self::padLists(User::find($doctorId)?->pad_lists),
            // The hospital's changes to the pad's complaint list; the doctor's own lists come on top of them.
            'hospital_complaints' => ComplaintList::get(),
        ]);
    }

    // ---- Remembered phrases ----

    public function storePhrase(Request $request): JsonResponse
    {
        $data = $request->validate(['kind' => ['required', Rule::in(self::PHRASE_KINDS)], 'text' => ['required', 'string', 'max:255']]);

        return response()->json(RememberedPhrase::firstOrCreate(['doctor_id' => $this->owner($request), 'kind' => $data['kind'], 'text' => trim($data['text'])]), 201);
    }

    public function updatePhrase(Request $request, RememberedPhrase $phrase): JsonResponse
    {
        $this->mine($request, $phrase->doctor_id);
        $phrase->update($request->validate(['text' => ['required', 'string', 'max:255']]));

        return response()->json($phrase);
    }

    public function destroyPhrases(Request $request): JsonResponse
    {
        $ids = $request->validate(['ids' => ['required', 'array', 'min:1'], 'ids.*' => ['integer']])['ids'];

        return response()->json(['deleted' => RememberedPhrase::where('doctor_id', $this->owner($request))->whereIn('id', $ids)->delete()]);
    }

    // ---- Rx groups ----

    public function storeRxGroup(Request $request): JsonResponse
    {
        return response()->json(RxGroup::create($this->rxGroupData($request) + ['doctor_id' => $this->owner($request)]), 201);
    }

    public function updateRxGroup(Request $request, RxGroup $group): JsonResponse
    {
        $this->mine($request, $group->doctor_id);
        $group->update($this->rxGroupData($request));

        return response()->json($group);
    }

    public function destroyRxGroup(Request $request, RxGroup $group): JsonResponse
    {
        $this->mine($request, $group->doctor_id);
        $group->delete();

        return response()->json(['message' => 'Rx group deleted.']);
    }

    /**
     * @return array<string, mixed>
     */
    private function rxGroupData(Request $request): array
    {
        return $request->validate(['name' => ['required', 'string', 'max:255']] + $this->medicineRules('medicines', 'required'), [
            'medicines.required' => 'Add at least one medicine to the group.',
            'medicines.*.medicine.required' => 'Name every medicine or remove the empty row.',
        ]);
    }

    // ---- Prescription templates ----

    public function storeTemplate(Request $request): JsonResponse
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:255'],
            'content' => ['required', 'array'],
            'content.complaints' => ['nullable', 'string', 'max:5000'],
            'content.findings' => ['nullable', 'string', 'max:5000'],
            'content.diagnosis' => ['nullable', 'string', 'max:5000'],
            'content.assessment_plan' => ['nullable', 'string', 'max:5000'],
            'content.tests_advised' => ['nullable', 'string', 'max:5000'],
            'content.advice' => ['nullable', 'string', 'max:5000'],
        ] + $this->medicineRules('content.medicines', 'nullable'));

        return response()->json(PrescriptionTemplate::create($data + ['doctor_id' => $this->owner($request)]), 201);
    }

    public function destroyTemplate(Request $request, PrescriptionTemplate $template): JsonResponse
    {
        $this->mine($request, $template->doctor_id);
        $template->delete();

        return response()->json(['message' => 'Template deleted.']);
    }

    // ---- The doctor's own lists for the visit pad ----

    /** The parts of the pad that are words, for which a doctor may keep texts of their own. */
    public const TEXT_PARTS = ['complaints', 'history', 'past_medication', 'general_exam_notes', 'findings', 'diagnosis', 'assessment_plan', 'tests_advised', 'advice'];

    /** The lists as the pad reads them: always both, each a list. */
    public static function padLists(?array $kept): array
    {
        return ['complaints' => array_values($kept['complaints'] ?? []), 'diagnosis_sets' => array_values($kept['diagnosis_sets'] ?? []), 'part_texts' => array_values($kept['part_texts'] ?? [])];
    }

    /**
     * A doctor's own complaints (each with the system it is under, what to ask and the usual answers) and what they
     * usually give for a diagnosis. Sent whole each time; a complaint or a diagnosis named twice is kept once, the
     * later one.
     */
    public function savePadLists(Request $request): JsonResponse
    {
        $data = $request->validate([
            'complaints' => ['present', 'array', 'max:300'],
            'complaints.*.name' => ['required', 'string', 'max:80'],
            'complaints.*.system' => ['nullable', 'string', 'max:40'],
            'complaints.*.ask' => ['nullable', 'string', 'max:300'],
            'complaints.*.say' => ['present', 'array', 'max:40'],
            'complaints.*.say.*' => ['required', 'string', 'max:80'],
            'diagnosis_sets' => ['present', 'array', 'max:300'],
            'diagnosis_sets.*.diagnosis' => ['required', 'string', 'max:255'],
            'diagnosis_sets.*.tests_advised' => ['nullable', 'string', 'max:5000'],
            'diagnosis_sets.*.advice' => ['nullable', 'string', 'max:5000'],
            // A text the doctor keeps for one part of the pad (an advice sheet, a usual plan). Left out by a screen
            // opened before these existed: what is kept then stays as it is.
            'part_texts' => ['sometimes', 'array', 'max:300'],
            'part_texts.*.part' => ['required', 'string', Rule::in(self::TEXT_PARTS)],
            'part_texts.*.name' => ['required', 'string', 'max:80'],
            'part_texts.*.text' => ['required', 'string', 'max:5000'],
        ] + $this->medicineRules('diagnosis_sets.*.medicines', 'nullable'));

        $once = fn (array $rows, string $key) => collect($rows)->keyBy(fn ($row) => mb_strtolower(trim($row[$key])))->values();
        $lists = [
            'complaints' => $once($data['complaints'], 'name')->map(fn ($c) => [
                'name' => trim($c['name']), 'system' => trim($c['system'] ?? '') ?: 'My complaints', 'ask' => trim($c['ask'] ?? '') ?: null,
                'say' => array_values(array_unique(array_map('trim', $c['say']))),
            ])->all(),
            'diagnosis_sets' => $once($data['diagnosis_sets'], 'diagnosis')->map(fn ($d) => [
                'diagnosis' => trim($d['diagnosis']), 'tests_advised' => $d['tests_advised'] ?? null, 'advice' => $d['advice'] ?? null,
                'medicines' => collect($d['medicines'] ?? [])->map(fn ($m) => collect($m)->only(['medicine', 'dose', 'frequency', 'timing', 'duration', 'instructions'])->all())->all(),
            ])->all(),
        ];
        $ownerId = $this->owner($request);
        $owner = $ownerId === $request->user()->id ? $request->user() : User::findOrFail($ownerId);
        // One text of a name for a part; the later one is kept.
        $lists['part_texts'] = array_key_exists('part_texts', $data)
            ? collect($data['part_texts'])->keyBy(fn ($t) => $t['part'].'|'.mb_strtolower(trim($t['name'])))->values()
                ->map(fn ($t) => ['part' => $t['part'], 'name' => trim($t['name']), 'text' => trim($t['text'])])->all()
            : array_values($owner->pad_lists['part_texts'] ?? []);
        $owner->update(['pad_lists' => $lists]);

        return response()->json(self::padLists($lists));
    }

    // ---- Visit pad sections ----

    public function savePadSections(Request $request): JsonResponse
    {
        $data = $request->validate([
            'hidden' => ['present', 'array'], 'hidden.*' => [Rule::in(self::PAD_SECTIONS)],
            'order' => ['sometimes', 'array'], 'order.*' => ['distinct', Rule::in(self::PAD_ORDER)],
        ]);
        $hidden = array_values(array_unique($data['hidden']));
        $ownerId = $this->owner($request);
        // Update the signed-in user's own record in place so the rest of this request sees the change.
        $owner = $ownerId === $request->user()->id ? $request->user() : User::findOrFail($ownerId);
        $owner->update(['pad_hidden_sections' => $hidden] + (isset($data['order']) ? ['pad_section_order' => self::padOrder($data['order'])] : []));

        return response()->json(['pad_hidden_sections' => $hidden, 'pad_section_order' => self::padOrder($owner->pad_section_order)]);
    }

    /**
     * Called when a visit is completed: remembers each line the doctor typed, and how each medicine was given.
     *
     * @param  array<int, array<string, mixed>>  $medicines
     */
    // ---- Medicines library: how this doctor usually gives each medicine ----

    public function storeMedicineDefault(Request $request): JsonResponse
    {
        $data = $this->medicineDefaultData($request);
        $default = MedicineDefault::firstOrNew(['doctor_id' => $this->owner($request), 'medicine' => $data['medicine']]);
        $default->fill($data)->save();

        return response()->json($default, 201);
    }

    public function updateMedicineDefault(Request $request, MedicineDefault $default): JsonResponse
    {
        $this->mine($request, $default->doctor_id);
        $default->update($this->medicineDefaultData($request));

        return response()->json($default);
    }

    public function destroyMedicineDefault(Request $request, MedicineDefault $default): JsonResponse
    {
        $this->mine($request, $default->doctor_id);
        $default->delete();

        return response()->json(null, 204);
    }

    /**
     * @return array<string, mixed>
     */
    private function medicineDefaultData(Request $request): array
    {
        return $request->validate([
            'medicine' => ['required', 'string', 'max:255'],
            'dose' => ['nullable', 'string', 'max:50'],
            'frequency' => ['nullable', 'string', 'max:50'],
            'timing' => ['nullable', 'string', 'max:30'],
            'duration' => ['nullable', 'string', 'max:50'],
            'instructions' => ['nullable', 'string', 'max:255'],
        ]);
    }

    /** The doctor's own frequency and timing lists, translations, and how the prescription is printed. */
    public function saveRxSettings(Request $request): JsonResponse
    {
        $data = $request->validate([
            'frequencies' => ['required', 'array', 'min:1', 'max:40'],
            'frequencies.*' => ['required', 'string', 'max:50', 'distinct'],
            'timings' => ['required', 'array', 'min:1', 'max:40'],
            'timings.*' => ['required', 'string', 'max:30', 'distinct'],
            'print_language' => ['required', Rule::in(['en', 'both', 'local'])],
            'translations' => ['present', 'array', 'max:300'],
            'translations.*.phrase' => ['required', 'string', 'max:255'],
            'translations.*.translation' => ['required', 'string', 'max:255'],
            'capitalize_name' => ['sometimes', 'boolean'],
            'print' => ['sometimes', 'array'],
            'print.letterhead' => ['sometimes', 'boolean'],
            'print.margin_top_mm' => ['sometimes', 'integer', 'between:0,150'],
            'print.margin_bottom_mm' => ['sometimes', 'integer', 'between:0,100'],
            'print.margin_side_mm' => ['sometimes', 'integer', 'between:0,50'],
            'print.font_size_pt' => ['sometimes', 'integer', 'between:8,16'],
            'print.show_mobile' => ['sometimes', 'boolean'],
            'print.show_patient_id' => ['sometimes', 'boolean'],
            'print.sections' => ['sometimes', 'array:'.implode(',', array_keys(User::RX_DEFAULTS['print']['sections']))],
            'print.sections.*' => ['boolean'],
            'print.columns' => ['sometimes', 'array:'.implode(',', array_keys(User::RX_DEFAULTS['print']['columns']))],
            'print.columns.*' => ['boolean'],
        ]);
        // Kept as a list of pairs so a phrase can contain any character.
        $data['translations'] = collect($data['translations'])->map(fn ($t) => ['phrase' => trim($t['phrase']), 'translation' => trim($t['translation'])])
            ->unique(fn ($t) => mb_strtolower($t['phrase']))->values()->all();

        $ownerId = $this->owner($request);
        $owner = $ownerId === $request->user()->id ? $request->user() : User::findOrFail($ownerId);
        // A save that leaves the print layout out keeps the layout already chosen.
        $current = $owner->rxSettings();
        $data['print'] = array_replace_recursive($current['print'], $data['print'] ?? []);
        $owner->update(['rx_settings' => array_merge($current, $data)]);

        return response()->json($owner->rxSettings());
    }

    /** Stores (or with no file, removes) the picture of the doctor's seal. */
    public function saveSeal(Request $request): JsonResponse
    {
        $ownerId = $this->owner($request);
        $request->validate(
            ['file' => ['nullable', 'file', 'max:300', 'mimes:png,jpg,jpeg']],
            ['file.max' => 'The seal picture must be 300 KB or smaller.', 'file.mimes' => 'Use a PNG or JPG picture of the seal.'],
        );
        $owner = User::findOrFail($ownerId);
        if ($owner->seal_path) {
            \Illuminate\Support\Facades\Storage::disk('local')->delete($owner->seal_path);
        }
        $owner->update(['seal_path' => $request->file('file')?->store('staff-seals', 'local')]);

        return response()->json(['has_seal' => filled($owner->seal_path)]);
    }

    public static function learn(int $doctorId, Consultation $consultation, array $medicines): void
    {
        foreach (['complaint' => $consultation->complaints, 'diagnosis' => $consultation->diagnosis, 'advice' => $consultation->advice] as $kind => $text) {
            // Only plain line breaks: a byte-wise \R also splits on the byte 0x85, which sits inside letters such as
            // Telugu 'అ', and cut them into broken text the library could no longer send.
            foreach (preg_split('/(?:\r\n|\r|\n)+/', (string) $text) ?: [] as $line) {
                $line = trim($line);
                if ($line === '' || mb_strlen($line) > 255) {
                    continue;
                }
                $phrase = RememberedPhrase::firstOrCreate(['doctor_id' => $doctorId, 'kind' => $kind, 'text' => $line]);
                $phrase->update(['uses' => $phrase->uses + 1, 'last_used_at' => now()]);
            }
        }

        foreach ($medicines as $row) {
            $name = trim((string) ($row['medicine'] ?? ''));
            if ($name === '') {
                continue;
            }
            $default = MedicineDefault::firstOrNew(['doctor_id' => $doctorId, 'medicine' => $name]);
            $default->fill(array_intersect_key($row, array_flip(['dose', 'frequency', 'timing', 'duration', 'instructions'])) + ['uses' => $default->uses + 1])->save();
        }
    }

    /**
     * @return array<string, array<int, mixed>>
     */
    private function medicineRules(string $key, string $presence): array
    {
        return [
            $key => [$presence, 'array', 'max:40'],
            "{$key}.*.medicine" => ['required', 'string', 'max:255'],
            "{$key}.*.dose" => ['nullable', 'string', 'max:50'],
            "{$key}.*.frequency" => ['nullable', 'string', 'max:50'],
            "{$key}.*.timing" => ['nullable', 'string', 'max:30'],
            "{$key}.*.duration" => ['nullable', 'string', 'max:50'],
            "{$key}.*.instructions" => ['nullable', 'string', 'max:255'],
        ];
    }

    /** Whose library this is: a doctor's own, or the doctor named by staff working on that doctor's visit. */
    private function owner(Request $request): int
    {
        $user = $request->user();
        abort_unless($user->allows('canConsult'), 403, 'You are not allowed to use the doctor library.');

        if ($user->role === Role::Doctor) {
            return $user->id;
        }

        $doctorId = (int) $request->input('doctor_id', $request->query('doctor_id', $user->id));
        abort_unless($doctorId === $user->id || User::whereKey($doctorId)->where('role', Role::Doctor->value)->exists(), 422, 'Choose a doctor.');

        return $doctorId;
    }

    private function mine(Request $request, int $doctorId): void
    {
        $user = $request->user();
        abort_unless($user->allows('canConsult') && ($user->role !== Role::Doctor || $user->id === $doctorId), 403, 'This belongs to another doctor.');
    }
}
