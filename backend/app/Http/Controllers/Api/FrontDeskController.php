<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\Appointment;
use App\Models\Attachment;
use App\Models\AuditLog;
use App\Models\Bill;
use App\Models\Consultation;
use App\Models\LabOrder;
use App\Models\Patient;
use App\Models\PatientDeposit;
use App\Models\Payment;
use App\Models\PharmacySale;
use App\Support\EarlierDay;
use App\Support\FollowUps;
use App\Support\MoneyFigures;
use App\Support\PatientPage;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\StreamedResponse;

/** The front desk's day: walk-in bills, the day's totals, the waiting-room queue, vitals, attachments and a patient's whole record. */
class FrontDeskController extends Controller
{
    /** Bills made on the day that do not belong to a visit: lab-only walk-ins and other services. */
    public function walkInBills(Request $request): JsonResponse
    {
        $filters = $request->validate(['date' => ['nullable', 'date'], 'q' => ['nullable', 'string', 'max:100']]);
        $term = trim((string) ($filters['q'] ?? ''));

        return response()->json(
            Bill::whereNull('appointment_id')->whereNull('cancelled_at')
                ->whereDate('created_at', $filters['date'] ?? today())
                ->when($term !== '', fn ($q) => $q->whereHas('patient', fn ($p) => $p->where('name', 'like', "%{$term}%")
                    ->orWhere('mobile', 'like', "{$term}%")->orWhere(fn ($id) => Patient::idStarts($id, $term))))
                ->with(['patient:id,uhid,title,name,gender,date_of_birth,mobile', 'labOrder:id,bill_id,order_no', 'labOrder.items:id,lab_order_id', 'items:id,bill_id,description'])
                ->withIpdTransfers()
                ->orderBy('created_at')->get()
        );
    }

    /** The day in numbers: money by department and appointments by doctor. */
    public function summary(Request $request): JsonResponse
    {
        $day = Carbon::parse($request->validate(['date' => ['nullable', 'date']])['date'] ?? today());
        [$from, $to] = [$day->copy()->startOfDay(), $day->copy()->endOfDay()];

        $bills = Bill::whereBetween('created_at', [$from, $to])->get(['id', 'kind', 'total', 'paid']);
        // Money moved to an IPD bill is not money received here.
        // Nor is a payment made from a deposit: that money was counted when the deposit was taken.
        $money = Payment::whereBetween('payments.created_at', [$from, $to])->whereNotIn('payments.mode', ['ipd', 'deposit'])
            ->join('bills', 'bills.id', '=', 'payments.bill_id')
            ->selectRaw('bills.kind, payments.type, sum(payments.amount) as amount')
            ->groupBy('bills.kind', 'payments.type')->get();

        $row = function (?string $kind) use ($bills, $money) {
            $set = $kind ? $bills->where('kind', $kind) : $bills;
            $paid = (float) $money->when($kind, fn ($m) => $m->where('kind', $kind))->where('type', 'payment')->sum('amount');
            $refunded = (float) $money->when($kind, fn ($m) => $m->where('kind', $kind))->where('type', 'refund')->sum('amount');

            return [
                'billed' => round($set->sum('total'), 2), 'collected' => round($paid - $refunded, 2), 'refunded' => round($refunded, 2),
                'orders' => $set->count(), 'outstanding' => round($set->sum(fn ($b) => $b->total - $b->paid), 2),
            ];
        };

        $appointments = Appointment::whereBetween('scheduled_at', [$from, $to])->where('status', '!=', 'cancelled')
            ->with('doctor:id,name')->get(['id', 'doctor_id', 'status'])->groupBy('doctor_id')
            ->map(fn ($visits) => [
                'doctor' => $visits->first()->doctor->name, 'total' => $visits->count(),
                'booked' => $visits->where('status', 'booked')->count(), 'arrived' => $visits->where('status', 'arrived')->count(),
                'ongoing' => $visits->where('status', 'ongoing')->count(), 'reviewed' => $visits->where('status', 'reviewed')->count(),
            ])->values();

        return response()->json([
            'date' => $day->toDateString(),
            'deposits' => [
                'received' => round((float) PatientDeposit::whereBetween('created_at', [$from, $to])->where('type', 'deposit')->sum('amount'), 2),
                'refunded' => round((float) PatientDeposit::whereBetween('created_at', [$from, $to])->where('type', 'refund')->sum('amount'), 2),
                'used' => round((float) PatientDeposit::whereBetween('created_at', [$from, $to])->where('type', 'used')->sum('amount'), 2),
            ],
            'bills' => ['all' => $row(null), 'appointment' => $row('appointment'), 'lab' => $row('lab'), 'other' => $row('other')],
            // All the money that came in at the desk that day (on bills and as deposits, less refunds), by how it was paid.
            'received' => MoneyFigures::received('front_desk', $from, $to),
            'appointments' => $appointments,
        ]);
    }

    /** Money the front desk and lab received in a period, by how it was paid; shown above the list of bills. */
    public function money(Request $request): JsonResponse
    {
        $range = $request->validate(['from' => ['nullable', 'date'], 'to' => ['nullable', 'date', 'after_or_equal:from']]);
        $from = Carbon::parse($range['from'] ?? today())->startOfDay();
        $to = Carbon::parse($range['to'] ?? $from)->endOfDay();
        abort_if($from->diffInDays($to) > 366, 422, 'Choose a range of one year or less.');

        return response()->json(['from' => $from->toDateString(), 'to' => $to->toDateString(), 'received' => MoneyFigures::received('front_desk', $from, $to)]);
    }

    /** For the waiting-room screen: who each doctor is seeing now and who is next, by token. */
    public function queue(Request $request): JsonResponse
    {
        $day = $request->validate(['date' => ['nullable', 'date']])['date'] ?? today();

        $visits = Appointment::whereDate('scheduled_at', $day)->whereIn('status', ['arrived', 'ongoing'])
            ->with(['patient:id,title,name', 'doctor:id,name,department'])
            ->orderBy('arrived_at')->orderBy('token_no')->get(['id', 'patient_id', 'doctor_id', 'status', 'token_no', 'arrived_at']);

        // Only the token and a short name go on a public screen.
        $entry = fn (Appointment $a) => ['token' => $a->token_no, 'name' => $a->patient->name];

        return response()->json($visits->groupBy('doctor_id')->map(fn ($list) => [
            'doctor' => $list->first()->doctor->name,
            'department' => $list->first()->doctor->department,
            'now' => $list->where('status', 'ongoing')->map($entry)->values(),
            'waiting' => $list->where('status', 'arrived')->map($entry)->values(),
        ])->values());
    }

    /**
     * Patients a doctor asked to come back on this day, and whether each already has an appointment for it.
     */
    public function followUps(Request $request): JsonResponse
    {
        $day = Carbon::parse($request->validate(['date' => ['nullable', 'date']])['date'] ?? today())->toDateString();

        $due = Consultation::whereDate('follow_up_on', $day)->whereNotNull('completed_at')
            ->with(['patient:id,uhid,title,name,gender,date_of_birth,mobile', 'doctor:id,name'])
            ->latest('completed_at')->get(['id', 'appointment_id', 'patient_id', 'doctor_id', 'diagnosis', 'follow_up_on', 'completed_at']);

        // And those sent home from a bed with this day as their follow-up date.
        $rows = $due->map(fn ($c) => $c->toArray() + ['source' => 'visit'])->concat(FollowUps::dischargedDueOn($day));

        $booked = Appointment::whereDate('scheduled_at', $day)->where('status', '!=', 'cancelled')
            ->whereIn('patient_id', $rows->pluck('patient_id'))->pluck('patient_id')->flip();

        // One line per patient, even if two doctors gave the same date.
        return response()->json($rows->unique('patient_id')->values()->map(fn (array $row) => $row + ['booked' => $booked->has($row['patient_id'])]));
    }

    /** Patients advised to come back in the last 60 days who have not been seen since, the longest overdue last. */
    public function notReturned(): JsonResponse
    {
        return response()->json(FollowUps::notReturned(today()->subDays(60), now())->take(200)->values());
    }

    /** Lets the front desk or a nurse record vitals before the doctor opens the visit. Nothing else on the visit changes. */
    public function saveVitals(Request $request, Appointment $appointment): JsonResponse
    {
        abort_if($appointment->status === 'cancelled', 422, 'This appointment was cancelled.');

        $data = $request->validate([
            'weight_kg' => ['nullable', 'numeric', 'between:0.5,400'],
            'height_cm' => ['nullable', 'numeric', 'between:20,260'],
            'bp_systolic' => ['nullable', 'integer', 'between:40,300', 'required_with:bp_diastolic'],
            'bp_diastolic' => ['nullable', 'integer', 'between:20,200', 'required_with:bp_systolic'],
            'pulse' => ['nullable', 'integer', 'between:20,250'],
            'temperature_f' => ['nullable', 'numeric', 'between:85,112'],
            'spo2' => ['nullable', 'integer', 'between:40,100'],
            'resp_rate' => ['nullable', 'integer', 'between:4,80'],
        ], ['bp_systolic.required_with' => 'Enter both blood pressure values.', 'bp_diastolic.required_with' => 'Enter both blood pressure values.'], [
            'weight_kg' => 'weight', 'height_cm' => 'height', 'temperature_f' => 'temperature', 'spo2' => 'SpO₂', 'resp_rate' => 'respiratory rate',
        ]);

        $consultation = Consultation::firstOrNew(['appointment_id' => $appointment->id]);
        $consultation->fill($data + ['patient_id' => $appointment->patient_id, 'doctor_id' => $appointment->doctor_id, 'branch_id' => $appointment->branch_id])->save();

        return response()->json($consultation->only(['id', 'weight_kg', 'height_cm', 'bp_systolic', 'bp_diastolic', 'pulse', 'temperature_f', 'spo2', 'resp_rate']));
    }

    /** Takes a deposit from a patient, or hands some of it back. */
    public function storeDeposit(Request $request, Patient $patient): JsonResponse
    {
        $data = $request->validate([
            'type' => ['required', Rule::in(['deposit', 'refund'])],
            'amount' => ['required', 'numeric', 'gt:0', 'max:9999999'],
            'mode' => ['required', Rule::in(Payment::MODES)],
            'reference' => ['nullable', 'string', 'max:255'],
            // The day the money actually changed hands, when it is entered later.
            'paid_on' => EarlierDay::rule(),
        ], EarlierDay::messages('paid_on'));
        $at = EarlierDay::at($data['paid_on'] ?? null);
        unset($data['paid_on']);

        DB::transaction(function () use ($data, $patient, $request, $at) {
            Patient::whereKey($patient->id)->lockForUpdate()->first();
            $balance = PatientDeposit::balance($patient->id);
            if ($data['type'] === 'refund' && $data['amount'] > $balance) {
                throw ValidationException::withMessages(['amount' => "Only ₹{$balance} is on deposit."]);
            }
            EarlierDay::date(new PatientDeposit($data + ['patient_id' => $patient->id, 'received_by' => $request->user()->id]), $at)->save();
        });
        EarlierDay::log($at, $patient->id, $patient, 'Deposit: ₹'.(float) $data['amount'].' '.($data['type'] === 'refund' ? 'handed back' : 'taken'));

        return response()->json([
            'deposit_balance' => PatientDeposit::balance($patient->id),
            'deposits' => PatientDeposit::where('patient_id', $patient->id)->with('receiver:id,name')->latest('id')->limit(50)->get(),
        ], 201);
    }

    /**
     * Everything the hospital holds on one patient, newest first. Discharge summaries, the medicines prescribed and
     * the monthly medicine lists are added only for those whose work needs them (see PatientPage).
     */
    public function overview(Request $request, Patient $patient): JsonResponse
    {
        AuditLog::record('patient.opened', $patient->id, $patient);
        $bills = Bill::where('patient_id', $patient->id)->with('labOrder:id,bill_id,order_no')->withIpdTransfers()->latest()->limit(50)->get();
        // Fetched once: the lists below are built from these, so nothing is asked for twice.
        $visits = Appointment::where('patient_id', $patient->id)->with(['doctor:id,name', 'service:id,name', 'consultation:id,appointment_id,diagnosis,completed_at'])
            ->latest('scheduled_at')->limit(50)->get();
        $admissions = Admission::where('patient_id', $patient->id)->with(['doctor:id,name', 'bed:id,ward,bed_no,room'])->latest('admitted_at')->limit(20)->get();

        return response()->json([
            'patient' => $patient,
            'visits' => $visits,
            'bills' => $bills,
            'lab_orders' => LabOrder::where('patient_id', $patient->id)->with('items:id,lab_order_id,test_name,repeat_no,reported_at')->latest('ordered_at')->limit(30)->get(),
            'pharmacy_bills' => PharmacySale::where('patient_id', $patient->id)->whereNull('voided_at')->latest('sold_at')->limit(30)->get(),
            'admissions' => $admissions,
            'attachments' => Attachment::where('patient_id', $patient->id)->whereNull('past_record_id')->with('uploader:id,name')->latest('document_date')->get(),
            'outstanding' => round($bills->sum('due'), 2),
            'deposit_balance' => PatientDeposit::balance($patient->id),
            'deposits' => PatientDeposit::where('patient_id', $patient->id)->with('receiver:id,name')->latest('id')->limit(50)->get(),
        ] + PatientPage::sections($request->user(), $request, $patient->id, $visits, $admissions));
    }

    // ---- Attachments (reports and papers the patient brings) ----

    public function attachments(Patient $patient): JsonResponse
    {
        // The pages of old papers are shown with those papers, not in this list.
        return response()->json(Attachment::where('patient_id', $patient->id)->whereNull('past_record_id')->with('uploader:id,name')->latest('document_date')->latest('id')->get());
    }

    public function storeAttachment(Request $request, Patient $patient): JsonResponse
    {
        $data = $request->validate([
            'title' => ['required', 'string', 'max:255'],
            'document_date' => ['required', 'date', 'before_or_equal:today'],
            'appointment_id' => ['nullable', 'exists:appointments,id'],
            'file' => ['required', 'file', 'max:10240', 'mimes:pdf,jpg,jpeg,png,webp'],
        ], ['file.mimes' => 'Attach a PDF or an image (JPG, PNG or WebP).', 'file.max' => 'The file must be 10 MB or smaller.']);

        $file = $request->file('file');
        // Kept on the private disk: these are medical records and are only ever served to signed-in staff.
        $attachment = Attachment::create([
            'patient_id' => $patient->id, 'appointment_id' => $data['appointment_id'] ?? null, 'title' => $data['title'],
            'document_date' => $data['document_date'], 'path' => $file->store("attachments/{$patient->id}", 'local'),
            'original_name' => $file->getClientOriginalName(), 'mime' => $file->getMimeType(), 'size' => $file->getSize(),
            'uploaded_by' => $request->user()->id,
        ]);

        return response()->json($attachment->load('uploader:id,name'), 201);
    }

    public function download(Attachment $attachment): StreamedResponse
    {
        abort_unless(Storage::disk('local')->exists($attachment->path), 404, 'The file is missing.');

        return Storage::disk('local')->response($attachment->path, $attachment->original_name, ['Content-Type' => $attachment->mime]);
    }

    public function destroyAttachment(Attachment $attachment): JsonResponse
    {
        abort_if($attachment->past_record_id !== null, 409, 'This is a page of an old paper. Remove the paper itself instead.');
        Storage::disk('local')->delete($attachment->path);
        $attachment->delete();

        return response()->json(['message' => 'Attachment removed.']);
    }
}
