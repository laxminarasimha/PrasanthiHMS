<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\Appointment;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\LabOrder;
use App\Models\Patient;
use App\Support\PatientParticulars;
use App\Support\Referral;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;

class PatientController extends Controller
{
    public const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

    /**
     * The patients who are in the hospital or were here in the last few days: those with a visit, those admitted,
     * and those who had lab tests. The people a counter is most likely to be asked about, offered before anything
     * is typed. Those here now come first, then the most recent.
     */
    public function recent(): JsonResponse
    {
        $since = today()->subDays(2);
        $seen = [];
        // Each patient is listed once, by the latest thing that brought them in.
        $note = function (?int $patientId, string $at, string $why, bool $here = false) use (&$seen) {
            if ($patientId && (! isset($seen[$patientId]) || $here > $seen[$patientId]['here'] || ($here === $seen[$patientId]['here'] && $at > $seen[$patientId]['at']))) {
                $seen[$patientId] = ['at' => $at, 'why' => $why, 'here' => $here];
            }
        };

        Appointment::whereBetween('scheduled_at', [$since, now()->endOfDay()])->where('status', '!=', 'cancelled')->with('doctor:id,name')
            ->get(['id', 'patient_id', 'doctor_id', 'scheduled_at', 'status'])
            ->each(fn (Appointment $a) => $note(
                $a->patient_id, $a->scheduled_at->format('Y-m-d H:i'),
                ['booked' => 'Appointment', 'arrived' => 'Waiting', 'ongoing' => 'With the doctor', 'reviewed' => 'Seen'][$a->status].($a->doctor ? " · {$a->doctor->name}" : ''),
                $a->scheduled_at->isToday() && in_array($a->status, ['arrived', 'ongoing'], true),
            ));
        LabOrder::where('ordered_at', '>=', $since)->get(['id', 'patient_id', 'ordered_at', 'order_no'])
            ->each(fn (LabOrder $o) => $note($o->patient_id, $o->ordered_at->format('Y-m-d H:i'), "Lab tests · {$o->order_no}"));
        Admission::where('status', 'admitted')->with('bed:id,ward,bed_no,room')->get(['id', 'patient_id', 'bed_id', 'ipd_no', 'admitted_at'])
            ->each(fn (Admission $a) => $note($a->patient_id, $a->admitted_at->format('Y-m-d H:i'), "Admitted · {$a->ipd_no}".($a->bed ? ' · '.Bed::label($a->bed->ward, $a->bed->room, $a->bed->bed_no) : ''), true));

        $order = collect($seen)->sortBy([['here', 'desc'], ['at', 'desc']])->take(20);
        $patients = Patient::whereIn('id', $order->keys())->whereNull('merged_into_id')->get(['id', 'uhid', 'title', 'name', 'gender', 'date_of_birth', 'mobile'])->keyBy('id');

        return response()->json($order->filter(fn ($_, $id) => $patients->has($id))->map(fn (array $why, int $id) => $patients[$id]->toArray() + ['recent' => $why])->values());
    }

    /**
     * The whole patient list, for taking away as a file: who each patient is, how to reach them, when they
     * registered and how often they have come. Only for those allowed to export, and written in the activity log.
     */
    public function export(Request $request): JsonResponse
    {
        abort_unless($request->user()->allows('canExportData'), 403, 'You are not allowed to export to a file.');

        $visits = Appointment::where('status', '!=', 'cancelled')->where('scheduled_at', '<=', now())
            ->selectRaw('patient_id, count(*) as visits, max(scheduled_at) as last_visit')->groupBy('patient_id')->toBase()->get()->keyBy('patient_id');
        $rows = Patient::whereNull('merged_into_id')->where('is_temporary', false)->orderBy('id')
            ->get(['id', 'uhid', 'title', 'name', 'gender', 'date_of_birth', 'dob_estimated', 'mobile', 'mobile_alt', 'email', 'blood_group', 'address', 'city', 'pincode', 'referred_by', 'created_at'])
            ->map(fn (Patient $p) => [
                $p->uhid, $p->title, $p->name, ucfirst((string) $p->gender), $p->age_label === '—' ? '' : $p->age_label,
                $p->date_of_birth ? $p->date_of_birth->format('Y-m-d').($p->dob_estimated ? ' (from age)' : '') : '',
                $p->mobile, $p->mobile_alt, $p->email, $p->blood_group, $p->address, $p->city, $p->pincode, $p->referred_by,
                $p->created_at?->format('Y-m-d'), (int) ($visits[$p->id]->visits ?? 0),
                isset($visits[$p->id]) ? substr((string) $visits[$p->id]->last_visit, 0, 10) : '',
            ]);
        AuditLog::record('patients.exported', null, null, $rows->count().' patients, the whole list');

        return response()->json([
            'columns' => ['Patient ID', 'Title', 'Name', 'Sex', 'Age', 'Date of birth', 'Mobile', 'Other mobile', 'Email', 'Blood group', 'Address', 'City', 'PIN code', 'Referred by', 'Registered on', 'Visits', 'Last visit'],
            'rows' => $rows->values(),
        ]);
    }

    public function index(Request $request): JsonResponse
    {
        $patients = Patient::query()
            // A duplicate that was merged into another record is no longer offered anywhere.
            ->whereNull('merged_into_id')
            ->when($request->string('q')->trim()->value(), function ($query, $q) {
                // A name is found however it is typed: with or without "Mr" or "Dr", initials with
                // or without dots, the words in any order, extra spaces. Each word typed must appear
                // somewhere in the name.
                $words = collect(preg_split('/[\s.,]+/', $q))->map(fn ($word) => trim($word))->filter()
                    ->reject(fn ($word) => in_array(mb_strtolower($word), array_map('mb_strtolower', Patient::TITLES), true))->values();
                $like = fn (string $text) => str_replace(['%', '_'], ['\%', '\_'], $text);
                $digits = preg_replace('/\D/', '', $q);

                $query->where(function ($w) use ($q, $words, $like, $digits) {
                    if ($words->isNotEmpty()) {
                        $w->where(fn ($name) => $words->each(fn ($word) => $name->where('name', 'like', '%'.$like($word).'%')));
                    }
                    $w->orWhere(fn ($id) => Patient::idStarts($id, $like($q)))->orWhere('existing_id', $q);
                    // A phone number, even typed with spaces or +91 in front.
                    if (strlen($digits) >= 4) {
                        $tail = strlen($digits) > 10 ? substr($digits, -10) : $digits;
                        $w->orWhere('mobile', 'like', $tail.'%')->orWhere('mobile_alt', 'like', $tail.'%');
                    }
                });
            })
            // Exact match, for the "this number is already registered" check.
            ->when($request->string('mobile')->trim()->value(), fn ($query, $mobile) => $query
                ->where(fn ($w) => $w->where('mobile', $mobile)->orWhere('mobile_alt', $mobile)))
            // When each patient was last seen, for the patients list: a visit they came for, not one only booked.
            ->select('patients.*')
            ->addSelect(['last_visit_at' => Appointment::selectRaw('max(scheduled_at)')->whereColumn('patient_id', 'patients.id')
                ->whereIn('status', ['arrived', 'ongoing', 'reviewed'])])
            ->latest('id')
            ->paginate(20);

        return response()->json($patients);
    }

    /**
     * Books in someone with only a name and mobile number, for a phone booking or a rush at the desk.
     * The rest of the registration is filled in when they arrive.
     */
    public function storeTemporary(Request $request): JsonResponse
    {
        // A doctor may see someone who walked into the chamber before the desk has their number (the owner, 2026-12-02):
        // a name is enough then, and the front desk fills in the rest when it bills them. Anyone else gives the mobile.
        $needsMobile = ! $request->user()->allows('canConsult');
        $data = $request->validate([
            'name' => ['required', 'string', 'max:255'],
            'mobile' => [$needsMobile ? 'required' : 'nullable', 'string', 'regex:/^[0-9]{10}$/'],
        ], ['mobile.regex' => 'Enter a 10-digit mobile number.']);
        $data['mobile'] = $data['mobile'] ?? '';

        $patient = Patient::create($data + [
            'gender' => 'other', 'is_temporary' => true, 'dob_estimated' => false,
            'branch_id' => $request->user()->branch_id, 'created_by' => $request->user()->id,
        ]);

        return response()->json($patient->refresh(), 201);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $this->validated($request);
        $data['branch_id'] = $request->user()->branch_id;
        $data['created_by'] = $request->user()->id;

        $patient = Patient::create($data)->refresh();
        AuditLog::record('patient.registered', $patient->id, $patient);

        return response()->json($patient, 201);
    }

    public function show(Patient $patient): JsonResponse
    {
        return response()->json($patient);
    }

    public function update(Request $request, Patient $patient): JsonResponse
    {
        // Completing the registration makes a temporary patient a full one.
        $labels = Patient::LABELS;
        $before = $patient->only(array_keys($labels));
        $patient->update($this->validated($request, $patient) + ['is_temporary' => false]);
        if ($summary = AuditLog::changed($labels, array_map(fn ($v) => $v instanceof \DateTimeInterface ? $v->format('Y-m-d') : $v, $before), array_map(fn ($v) => $v instanceof \DateTimeInterface ? $v->format('Y-m-d') : $v, $patient->only(array_keys($labels))))) {
            AuditLog::record('patient.updated', $patient->id, $patient, $summary);
        }

        return response()->json($patient);
    }

    /**
     * Staff give either a date of birth or an age; an age is turned into an estimated birth date.
     *
     * @return array<string, mixed>
     */
    private function validated(Request $request, ?Patient $patient = null): array
    {
        // The address and the booklet's details have the rules the IPD case fills them in by (PatientParticulars).
        $data = $request->validate([
            'title' => ['nullable', Rule::in(Patient::TITLES)],
            'name' => ['required', 'string', 'max:255'],
            'gender' => ['required', Rule::in(['male', 'female', 'other'])],
            'date_of_birth' => ['nullable', 'required_without:age', 'date', 'before_or_equal:today'],
            'age' => ['nullable', 'required_without:date_of_birth', 'integer', 'min:0', 'max:130'],
            // For babies the age is given in days, weeks or months.
            'age_unit' => ['nullable', Rule::in(['years', 'months', 'weeks', 'days'])],
            'mobile' => ['required', 'string', 'regex:/^[0-9]{10}$/'],
            'mobile_alt' => ['nullable', 'string', 'regex:/^[0-9]{10}$/'],
            'email' => ['nullable', 'email', 'max:255'],
            'blood_group' => ['nullable', Rule::in(self::BLOOD_GROUPS)],
            'allergies' => ['nullable', 'string', 'max:1000'],
            'preferred_language' => ['nullable', 'string', 'max:30'],
            'referred_by' => ['nullable', 'string', 'max:255'],
            'channel' => ['nullable', 'string', 'max:50'],
            'tag' => ['nullable', 'string', 'max:50'],
            'existing_id' => ['nullable', 'string', 'max:50'],
        ] + PatientParticulars::rules(), [
            'mobile.regex' => 'Enter a 10-digit mobile number.',
            'mobile_alt.regex' => 'Enter a 10-digit mobile number.',
            'date_of_birth.required_without' => 'Enter an age or a date of birth.',
            'age.required_without' => 'Enter an age or a date of birth.',
        ] + PatientParticulars::MESSAGES);
        PatientParticulars::relationNeedsName($data, $patient);
        // A name on the hospital's list of referring doctors is saved in the list's spelling and tied to it.
        $data = array_merge($data, Referral::fields($data['referred_by'] ?? null));

        if (empty($data['date_of_birth'])) {
            $age = (int) $data['age'];
            $born = match ($data['age_unit'] ?? 'years') {
                'days' => now()->subDays($age),
                'weeks' => now()->subWeeks($age),
                'months' => now()->subMonthsNoOverflow($age),
                default => now()->subYears($age),
            };
            $data['date_of_birth'] = $born->toDateString();
            $data['dob_estimated'] = true;
            // Saved again with the age it already shows: the birth date first worked out stays, so the patient does
            // not get younger with each save of the form.
            if ($patient?->dob_estimated && $patient->date_of_birth && Patient::ageLabelOf($born) === $patient->age_label) {
                $data['date_of_birth'] = $patient->date_of_birth->toDateString();
            }
        } else {
            $data['dob_estimated'] = false;
        }
        unset($data['age'], $data['age_unit']);

        return $data;
    }
}
