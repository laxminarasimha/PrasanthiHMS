<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Bill;
use App\Models\Patient;
use App\Models\PatientDeposit;
use App\Models\Payment;
use App\Support\DiscountWhy;
use App\Support\EarlierDay;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Billing a patient from the front desk in one go: services and lab tests chosen together and
 * saved together, then everything the patient owes for the visit collected in one payment.
 *
 * The bills themselves are made by the same code as everywhere else (a services bill, and a lab
 * order with its own bill), so prices, permissions, the lab's work list and the reports all
 * behave as before. This only saves the desk the walking between screens.
 */
class ChargeController extends Controller
{
    /** Saves the chosen services as one bill and the chosen lab tests as one lab order, all or nothing. */
    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'patient_id' => ['required', 'exists:patients,id'],
            'appointment_id' => ['nullable', Rule::exists('appointments', 'id')->where('patient_id', $request->input('patient_id'))],
            'services' => ['sometimes', 'array', 'max:40'],
            'services.*' => ['array'],
            'test_ids' => ['sometimes', 'array', 'max:60'],
            'package_ids' => ['sometimes', 'array', 'max:20'],
            'test_counts' => ['sometimes', 'array'],
            // Rupees taken off a lab test or a package, by its id; a service carries its own in `line_discount`.
            'test_discounts' => ['sometimes', 'array'],
            'package_discounts' => ['sometimes', 'array'],
            'referred_by' => ['nullable', 'string', 'max:255'],
            // The day these charges belong to, when a bill that was missed is being entered later.
            'billed_on' => EarlierDay::rule(),
        ] + DiscountWhy::RULES, ['appointment_id.exists' => 'That visit belongs to another patient.'] + EarlierDay::messages('billed_on'));
        $on = ['billed_on' => $data['billed_on'] ?? null];

        $services = array_values($data['services'] ?? []);
        $hasLab = ! empty($data['test_ids']) || ! empty($data['package_ids']);
        if (! $services && ! $hasLab) {
            throw ValidationException::withMessages(['services' => 'Choose at least one service or lab test.']);
        }

        // What the desk adds later in the day joins the bill already made that day for the same visit (or, with no visit,
        // for the same patient): one bill number for the services and one for the lab, however many times it is added to,
        // instead of a new bill each time (the owner's request of 2026-11-30).
        $day = Carbon::parse($on['billed_on'] ?? today())->toDateString();
        $visit = isset($data['appointment_id']) ? (int) $data['appointment_id'] : null;

        $made = [];
        // Why any discount on these lines is given, and who allowed it: asked once, and written on each bill it touches.
        $why = array_filter(['discount_reason' => $data['discount_reason'] ?? null, 'discount_allowed_by' => $data['discount_allowed_by'] ?? null]);
        if ($services) {
            $about = ['patient_id' => $data['patient_id'], 'appointment_id' => $data['appointment_id'] ?? null];
            $bills = app(BillController::class);
            $open = $this->billToAddTo((int) $data['patient_id'], $visit, ['appointment', 'other'], $day);
            $billId = $open?->id ?? $bills->store($this->ask($request, $about + $on + $services[0] + $why))->getData(true)['id'];
            foreach ($open ? $services : array_slice($services, 1) as $line) {
                $bills->addItem($this->ask($request, $line + $why), Bill::findOrFail($billId));
            }
            $made[] = $billId;
        }
        if ($hasLab) {
            $order = app(LabController::class)->storeOrder($this->ask($request, [
                'patient_id' => $data['patient_id'], 'appointment_id' => $data['appointment_id'] ?? null,
                'test_ids' => $data['test_ids'] ?? [], 'package_ids' => $data['package_ids'] ?? [], 'referred_by' => $data['referred_by'] ?? null,
                'test_counts' => $data['test_counts'] ?? [],
                'test_discounts' => $data['test_discounts'] ?? [], 'package_discounts' => $data['package_discounts'] ?? [],
                'into_order_id' => $this->billToAddTo((int) $data['patient_id'], $visit, ['lab'], $day)?->labOrder?->id,
            ] + $on + $why))->getData(true);
            $made[] = $order['bill_id'];
        }

        return response()->json(['made' => $made, 'due' => $this->present($this->owed((int) $data['patient_id'], $data['appointment_id'] ?? null, $on['billed_on']))], 201);
    }

    /**
     * The bill of this kind already made on that day for the same visit (or, with no visit, for the patient alone), which
     * more can be added to: not a cancelled one, nor one that has gone onto an IPD bill or was ordered from a ward.
     *
     * @param  array<int, string>  $kinds
     */
    private function billToAddTo(int $patientId, ?int $appointmentId, array $kinds, string $day): ?Bill
    {
        return Bill::where('patient_id', $patientId)->whereIn('kind', $kinds)->whereNull('cancelled_at')->whereDate('created_at', $day)
            ->when($appointmentId, fn ($q) => $q->where('appointment_id', $appointmentId), fn ($q) => $q->whereNull('appointment_id'))
            ->with('labOrder:id,bill_id,admission_id')->withIpdTransfers()->oldest('id')->get()
            ->first(fn (Bill $b) => (float) $b->moved_to_ipd <= 0 && ($b->kind !== 'lab' || ($b->labOrder && ! $b->labOrder->admission_id)));
    }

    /**
     * Everything billed to one patient on one day, paid or not: each bill with its lines, so the desk sees
     * all that was ordered in one place instead of opening the bills one by one. A bill belongs to the day
     * it was made on, and a visit's bill also to the day of the visit, since that is where the day list shows it.
     */
    public function day(Request $request): JsonResponse
    {
        $data = $request->validate(['patient_id' => ['required', 'exists:patients,id'], 'date' => ['nullable', 'date']]);
        $day = Carbon::parse($data['date'] ?? today())->toDateString();

        $bills = Bill::where('patient_id', $data['patient_id'])
            ->where(fn ($q) => $q->whereDate('created_at', $day)->orWhereHas('appointment', fn ($a) => $a->whereDate('scheduled_at', $day)))
            ->with(['items', 'payments', 'labOrder:id,bill_id,order_no', 'labOrder.items', 'appointment:id,doctor_id,scheduled_at', 'appointment.doctor:id,name'])
            ->withIpdTransfers()->oldest('id')->get();

        return response()->json([
            'date' => $day,
            'patient' => Patient::find($data['patient_id'])->only(['id', 'uhid', 'title', 'name', 'gender', 'age_label', 'mobile']),
            'bills' => $bills->map(fn (Bill $b) => [
                'id' => $b->id, 'bill_no' => $b->bill_no, 'kind' => $b->kind, 'order_no' => $b->labOrder?->order_no,
                'created_at' => $b->created_at->format('Y-m-d H:i'), 'appointment_id' => $b->appointment_id, 'doctor' => $b->appointment?->doctor?->name,
                'subtotal' => (float) $b->subtotal, 'discount' => (float) $b->discount, 'tax' => (float) $b->tax,
                'total' => (float) $b->total, 'paid' => (float) $b->paid, 'due' => (float) $b->due, 'moved_to_ipd' => (float) $b->moved_to_ipd,
                'cancelled_at' => $b->cancelled_at?->format('Y-m-d H:i'), 'cancel_reason' => $b->cancel_reason,
                // Why a discount on this bill was given and who allowed it: asked once per bill, so the desk is not asked again.
                'discount_reason' => $b->discount_reason, 'discount_allowed_by' => $b->discount_allowed_by,
                'items' => $b->items->map(fn ($i) => ['id' => $i->id, 'description' => $i->description, 'quantity' => (float) $i->quantity, 'unit_price' => (float) $i->unit_price, 'discount' => (float) $i->discount, 'gst_percent' => (float) $i->gst_percent, 'amount' => round((float) $i->amount + (float) $i->tax, 2), 'added_at' => $i->created_at?->format('Y-m-d H:i'), 'printed_at' => $i->printed_at ? Carbon::parse($i->printed_at)->format('Y-m-d H:i') : null])->all(),
                'payments' => $b->payments->map(fn (Payment $p) => ['type' => $p->type, 'mode' => $p->mode, 'amount' => (float) $p->amount])->all(),
                // A lab bill's tests and how far the lab has got with each, for the desk to tell the patient.
                'lab_order_id' => $b->labOrder?->id,
                'tests' => $b->labOrder ? $b->labOrder->items->map(fn ($t) => ['id' => $t->id, 'name' => $t->label(), 'stage' => $t->stage, 'price' => (float) $t->price])->all() : [],
            ])->all(),
            'total' => round((float) $bills->sum('total'), 2), 'paid' => round((float) $bills->sum('paid'), 2), 'due' => round((float) $bills->sum('due'), 2),
            // The advance the patient has left with the hospital, to take more or use on these bills.
            'deposit_balance' => PatientDeposit::balance((int) $data['patient_id']),
        ]);
    }

    /**
     * Notes that these bill lines have been given to the patient on paper, so that a later print can be of only what
     * was added since. Sent by the print pages when they print. A line keeps the time of its first print.
     */
    public function printed(Request $request): JsonResponse
    {
        $data = $request->validate([
            'patient_id' => ['required', 'exists:patients,id'],
            'item_ids' => ['required', 'array', 'min:1', 'max:300'],
            'item_ids.*' => ['integer', 'distinct'],
        ]);
        // Only this patient's lines, and without touching when the line was last changed.
        $marked = DB::table('bill_items')->whereIn('id', $data['item_ids'])->whereNull('printed_at')
            ->whereIn('bill_id', Bill::where('patient_id', $data['patient_id'])->select('id'))
            ->update(['printed_at' => now()]);

        return response()->json(['marked' => $marked]);
    }

    /** Every payment and refund on the patient's front desk and lab bills, newest first: what has been received from them, and when. */
    public function payments(Request $request): JsonResponse
    {
        $data = $request->validate(['patient_id' => ['required', 'exists:patients,id']]);
        $payments = Payment::whereHas('bill', fn ($b) => $b->where('patient_id', $data['patient_id']))
            ->with(['bill:id,bill_no,kind,total', 'receiver:id,name'])->latest('created_at')->latest('id')->limit(100)->get();

        return response()->json($payments->map(fn (Payment $p) => [
            'id' => $p->id, 'at' => $p->created_at->format('Y-m-d H:i'), 'bill_id' => $p->bill_id, 'bill_no' => $p->bill?->bill_no, 'kind' => $p->bill?->kind,
            'type' => $p->type, 'mode' => $p->mode, 'amount' => (float) $p->amount, 'reference' => $p->reference, 'received_by' => $p->receiver?->name,
        ])->all());
    }

    /** What the patient still owes for this visit, or with no visit for the day being billed (today unless said). */
    public function due(Request $request): JsonResponse
    {
        $data = $request->validate(['patient_id' => ['required', 'exists:patients,id'], 'appointment_id' => ['nullable', 'integer'], 'date' => ['nullable', 'date']]);

        return response()->json(['due' => $this->present($this->owed((int) $data['patient_id'], $data['appointment_id'] ?? null, $data['date'] ?? null))]);
    }

    /**
     * Takes one payment and puts it against several bills of the same patient, in the order given.
     * Each bill gets its own receipt line, exactly as if it had been paid on its own.
     */
    public function collect(Request $request): JsonResponse
    {
        $data = $request->validate([
            'patient_id' => ['required', 'exists:patients,id'],
            'appointment_id' => ['nullable', 'integer'],
            'bill_ids' => ['required', 'array', 'min:1', 'max:20'],
            'bill_ids.*' => ['integer', 'distinct'],
            'amount' => ['required', 'numeric', 'gt:0'],
            'mode' => ['required', Rule::in(Payment::MODES)],
            'reference' => ['nullable', 'string', 'max:255'],
            // The day the money actually changed hands, when it is entered later; and the day whose bills are being looked at.
            'paid_on' => EarlierDay::rule(),
            'date' => ['nullable', 'date'],
        ], EarlierDay::messages('paid_on'));

        $bills = Bill::whereIn('id', $data['bill_ids'])->where('patient_id', $data['patient_id'])->lockForUpdate()->get()->keyBy('id');
        if ($bills->count() !== count($data['bill_ids'])) {
            throw ValidationException::withMessages(['bill_ids' => 'One of these bills is not this patient’s. Close this and open it again.']);
        }
        $owed = round((float) $bills->sum('due'), 2);
        $left = round((float) $data['amount'], 2);
        if ($left > $owed + 0.004) {
            throw ValidationException::withMessages(['amount' => 'Only ₹'.rtrim(rtrim(number_format($owed, 2, '.', ''), '0'), '.').' is due on these bills.']);
        }

        $controller = app(BillController::class);
        foreach ($data['bill_ids'] as $id) {
            $bill = $bills[$id];
            $part = min($left, round((float) $bill->due, 2));
            if ($part <= 0) {
                continue;
            }
            $controller->addPayment($this->ask($request, ['type' => 'payment', 'amount' => $part, 'mode' => $data['mode'], 'reference' => $data['reference'] ?? null, 'paid_on' => $data['paid_on'] ?? null]), $bill);
            $left = round($left - $part, 2);
        }

        return response()->json(['due' => $this->present($this->owed((int) $data['patient_id'], $data['appointment_id'] ?? null, $data['date'] ?? null))]);
    }

    /**
     * A request for one of the existing billing actions, made on behalf of the person signed in.
     *
     * @param  array<string, mixed>  $input
     */
    private function ask(Request $request, array $input): Request
    {
        $ask = Request::create($request->path(), 'POST', $input);
        $ask->setUserResolver($request->getUserResolver());

        return $ask;
    }

    /**
     * Bills with money still due: those of the visit, or with no visit those of the day being billed (today unless said).
     *
     * @return Collection<int, Bill>
     */
    private function owed(int $patientId, ?int $appointmentId, ?string $day = null): Collection
    {
        return Bill::where('patient_id', $patientId)
            ->when($appointmentId, fn ($q) => $q->where('appointment_id', $appointmentId), fn ($q) => $q->whereDate('created_at', Carbon::parse($day ?? today())->toDateString()))
            ->with(['items:id,bill_id,description,amount', 'labOrder:id,bill_id,order_no'])->oldest('id')->get()
            ->filter(fn (Bill $b) => $b->due > 0)->values();
    }

    /**
     * @param  Collection<int, Bill>  $bills
     * @return list<array<string, mixed>>
     */
    private function present(Collection $bills): array
    {
        return $bills->map(fn (Bill $b) => [
            'id' => $b->id, 'bill_no' => $b->bill_no, 'kind' => $b->kind, 'order_no' => $b->labOrder?->order_no,
            'total' => (float) $b->total, 'paid' => (float) $b->paid, 'due' => (float) $b->due,
            'items' => $b->items->pluck('description')->all(),
        ])->all();
    }
}
