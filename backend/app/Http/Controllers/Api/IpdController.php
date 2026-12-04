<?php

namespace App\Http\Controllers\Api;

use App\Enums\Role;
use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionBill;
use App\Models\AdmissionCharge;
use App\Models\AdmissionPayment;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Bill;
use App\Models\Consultation;
use App\Models\IpdBillTemplate;
use App\Models\IpdService;
use App\Models\LabOrderItem;
use App\Models\Payment;
use App\Models\PharmacySale;
use App\Models\Setting;
use App\Models\Patient;
use App\Models\PatientDocument;
use App\Support\AdmissionPapers;
use App\Support\AdmitAdvice;
use App\Support\BedCharges;
use App\Support\BillOnIpd;
use App\Support\ConsentWording;
use App\Support\DoseSlots;
use App\Support\EarlierDay;
use App\Support\IpdBillOrder;
use App\Support\PatientParticulars;
use App\Support\PharmacyOnIpd;
use App\Support\PhoneNotice;
use App\Support\StayLabOrders;
use App\Support\WardNursing;
use Illuminate\Database\Eloquent\Collection as EloquentCollection;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class IpdController extends Controller
{
    private const LIST_WITH = ['patient:id,uhid,title,name,gender,date_of_birth,mobile', 'doctor:id,name', 'bed:id,ward,bed_no,room', 'payer:id,name'];

    /** The case's own details, as a change to them is named in the activity log. Only the names: never an Aadhaar number itself. */
    private const CASE_LABELS = [
        'doctor_id' => 'Doctor', 'bed_id' => 'Bed', 'payer_id' => 'Bill to', 'reason' => 'Reason for admission', 'discount' => 'Discount',
        'aadhaar_no' => 'Aadhaar number', 'gst_no' => 'GST number', 'auto_bed_charge' => 'Daily bed charge', 'is_day_care' => 'Day care', 'discharge_summary' => 'Discharge summary',
    ];

    /** A move from a bed board read before another screen moved the patient. */
    private const MOVED_ELSEWHERE = 'This patient was moved to another bed on another screen a moment ago. Look at the beds again.';

    // ---- Beds ----

    public function beds(): JsonResponse
    {
        return response()->json(
            Bed::with(['currentAdmission:id,bed_id,ipd_no,patient_id,admitted_at', 'currentAdmission.patient:id,title,name,uhid'])
                ->orderBy('ward')->orderByRaw('LENGTH(bed_no)')->orderBy('bed_no')
                ->get()
        );
    }

    public function storeBed(Request $request): JsonResponse
    {
        $data = $this->bedData($request);

        return response()->json(Bed::create($data + ['branch_id' => $request->user()->branch_id]), 201);
    }

    /**
     * Changes a bed in Setup. When the bed is given a room, the patient lying in it now has that room written on their
     * bed history, if none was recorded when they came into the bed (it had no room then), so their admission pages
     * print it. A room already recorded there stays as it was, and so does every bed a patient has left.
     */
    public function updateBed(Request $request, Bed $bed): JsonResponse
    {
        $data = $this->bedData($request, $bed);

        if (($data['is_active'] ?? true) === false && $bed->currentAdmission()->exists()) {
            throw ValidationException::withMessages(['is_active' => 'This bed is occupied. Discharge or move the patient first.']);
        }

        // A room typed here is the bed's room from now on. The bed history keeps what was recorded when each patient moved
        // in; the admission pages fall back to the bed's own room for a stay still in the bed it started in.
        $bed->update($data);

        return response()->json($bed);
    }

    /**
     * Removes a bed set up by mistake. Only a bed no patient has ever been in: a bed with past stays is named on those
     * patients' cases and bills, so it stays and can only be switched off ("In use" unticked).
     */
    public function destroyBed(Bed $bed): JsonResponse
    {
        if (Admission::where('bed_id', $bed->id)->exists() || AdmissionBed::where('bed_id', $bed->id)->exists()) {
            throw ValidationException::withMessages(['_' => 'Patients have stayed in this bed, so it is kept for their records. Untick "In use" to stop offering it.']);
        }

        $bed->delete();
        AuditLog::record('ipd.bed_deleted', null, null, "Bed deleted: {$bed->ward} {$bed->bed_no}");

        return response()->json(null, 204);
    }

    /**
     * @return array<string, mixed>
     */
    private function bedData(Request $request, ?Bed $bed = null): array
    {
        return $request->validate([
            'ward' => ['required', 'string', 'max:255'],
            'bed_no' => [
                'required', 'string', 'max:20',
                Rule::unique('beds')->where('branch_id', $request->user()->branch_id)->where('ward', $request->input('ward'))->ignore($bed),
            ],
            // Several beds may share a room; an open ward has none. Left out, it stays as it is.
            'room' => ['sometimes', 'nullable', 'string', 'max:30'],
            'daily_charge' => ['nullable', 'numeric', 'min:0'],
            // For a ward bed also used for day care: what a day-care stay is charged instead. Empty: the usual rate.
            'day_care_charge' => ['nullable', 'numeric', 'min:0'],
            'is_active' => ['sometimes', 'boolean'],
        ], ['bed_no.unique' => 'This ward already has a bed with that number.']) + ['daily_charge' => 0];
    }

    // ---- IPD services (price list) ----

    // ---- Medicine rounds ----

    /** When the wards give once, twice, three and four times a day medicines. */
    public function roundTimes(): JsonResponse
    {
        return response()->json(Setting::group('ipd_rounds', Setting::ROUND_DEFAULTS));
    }

    public function saveRoundTimes(Request $request): JsonResponse
    {
        $data = $request->validate([
            'od' => ['required', 'array', 'size:1'],
            'bd' => ['required', 'array', 'size:2'],
            'tds' => ['required', 'array', 'size:3'],
            'qid' => ['required', 'array', 'size:4'],
            'od.*' => ['date_format:H:i'],
            'bd.*' => ['date_format:H:i', 'distinct'],
            'tds.*' => ['date_format:H:i', 'distinct'],
            'qid.*' => ['date_format:H:i', 'distinct'],
        ], ['*.*.distinct' => 'Two rounds cannot be at the same time.', '*.*.date_format' => 'Give each round a time.']);

        Setting::updateOrCreate(['key' => 'ipd_rounds'], ['value' => $data]);

        return $this->roundTimes();
    }

    public function services(Request $request): JsonResponse
    {
        return response()->json(
            IpdService::when(! $request->boolean('all'), fn ($q) => $q->where('is_active', true))->orderBy('category')->orderBy('name')->get()
        );
    }

    public function storeService(Request $request): JsonResponse
    {
        return response()->json(IpdService::create($this->serviceData($request)), 201);
    }

    public function updateService(Request $request, IpdService $service): JsonResponse
    {
        $service->update($this->serviceData($request));

        return response()->json($service);
    }

    /**
     * @return array<string, mixed>
     */
    private function serviceData(Request $request): array
    {
        return $request->validate([
            'name' => ['required', 'string', 'max:255'],
            'category' => ['nullable', 'string', 'max:255'],
            'price' => ['required', 'numeric', 'min:0'],
            'is_active' => ['sometimes', 'boolean'],
        ]);
    }

    // ---- Admissions ----

    public function admissions(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'status' => ['nullable', Rule::in(['admitted', 'all', ...Admission::CLOSED_STATUSES])],
            'from' => ['nullable', 'date'],
            'to' => ['nullable', 'date'],
            // Cases that ended on or after this day, whenever the patient came in.
            'left_from' => ['nullable', 'date'],
            'q' => ['nullable', 'string', 'max:100'],
        ]);
        $status = $filters['status'] ?? 'admitted';
        // So the amounts on the list include today's bed charges without each case having to be opened.
        BedCharges::sweep();
        $term = trim((string) ($filters['q'] ?? ''));

        return response()->json($this->withFallRisk(
            Admission::query()
                ->when($status !== 'all', fn ($q) => $q->where('status', $status))
                // Patients still in a bed always show, whenever they came in.
                ->when($status !== 'admitted' && ($filters['from'] ?? null), fn ($q) => $q->whereDate('admitted_at', '>=', $filters['from']))
                ->when($status !== 'admitted' && ($filters['to'] ?? null), fn ($q) => $q->whereDate('admitted_at', '<=', $filters['to']))
                ->when($filters['left_from'] ?? null, fn ($q) => $q->where('status', '!=', 'admitted')->whereDate('discharged_at', '>=', $filters['left_from']))
                ->when($term !== '', fn ($q) => $q->where(fn ($w) => $w->where('ipd_no', 'like', "{$term}%")
                    ->orWhereHas('patient', fn ($p) => $p->where('name', 'like', "%{$term}%")
                        ->orWhere('mobile', 'like', "{$term}%")
                        ->orWhere(fn ($id) => Patient::idStarts($id, $term)))))
                ->with(self::LIST_WITH)
                // Patients still in a bed first; those who have left below them. Newest first within each.
                ->orderByRaw("CASE WHEN status = 'admitted' THEN 0 ELSE 1 END")
                ->latest('admitted_at')->latest('id')
                ->limit(300)
                ->get()
        ));
    }

    /**
     * Each case's latest fall-risk score, for the High pill on the bed board and the list: one query of its own, guarded,
     * so a database not given the scores yet loses only the pill, never the list.
     *
     * @param  EloquentCollection<int, Admission>  $cases
     * @return EloquentCollection<int, Admission>
     */
    private function withFallRisk(EloquentCollection $cases): EloquentCollection
    {
        $risks = $cases->isEmpty() ? [] : DoseSlots::safely(fn () => WardNursing::latestScores($cases->pluck('id')->map(fn ($id) => (int) $id)->all()), null);
        if ($risks !== null) {
            $cases->each(fn (Admission $a) => $a->setAttribute('fall_risk', WardNursing::riskOut($risks[$a->id] ?? null)));
        }

        return $cases;
    }

    /** Whether each day's bed charge is added to the bill by the app, and since when. */
    public function bedCharging(): JsonResponse
    {
        return response()->json(BedCharges::settings());
    }

    public function saveBedCharging(Request $request): JsonResponse
    {
        $data = $request->validate(['auto' => ['required', 'boolean']]);
        $now = BedCharges::settings();
        if ($data['auto'] !== $now['auto']) {
            // Days of stay that had already begun when it is switched on were left to the staff, and stay that way.
            // Admission times are entered to the minute, so the switch-on is counted from the start of its minute.
            Setting::updateOrCreate(['key' => BedCharges::SETTING], ['value' => ['auto' => $data['auto'], 'from' => $data['auto'] ? now()->startOfMinute()->format('Y-m-d H:i:s') : null]]);
            AuditLog::record('ipd.bed_charging', null, null, $data['auto'] ? 'Automatic bed charges switched on' : 'Automatic bed charges switched off');
            BedCharges::sweep(true);
        }

        return response()->json(BedCharges::settings());
    }

    /**
     * Admits a patient. With the declaration answered (how the bill will be paid), its paper is issued with the
     * admission, dated at the admission time. Who pays the bill ("Bill to") is never set from it. The doctor of the
     * case is told on their phone, unless they admitted the patient themself.
     */
    public function admit(Request $request): JsonResponse
    {
        $data = $request->validate($this->detailRules() + [
            'patient_id' => ['required', 'exists:patients,id'],
            'admitted_at' => ['required', 'date', 'before_or_equal:now'],
            'is_day_care' => ['sometimes', 'boolean'],
            'consultation_id' => ['nullable', 'integer', 'exists:consultations,id'],
            // A medico-legal case: asked on the admit screen. Not answered stays empty, never "no".
            'is_mlc' => ['nullable', 'boolean'],
        ] + AdmissionPapers::declarationRules('declaration.', true), AdmissionPapers::messages('declaration.'));
        $answers = $data['declaration'] ?? null;
        unset($data['declaration']);
        // Referred by is kept in the referring doctors' list spelling; the patient's own is only offered on the screen.
        $data = self::bedAsNumber(AdmissionPapers::stayFields($data + ['referred_by' => null]));
        if ($answers) {
            // Telugu is refused until the hospital has entered its wording.
            ConsentWording::texts('declaration', $answers['language'] ?? 'en', 'declaration.');
        }

        if (Admission::where('patient_id', $data['patient_id'])->where('status', 'admitted')->exists()) {
            throw ValidationException::withMessages(['patient_id' => 'This patient is already admitted.']);
        }
        // The visit this admission was advised at. Admitted through the plain form, the waiting advice is found by itself.
        if (! empty($data['consultation_id'])) {
            if ((int) Consultation::whereKey($data['consultation_id'])->value('patient_id') !== (int) $data['patient_id']) {
                throw ValidationException::withMessages(['patient_id' => 'That advice was for a different patient.']);
            }
        } else {
            $data['consultation_id'] = AdmitAdvice::for((int) $data['patient_id'])?->id;
        }

        $user = $request->user();
        $admission = DB::transaction(function () use ($data, $user, $answers) {
            $this->claimBed($data['bed_id'] ?? null);

            $admission = Admission::create($data + ['branch_id' => $user->branch_id, 'created_by' => $user->id]);
            BedCharges::moveTo($admission, $admission->bed_id, $admission->admitted_at, $user->id);
            // Written first, so the record reads in the order things happened. It stands for the usual "Admitted a patient" line.
            AuditLog::record('ipd.admitted', $admission->patient_id, $admission, $this->admittedSummary($admission), $user);
            if ($answers) {
                AdmissionPapers::issue($admission, 'declaration', $answers, $user, $answers['language'] ?? 'en', $admission->admitted_at->toDateString(), $admission->admitted_at);
            }

            return $admission;
        });
        PhoneNotice::admittedUnder($admission, $user);

        return response()->json($this->present($admission), 201);
    }

    /** "IPD IP00012: admitted under Dr Rao · General Ward · Bed 3 · MLC: no". */
    private function admittedSummary(Admission $admission): string
    {
        $bed = $admission->bed;
        $mlc = $admission->is_mlc === null ? 'not marked' : ($admission->is_mlc ? 'yes' : 'no');

        return "IPD {$admission->ipd_no}: admitted under ".($admission->doctor?->name ?? 'no doctor')
            .' · '.($bed ? Bed::label($bed->ward, $bed->room, $bed->bed_no) : 'no bed yet').' · MLC: '.$mlc;
    }

    /** Admission advised by a doctor on the visit pad and not acted on yet. A doctor is shown their own. */
    public function advised(Request $request): JsonResponse
    {
        $user = $request->user();

        return response()->json(AdmitAdvice::waiting($user->role === Role::Doctor ? $user->id : null)->map(fn (Consultation $c) => [
            'id' => $c->id,
            'appointment_id' => $c->appointment_id,
            'advised_at' => $c->admit_advised_at->format('Y-m-d H:i'),
            'reason' => $c->admit_reason,
            'patient' => $c->patient,
            'doctor' => $c->doctor,
        ]));
    }

    /** The patient is not coming in after all: the advice stops being chased. What the doctor wrote stays on the visit. */
    public function adviceNotComing(Request $request, Consultation $consultation): JsonResponse
    {
        abort_unless($consultation->admit_advised_at, 422, 'Admission was not advised at this visit.');
        if (! $consultation->admit_closed_at) {
            $consultation->forceFill(['admit_closed_at' => now()])->save();
            AuditLog::record('ipd.advice_closed', $consultation->patient_id, $consultation, 'Admission was advised; marked as not coming');
        }

        return response()->json(null, 204);
    }

    public function show(Request $request, Admission $admission): JsonResponse
    {
        $case = $this->present($admission);
        // The print of the bills asks for each pharmacy bill on the case in full, to print it as a bill of its own.
        if ($request->boolean('pharmacy_bills')) {
            $case->setAttribute('pharmacy_bills', PharmacyOnIpd::bills($case->charges));
        }
        // ... and the order the final bill's lines are kept in for every bill, so it comes with the case in one call.
        if ($request->boolean('bill_order')) {
            $case->setAttribute('bill_order', IpdBillOrder::kept());
        }

        return response()->json($case);
    }

    /**
     * Edits the case details, moves the patient to another bed, or sets the discount. The MLC mark and the payment
     * declaration are not changed here: each has its own step, with its reason.
     */
    public function update(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate(array_map(fn ($rules) => array_merge(['sometimes'], $rules), $this->detailRules()) + [
            'discount' => ['sometimes', 'numeric', 'min:0'],
            'discharge_summary' => ['sometimes', 'nullable', 'string', 'max:20000'],
            'aadhaar_no' => ['sometimes', 'nullable', 'regex:/^[0-9]{12}$/'],
            'gst_no' => ['sometimes', 'nullable', 'string', 'max:20'],
            'auto_bed_charge' => ['sometimes', 'boolean'],
            'is_day_care' => ['sometimes', 'boolean'],
            // The bed the screen showed the patient in, sent with a move made on the bed board (empty: no bed). Not saved:
            // the move is refused when the patient is no longer there, moved on another screen after the board was read.
            'bed_from' => ['sometimes', 'nullable', 'integer'],
        ], [
            'aadhaar_no.regex' => 'An Aadhaar number has 12 digits.',
            // A bed switched off in Setup (or removed) after the screen was read.
            'bed_id.exists' => 'That bed has been switched off in Setup, so no one can be moved into it. Look at the beds again.',
        ]);
        $seenIn = array_key_exists('bed_from', $data) ? ['bed' => $data['bed_from']] : null;
        unset($data['bed_from']);
        $data = self::bedAsNumber(AdmissionPapers::stayFields($data));
        $labels = self::CASE_LABELS + AdmissionPapers::STAY_LABELS;
        $facts = fn (Admission $case) => $case->only(array_keys(self::CASE_LABELS)) + AdmissionPapers::stayFacts($case);
        // What this request changes: the values that differ from the case as it was when the request came. A value sent as
        // it already was is not written, so it never undoes what another screen saved a moment before (a bed move above all).
        $changes = array_intersect_key($data, (clone $admission)->fill($data)->getDirty());

        [$case, $before] = DB::transaction(function () use ($data, $changes, $admission, $request, $facts, $seenIn) {
            // The case is held and read again before anything else is read (see Admission::hold), so a discount is weighed
            // against the charges as they stand, and a discharge saved in the meantime is seen.
            $case = Admission::hold($admission->id);
            if ($seenIn !== null && (int) $case->bed_id !== (int) $seenIn['bed']) {
                throw ValidationException::withMessages(['bed_id' => self::MOVED_ELSEWHERE]);
            }
            $before = $facts($case);
            if (isset($data['discount'])) {
                $this->refuseIfBillApproved($case);
                if ($data['discount'] > $case->total) {
                    throw ValidationException::withMessages(['discount' => 'The discount cannot be more than the total charges.']);
                }
            }

            // A move to a bed other than the one the patient was in when the request came. Whether the case is still open
            // is judged on the held case below, never on the copy the request found: a bed board read before a discharge
            // elsewhere must not write a bed onto the closed case.
            $moving = array_key_exists('bed_id', $data) && $data['bed_id'] !== $admission->bed_id;
            if ($moving) {
                // The new bed is claimed next, before anything else is read: who is in the bed, the bed history and the
                // totals are then read as of now (see claimBed). Then what is owed for the old bed so far is settled.
                if ($case->status !== 'admitted') {
                    throw ValidationException::withMessages(['bed_id' => 'This case has just been closed. Reopen it to change the bed.']);
                }
                $this->claimBed($data['bed_id']);
                BedCharges::bringUpToDate($case);
            }
            if (array_key_exists('auto_bed_charge', $changes) || array_key_exists('is_day_care', $changes)) {
                // Days up to now are dealt with under the old choice; the new one applies from the next day of stay.
                BedCharges::bringUpToDate($case);
            }
            $case->update($changes);
            if ($moving) {
                BedCharges::moveTo($case, $case->bed_id, now(), $request->user()->id);
            }

            return [$case, $before];
        });
        $admission = $case;
        // Only what changed is named; a save that changed nothing is left to the usual line.
        if ($summary = AuditLog::changed($labels, $before, $facts($admission))) {
            AuditLog::record('ipd.updated', $admission->patient_id, $admission, "IPD {$admission->ipd_no}: {$summary}");
        }

        return response()->json($this->present($admission));
    }

    /**
     * Two admitted patients change beds with each other: one dropped on the other on the bed board. Both cases are held
     * first, the lower number first, so two swaps sent at once never each wait for the other; then the two beds, in the
     * same order. The days of stay begun so far are charged for the beds the patients were in, and both moves are saved
     * at the same moment. Refused when either patient was moved or has left since the board was read, and when either
     * bed has been switched off in Setup (a patient may leave such a bed but no one is put into it).
     */
    public function swapBed(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'with' => ['required', 'integer'],
            // The beds the board showed the two patients in.
            'bed_from' => ['required', 'integer'],
            'with_bed_from' => ['required', 'integer'],
        ]);
        $otherId = (int) $data['with'];
        if ($otherId === $admission->id) {
            throw ValidationException::withMessages(['with' => 'Drop the patient on another patient’s bed to swap them.']);
        }
        $user = $request->user();

        [$one, $two, $beds] = DB::transaction(function () use ($admission, $otherId, $data, $user) {
            $ids = [$admission->id, $otherId];
            sort($ids);
            $held = [];
            foreach ($ids as $id) {
                $held[$id] = Admission::hold($id);
            }
            $one = $held[$admission->id];
            $two = $held[$otherId];
            foreach ([$one, $two] as $case) {
                if ($case->status !== 'admitted') {
                    throw ValidationException::withMessages(['with' => "IPD {$case->ipd_no} has just been closed. Look at the beds again."]);
                }
            }
            if ((int) $one->bed_id !== (int) $data['bed_from'] || (int) $two->bed_id !== (int) $data['with_bed_from']) {
                throw ValidationException::withMessages(['with' => 'One of these patients was moved to another bed on another screen a moment ago. Look at the beds again.']);
            }
            $beds = Bed::whereIn('id', [$one->bed_id, $two->bed_id])->orderBy('id')->lockForUpdate()->get()->keyBy('id');
            foreach ($beds as $bed) {
                if (! $bed->is_active) {
                    throw ValidationException::withMessages(['with' => Bed::label($bed->ward, $bed->room, $bed->bed_no).' is switched off in Setup, so no one can be moved into it.']);
                }
            }

            $first = (int) $one->bed_id;
            $second = (int) $two->bed_id;
            // What each owes for the bed they were in is settled before either moves.
            BedCharges::bringUpToDate($one);
            BedCharges::bringUpToDate($two);
            $at = now();
            $one->update(['bed_id' => $second]);
            $two->update(['bed_id' => $first]);
            BedCharges::moveTo($one, $second, $at, $user->id);
            BedCharges::moveTo($two, $first, $at, $user->id);

            return [$one, $two, $beds];
        });

        $label = fn (int $id) => ($bed = $beds->get($id)) ? Bed::label($bed->ward, $bed->room, $bed->bed_no) : "bed {$id}";
        foreach ([[$one, $two], [$two, $one]] as [$case, $other]) {
            AuditLog::record('ipd.bed_swapped', $case->patient_id, $case, "IPD {$case->ipd_no}: bed swapped with IPD {$other->ipd_no}, from {$label((int) $other->bed_id)} to {$label((int) $case->bed_id)}", $user);
        }

        return response()->json(collect([$one, $two])->map(fn (Admission $case) => ['id' => $case->id, 'ipd_no' => $case->ipd_no, 'bed_id' => $case->bed_id])->all());
    }

    public function addCharge(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'ipd_service_id' => ['nullable', 'exists:ipd_services,id'],
            'description' => ['required_without:ipd_service_id', 'nullable', 'string', 'max:255'],
            'category' => ['nullable', 'string', 'max:255'],
            'charged_on' => ['required', 'date', 'before_or_equal:today'],
            'quantity' => ['required', 'numeric', 'gt:0', 'max:9999'],
            'unit_price' => ['required', 'numeric', 'min:0'],
            'discount' => ['nullable', 'numeric', 'min:0'],
            'remarks' => ['nullable', 'string', 'max:255'],
        ], ['description.required_without' => 'Choose a service or describe the charge.']);

        $admission = DB::transaction(function () use ($data, $admission, $request) {
            // The case as it is now, held until the charge is saved (see Admission::hold).
            $admission = Admission::hold($admission->id);
            $this->refuseIfBillApproved($admission);
            $discount = round((float) ($data['discount'] ?? 0), 2);
            if ($discount > $data['quantity'] * $data['unit_price']) {
                throw ValidationException::withMessages(['discount' => 'The discount cannot be more than the charge.']);
            }

            $service = IpdService::find($data['ipd_service_id'] ?? null);

            $admission->charges()->create([
                'ipd_service_id' => $service?->id,
                'description' => ($data['description'] ?? null) ?: $service->name,
                'category' => ($data['category'] ?? null) ?: $service?->category,
                'charged_on' => $data['charged_on'],
                'quantity' => $data['quantity'],
                'unit_price' => $data['unit_price'],
                'discount' => $discount,
                'amount' => round($data['quantity'] * $data['unit_price'] - $discount, 2),
                'remarks' => $data['remarks'] ?? null,
                'created_by' => $request->user()->id,
            ]);
            $admission->recalculate();

            return $admission;
        });

        return response()->json($this->present($admission), 201);
    }

    /** Corrects a charge already on the bill: its date, quantity, rate, discount or remarks. */
    public function updateCharge(Request $request, Admission $admission, AdmissionCharge $charge): JsonResponse
    {
        abort_unless($charge->admission_id === $admission->id, 404);

        $admission = DB::transaction(function () use ($request, $admission, $charge) {
            // The case as it is now, held until this is saved (see Admission::hold), and the line as it is now.
            $admission = Admission::hold($admission->id);
            $charge = AdmissionCharge::whereKey($charge->id)->firstOrFail();
            $this->refuseIfBillApproved($admission);
            $this->refuseIfBilled($charge);
            // A bed charge the app added can be corrected like any other line; a line that stands for another bill cannot.
            if ($charge->source_type && $charge->source_type !== 'bed') {
                throw ValidationException::withMessages(['charge' => 'This line stands for another bill. Remove it here and change that bill instead.']);
            }

            $data = $request->validate([
                'charged_on' => ['required', 'date', 'before_or_equal:today'],
                'quantity' => ['required', 'numeric', 'gt:0', 'max:9999'],
                'unit_price' => ['required', 'numeric', 'min:0'],
                'discount' => ['nullable', 'numeric', 'min:0'],
                'remarks' => ['nullable', 'string', 'max:255'],
            ]);
            $discount = round((float) ($data['discount'] ?? 0), 2);
            $amount = round($data['quantity'] * $data['unit_price'] - $discount, 2);
            if ($amount < 0) {
                throw ValidationException::withMessages(['discount' => 'The discount cannot be more than the charge.']);
            }
            if ($admission->total - $charge->amount + $amount < $admission->discount) {
                throw ValidationException::withMessages(['charge' => 'Reduce the bill discount first; it would be more than the charges.']);
            }

            $charge->update(['charged_on' => $data['charged_on'], 'quantity' => $data['quantity'], 'unit_price' => $data['unit_price'], 'discount' => $discount, 'amount' => $amount, 'remarks' => $data['remarks'] ?? null]);
            $admission->recalculate();

            return $admission;
        });

        return response()->json($this->present($admission));
    }

    public function removeCharge(Request $request, Admission $admission, AdmissionCharge $charge): JsonResponse
    {
        abort_unless($charge->admission_id === $admission->id, 404);

        $admission = DB::transaction(function () use ($request, $admission, $charge) {
            // The case as it is now, held until this is saved (see Admission::hold), and the line as it is now: one removed a
            // moment ago on another screen is not removed again.
            $admission = Admission::hold($admission->id);
            // The bill the line stands for is held next, before anything is read, so what is handed back to it is counted
            // with whatever was taken or given back on it at the counter a moment ago.
            if (in_array($charge->source_type, ['bill', 'pharmacy'], true)) {
                ($charge->source_type === 'bill' ? Bill::query() : PharmacySale::query())->whereKey($charge->source_id)->lockForUpdate()->first();
            }
            $charge = AdmissionCharge::whereKey($charge->id)->firstOrFail();
            $this->refuseIfBillApproved($admission);
            $this->refuseIfBilled($charge);
            if ($charge->source_type === 'pharmacy_return') {
                throw ValidationException::withMessages(['charge' => 'This line is for medicines taken back at the pharmacy. It goes when the pharmacy bill itself is removed from this IPD bill.']);
            }

            // Medicines taken back since the pharmacy bill was moved here came off as lines of their own; they leave with it.
            $credits = $charge->source_type === 'pharmacy'
                ? AdmissionCharge::where('admission_id', $admission->id)->where('source_type', 'pharmacy_return')->where('source_id', $charge->source_id)->get()
                : collect();
            $credits->each(fn (AdmissionCharge $credit) => $this->refuseIfBilled($credit));
            $net = round($charge->amount + $credits->sum('amount'), 2);

            if ($admission->total - $net < $admission->discount) {
                throw ValidationException::withMessages(['charge' => 'Reduce the discount first; it would be more than the remaining charges.']);
            }

            // A charge that stood for another bill hands the amount back to that bill.
            if ($charge->source_type === 'bill' && ($bill = Bill::find($charge->source_id))) {
                $bill->payments()->where('mode', 'ipd')->where('reference', "IPD charge {$charge->id}")->delete();
                $bill->recalculate();
            }
            if ($charge->source_type === 'pharmacy' && ($sale = PharmacySale::find($charge->source_id))) {
                $sale->update(['ipd_transfer' => max(0, round($sale->ipd_transfer - $net, 2))]);
            }
            foreach ($credits as $credit) {
                $credit->update(['deleted_by' => $request->user()->id]);
                $credit->delete();
            }

            // Kept on record as a deleted line, with who removed it.
            $charge->update(['deleted_by' => $request->user()->id]);
            $charge->delete();
            $admission->recalculate();

            return $admission;
        });

        return response()->json($this->present($admission));
    }

    /** The patient's unpaid front desk, lab and pharmacy bills raised since they were admitted. */
    public function outstanding(Admission $admission): JsonResponse
    {
        return response()->json($this->outstandingFor($admission));
    }

    /**
     * Moves the unpaid amount of another bill onto this IPD bill. The other bill is marked
     * as settled through IPD so the money is not asked for twice.
     */
    public function transfer(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'type' => ['required', Rule::in(['bill', 'pharmacy'])],
            'id' => ['required', 'integer'],
        ]);

        $admission = DB::transaction(function () use ($data, $admission, $request) {
            // Held until this is saved (see Admission::hold), so the same bill sent twice (a double click) is moved once:
            // the second finds nothing left to move.
            $admission = Admission::hold($admission->id);
            // The bill being moved is held next, before anything is read: money taken on it at the counter a moment ago is
            // then counted, so only what is still owed comes onto the IPD bill and the bill's own totals stay right.
            ($data['type'] === 'bill' ? Bill::query() : PharmacySale::query())->whereKey($data['id'])->lockForUpdate()->first();
            $this->refuseIfBillApproved($admission);
            $entry = collect($this->outstandingFor($admission))->first(fn ($e) => $e['type'] === $data['type'] && $e['id'] === (int) $data['id']);
            if (! $entry) {
                throw ValidationException::withMessages(['id' => 'That bill has nothing left to pay, or does not belong to this stay.']);
            }

            if ($entry['type'] === 'bill') {
                BillOnIpd::put($admission, Bill::findOrFail($entry['id']), $request->user()->id, today()->toDateString());

                return $admission;
            }
            $charge = $admission->charges()->create([
                'description' => $entry['label'],
                'category' => $entry['category'],
                'charged_on' => today(),
                'quantity' => 1,
                'unit_price' => $entry['due'],
                'amount' => $entry['due'],
                'created_by' => $request->user()->id,
                'source_type' => $entry['type'],
                'source_id' => $entry['id'],
            ]);

            PharmacySale::whereKey($entry['id'])->increment('ipd_transfer', $entry['due']);

            $admission->recalculate();

            return $admission;
        });

        return response()->json($this->present($admission), 201);
    }

    /**
     * @return array<int, array<string, mixed>>
     */
    private function outstandingFor(Admission $admission): array
    {
        $since = $admission->admitted_at->copy()->startOfDay();
        $until = ($admission->discharged_at ?? now())->copy()->endOfDay();

        $bills = Bill::where('patient_id', $admission->patient_id)
            ->whereBetween('created_at', [$since, $until])
            ->whereColumn('paid', '<', 'total')
            ->with('labOrder:id,bill_id,order_no')
            ->get()
            ->map(fn (Bill $bill) => [
                'type' => 'bill',
                'id' => $bill->id,
                'label' => $bill->labOrder ? "Lab order {$bill->labOrder->order_no} (bill {$bill->bill_no})" : "Front desk bill {$bill->bill_no}",
                'category' => $bill->labOrder ? 'Lab' : 'OPD',
                'date' => $bill->created_at->format('Y-m-d'),
                'due' => $bill->due,
            ]);

        $sales = PharmacySale::where('patient_id', $admission->patient_id)
            ->whereBetween('sold_at', [$since, $until])
            ->whereNull('voided_at')
            ->whereRaw('paid + ipd_transfer + returned < total')
            ->get()
            ->map(fn (PharmacySale $sale) => [
                'type' => 'pharmacy',
                'id' => $sale->id,
                'label' => "Pharmacy bill {$sale->bill_no}",
                'category' => 'Pharmacy',
                'date' => $sale->sold_at->format('Y-m-d'),
                'due' => $sale->due,
            ]);

        return $bills->concat($sales)->sortBy('date')->values()->all();
    }

    /** Advances and payments both count towards the bill; refunds return money already taken. */
    public function addPayment(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'type' => ['required', Rule::in(['advance', 'payment', 'refund'])],
            'amount' => ['required', 'numeric', 'gt:0'],
            'mode' => ['required', Rule::in(Payment::MODES)],
            'reference' => ['nullable', 'string', 'max:255'],
            'remarks' => ['nullable', 'string', 'max:255'],
            // The day the money actually changed hands, when it is entered later.
            'paid_on' => ['nullable', 'date', 'before_or_equal:today', 'after_or_equal:'.$admission->admitted_at->toDateString()],
        ], ['paid_on.after_or_equal' => 'The payment date cannot be before the admission.']);

        $admission = DB::transaction(function () use ($data, $admission, $request) {
            // Held until this is saved (see Admission::hold), so two entries arriving together are taken one after the other.
            $admission = Admission::hold($admission->id);
            if ($data['type'] === 'refund' && $data['amount'] > $admission->paid) {
                throw ValidationException::withMessages(['amount' => "Only ₹{$admission->paid} has been received on this case."]);
            }
            // An advance has no upper limit to catch a repeat, so the very same entry by the same person seconds later is taken as a double click.
            $last = AdmissionPayment::where('admission_id', $admission->id)->latest('id')->first();
            if ($last && $last->type === $data['type'] && (float) $last->amount === (float) $data['amount'] && $last->mode === $data['mode']
                && $last->received_by === $request->user()->id && $last->updated_at?->gt(now()->subSeconds(5))) {
                throw ValidationException::withMessages(['amount' => 'This entry was recorded a moment ago. Look at the list below before entering it again.']);
            }

            // Reports count money on the day it was received, so a back-dated entry carries that day, from someone allowed
            // to enter one. The date is set before saving, so a day whose accounts are closed refuses it like any other entry.
            $at = EarlierDay::at($data['paid_on'] ?? null);
            unset($data['paid_on']);
            EarlierDay::date($admission->payments()->make($data + ['received_by' => $request->user()->id]), $at)->save();
            $admission->recalculate();
            EarlierDay::log($at, $admission->patient_id, $admission, "{$admission->ipd_no}: ₹".(float) $data['amount'].' '.($data['type'] === 'refund' ? 'refunded' : 'received'));

            return $admission;
        });

        return response()->json($this->present($admission), 201);
    }

    /** Removes a payment entered by mistake. Money actually handed back is a refund, not a deletion. */
    /**
     * Corrects how an advance, payment or refund was taken when it was entered under the wrong mode:
     * cash put down as UPI, and the like. The amount and the day stay as they are, and the change is
     * kept in the record with who made it and why.
     */
    public function updatePayment(Request $request, Admission $admission, AdmissionPayment $payment): JsonResponse
    {
        abort_unless($payment->admission_id === $admission->id, 404);

        $data = $request->validate([
            'mode' => ['required', Rule::in(Payment::MODES)],
            'reference' => ['nullable', 'string', 'max:255'],
            'reason' => ['required', 'string', 'min:3', 'max:255'],
        ], ['reason.required' => 'Say why the payment mode is being changed.']);

        // An entry that is not money taken at the counter, such as one moved from another bill, keeps its mode.
        if (! in_array($payment->mode, Payment::MODES, true)) {
            throw ValidationException::withMessages(['mode' => 'This entry is not money taken at the counter, so its mode cannot be changed.']);
        }
        $reference = $data['reference'] ?? null;
        if ($payment->mode === $data['mode'] && $payment->reference === $reference) {
            throw ValidationException::withMessages(['mode' => 'That is already how this payment is recorded.']);
        }

        $was = $payment->mode;
        $payment->update(['mode' => $data['mode'], 'reference' => $reference]);
        AuditLog::record('ipd.payment_mode', $admission->patient_id, $admission, 'IPD '.$admission->ipd_no.': '.$payment->type.' of ₹'.(float) $payment->amount
            .' on '.$payment->created_at->format('j M Y').' changed from '.$was.' to '.$data['mode'].($reference ? " ({$reference})" : '').'. Reason: '.$data['reason']);

        return response()->json($this->present($admission));
    }

    public function removePayment(Request $request, Admission $admission, AdmissionPayment $payment): JsonResponse
    {
        abort_unless($payment->admission_id === $admission->id, 404);
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'You are not allowed to delete IPD payments.');

        $admission = DB::transaction(function () use ($admission, $payment) {
            // The case as it is now, held until this is saved (see Admission::hold), and the entry as it is now: one deleted
            // a moment ago on another screen is not taken off twice.
            $admission = Admission::hold($admission->id);
            $payment = AdmissionPayment::whereKey($payment->id)->firstOrFail();
            $after = $admission->paid - ($payment->type === 'refund' ? -1 : 1) * $payment->amount;
            if ($after < 0) {
                throw ValidationException::withMessages(['payment' => 'Delete the refund first; more would have been refunded than was received.']);
            }
            $payment->delete();
            $admission->recalculate();

            return $admission;
        });

        return response()->json($this->present($admission));
    }

    /**
     * Lab results during the stay, laid out as one row per test parameter and one column per day,
     * so a value can be followed across the admission.
     */
    public function investigations(Admission $admission): JsonResponse
    {
        $items = LabOrderItem::whereIn('lab_order_id', StayLabOrders::query($admission)->select('id'))
            ->whereNotNull('reported_at')->with('results')->orderBy('reported_at')->get();

        $dates = [];
        $rows = [];
        foreach ($items as $item) {
            $day = $item->reported_at->format('Y-m-d');
            $dates[$day] = true;
            foreach ($item->results as $result) {
                if ($result->is_heading || blank($result->value)) {
                    continue;
                }
                $key = $item->test_name.'|'.$result->parameter;
                $rows[$key] ??= ['test' => $item->test_name, 'parameter' => $result->parameter, 'unit' => $result->unit, 'reference_range' => $result->reference_range, 'values' => []];
                // The latest result of the day stands for that day.
                $rows[$key]['values'][$day] = ['value' => $result->value, 'flag' => $result->flag];
            }
        }
        ksort($dates);

        return response()->json(['dates' => array_keys($dates), 'rows' => array_values($rows)]);
    }

    /** Closes the case and frees the bed. Money can still be collected afterwards. */
    public function discharge(Request $request, Admission $admission): JsonResponse
    {
        if ($admission->status !== 'admitted') {
            throw ValidationException::withMessages(['status' => 'This case is already closed.']);
        }

        $data = $request->validate([
            'status' => ['required', Rule::in(Admission::CLOSED_STATUSES)],
            'discharged_at' => ['required', 'date', 'before_or_equal:now', 'after_or_equal:'.$admission->admitted_at->format('Y-m-d H:i')],
            'discharge_summary' => ['nullable', 'string', 'max:20000'],
        ], ['discharged_at.after_or_equal' => 'The discharge time cannot be before the admission time.']);

        $admission = DB::transaction(function () use ($admission, $data) {
            // The case as it is now, held until this is saved (see Admission::hold): one closed a moment ago on another
            // screen is not closed again.
            $admission = Admission::hold($admission->id);
            if ($admission->status !== 'admitted') {
                throw ValidationException::withMessages(['status' => 'This case is already closed.']);
            }
            $admission->update($data);
            // The last days of the stay go on the bill, and the bed is given up at the time of leaving.
            BedCharges::bringUpToDate($admission);
            BedCharges::leave($admission, $admission->discharged_at);

            return $admission;
        });

        return response()->json($this->present($admission));
    }

    /**
     * Puts right a discharge time entered wrongly, on a case already closed, with the reason. The bed and the daily
     * bed charges follow the new time. Not once the bill is approved: withdraw the approval first.
     */
    public function correctDischarge(Request $request, Admission $admission): JsonResponse
    {
        if ($admission->status === 'admitted') {
            throw ValidationException::withMessages(['discharged_at' => 'This patient is still admitted. Use Discharge to close the case.']);
        }
        $this->refuseIfBillApproved($admission);
        $data = $request->validate([
            'discharged_at' => ['required', 'date', 'before_or_equal:now', 'after_or_equal:'.$admission->admitted_at->format('Y-m-d H:i')],
            'reason' => ['required', 'string', 'min:3', 'max:255'],
        ], [
            'discharged_at.after_or_equal' => 'The discharge time cannot be before the admission time ('.$admission->admitted_at->format('j M Y, g:i A').').',
            'discharged_at.before_or_equal' => 'The discharge time cannot be in the future.', 'reason.required' => 'Say why the time is being corrected.',
        ]);
        $now = Carbon::parse($data['discharged_at'])->seconds(0);
        [$admission, $was] = DB::transaction(function () use ($admission, $now, $request) {
            // The case as it is now, held until this is saved (see Admission::hold): the time it is corrected from, the
            // bed charges and the totals are then those of now, with any correction or approval saved a moment ago.
            $admission = Admission::hold($admission->id);
            if ($admission->status === 'admitted') {
                throw ValidationException::withMessages(['discharged_at' => 'This patient is still admitted. Use Discharge to close the case.']);
            }
            $this->refuseIfBillApproved($admission);
            $was = $admission->discharged_at->copy();
            if ($now->equalTo($was)) {
                throw ValidationException::withMessages(['discharged_at' => 'That is the time already recorded.']);
            }
            $admission->update(['discharged_at' => $now]);
            BedCharges::endMoved($admission, $was, $now, $request->user()->id);

            return [$admission, $was];
        });
        AuditLog::record('ipd.discharge_time', $admission->patient_id, $admission,
            'IPD '.$admission->ipd_no.': discharge time changed from '.$was->format('j M Y, g:i A').' to '.$now->format('j M Y, g:i A').'. Reason: '.$data['reason']);

        return response()->json($this->present($admission));
    }

    /**
     * Opens a closed case again: one closed by mistake, or under the wrong outcome. Only those who approve IPD bills may,
     * and the reason is kept in the record. The patient goes back to their bed if it is still free.
     */
    public function reopen(Request $request, Admission $admission): JsonResponse
    {
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'Only those who approve IPD bills can reopen a case.');
        $data = $request->validate(['reason' => ['required', 'string', 'min:3', 'max:255']], ['reason.required' => 'Say why the case is being reopened.']);

        if ($admission->status === 'admitted') {
            throw ValidationException::withMessages(['reason' => 'This case is already open.']);
        }
        if (Admission::where('patient_id', $admission->patient_id)->where('status', 'admitted')->exists()) {
            throw ValidationException::withMessages(['reason' => 'This patient has another case open. Close that one first.']);
        }

        [$admission, $was] = DB::transaction(function () use ($admission) {
            // The case is held first and then the bed, the order a bed move takes them in, so the two never wait on each
            // other (see Admission::hold and claimBed). One reopened a moment ago on another screen is not reopened again.
            $admission = Admission::hold($admission->id);
            if ($admission->status === 'admitted') {
                throw ValidationException::withMessages(['reason' => 'This case is already open.']);
            }
            $was = $admission->status;
            // The bed may have been given to someone else since; the case then opens without a bed, to be given one.
            $bed = $admission->bed_id ? Bed::whereKey($admission->bed_id)->lockForUpdate()->first() : null;
            $taken = $bed && Admission::where('bed_id', $bed->id)->where('status', 'admitted')->exists();
            // When it was reopened is kept on the case (the nursing reminders count from it): with its bed taken it
            // reopens with no bed row to say so. A database not yet given the column (code uploaded before the sync)
            // reopens it as before.
            $reopened = Schema::hasColumn('admissions', 'reopened_at') ? ['reopened_at' => now()] : [];
            $admission->update(['status' => 'admitted', 'discharged_at' => null] + $reopened + ($taken ? ['bed_id' => null] : []));
            BedCharges::moveTo($admission, $admission->bed_id, now(), request()->user()->id);

            return [$admission, $was];
        });
        AuditLog::record('ipd.reopened', $admission->patient_id, $admission, 'IPD '.$admission->ipd_no.': reopened (was closed as '.$was.'). Reason: '.$data['reason']);

        return response()->json($this->present($admission));
    }

    /**
     * @return array<string, array<int, mixed>>
     */
    private function detailRules(): array
    {
        return [
            'doctor_id' => ['required', Rule::exists('users', 'id')->where('role', Role::Doctor->value)],
            'bed_id' => ['nullable', 'integer', Rule::exists('beds', 'id')->where('is_active', true)],
            'payer_id' => ['nullable', Rule::exists('admin_entries', 'id')->where('kind', 'payer')],
            'reason' => ['nullable', 'string', 'max:500'],
            'attendant_name' => ['nullable', 'string', 'max:255'],
            'attendant_phone' => ['nullable', 'string', 'max:20'],
            // The screens offer the relations of PatientAccountMember::RELATIONS; "Other" saves what was typed.
            'attendant_relation' => ['nullable', 'string', 'max:30'],
            // Only when it is not the patient's own address.
            'attendant_address' => ['nullable', 'string', 'max:255'],
            // Whether the attendant lives at the patient's address: true, false, or empty when nobody has been asked.
            'attendant_same_address' => ['nullable', 'boolean'],
            // Empty: the doctor's own department. It is never copied from the doctor.
            'department' => ['nullable', 'string', 'max:255'],
            'referred_by' => ['nullable', 'string', 'max:255'],
        ];
    }

    // ---- Admission pages: particulars, papers, MLC, printed and signed ----

    /**
     * Fills in the details the admission pages ask for: on the patient's record (the booklet's details and the
     * address only), and on this stay. Only what is sent changes.
     */
    public function particulars(Request $request, Admission $admission): JsonResponse
    {
        $rules = ['patient' => ['sometimes', 'nullable', 'array'], 'stay' => ['sometimes', 'nullable', 'array']] + PatientParticulars::rules('patient.', true);
        foreach (array_intersect_key($this->detailRules(), AdmissionPapers::STAY_LABELS) as $key => $rule) {
            $rules['stay.'.$key] = ['sometimes', ...$rule];
        }
        $data = $request->validate($rules, PatientParticulars::messages('patient.'));
        AdmissionPapers::writeParticulars($admission, $data['patient'] ?? [], $data['stay'] ?? [], $request->user());

        return response()->json($this->present($admission));
    }

    /** Records how the bill will be paid, as the patient or attendant declares it, for a stay that has no declaration. */
    public function declaration(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate(AdmissionPapers::declarationRules() + ['issued_on' => ['nullable', 'date']], AdmissionPapers::messages());
        AdmissionPapers::issue($admission, 'declaration', $data, $request->user(), $data['language'] ?? 'en', $data['issued_on'] ?? null);

        return response()->json($this->present($admission), 201);
    }

    /** Issues the general consent: who signs it, and who explained it to them. */
    public function generalConsent(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate(AdmissionPapers::generalRules() + ['issued_on' => ['nullable', 'date']], AdmissionPapers::messages());
        AdmissionPapers::issue($admission, 'general', $data, $request->user(), $data['language'] ?? 'en', $data['issued_on'] ?? null);

        return response()->json($this->present($admission), 201);
    }

    /** Cancels this stay's declaration or general consent, with the reason. */
    public function cancelPaper(Request $request, Admission $admission, PatientDocument $document): JsonResponse
    {
        abort_unless((int) $document->admission_id === $admission->id && PatientDocument::isPaper($document->kind), 404);
        $reason = 'Say why it is being cancelled.';
        $data = $request->validate(['reason' => ['required', 'string', 'min:3', 'max:255']], ['reason.required' => $reason, 'reason.min' => $reason]);
        AdmissionPapers::cancel($admission, $document, $data['reason'], $request->user());

        return response()->json($this->present($admission));
    }

    /** The admission pages were printed: said by the print page itself. */
    public function papersPrinted(Request $request, Admission $admission): JsonResponse
    {
        AdmissionPapers::markPrinted($admission, $request->user());

        return response()->json(null, 204);
    }

    /** Marks the printed pages signed and filed, or takes that mark back with the reason. */
    public function papersSigned(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate(['signed' => ['required', 'boolean'], 'reason' => ['nullable', 'string', 'min:3', 'max:255']], ['reason.min' => 'Say why the mark is being taken back.']);
        AdmissionPapers::markSigned($admission, (bool) $data['signed'], $request->user(), $data['reason'] ?? null);

        return response()->json($this->present($admission));
    }

    /** Marks the case medico-legal or not; changing an earlier answer needs the reason. */
    public function mlc(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate(['is_mlc' => ['required', 'boolean'], 'reason' => ['nullable', 'string', 'min:3', 'max:255']], [
            'is_mlc.required' => 'Say whether this is a medico-legal case (MLC).', 'reason.min' => 'Say why the MLC mark is being changed.',
        ]);
        AdmissionPapers::setMlc($admission, (bool) $data['is_mlc'], $data['reason'] ?? null, $request->user());

        return response()->json($this->present($admission));
    }

    /** An approved bill is final: its charges and discount cannot change until the approval is withdrawn. */
    private function refuseIfBillApproved(Admission $admission): void
    {
        if ($admission->bill_approved_at) {
            throw ValidationException::withMessages(['bill' => 'This bill has been approved. Withdraw the approval to change it.']);
        }
    }

    /** A charge printed on a numbered bill stays as printed until that bill is cancelled. */
    private function refuseIfBilled(AdmissionCharge $charge): void
    {
        if ($charge->admission_bill_id && ($bill = $charge->bill)) {
            throw ValidationException::withMessages(['charge' => "This charge is on bill {$bill->bill_no}. Cancel that bill to change it."]);
        }
    }

    /**
     * Makes a numbered bill from the charges not yet on one, e.g. an interim bill every few days.
     * With up_to, only charges dated on or before that day are taken.
     */
    public function makeBill(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'up_to' => ['nullable', 'date', 'before_or_equal:today'],
            'notes' => ['nullable', 'string', 'max:255'],
        ]);

        DB::transaction(function () use ($data, $admission, $request) {
            // The case first, as every change to its bill (see Admission::hold): the bill then takes every charge saved
            // before it, and a line being added at the same moment waits for the bill instead of deadlocking with it.
            Admission::hold($admission->id);
            $charges = AdmissionCharge::where('admission_id', $admission->id)->whereNull('admission_bill_id')
                ->when($data['up_to'] ?? null, fn ($q, $day) => $q->whereDate('charged_on', '<=', $day))
                ->lockForUpdate()->pluck('id');
            if ($charges->isEmpty()) {
                throw ValidationException::withMessages(['up_to' => isset($data['up_to']) ? 'There are no unbilled charges up to that date.' : 'Every charge is already on a bill.']);
            }

            $bill = $admission->bills()->create(['billed_on' => today(), 'notes' => $data['notes'] ?? null, 'created_by' => $request->user()->id]);
            AdmissionCharge::whereIn('id', $charges)->update(['admission_bill_id' => $bill->id]);
        });

        return response()->json($this->present($admission), 201);
    }

    /**
     * Notes that these charges have been given to the patient on paper, so that a later print can be of only what was
     * added since. Sent by the bills page when it prints. A charge keeps the time of its first print, and when it was
     * last changed is left alone. Only this case's charges are marked.
     */
    public function chargesPrinted(Request $request, Admission $admission): JsonResponse
    {
        $data = $request->validate([
            'charge_ids' => ['required', 'array', 'min:1', 'max:1000'],
            'charge_ids.*' => ['integer', 'distinct'],
        ]);
        $marked = DB::table('admission_charges')->where('admission_id', $admission->id)->whereIn('id', $data['charge_ids'])
            ->whereNull('printed_at')->whereNull('deleted_at')->update(['printed_at' => now()]);

        return response()->json(['marked' => $marked]);
    }

    /** Cancels a numbered bill: its charges become unbilled again and its number is not reused. */
    public function cancelBill(Request $request, Admission $admission, AdmissionBill $bill): JsonResponse
    {
        abort_unless($bill->admission_id === $admission->id, 404);

        DB::transaction(function () use ($admission, $bill, $request) {
            // The case first, as every change to its bill (see Admission::hold), and the bill as it is now: one cancelled a
            // moment ago on another screen is not cancelled again.
            $this->refuseIfBillApproved(Admission::hold($admission->id));
            $bill = AdmissionBill::whereKey($bill->id)->firstOrFail();
            AdmissionCharge::withTrashed()->where('admission_bill_id', $bill->id)->update(['admission_bill_id' => null]);
            $bill->update(['deleted_by' => $request->user()->id]);
            $bill->delete();
        });

        return response()->json($this->present($admission));
    }

    /** Approves the bill (locking it) or withdraws the approval. */
    public function approveBill(Request $request, Admission $admission): JsonResponse
    {
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'You are not allowed to approve IPD bills.');
        $data = $request->validate(['approved' => ['required', 'boolean']]);
        $admission->update($data['approved']
            ? ['bill_approved_at' => now(), 'bill_approved_by' => $request->user()->id]
            : ['bill_approved_at' => null, 'bill_approved_by' => null]);

        return response()->json($this->present($admission));
    }

    /** Adds every service in a bill template as a charge, dated today unless an earlier day is given, at the current price list rates. */
    public function applyTemplate(Request $request, Admission $admission, IpdBillTemplate $template): JsonResponse
    {
        $day = $request->validate(['charged_on' => ['nullable', 'date', 'before_or_equal:today']])['charged_on'] ?? today()->toDateString();

        $admission = DB::transaction(function () use ($template, $admission, $request, $day) {
            // The case as it is now, held until the charges are saved (see Admission::hold).
            $admission = Admission::hold($admission->id);
            $this->refuseIfBillApproved($admission);
            $services = IpdService::whereIn('id', array_column($template->items, 'ipd_service_id'))->where('is_active', true)->get()->keyBy('id');
            if ($services->isEmpty()) {
                throw ValidationException::withMessages(['template' => 'None of the services in this template are on the price list any more.']);
            }

            foreach ($template->items as $item) {
                if ($service = $services->get($item['ipd_service_id'])) {
                    $quantity = (float) ($item['quantity'] ?? 1);
                    $admission->charges()->create([
                        'ipd_service_id' => $service->id, 'description' => $service->name, 'category' => $service->category, 'charged_on' => $day,
                        'quantity' => $quantity, 'unit_price' => $service->price, 'amount' => round($quantity * $service->price, 2), 'created_by' => $request->user()->id,
                    ]);
                }
            }
            $admission->recalculate();

            return $admission;
        });

        return response()->json($this->present($admission), 201);
    }

    /**
     * A form sends the bed as text ("3"); the database holds it as a number (3). Made a number before anything compares
     * it, so the bed a patient is already in is never taken for a new one. Until 29 Nov 2026 each admission and each bed
     * move wrote the bed into the history twice because of this.
     *
     * @param  array<string, mixed>  $data
     * @return array<string, mixed>
     */
    private static function bedAsNumber(array $data): array
    {
        if (isset($data['bed_id'])) {
            $data['bed_id'] = (int) $data['bed_id'];
        }

        return $data;
    }

    /**
     * Fails if someone else is already in the bed; the row lock stops two admissions grabbing it at once. Nothing may be
     * read plainly before it in its transaction (rows taken with lockForUpdate are fine): MySQL answers later plain reads
     * as of the first one, so a check made after an earlier read could miss a patient admitted into the bed in between.
     */
    private function claimBed(?int $bedId): void
    {
        if (! $bedId) {
            return;
        }

        Bed::whereKey($bedId)->lockForUpdate()->first();

        if (Admission::where('bed_id', $bedId)->where('status', 'admitted')->exists()) {
            throw ValidationException::withMessages(['bed_id' => 'That bed is occupied. Choose another bed.']);
        }
    }

    private function present(Admission $admission): Admission
    {
        // Any day of stay that has begun since the case was last looked at gets its bed charge first.
        BedCharges::bringUpToDate($admission);
        $admission = $admission->fresh()->load([
            // The patient, doctor, referring doctor and papers as the admission pages read them (with them, "changed after signing").
            ...AdmissionPapers::with(),
            'bedStays.mover:id,name', 'creator:id,name', 'mlcChanger:id,name',
            'bed:id,ward,bed_no,room,daily_charge,day_care_charge', 'charges.creator:id,name', 'payments.receiver:id,name', 'billApprover:id,name', 'payer:id,name,details', 'bills.creator:id,name', 'bills.charges:id,admission_bill_id,amount',
        ]);
        $admission->bills->each->makeHidden('charges');
        $admission->setRelation('bedStays', AdmissionBed::joined($admission->bedStays));
        if (request()->user()?->allows('canWorkIpd')) {
            $admission->makeVisible('aadhaar_no');
        }
        $admission->setAttribute('bed_charges_auto', BedCharges::settings()['auto']);
        // Under each pharmacy bill on the IPD bill, the medicines that were on it.
        $medicines = PharmacyOnIpd::medicines($admission->charges);
        // And under each lab line, the tests that were done.
        $tests = BillOnIpd::tests($admission->charges);
        foreach ($admission->charges as $charge) {
            if ($medicines->has($charge->id)) {
                $charge->setAttribute('medicines', $medicines[$charge->id]);
            }
            if ($tests->has($charge->id)) {
                $charge->setAttribute('tests', $tests[$charge->id]);
            }
        }
        // The OPD visit at which a doctor advised this admission, when there was one.
        $visit = $admission->consultation_id ? Consultation::with('doctor:id,name')->find($admission->consultation_id) : null;
        $admission->setAttribute('advised', $visit ? ['appointment_id' => $visit->appointment_id, 'on' => ($visit->admit_advised_at ?? $visit->created_at)?->format('Y-m-d'), 'doctor' => $visit->doctor?->name] : null);
        // Lines taken off the bill, kept so there is a record of what was removed and by whom.
        $admission->setRelation('deleted_charges', AdmissionCharge::onlyTrashed()->where('admission_id', $admission->id)->with('deleter:id,name')->orderByDesc('deleted_at')->get());
        // The admission papers, for those who may read a patient's documents; null for anyone else.
        $admission->setAttribute('papers', AdmissionPapers::state($admission, request()->user()));
        // The stay's latest fall-risk score, for the header's High pill: a query of its own, guarded, so a database not
        // given the scores yet loses only the pill, never the case or a money write's answer.
        $risk = DoseSlots::safely(fn () => WardNursing::latestScores([(int) $admission->id]), null);
        if ($risk !== null) {
            $admission->setAttribute('fall_risk', WardNursing::riskOut($risk[$admission->id] ?? null));
        }
        // Read into the papers above, and not sent a second time.
        $admission->unsetRelation('documents')->unsetRelation('papersPrinter')->unsetRelation('papersSigner');

        return $admission;
    }
}
