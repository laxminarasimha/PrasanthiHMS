<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Enums\Role;
use App\Models\Appointment;
use App\Models\AuditLog;
use App\Models\Bill;
use App\Models\BillItem;
use App\Models\Patient;
use App\Models\PatientDeposit;
use App\Models\Payment;
use App\Models\Service;
use App\Support\BillOnIpd;
use App\Support\DiscountWhy;
use App\Support\DoctorFee;
use App\Support\EarlierDay;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class BillController extends Controller
{
    /** Front desk and lab bills in a date range, or matching a search across all dates, newest first. */
    public function index(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'from' => ['nullable', 'date'], 'to' => ['nullable', 'date', 'after_or_equal:from'],
            'q' => ['nullable', 'string', 'max:100'],
            'kind' => ['nullable', Rule::in(['appointment', 'lab', 'other'])],
            'due' => ['sometimes', 'boolean'],
            // Consultations billed with no visit, on every date: the list the desk works through to make each a visit.
            'loose' => ['sometimes', 'boolean'],
        ]);
        $term = trim((string) ($filters['q'] ?? ''));
        $from = Carbon::parse($filters['from'] ?? today())->startOfDay();
        $to = Carbon::parse($filters['to'] ?? $filters['from'] ?? today())->endOfDay();
        if ($request->boolean('loose')) {
            return response()->json($this->looseConsultations());
        }

        return response()->json(
            Bill::query()
                ->when($term === '', fn ($q) => $q->whereBetween('created_at', [$from, $to]))
                ->when($term !== '', fn ($q) => $q->where(fn ($w) => $w->where('bill_no', 'like', "{$term}%")
                    ->orWhereHas('patient', fn ($p) => $p->where('name', 'like', "%{$term}%")->orWhere('mobile', 'like', "{$term}%")->orWhere(fn ($id) => Patient::idStarts($id, $term)))))
                ->when($filters['kind'] ?? null, fn ($q, $kind) => $q->where('kind', $kind))
                ->when($request->boolean('due'), fn ($q) => $q->whereColumn('paid', '<', 'total'))
                ->with(['patient:id,uhid,title,name,mobile', 'appointment:id,doctor_id', 'appointment.doctor:id,name', 'labOrder:id,bill_id,order_no'])
                ->withIpdTransfers()->latest()->latest('id')->limit(500)->get()
        );
    }

    /** Pays some or all of a bill from the money the patient has on deposit. */
    public function useDeposit(Request $request, Bill $bill): JsonResponse
    {
        $data = $request->validate(['amount' => ['required', 'numeric', 'gt:0']]);
        if ($bill->cancelled_at) {
            throw ValidationException::withMessages(['amount' => 'This bill has been cancelled.']);
        }

        DB::transaction(function () use ($bill, $data, $request) {
            // Lock the patient so two desks cannot spend the same deposit.
            Patient::whereKey($bill->patient_id)->lockForUpdate()->first();
            $balance = PatientDeposit::balance($bill->patient_id);
            if ($data['amount'] > $balance) {
                throw ValidationException::withMessages(['amount' => "Only ₹{$balance} is on deposit."]);
            }
            if ($data['amount'] > $bill->due) {
                throw ValidationException::withMessages(['amount' => "Only ₹{$bill->due} is due on this bill."]);
            }

            PatientDeposit::create(['patient_id' => $bill->patient_id, 'type' => 'used', 'amount' => $data['amount'], 'bill_id' => $bill->id, 'reference' => "Bill {$bill->bill_no}", 'received_by' => $request->user()->id]);
            // Recorded on the bill as paid by deposit; the money itself was counted when the deposit was taken.
            $bill->payments()->create(['type' => 'payment', 'amount' => $data['amount'], 'mode' => 'deposit', 'received_by' => $request->user()->id]);
            $bill->recalculate();
        });

        return response()->json($this->present($bill), 201);
    }

    public function show(Bill $bill): JsonResponse
    {
        return response()->json($this->present($bill));
    }

    /**
     * Opens another bill: for a visit, or for a walk-in buying a service ("other").
     * A first charge can be given at the same time.
     */
    public function store(Request $request): JsonResponse
    {
        abort_unless($request->user()->allows('canWorkFrontDesk'), 403, 'You are not allowed to make bills.');
        $data = $request->validate([
            'patient_id' => ['required', 'exists:patients,id'],
            'appointment_id' => ['nullable', 'exists:appointments,id'],
            'kind' => ['nullable', Rule::in(['appointment', 'other'])],
            // The day the bill belongs to, when a bill that was missed is being entered later.
            'billed_on' => EarlierDay::rule(),
        ] + $this->lineRules('sometimes'), EarlierDay::messages('billed_on'));
        $at = EarlierDay::at($data['billed_on'] ?? null);

        $bill = DB::transaction(function () use ($data, $request, $at) {
            $bill = EarlierDay::date(new Bill([
                'patient_id' => $data['patient_id'],
                'appointment_id' => $data['appointment_id'] ?? null,
                'kind' => $data['kind'] ?? (($data['appointment_id'] ?? null) ? 'appointment' : 'other'),
                'branch_id' => $request->user()->branch_id,
                'created_by' => $request->user()->id,
            ]), $at);
            $bill->save();

            if (isset($data['service_id']) || isset($data['description'])) {
                $this->addLineFrom($bill, $data);
            }

            return $bill;
        });
        AuditLog::record('bill.created', $bill->patient_id, $bill, 'Bill '.$bill->fresh()->bill_no);
        EarlierDay::log($at, $bill->patient_id, $bill, 'Bill '.$bill->bill_no);

        return response()->json($this->present($bill), 201);
    }

    /**
     * Changes the bill discount. If the patient has already paid more than the bill is then worth,
     * `refund_excess` returns the difference in the same step ("give refund and add to discount").
     */
    public function update(Request $request, Bill $bill): JsonResponse
    {
        $bill = $this->forChange($request, $bill);
        $data = $request->validate([
            'discount' => ['required', 'numeric', 'min:0'],
            'refund_excess' => ['sometimes', 'boolean'],
            'refund_mode' => ['nullable', 'required_if:refund_excess,true', Rule::in(Payment::MODES)],
        ] + DiscountWhy::RULES);

        $worth = $bill->subtotal + $bill->tax - $data['discount'];
        if ($worth < 0) {
            throw ValidationException::withMessages(['discount' => 'The discount cannot be more than the bill amount.']);
        }

        $excess = round($bill->paid - $worth, 2);
        if ($excess > 0 && ! ($data['refund_excess'] ?? false)) {
            throw ValidationException::withMessages(['discount' => "This discount would bring the bill below what is already paid. Refund ₹{$excess} as well, or refund first."]);
        }

        $before = round((float) $bill->discount, 2);
        $wasWorth = round((float) $bill->total, 2);

        $changed = abs((float) $data['discount'] - $before) > 0.004;
        if ($changed) {
            BillOnIpd::refuseChange($bill, 'discount', 'the discount is given on the IPD bill');
        }
        DB::transaction(function () use ($bill, $data, $excess, $request, $changed) {
            if ($changed && $data['discount'] > 0) {
                // A new amount needs its own reason: the one given for an earlier discount does not carry over.
                $bill->forceFill(['discount_reason' => null, 'discount_allowed_by' => null]);
                DiscountWhy::need($bill, $data);
            } elseif ($changed && ! $bill->items()->where('discount', '>', 0)->exists()) {
                $bill->forceFill(['discount_reason' => null, 'discount_allowed_by' => null]);
            }
            if ($excess > 0) {
                $bill->payments()->create(['type' => 'refund', 'amount' => $excess, 'mode' => $data['refund_mode'], 'reference' => 'Discount given after payment', 'received_by' => $request->user()->id]);
            }
            $bill->discount = $data['discount'];
            $bill->recalculate();
        });

        // Saving the same discount again changes nothing, so it leaves no line in the log.
        $after = round((float) $bill->discount, 2);
        AuditLog::$written = true;
        if ($after !== $before) {
            $money = fn (float $amount) => '₹'.number_format($amount, 2);
            AuditLog::record('bill.discount', $bill->patient_id, $bill, "{$bill->bill_no} · discount {$money($before)} → {$money($after)} · bill {$money($wasWorth)} → {$money((float) $bill->total)}"
                .($excess > 0 ? " · {$money($excess)} refunded" : '').($after > 0 ? DiscountWhy::note($bill) : ''));
        }

        return response()->json($this->present($bill));
    }

    /** Adds a charge: a service from the price list, or anything typed in, with its own price, quantity and discount. */
    public function addItem(Request $request, Bill $bill): JsonResponse
    {
        $bill = $this->forChange($request, $bill);
        BillOnIpd::refuseChange($bill, 'description', 'a new charge is added on the IPD case itself');
        $this->addLineFrom($bill, $data = $request->validate($this->lineRules('required_without')));
        AuditLog::record('bill.item_added', $bill->patient_id, $bill, 'Bill '.$bill->bill_no.': '.($data['description'] ?? Service::find($data['service_id'] ?? null)?->name ?? 'a charge'));

        return response()->json($this->present($bill), 201);
    }

    /**
     * @return array<string, array<int, mixed>>
     */
    private function lineRules(string $mode): array
    {
        return [
            'service_id' => ['nullable', $mode === 'required_without' ? 'required_without:description' : 'sometimes', Rule::exists('services', 'id')->where('is_active', true)],
            'description' => ['nullable', 'string', 'max:255'],
            'unit_price' => ['nullable', 'required_without:service_id', 'numeric', 'min:0', 'max:9999999'],
            'quantity' => ['nullable', 'integer', 'min:1', 'max:999'],
            'line_discount' => ['nullable', 'numeric', 'min:0'],
            'gst_percent' => ['nullable', 'numeric', 'min:0', 'max:100'],
        ] + DiscountWhy::RULES;
    }

    /**
     * @param  array<string, mixed>  $data
     */
    private function addLineFrom(Bill $bill, array $data): void
    {
        $service = Service::find($data['service_id'] ?? null);
        $quantity = (int) ($data['quantity'] ?? 1);
        $price = (float) ($data['unit_price'] ?? $service?->price ?? 0);
        if ($service && abs($price - (float) $service->price) > 0.004 && ! request()->user()->allows('canChangePrice')) {
            throw ValidationException::withMessages(['unit_price' => 'You are not allowed to change the price. It is ₹'.(float) $service->price.' on the price list.']);
        }
        $discount = (float) ($data['line_discount'] ?? 0);
        DoctorFee::onVisit($service, $bill);

        if ($discount > $price * $quantity) {
            throw ValidationException::withMessages(['line_discount' => 'The discount cannot be more than the charge.']);
        }
        if ($discount > 0) {
            DiscountWhy::need($bill, $data);
        }

        $bill->addLine(
            ($data['description'] ?? null) ?: $service->name,
            $price,
            $quantity,
            (float) ($data['gst_percent'] ?? $service?->gst_percent ?? 0),
            $service?->id,
            $discount,
        );
    }

    /**
     * Every bill that carries a consultation and belongs to no visit, newest first, each with the consultation on it
     * and the doctor it is plainly for (a doctor's own consultation), so the desk can make it a visit.
     *
     * @return \Illuminate\Support\Collection<int, Bill>
     */
    private function looseConsultations(): \Illuminate\Support\Collection
    {
        $bills = Bill::query()->looseConsultations()
            ->with(['patient:id,uhid,title,name,mobile', 'items:id,bill_id,service_id,description,amount', 'labOrder:id,bill_id,order_no'])
            ->withIpdTransfers()->latest()->latest('id')->limit(500)->get();
        $services = Service::where('type', 'appointment')->whereIn('id', $bills->flatMap(fn (Bill $b) => $b->items->pluck('service_id'))->filter()->unique())->with('doctor:id,name')->get()->keyBy('id');

        return $bills->each(function (Bill $bill) use ($services) {
            $line = $bill->items->first(fn (BillItem $i) => $services->has($i->service_id));
            $service = $services[$line->service_id];
            $bill->setAttribute('consultation', ['name' => $line->description, 'amount' => (float) $line->amount, 'doctor' => $service->doctor_id ? ['id' => $service->doctor_id, 'name' => $service->doctor?->name] : null]);
            $bill->setAttribute('appointment', null);
            $bill->makeHidden('items');
        });
    }

    /**
     * Makes a consultation that was billed with no visit into a visit to its doctor: on the day and at the time of the
     * bill, which becomes that visit's bill. The patient is then on that doctor's list for the day, the consultation
     * is counted as theirs, and the days of a free follow-up run from it. A visit the patient already has with that
     * doctor that day takes the bill instead of a second one being made.
     */
    public function makeVisit(Request $request, Bill $bill): JsonResponse
    {
        abort_unless($request->user()->allows('canWorkFrontDesk'), 403, 'You are not allowed to make a bill into a visit.');
        $bill = $this->forChange($request, $bill);
        $data = $request->validate(['doctor_id' => ['required', Rule::exists('users', 'id')->where('role', Role::Doctor->value)->where('is_active', true)]]);

        if ($bill->kind !== 'other' || $bill->appointment_id) {
            throw ValidationException::withMessages(['bill' => $bill->appointment_id ? 'This bill already belongs to a visit.' : 'Only a bill of other services can be made into a visit.']);
        }
        BillOnIpd::refuseChange($bill, 'bill', 'it cannot be made into an OPD visit');
        $consultation = Service::where('type', 'appointment')->whereIn('id', $bill->items()->whereNotNull('service_id')->pluck('service_id'))->orderByDesc('doctor_id')->first();
        if (! $consultation) {
            throw ValidationException::withMessages(['bill' => 'There is no consultation on this bill, so there is no visit to make of it.']);
        }
        // One doctor's own consultation does not become another doctor's visit.
        try {
            DoctorFee::fits($consultation->id, (int) $data['doctor_id']);
        } catch (ValidationException $e) {
            throw ValidationException::withMessages(['doctor_id' => "“{$consultation->name}” on this bill is {$consultation->doctor?->name}’s own consultation. Choose that doctor."]);
        }

        $at = $bill->created_at;
        $visit = DB::transaction(function () use ($bill, $data, $consultation, $at, $request) {
            $visit = Appointment::where('patient_id', $bill->patient_id)->where('doctor_id', $data['doctor_id'])->whereDate('scheduled_at', $at->toDateString())
                ->where('status', '!=', 'cancelled')->oldest('scheduled_at')->oldest('id')->lockForUpdate()->first();
            if ($visit) {
                // The visit was there, booked with nothing charged or as a free follow-up: it was charged, so it is a consultation.
                $visit->forceFill(['is_follow_up' => false, 'service_id' => $visit->service_id ?? $consultation->id])->save();
            } else {
                $visit = Appointment::create([
                    'branch_id' => $bill->branch_id, 'patient_id' => $bill->patient_id, 'doctor_id' => $data['doctor_id'], 'service_id' => $consultation->id,
                    'scheduled_at' => $at->format('Y-m-d H:i'), 'duration_minutes' => 15,
                    // Today's patient may still be waiting, so goes on the doctor's list as arrived; an earlier day's was seen.
                    'status' => $at->isToday() ? 'arrived' : 'reviewed', 'arrived_at' => $at->format('Y-m-d H:i'), 'is_follow_up' => false,
                    'token_no' => (int) Appointment::where('doctor_id', $data['doctor_id'])->whereDate('scheduled_at', $at->toDateString())->lockForUpdate()->max('token_no') + 1,
                    'notes' => "Made from bill {$bill->bill_no}, which was billed with no visit.", 'created_by' => $request->user()->id,
                ]);
            }
            $bill->forceFill(['appointment_id' => $visit->id, 'kind' => 'appointment'])->save();

            return $visit;
        });
        AuditLog::record('bill.made_visit', $bill->patient_id, $bill, "Bill {$bill->bill_no} · made a visit to ".$visit->doctor?->name.' on '.$at->format('j M Y').': its consultation was billed with no visit');

        return response()->json($this->present($bill));
    }

    /**
     * Gives, changes or takes off the rupee discount on one line already on the bill: a service or a lab test alike.
     * Why it is given and who allowed it is kept on the bill, as for every discount. If the bill then comes to less
     * than was paid, `refund_excess` hands the difference back in the same step, as the bill discount does.
     */
    public function discountItem(Request $request, Bill $bill, BillItem $item): JsonResponse
    {
        abort_unless($item->bill_id === $bill->id, 404);
        $bill = $this->forChange($request, $bill);
        $data = $request->validate([
            'line_discount' => ['required', 'numeric', 'min:0', 'max:9999999'],
            'refund_excess' => ['sometimes', 'boolean'],
            'refund_mode' => ['nullable', 'required_if:refund_excess,true', Rule::in(Payment::MODES)],
        ] + DiscountWhy::RULES);

        // The line as it stands now that the bill is held.
        $item = $bill->items()->whereKey($item->id)->firstOrFail();
        $before = round((float) $item->discount, 2);
        $after = round((float) $data['line_discount'], 2);
        // Saving the same discount again changes nothing, so it leaves no line in the log.
        if (abs($after - $before) <= 0.004) {
            AuditLog::$written = true;

            return response()->json($this->present($bill));
        }
        BillOnIpd::refuseChange($bill, 'line_discount', 'the discount is given on the IPD bill');

        $charge = round((float) $item->unit_price * (float) $item->quantity, 2);
        if ($after > $charge + 0.004) {
            throw ValidationException::withMessages(['line_discount' => 'The discount cannot be more than the charge.']);
        }
        // GST is worked out on what is left after the discount, as when the line was added.
        $amount = round(max(0, $charge - $after), 2);
        $tax = round($amount * (float) $item->gst_percent / 100, 2);
        $worth = round($bill->subtotal + $bill->tax - $item->amount - $item->tax + $amount + $tax - $bill->discount, 2);
        if ($worth < 0) {
            throw ValidationException::withMessages(['line_discount' => 'With the discount already on the whole bill, this would take the bill below zero. Reduce the bill discount first.']);
        }
        $excess = round($bill->paid - $worth, 2);
        if ($excess > 0 && ! ($data['refund_excess'] ?? false)) {
            throw ValidationException::withMessages(['line_discount' => "This discount would bring the bill below what is already paid. Refund ₹{$excess} as well, or refund first."]);
        }

        $wasWorth = round((float) $bill->total, 2);
        DB::transaction(function () use ($bill, $item, $data, $after, $amount, $tax, $excess, $request) {
            if ($after > 0) {
                DiscountWhy::need($bill, $data);
            } elseif ((float) $bill->discount <= 0 && ! $bill->items()->whereKeyNot($item->id)->where('discount', '>', 0)->exists()) {
                // The last discount on the bill is gone, and its reason with it.
                $bill->forceFill(['discount_reason' => null, 'discount_allowed_by' => null]);
            }
            if ($excess > 0) {
                $bill->payments()->create(['type' => 'refund', 'amount' => $excess, 'mode' => $data['refund_mode'], 'reference' => 'Discount given after payment', 'received_by' => $request->user()->id]);
            }
            $item->update(['discount' => $after, 'amount' => $amount, 'tax' => $tax]);
            $bill->recalculate();
        });

        $money = fn (float $rupees) => '₹'.number_format($rupees, 2);
        AuditLog::record('bill.discount', $bill->patient_id, $bill, "{$bill->bill_no} · discount on {$item->description} {$money($before)} → {$money($after)} · bill {$money($wasWorth)} → {$money((float) $bill->total)}"
            .($excess > 0 ? " · {$money($excess)} refunded" : '').($after > 0 ? DiscountWhy::note($bill) : ''));

        return response()->json($this->present($bill));
    }

    public function removeItem(Request $request, Bill $bill, BillItem $item): JsonResponse
    {
        abort_unless($item->bill_id === $bill->id, 404);
        $bill = $this->forChange($request, $bill);
        BillOnIpd::refuseChange($bill, 'item', 'its lines cannot be removed here');

        $remaining = $bill->subtotal + $bill->tax - $item->amount - $item->tax;
        if ($remaining - $bill->discount < $bill->paid) {
            throw ValidationException::withMessages(['item' => 'Removing this would bring the bill below what is already paid. Refund the difference first.']);
        }

        // A lab bill's line stands for tests on the lab's order: they come off the order with it, unless the lab has begun.
        if ($bill->kind === 'lab' && ($order = $bill->labOrder()->with('items')->first())) {
            if ($bill->items()->count() <= 1) {
                throw ValidationException::withMessages(['item' => 'This is the only line on the bill. Cancel the bill instead.']);
            }
            $package = str_ends_with($item->description, ' (package)') ? substr($item->description, 0, -strlen(' (package)')) : null;
            $tests = $package !== null
                ? $order->items->where('package_name', $package)
                : $order->items->whereNull('package_name')->where('test_name', $item->description)->sortByDesc('id')->take((int) $item->quantity);
            if ($tests->contains(fn ($test) => $test->stage !== 'booked')) {
                throw ValidationException::withMessages(['item' => "The lab has already taken the sample or entered results for {$item->description}, so it cannot be removed. Give a refund on the bill instead."]);
            }
            foreach ($tests as $test) {
                $test->results()->delete();
                $test->delete();
            }
            // The same test left once on the order needs no number; left more than once, they are numbered afresh.
            foreach ($order->items()->orderBy('id')->get()->groupBy('lab_test_id') as $same) {
                $same->values()->each(fn ($test, int $at) => $test->update(['repeat_no' => $same->count() > 1 ? $at + 1 : null]));
            }
        }

        AuditLog::record('bill.item_removed', $bill->patient_id, $bill, 'Bill '.$bill->bill_no.': '.$item->description.', ₹'.(float) $item->amount);
        $item->delete();
        $bill->recalculate();

        return response()->json($this->present($bill));
    }

    public function addPayment(Request $request, Bill $bill): JsonResponse
    {
        $data = $request->validate([
            'type' => ['required', Rule::in(['payment', 'refund'])],
            'amount' => ['required', 'numeric', 'gt:0'],
            'mode' => ['required', Rule::in(Payment::MODES)],
            'reference' => ['nullable', 'string', 'max:255'],
            // The day the money actually changed hands, when it is entered later.
            'paid_on' => EarlierDay::rule(),
        ], EarlierDay::messages('paid_on'));
        $bill = $this->forChange($request, $bill);
        $at = EarlierDay::at($data['paid_on'] ?? null);
        EarlierDay::notBefore($at, $bill->created_at);
        unset($data['paid_on']);

        if ($data['type'] === 'payment' && $data['amount'] > $bill->due) {
            throw ValidationException::withMessages(['amount' => "Only ₹{$bill->due} is due on this bill."]);
        }
        if ($data['type'] === 'refund' && $data['amount'] > $bill->paid) {
            throw ValidationException::withMessages(['amount' => "Only ₹{$bill->paid} has been paid on this bill."]);
        }
        // Money that is being collected through an IPD bill was never received here, so it cannot be handed back here.
        $received = round($bill->paid - BillOnIpd::held($bill), 2);
        if ($data['type'] === 'refund' && $data['amount'] > $received) {
            throw ValidationException::withMessages(['amount' => $received > 0
                ? "Only ₹{$received} was received on this bill; the rest is on an IPD bill and is settled there."
                : 'Nothing was received on this bill: it is on an IPD bill and is settled there.']);
        }

        EarlierDay::date($bill->payments()->make($data + ['received_by' => $request->user()->id]), $at)->save();
        $bill->recalculate();
        AuditLog::record('bill.payment', $bill->patient_id, $bill, 'Bill '.$bill->bill_no.': '.($data['type'] === 'refund' ? 'refunded' : 'received').' ₹'.(float) $data['amount'].' by '.$data['mode']);
        EarlierDay::log($at, $bill->patient_id, $bill, 'Bill '.$bill->bill_no.': ₹'.(float) $data['amount'].' '.($data['type'] === 'refund' ? 'refunded' : 'received'));

        return response()->json($this->present($bill), 201);
    }

    /**
     * Cancels a bill made by mistake. Whatever was paid on it is refunded today, the bill then counts for nothing,
     * and it stays on record with who cancelled it and why. A lab bill takes its lab order with it, which is why
     * it is refused once the lab has started on the tests; so is a bill that has gone onto an IPD bill, one paid
     * from a deposit, and one of a day that is closed.
     */
    public function cancel(Request $request, Bill $bill): JsonResponse
    {
        abort_unless($request->user()->allows('canDeleteBills'), 403, 'You are not allowed to cancel bills.');
        $bill = $this->forChange($request, $bill);
        $data = $request->validate([
            'reason' => ['required', 'string', 'min:3', 'max:255'],
            'refund_mode' => ['nullable', Rule::in(Payment::MODES)],
        ], ['reason.required' => 'Say why this bill is being cancelled.']);

        $by = fn (string $mode) => round((float) $bill->payments()->where('mode', $mode)->where('type', 'payment')->sum('amount') - (float) $bill->payments()->where('mode', $mode)->where('type', 'refund')->sum('amount'), 2);
        if ($by('ipd') > 0) {
            throw ValidationException::withMessages(['reason' => 'This bill is on an IPD bill. Remove it from the IPD bill first.']);
        }
        if ($by('deposit') > 0) {
            throw ValidationException::withMessages(['reason' => "₹{$by('deposit')} of this bill was paid from the patient's deposit, so it cannot be cancelled here. Refund it on the bill instead."]);
        }
        $order = $bill->labOrder()->with('items')->first();
        if ($order && ($order->items->contains(fn ($item) => $item->stage !== 'booked') || $order->files()->exists())) {
            throw ValidationException::withMessages(['reason' => "The lab has already taken the sample or entered results for {$order->order_no}, so this bill cannot be cancelled. Give a refund on the bill instead."]);
        }
        if ($bill->paid > 0 && empty($data['refund_mode'])) {
            throw ValidationException::withMessages(['refund_mode' => "Choose how the ₹{$bill->paid} already paid is being given back."]);
        }

        $was = $bill->total;
        if ($bill->paid > 0) {
            $bill->payments()->create(['type' => 'refund', 'amount' => $bill->paid, 'mode' => $data['refund_mode'], 'reference' => 'Bill cancelled', 'received_by' => $request->user()->id]);
        }
        // Nothing was done for these tests, so the order leaves the lab's work list with the bill.
        $order?->delete();
        $bill->forceFill(['cancelled_at' => now(), 'cancelled_by' => $request->user()->id, 'cancel_reason' => $data['reason']]);
        $bill->recalculate();
        AuditLog::record('bill.cancelled', $bill->patient_id, $bill, "Bill {$bill->bill_no} of ₹{$was} cancelled: {$data['reason']}".($order ? " (lab order {$order->order_no} removed)" : ''));

        return response()->json($this->present($bill));
    }

    /**
     * Whether this person may change the bill, and the bill as it stands this instant. Front desk staff work on every bill;
     * lab staff only on lab bills. The row is held until the request is saved, so two requests arriving together
     * (a double click, or two desks) are taken one after the other and the second sees what the first did.
     */
    private function forChange(Request $request, Bill $bill): Bill
    {
        $user = $request->user();
        abort_unless($user->allows('canWorkFrontDesk') || ($bill->kind === 'lab' && $user->allows('canRunLab')), 403, 'You are not allowed to change this bill.');

        $bill = Bill::whereKey($bill->id)->lockForUpdate()->firstOrFail();
        if ($bill->cancelled_at) {
            throw ValidationException::withMessages(['bill' => 'This bill has been cancelled, so nothing more can be done on it.']);
        }

        return $bill;
    }

    /**
     * Corrects how a payment or refund was taken when it was entered under the wrong mode: cash put down as UPI, and the like.
     * The amount and the day stay as they are, and the change is kept in the record with who made it and why.
     */
    public function updatePayment(Request $request, Bill $bill, Payment $payment): JsonResponse
    {
        abort_unless($payment->bill_id === $bill->id, 404);
        $bill = $this->forChange($request, $bill);

        $data = $request->validate([
            'mode' => ['required', Rule::in(Payment::MODES)],
            'reference' => ['nullable', 'string', 'max:255'],
            'reason' => ['required', 'string', 'min:3', 'max:255'],
        ], ['reason.required' => 'Say why the payment mode is being changed.']);

        // Money taken from a deposit, or moved onto an IPD bill, was never cash or card at the counter.
        if (! in_array($payment->mode, Payment::MODES, true)) {
            throw ValidationException::withMessages(['mode' => 'This entry is not money taken at the counter, so its mode cannot be changed.']);
        }
        $reference = $data['reference'] ?? null;
        if ($payment->mode === $data['mode'] && $payment->reference === $reference) {
            throw ValidationException::withMessages(['mode' => 'That is already how this payment is recorded.']);
        }

        $was = $payment->mode;
        $payment->update(['mode' => $data['mode'], 'reference' => $reference]);
        AuditLog::record('bill.payment_mode', $bill->patient_id, $bill, 'Bill '.$bill->bill_no.': '.($payment->type === 'refund' ? 'refund' : 'payment').' of ₹'.(float) $payment->amount
            .' on '.$payment->created_at->format('j M Y').' changed from '.$was.' to '.$data['mode'].($reference ? " ({$reference})" : '').'. Reason: '.$data['reason']);

        return response()->json($this->present($bill));
    }

    private function present(Bill $bill): Bill
    {
        $bill = $bill->fresh()->load([
            'items', 'payments.receiver:id,name', 'canceller:id,name', 'labOrder:id,bill_id,order_no', 'patient:id,uhid,title,name,gender,date_of_birth,mobile,address,city',
            'appointment:id,doctor_id,scheduled_at', 'appointment.doctor:id,name',
        ]);
        // What the patient has on deposit, so the desk can offer to use it.
        $bill->setAttribute('deposit_balance', PatientDeposit::balance($bill->patient_id));

        return $bill;
    }
}
