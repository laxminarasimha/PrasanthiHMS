<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\Bill;
use App\Models\LabOrder;
use App\Models\LabOrderFile;
use App\Models\LabOrderItem;
use App\Models\LabPackage;
use App\Models\LabResult;
use App\Models\LabTest;
use App\Models\Patient;
use App\Models\Setting;
use App\Support\PhoneNotice;
use App\Support\CriticalValues;
use App\Support\BillOnIpd;
use App\Support\DiscountWhy;
use App\Support\EarlierDay;
use App\Support\LabDepartments;
use App\Support\LabRanges;
use App\Support\LabTemplate;
use App\Support\Referral;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\StreamedResponse;

class LabController extends Controller
{
    /** The most times one test may be put on one order. */
    private const MOST_TIMES = 9;

    private const ORDER_WITH = ['patient:id,uhid,title,name,gender,date_of_birth,mobile', 'items:id,lab_order_id,test_name,repeat_no,package_name,collected_at,reported_at,approved_at,outside_lab,sent_at'];

    // ---- Test catalogue ----

    public function tests(Request $request): JsonResponse
    {
        return response()->json(
            // Screens that only pick tests ask for the short list, without each test's report template.
            LabTest::when(! $request->boolean('brief'), fn ($q) => $q->with('parameters'))
                ->when(! $request->boolean('all'), fn ($q) => $q->where('is_active', true))
                ->orderBy('print_order')->orderBy('name')
                ->get()
        );
    }

    public function storeTest(Request $request): JsonResponse
    {
        $this->authorizeLab($request);

        return response()->json($this->saveTest(new LabTest, $request), 201);
    }

    public function updateTest(Request $request, LabTest $test): JsonResponse
    {
        $this->authorizeLab($request);

        return response()->json($this->saveTest($test, $request));
    }

    /**
     * Tests not yet filed under a department, each with the department its name suggests, for a person to look
     * over and correct before anything is saved.
     */
    public function departmentSuggestions(Request $request): JsonResponse
    {
        $this->authorizeLab($request);
        $listed = Setting::group('lab', Setting::LAB_DEFAULTS)['departments'];

        return response()->json(
            LabTest::where(fn ($q) => $q->whereNull('department')->orWhere('department', ''))->orderBy('print_order')->orderBy('name')->get(['id', 'name', 'kind', 'is_active'])
                ->map(function (LabTest $test) use ($listed) {
                    $guess = LabDepartments::guess($test->name);

                    // Only a department the hospital actually keeps is suggested.
                    return ['id' => $test->id, 'name' => $test->name, 'is_active' => $test->is_active, 'suggested' => in_array($guess, $listed, true) ? $guess : null];
                })
        );
    }

    /** Files many tests under their departments in one go. Orders already made keep what they were printed with. */
    public function assignDepartments(Request $request): JsonResponse
    {
        $this->authorizeLab($request);
        $data = $request->validate([
            'tests' => ['required', 'array', 'min:1', 'max:2000'],
            'tests.*.id' => ['required', 'integer', 'distinct', 'exists:lab_tests,id'],
            'tests.*.department' => ['nullable', 'string', 'max:255'],
        ]);
        DB::transaction(function () use ($data) {
            foreach ($data['tests'] as $row) {
                LabTest::whereKey($row['id'])->update(['department' => filled($row['department'] ?? null) ? trim($row['department']) : null]);
            }
        });

        return response()->json(['updated' => count($data['tests'])]);
    }

    /** Sets the order tests appear in pick lists and on printed reports: the ids given, first to last. */
    public function orderTests(Request $request): JsonResponse
    {
        $this->authorizeLab($request);
        $data = $request->validate(['ids' => ['required', 'array', 'min:1', 'max:5000'], 'ids.*' => ['integer', 'distinct', 'exists:lab_tests,id']]);

        DB::transaction(function () use ($data) {
            foreach (array_values($data['ids']) as $index => $id) {
                LabTest::whereKey($id)->update(['print_order' => $index + 1]);
            }
        });

        return $this->tests($request->merge(['all' => true]));
    }

    private function saveTest(LabTest $test, Request $request): LabTest
    {
        $text = $request->input('kind') === 'text';

        $data = $request->validate([
            'code' => ['nullable', 'string', 'max:30'],
            'name' => ['required', 'string', 'max:255'],
            'kind' => ['nullable', Rule::in(['values', 'text'])],
            'department' => ['nullable', 'string', 'max:255'],
            'sample_type' => ['nullable', 'string', 'max:50'],
            'price' => ['required', 'numeric', 'min:0', 'max:9999999'],
            'print_order' => ['nullable', 'integer', 'min:0', 'max:65000'],
            'default_comment' => ['nullable', 'string', 'max:5000'],
            // How to read the result, printed small under the test when the lab chooses to. Left out by a screen opened
            // before it existed: what is kept then stays.
            'interpretation' => ['sometimes', 'nullable', 'string', 'max:3000'],
            'is_active' => ['sometimes', 'boolean'],
            // A test sent to another lab: that lab's name, and what it charges the hospital.
            'outside_lab' => ['sometimes', 'nullable', 'string', 'max:255'],
            'outside_cost' => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:9999999'],
            // A written report (ECG, X-ray) has no parameters; a values report needs at least one.
            'parameters' => [$text ? 'nullable' : 'required', 'array', $text ? 'min:0' : 'min:1', 'max:120'],
            'parameters.*.name' => ['required', 'string', 'max:255'],
            'parameters.*.is_heading' => ['sometimes', 'boolean'],
            'parameters.*.unit' => ['nullable', 'string', 'max:30'],
            'parameters.*.reference_range' => ['nullable', 'string', 'max:255'],
            'parameters.*.method' => ['nullable', 'string', 'max:255'],
            // Extra normal ranges of a parameter, each for a sex, an age band, or both. See App\Support\LabRanges.
            'parameters.*.ranges' => ['sometimes', 'nullable', 'array', 'max:12'],
            'parameters.*.ranges.*.sex' => ['nullable', Rule::in(['male', 'female'])],
            'parameters.*.ranges.*.age_from' => ['nullable', 'integer', 'min:0', 'max:999'],
            'parameters.*.ranges.*.age_to' => ['nullable', 'integer', 'min:0', 'max:999'],
            'parameters.*.ranges.*.age_unit' => ['nullable', Rule::in(LabRanges::UNITS)],
            'parameters.*.ranges.*.range' => ['required', 'string', 'max:255'],
        ], [
            'parameters.required' => 'Add at least one parameter to report.',
            'parameters.*.name.required' => 'Name every parameter or remove the empty row.',
            'parameters.*.ranges.*.range.required' => 'Type the normal range on every age or sex line, or remove the line.',
        ]);
        foreach ($data['parameters'] ?? [] as $row) {
            foreach ($row['ranges'] ?? [] as $extra) {
                [$from, $to] = [$extra['age_from'] ?? null, $extra['age_to'] ?? null];
                if (blank($extra['sex'] ?? null) && $from === null && $to === null) {
                    throw ValidationException::withMessages(['parameters' => "{$row['name']}: say which sex or age each extra range is for, or remove the line."]);
                }
                if ($from !== null && $to !== null && (int) $to < (int) $from) {
                    throw ValidationException::withMessages(['parameters' => "{$row['name']}: the upper age cannot be below the lower age."]);
                }
            }
        }
        if (array_key_exists('outside_lab', $data)) {
            $data['outside_lab'] = filled($data['outside_lab']) ? trim($data['outside_lab']) : null;
            $data['outside_cost'] = $data['outside_lab'] && filled($data['outside_cost'] ?? null) ? $data['outside_cost'] : null;
        }

        return DB::transaction(function () use ($test, $data, $text, $request) {
            $parameters = $text ? [] : ($data['parameters'] ?? []);
            unset($data['parameters']);
            $test->fill($data + ['print_order' => 0, 'kind' => 'values'])->save();

            // These rows are the template as it stands now. What it was before is kept in its versions.
            $test->parameters()->delete();
            foreach (array_values($parameters) as $position => $row) {
                $test->parameters()->create(['ranges' => LabRanges::clean($row['ranges'] ?? null) ?: null] + $row + ['position' => $position]);
            }
            $test->load('parameters');

            // A change to what the report reads as becomes the next version; a change of price or filing does not.
            $version = LabTemplate::current($test, $request->user(), 'saved');
            if ($version->wasRecentlyCreated) {
                AuditLog::record('lab.template', null, $test, "{$test->name} · version {$version->version} · {$version->change}");
            }

            return $test;
        });
    }

    /** Every version of one test's report template, newest first, with how many reports were made with each. */
    public function versions(LabTest $test): JsonResponse
    {
        $reports = LabOrderItem::where('lab_test_id', $test->id)->whereNotNull('template_version')
            ->selectRaw('template_version, COUNT(*) as reports, SUM(approved_at IS NOT NULL) as approved')->groupBy('template_version')->get()->keyBy('template_version');

        return response()->json($test->versions()->with('author:id,name')->get()->map(fn ($v) => [
            'version' => $v->version, 'is_current' => (int) $v->version === (int) $test->version,
            'name' => $v->name, 'kind' => $v->kind, 'default_comment' => $v->default_comment, 'parameters' => $v->parameters,
            'source' => $v->source, 'change' => $v->change, 'created_at' => $v->created_at?->format('Y-m-d H:i'), 'by' => $v->author?->name,
            'reports' => (int) ($reports[$v->version]->reports ?? 0), 'approved' => (int) ($reports[$v->version]->approved ?? 0),
        ]));
    }

    // ---- Packages: several tests sold together for one price ----

    public function packages(Request $request): JsonResponse
    {
        return response()->json(
            LabPackage::with('tests:id,name,price')->when(! $request->boolean('all'), fn ($q) => $q->where('is_active', true))->orderBy('name')->get()
        );
    }

    public function storePackage(Request $request): JsonResponse
    {
        $this->authorizeLab($request);

        return response()->json($this->savePackage(new LabPackage, $request), 201);
    }

    public function updatePackage(Request $request, LabPackage $package): JsonResponse
    {
        $this->authorizeLab($request);

        return response()->json($this->savePackage($package, $request));
    }

    private function savePackage(LabPackage $package, Request $request): LabPackage
    {
        $data = $request->validate([
            'name' => ['required', 'string', 'max:255'],
            'price' => ['required', 'numeric', 'min:0', 'max:9999999'],
            'is_active' => ['sometimes', 'boolean'],
            'test_ids' => ['required', 'array', 'min:2', 'max:80'],
            'test_ids.*' => ['integer', 'distinct', 'exists:lab_tests,id'],
        ], ['test_ids.min' => 'A package needs at least two tests.']);

        return DB::transaction(function () use ($package, $data) {
            $package->fill($data)->save();
            $package->tests()->sync($data['test_ids']);

            return $package->load('tests:id,name,price');
        });
    }

    // ---- Lab preferences ----

    public function settings(): JsonResponse
    {
        return response()->json($this->labSettings());
    }

    /**
     * The lab preferences as the screens need them: signature images are sent as embedded pictures
     * so the printed report can show them, and where they are stored is left out.
     *
     * @return array<string, mixed>
     */
    private function labSettings(): array
    {
        $settings = Setting::group('lab', Setting::LAB_DEFAULTS);
        // The lab's critical limits: its own list once saved, the usual ones until then.
        $settings[CriticalValues::SETTING] = CriticalValues::list();
        foreach ([1, 2] as $slot) {
            $path = $settings["technician_{$slot}_signature_path"] ?? null;
            unset($settings["technician_{$slot}_signature_path"]);
            $settings["technician_{$slot}_signature"] = $path && Storage::disk('local')->exists($path)
                ? 'data:'.Storage::disk('local')->mimeType($path).';base64,'.base64_encode(Storage::disk('local')->get($path))
                : null;
        }

        return $settings;
    }

    /** Stores a picture of a technician's signature, printed above their name on reports. */
    public function saveSignature(Request $request): JsonResponse
    {
        $this->authorizeLab($request);
        $data = $request->validate([
            'slot' => ['required', Rule::in([1, 2])],
            'file' => ['required', 'file', 'max:300', 'mimes:png,jpg,jpeg'],
        ], ['file.max' => 'The signature picture must be 300 KB or smaller.', 'file.mimes' => 'Use a PNG or JPG picture of the signature.']);

        $this->forgetSignature((int) $data['slot'], $request->file('file')->store('lab-signatures', 'local'));

        return response()->json($this->labSettings());
    }

    public function destroySignature(Request $request, int $slot): JsonResponse
    {
        $this->authorizeLab($request);
        abort_unless(in_array($slot, [1, 2], true), 404);
        $this->forgetSignature($slot, null);

        return response()->json($this->labSettings());
    }

    /** Replaces (or clears) one signature picture and deletes the old file. */
    private function forgetSignature(int $slot, ?string $newPath): void
    {
        $settings = Setting::group('lab', Setting::LAB_DEFAULTS);
        $key = "technician_{$slot}_signature_path";
        if (! empty($settings[$key])) {
            Storage::disk('local')->delete($settings[$key]);
        }
        $settings[$key] = $newPath;
        Setting::updateOrCreate(['key' => 'lab'], ['value' => $settings]);
    }

    public function saveSettings(Request $request): JsonResponse
    {
        $this->authorizeLab($request);

        $data = $request->validate([
            'lab_name' => ['nullable', 'string', 'max:255'],
            'lab_address' => ['nullable', 'string', 'max:500'],
            'technician_1' => ['nullable', 'string', 'max:255'],
            'technician_2' => ['nullable', 'string', 'max:255'],
            'letterhead_top_mm' => ['required', 'integer', 'between:0,150'],
            'letterhead_bottom_mm' => ['required', 'integer', 'between:0,100'],
            'each_test_on_new_page' => ['required', 'boolean'],
            'allow_print_without_payment' => ['required', 'boolean'],
            'print_sample_date' => ['required', 'boolean'],
            'print_approved_date' => ['required', 'boolean'],
            'approval_required' => ['required', 'boolean'],
            'tabular_print' => ['sometimes', 'boolean'],
            'departments' => ['sometimes', 'array', 'max:40'],
            'departments.*' => ['required', 'string', 'max:60', 'distinct:ignore_case'],
            'group_by_department' => ['sometimes', 'boolean'],
            'department_on_new_page' => ['sometimes', 'boolean'],
            'print_method' => ['sometimes', 'boolean'],
            'print_end_mark' => ['sometimes', 'boolean'],
            'abnormal_in_red' => ['sometimes', 'boolean'],
            'print_interpretation' => ['sometimes', 'boolean'],
            'print_critical_informed' => ['sometimes', 'boolean'],
            'print_template_version' => ['sometimes', 'boolean'],
            'print_outside_lab' => ['sometimes', 'boolean'],
            'label_width_mm' => ['sometimes', 'integer', 'between:20,120'],
            'label_height_mm' => ['sometimes', 'integer', 'between:10,100'],
            'label_barcode' => ['sometimes', 'boolean'],
            'report_note' => ['sometimes', 'nullable', 'string', 'max:500'],
        ] + CriticalValues::rules(), ['departments.*.distinct' => 'The same department is in the list twice.']);
        if (array_key_exists(CriticalValues::SETTING, $data)) {
            $data[CriticalValues::SETTING] = CriticalValues::clean($data[CriticalValues::SETTING]);
        }
        if (array_key_exists('departments', $data)) {
            $data['departments'] = array_values(array_map('trim', $data['departments']));
        }
        if (array_key_exists('report_note', $data)) {
            $data['report_note'] = (string) $data['report_note'];
        }

        // Keep what this form does not send, such as the signature pictures.
        Setting::updateOrCreate(['key' => 'lab'], ['value' => array_merge(Setting::group('lab', Setting::LAB_DEFAULTS), $data)]);

        return response()->json($this->labSettings());
    }

    // ---- Orders ----

    /**
     * One day's lab orders; with `q` every matching order; with `patient_id` that patient's recent orders and results.
     * With `patient_id` and `list`, the lab's own list for that one patient: every day, as the day's list shows them.
     */
    public function orders(Request $request): JsonResponse
    {
        $filters = $request->validate([
            'date' => ['nullable', 'date'],
            // Find reports: every order between two days, with or without a patient's name or number.
            'from' => ['nullable', 'date', 'required_with:to'],
            'to' => ['nullable', 'date', 'required_with:from', 'after_or_equal:from'],
            'q' => ['nullable', 'string', 'max:100'],
            'status' => ['nullable', Rule::in(['pending', 'partial', 'completed'])],
            'patient_id' => ['nullable', 'integer'],
            'list' => ['nullable', 'boolean'],
        ]);
        $patientId = $filters['patient_id'] ?? null;
        $history = $patientId && ! $request->boolean('list');
        $term = trim((string) ($filters['q'] ?? ''));
        $between = ! $patientId && filled($filters['from'] ?? null) ? [Carbon::parse($filters['from'])->startOfDay(), Carbon::parse($filters['to'])->endOfDay()] : null;

        $orders = LabOrder::query()
            ->when($patientId, fn ($q) => $q->where('patient_id', $patientId))
            ->when($between, fn ($q) => $q->whereBetween('ordered_at', $between))
            ->when($term === '' && ! $patientId && ! $between, fn ($q) => $q->whereDate('ordered_at', $filters['date'] ?? today()))
            ->when($term !== '', fn ($q) => $q->where(fn ($w) => $w
                ->where('order_no', 'like', "{$term}%")
                ->orWhereHas('patient', fn ($p) => $p->where('name', 'like', "%{$term}%")
                    ->orWhere('mobile', 'like', "{$term}%")
                    ->orWhere(fn ($id) => Patient::idStarts($id, $term)))))
            ->when($filters['status'] ?? null, fn ($q, $s) => $q->where('status', $s))
            // A patient's history is shown with the values, so the doctor can read them in the visit pad.
            ->with($history ? ['items.results'] : self::ORDER_WITH)
            ->with(['bill' => fn ($bill) => $bill->select('id', 'bill_no', 'total', 'paid')->withIpdTransfers()])
            ->latest('ordered_at')->latest('id')
            ->limit($history ? 15 : ($between ? 500 : 200))
            ->get();
        self::markInpatients($orders);

        return response()->json($orders);
    }

    /**
     * Creates the order, a result sheet for every test, and the bill, in one step.
     * Tests can be chosen one by one, as packages, or both; a package is billed as one line at its own price.
     */
    public function storeOrder(Request $request): JsonResponse
    {
        $data = $request->validate([
            'patient_id' => ['required', 'exists:patients,id'],
            'appointment_id' => ['nullable', 'exists:appointments,id'],
            'referred_by' => ['nullable', 'string', 'max:255'],
            'test_ids' => ['nullable', 'required_without:package_ids', 'array', 'max:60'],
            'test_ids.*' => ['integer', 'distinct', Rule::exists('lab_tests', 'id')->where('is_active', true)],
            'package_ids' => ['nullable', 'array', 'max:20'],
            'package_ids.*' => ['integer', 'distinct', Rule::exists('lab_packages', 'id')->where('is_active', true)],
            // How many times a test is done on this order, by its id: a CBP repeated the same day is 2. Left out, it is once.
            'test_counts' => ['nullable', 'array'],
            'test_counts.*' => ['integer', 'between:1,'.self::MOST_TIMES],
            // The day the tests were asked for, when an order that was missed is being entered later.
            'billed_on' => EarlierDay::rule(),
            // Ordered from an IPD case: the lab bill goes on that case's bill in the same step.
            'admission_id' => ['nullable', 'integer', 'exists:admissions,id'],
            // The front desk adding more tests later in the day: they join this order and its bill instead of a new one.
            'into_order_id' => ['nullable', 'integer'],
            // Rupees taken off a test or a package on this order, by its id. Why, and who allowed it, is asked once for the bill.
            'test_discounts' => ['nullable', 'array'],
            'test_discounts.*' => ['numeric', 'min:0', 'max:9999999'],
            'package_discounts' => ['nullable', 'array'],
            'package_discounts.*' => ['numeric', 'min:0', 'max:9999999'],
        ] + DiscountWhy::RULES, ['test_ids.required_without' => 'Choose at least one test or package.', 'test_counts.*.between' => 'A test can be done 1 to '.self::MOST_TIMES.' times on one order.'] + EarlierDay::messages('billed_on'));
        $at = EarlierDay::at($data['billed_on'] ?? null);

        if (empty($data['test_ids']) && empty($data['package_ids'])) {
            throw ValidationException::withMessages(['test_ids' => 'Choose at least one test or package.']);
        }

        if (isset($data['admission_id'])) {
            abort_unless($request->user()->allows('canWorkIpd') || $request->user()->allows('canRunLab'), 403, 'You are not allowed to order tests on an IPD case.');
        }

        $order = DB::transaction(function () use ($data, $request, $at) {
            $user = $request->user();
            // The case is held while this is saved, so it cannot be closed or its bill approved half-way through. It was held
            // at the very start of the request's step, before the checks above read anything (MoneyInOneStep, see
            // Admission::hold), so it is read here as it is now and its totals take in every line saved before.
            $admission = isset($data['admission_id']) ? Admission::hold($data['admission_id']) : null;
            if ($admission) {
                if ($admission->status !== 'admitted') {
                    throw ValidationException::withMessages(['admission_id' => 'This patient is no longer admitted. Order the tests in the lab, or reopen the case.']);
                }
                if ((int) $admission->patient_id !== (int) $data['patient_id']) {
                    throw ValidationException::withMessages(['admission_id' => 'That IPD case belongs to another patient.']);
                }
                if ($admission->bill_approved_at) {
                    throw ValidationException::withMessages(['admission_id' => "The bill of {$admission->ipd_no} has been approved, so nothing more can go on it. Withdraw the approval there, or order the tests in the lab."]);
                }
                if ($at && $at->toDateString() < $admission->admitted_at->toDateString()) {
                    throw ValidationException::withMessages(['billed_on' => "This patient was admitted on {$admission->admitted_at->format('j M Y')}, so nothing of an earlier day can go on {$admission->ipd_no}."]);
                }
            }
            // Whose tests these are: a normal range can depend on the patient's age and sex.
            $patient = Patient::find($data['patient_id']);
            // More tests for an order already made today: they go on that order and its bill, held while this is saved.
            $into = ! $admission && isset($data['into_order_id'])
                ? LabOrder::whereKey($data['into_order_id'])->where('patient_id', $data['patient_id'])->whereNull('admission_id')->lockForUpdate()->first()
                : null;
            $intoBill = $into ? Bill::whereKey($into->bill_id)->whereNull('cancelled_at')->first() : null;
            if ($into && $intoBill) {
                [$bill, $order] = [$intoBill, $into];
            } else {
                $bill = EarlierDay::date(new Bill([
                    'branch_id' => $user->branch_id,
                    'patient_id' => $data['patient_id'],
                    'appointment_id' => $data['appointment_id'] ?? null,
                    'kind' => 'lab',
                    'created_by' => $user->id,
                ]), $at);
                $bill->save();

                $order = LabOrder::create([
                    'branch_id' => $user->branch_id,
                    'patient_id' => $data['patient_id'],
                    'appointment_id' => $data['appointment_id'] ?? null,
                    'bill_id' => $bill->id,
                    'admission_id' => $admission?->id,
                    ...Referral::fields($data['referred_by'] ?? null),
                    'ordered_at' => $at ?? now(),
                    'created_by' => $user->id,
                ]);
            }
            $before = $order->items()->pluck('id')->all();

            // How many times each test is put on the order by this request.
            $added = [];
            $addTest = function (LabTest $test, ?string $package, float $price) use ($order, $patient, &$added) {
                $added[$test->id] = ($added[$test->id] ?? 0) + 1;

                $item = $order->items()->create([
                    'lab_test_id' => $test->id,
                    // The version of the template these result lines are copied from, written down if it is new.
                    'template_version' => LabTemplate::current($test)->version,
                    'test_name' => $test->name,
                    'kind' => $test->kind,
                    'package_name' => $package,
                    'department' => $test->department,
                    'sample_type' => $test->sample_type,
                    'price' => $price,
                    'remarks' => $test->default_comment,
                    'outside_lab' => $test->outside_lab,
                    'outside_cost' => $test->outside_lab ? $test->outside_cost : null,
                ]);
                foreach ($test->parameters as $parameter) {
                    $item->results()->create([
                        'parameter' => $parameter->name,
                        'is_heading' => $parameter->is_heading,
                        'unit' => $parameter->unit,
                        // The range for this patient: one set for their age or sex if the template has it, otherwise the plain one.
                        'reference_range' => LabRanges::pick($parameter->reference_range, $parameter->ranges, $patient),
                        'method' => $parameter->method,
                        'position' => $parameter->position,
                    ]);
                }
            };

            // The rupees taken off one line of the bill: never more than the line is worth, and never without a reason.
            $off = function (string $field, int $id, string $name, float $worth) use ($bill, $data, $admission): float {
                $discount = round((float) ($data[$field][$id] ?? 0), 2);
                if ($discount <= 0) {
                    return 0.0;
                }
                if ($admission) {
                    throw ValidationException::withMessages([$field => 'Tests ordered from an IPD case go on the IPD bill at their price. Give the discount on the IPD bill.']);
                }
                if ($discount > $worth + 0.004) {
                    throw ValidationException::withMessages([$field => "The discount on {$name} cannot be more than its charge."]);
                }
                DiscountWhy::need($bill, $data);

                return $discount;
            };

            foreach (LabPackage::with('tests.parameters')->whereIn('id', $data['package_ids'] ?? [])->orderBy('name')->get() as $package) {
                foreach ($package->tests as $test) {
                    if (! isset($added[$test->id])) { // once, even when two packages both have it
                        $addTest($test, $package->name, 0);
                    }
                }
                $bill->addLine($package->name.' (package)', $package->price, 1, 0, null, $off('package_discounts', $package->id, $package->name, (float) $package->price));
            }

            foreach (LabTest::with('parameters')->whereIn('id', $data['test_ids'] ?? [])->orderBy('print_order')->orderBy('name')->get() as $test) {
                // A test inside a chosen package is done once there: only the times beyond that are done and charged singly.
                $more = (int) ($data['test_counts'][$test->id] ?? 1) - ($added[$test->id] ?? 0);
                for ($n = 0; $n < $more; $n++) {
                    $addTest($test, null, $test->price);
                }
                if ($more > 0) {
                    $bill->addLine($test->name, $test->price, $more, 0, null, $off('test_discounts', $test->id, $test->name, (float) $test->price * $more));
                }
            }

            // A test that is on the order more than once is numbered, so the lab and the report tell the samples apart.
            foreach ($order->items()->orderBy('id')->get()->groupBy('lab_test_id') as $same) {
                if ($same->count() > 1) {
                    $same->values()->each(fn (LabOrderItem $item, int $at) => $item->update(['repeat_no' => $at + 1]));
                }
            }

            if ($admission) {
                BillOnIpd::put($admission, $bill->fresh(), $user->id);
            }
            $order->addedTo = count($before) > 0;
            $order->newItems = $order->items()->whereNotIn('id', $before)->pluck('id')->all();

            return $order;
        });

        [$addedTo, $new] = [(bool) $order->addedTo, $order->newItems];
        unset($order->addedTo, $order->newItems);
        $made = $order->items()->whereIn('id', $new)->get(['test_name', 'repeat_no', 'template_version'])->map(fn (LabOrderItem $i) => $this->withVersion($i))->implode(', ');
        $ward = $order->admission_id ? ' · on the bill of '.Admission::whereKey($order->admission_id)->value('ipd_no') : '';
        AuditLog::record('lab.ordered', $order->patient_id, $order, "{$order->order_no} · ".($addedTo ? 'added: ' : '')."{$made}{$ward}");
        if (! $addedTo) {
            EarlierDay::log($at, $order->patient_id, $order, "Lab order {$order->order_no}");
        }

        return response()->json($this->present($order), 201);
    }

    public function showOrder(LabOrder $order): JsonResponse
    {
        return response()->json($this->present($order));
    }

    /** Notes that the sample has been taken from the patient (or undoes that before any result is entered). */
    public function collectSample(Request $request, LabOrder $order, LabOrderItem $item): JsonResponse
    {
        $this->authorizeLab($request);
        abort_unless($item->lab_order_id === $order->id, 404);

        $collected = $request->validate(['collected' => ['required', 'boolean']])['collected'];
        if (! $collected && $item->reported_at) {
            throw ValidationException::withMessages(['collected' => 'This test already has a result.']);
        }

        $item->update(['collected_at' => $collected ? ($item->collected_at ?? now()) : null, 'collected_by' => $collected ? $request->user()->id : null]
            // A sample that was never taken cannot have been sent anywhere.
            + ($collected ? [] : ['sent_at' => null, 'sent_by' => null]));

        return response()->json($this->present($order));
    }

    /**
     * Where one test on an order is done: at an outside lab, or here after all; and whether its sample has been
     * sent there. A test the hospital always sends out starts with its lab already named.
     */
    public function outside(Request $request, LabOrder $order, LabOrderItem $item): JsonResponse
    {
        $this->authorizeLab($request);
        abort_unless($item->lab_order_id === $order->id, 404);

        $data = $request->validate([
            'outside_lab' => ['sometimes', 'nullable', 'string', 'max:255'],
            'outside_cost' => ['sometimes', 'nullable', 'numeric', 'min:0', 'max:9999999'],
            'sent' => ['sometimes', 'boolean'],
        ]);
        if ($item->reported_at) {
            throw ValidationException::withMessages(['outside_lab' => 'This test already has a result. Reopen it to change where it is done.']);
        }

        if (array_key_exists('outside_lab', $data)) {
            $item->outside_lab = filled($data['outside_lab']) ? trim($data['outside_lab']) : null;
            $item->outside_cost = $item->outside_lab && filled($data['outside_cost'] ?? null) ? $data['outside_cost'] : null;
            if (! $item->outside_lab) {
                $item->sent_at = null;
                $item->sent_by = null;
            }
        }
        if (array_key_exists('sent', $data)) {
            if ($data['sent'] && ! $item->outside_lab) {
                throw ValidationException::withMessages(['sent' => 'Name the outside lab first.']);
            }
            $item->sent_at = $data['sent'] ? ($item->sent_at ?? now()) : null;
            $item->sent_by = $data['sent'] ? ($item->sent_by ?? $request->user()->id) : null;
            if ($data['sent']) {
                // A sample that has left the hospital has been collected.
                $item->collected_at ??= now();
                $item->collected_by ??= $request->user()->id;
            }
        }
        $item->save();
        // A test now done outside no longer holds back the results that are finished here.
        $order->markReady($request->user()->id);

        return response()->json($this->present($order));
    }

    /** The outside labs the hospital has used, for choosing from instead of typing the name again. */
    public function outsideLabs(): JsonResponse
    {
        return response()->json(
            LabTest::whereNotNull('outside_lab')->distinct()->pluck('outside_lab')
                ->merge(LabOrderItem::whereNotNull('outside_lab')->distinct()->pluck('outside_lab'))
                ->map(fn ($name) => trim((string) $name))->filter()->unique(fn ($name) => mb_strtolower($name))->sort(SORT_NATURAL | SORT_FLAG_CASE)->values()
        );
    }

    /**
     * Saves the result of one test: the values, or the written report. `complete` marks it
     * reported (and so collected); reopening it also withdraws any approval.
     */
    public function saveResults(Request $request, LabOrder $order, LabOrderItem $item): JsonResponse
    {
        $this->authorizeLab($request);
        abort_unless($item->lab_order_id === $order->id, 404);

        $data = $request->validate([
            'remarks' => ['nullable', 'string', 'max:5000'],
            'report_text' => ['nullable', 'string', 'max:20000'],
            'complete' => ['sometimes', 'boolean'],
            'results' => ['present', 'array'],
            'results.*.id' => ['required', 'integer'],
            'results.*.value' => ['nullable', 'string', 'max:255'],
            'results.*.flag' => ['nullable', Rule::in(['high', 'low'])],
            // Whom the lab told of a critical value, in its own words: asked for when a result is one.
            'informed' => ['sometimes', 'nullable', 'string', 'min:2', 'max:150'],
        ]);

        // A critical value is not reported in silence: the doctor is told, and the lab says whom it told.
        $names = $item->results()->pluck('parameter', 'id');
        $units = $item->results()->pluck('unit', 'id');
        $limits = CriticalValues::list();
        $critical = collect($data['results'])->map(function (array $entry) use ($names, $units, $limits) {
            $how = isset($names[$entry['id']]) ? CriticalValues::check($names[$entry['id']], $entry['value'] ?? null, $limits) : null;

            return $how ? trim("{$names[$entry['id']]} {$entry['value']} ".($units[$entry['id']] ?? '')).", {$how}" : null;
        })->filter()->values();
        $reporting = (bool) ($data['complete'] ?? false);
        if ($reporting && $critical->isNotEmpty() && blank($data['informed'] ?? null) && blank($item->critical_informed)) {
            throw ValidationException::withMessages(['informed' => 'Critical value: '.$critical->implode('; ').'. Tell the doctor now, and say whom you told.']);
        }

        if ($item->approved_at && ($data['complete'] ?? true)) {
            throw ValidationException::withMessages(['results' => 'This result is approved. Reopen it to make changes.']);
        }

        $told = false;
        DB::transaction(function () use ($data, $item, $order, $request, $critical, $reporting, &$told) {
            $rows = $item->results()->get()->keyBy('id');
            foreach ($data['results'] as $entry) {
                $rows->get($entry['id'])?->update(['value' => $entry['value'] ?? null, 'flag' => $entry['flag'] ?? null]);
            }

            $item->remarks = $data['remarks'] ?? null;
            if (array_key_exists('report_text', $data)) {
                $item->report_text = $data['report_text'];
            }
            if (array_key_exists('complete', $data)) {
                $item->reported_at = $data['complete'] ? ($item->reported_at ?? now()) : null;
                $item->reported_by = $data['complete'] ? $request->user()->id : null;
                if ($data['complete']) {
                    $item->collected_at ??= now();
                    $item->collected_by ??= $request->user()->id;
                } else {
                    $item->approved_at = null;
                    $item->approved_by = null;
                }
            }
            // What was critical, and whom the lab told: kept with the test, and cleared when a corrected value is no longer critical.
            if ($critical->isEmpty()) {
                $item->fill(['critical_note' => null, 'critical_informed' => null, 'critical_informed_at' => null, 'critical_informed_by' => null]);
            } elseif ($reporting) {
                $told = $item->critical_note !== $critical->implode('; ');
                $item->critical_note = $critical->implode('; ');
                if (filled($data['informed'] ?? null)) {
                    $item->fill(['critical_informed' => trim($data['informed']), 'critical_informed_at' => now(), 'critical_informed_by' => $request->user()->id]);
                }
            }
            $item->save();
            $order->refreshStatus();
        });
        // The doctor who asked for the test is told on their phone, each time the critical values change.
        if ($told) {
            AuditLog::record('lab.critical', $order->patient_id, $order, "{$order->order_no} · {$item->test_name} · {$item->critical_note} · informed: {$item->critical_informed}");
            $doctor = $order->ready_for ?? $order->doctorToTell();
            if ($doctor && $doctor !== $request->user()->id) {
                PhoneNotice::criticalValue($order, $item, $doctor);
            }
        }
        $order->markReady($request->user()->id);

        return response()->json($this->present($order));
    }

    /** The doctor has looked at the results that were ready for them. */
    public function seen(Request $request, LabOrder $order): JsonResponse
    {
        abort_unless($order->ready_at && (int) $order->ready_for === $request->user()->id, 403, 'These results were not sent to you.');
        if (! $order->seen_at) {
            $order->forceFill(['seen_at' => now()])->saveQuietly();
            AuditLog::record('lab.results_seen', $order->patient_id, $order, "{$order->order_no} · results seen by the doctor");
        }

        return response()->json(null, 204);
    }

    /** A second person signs off a reported result, or withdraws that sign-off. */
    public function approve(Request $request, LabOrder $order, LabOrderItem $item): JsonResponse
    {
        $this->authorizeApproval($request);
        abort_unless($item->lab_order_id === $order->id, 404);

        $approved = $request->validate(['approved' => ['required', 'boolean']])['approved'];
        if ($approved && ! $item->reported_at) {
            throw ValidationException::withMessages(['approved' => 'Enter and report the result before approving it.']);
        }

        $item->update(['approved_at' => $approved ? now() : null, 'approved_by' => $approved ? $request->user()->id : null]);
        AuditLog::record($approved ? 'lab.approved' : 'lab.unapproved', $order->patient_id, $order, "{$order->order_no} · ".$this->withVersion($item));
        $order->markReady($request->user()->id);

        return response()->json($this->present($order));
    }

    // ---- Result files ----

    /** Attaches a file to an order: a report from an outside lab, an ECG strip, a scanned sheet. */
    /** Marks the sample taken for every test on the order that is still waiting for one. */
    public function collectAll(Request $request, LabOrder $order): JsonResponse
    {
        $this->authorizeLab($request);

        $order->items()->whereNull('collected_at')->update(['collected_at' => now(), 'collected_by' => $request->user()->id]);

        return response()->json($this->present($order));
    }

    /** Approves every reported test on the order in one step. */
    public function approveAll(Request $request, LabOrder $order): JsonResponse
    {
        $this->authorizeApproval($request);

        $waiting = $order->items()->whereNotNull('reported_at')->whereNull('approved_at');
        if (! $waiting->exists()) {
            throw ValidationException::withMessages(['approved' => 'Nothing on this order is waiting for approval.']);
        }
        $approved = (clone $waiting)->get(['test_name', 'repeat_no', 'template_version'])->map(fn (LabOrderItem $i) => $this->withVersion($i))->implode(', ');
        $waiting->update(['approved_at' => now(), 'approved_by' => $request->user()->id]);
        AuditLog::record('lab.approved', $order->patient_id, $order, "{$order->order_no} · {$approved}");
        $order->markReady($request->user()->id);

        return response()->json($this->present($order));
    }

    public function storeFile(Request $request, LabOrder $order): JsonResponse
    {
        $this->authorizeLab($request);
        $data = $request->validate([
            'title' => ['nullable', 'string', 'max:255'],
            'lab_order_item_id' => ['nullable', Rule::exists('lab_order_items', 'id')->where('lab_order_id', $order->id)],
            'file' => ['required', 'file', 'max:10240', 'mimes:pdf,jpg,jpeg,png,webp'],
        ], ['file.mimes' => 'Attach a PDF or an image (JPG, PNG or WebP).', 'file.max' => 'The file must be 10 MB or smaller.']);

        $file = $request->file('file');
        // Kept on the private disk: these are medical records and are only ever served to signed-in staff.
        $order->files()->create([
            'lab_order_item_id' => $data['lab_order_item_id'] ?? null,
            'title' => filled($data['title'] ?? null) ? $data['title'] : pathinfo($file->getClientOriginalName(), PATHINFO_FILENAME),
            'path' => $file->store("lab-files/{$order->id}", 'local'),
            'original_name' => $file->getClientOriginalName(), 'mime' => $file->getMimeType(), 'size' => $file->getSize(),
            'uploaded_by' => $request->user()->id,
        ]);

        return response()->json($this->present($order), 201);
    }

    public function downloadFile(LabOrderFile $file): StreamedResponse
    {
        abort_unless(Storage::disk('local')->exists($file->path), 404, 'The file is missing.');

        return Storage::disk('local')->response($file->path, $file->original_name, ['Content-Type' => $file->mime]);
    }

    public function destroyFile(Request $request, LabOrderFile $file): JsonResponse
    {
        $this->authorizeLab($request);
        Storage::disk('local')->delete($file->path);
        $order = $file->order;
        $file->delete();

        return response()->json($this->present($order));
    }

    /** A test named with the version of its template, as written in the record of who did what. */
    private function withVersion(LabOrderItem $item): string
    {
        return $item->label().($item->template_version ? " (template version {$item->template_version})" : '');
    }

    /** Signing off a result is its own permission: a person may enter results without being the one who approves them. */
    private function authorizeApproval(Request $request): void
    {
        abort_unless($request->user()->allows('canApproveLab'), 403, 'You are not allowed to approve lab results.');
    }

    private function authorizeLab(Request $request): void
    {
        abort_unless($request->user()->allows('canRunLab'), 403, 'You are not allowed to do this in the lab.');
    }

    /**
     * Orders made from an IPD case say which case and where the patient lies, so the sample is taken at the bed.
     *
     * @param  \Illuminate\Support\Collection<int, LabOrder>  $orders
     */
    private static function markInpatients(\Illuminate\Support\Collection $orders): void
    {
        $ids = $orders->pluck('admission_id')->filter()->unique();
        if ($ids->isEmpty()) {
            return;
        }
        $cases = Admission::whereIn('id', $ids)->with('bed:id,ward,bed_no,room')->get(['id', 'ipd_no', 'bed_id', 'status'])->keyBy('id');
        foreach ($orders as $order) {
            if ($case = $cases->get($order->admission_id)) {
                $order->setAttribute('inpatient', ['admission_id' => $case->id, 'ipd_no' => $case->ipd_no, 'bed' => $case->status === 'admitted' && $case->bed ? Bed::label($case->bed->ward, $case->bed->room, $case->bed->bed_no) : null]);
            }
        }
    }

    private function present(LabOrder $order): LabOrder
    {
        $order = $this->withPrevious($order->fresh()->load([
            'patient:id,uhid,title,name,gender,date_of_birth,mobile', 'items.results', 'items.reporter:id,name,signature_text', 'items.approver:id,name,signature_text',
            'bill:id,bill_no,total,paid', 'files.uploader:id,name',
        ]));
        self::markInpatients(collect([$order]));
        // A test ordered before it was filed under a department is shown under the one it has now.
        $missing = $order->items->filter(fn (LabOrderItem $item) => blank($item->department) && $item->lab_test_id);
        if ($missing->isNotEmpty()) {
            $now = LabTest::whereIn('id', $missing->pluck('lab_test_id'))->pluck('department', 'id');
            $missing->each(fn (LabOrderItem $item) => $item->department = $now[$item->lab_test_id] ?? null);
        }
        // The lab's note on reading each test (its own words, kept with the test), for the print to put under the results.
        $notes = LabTest::whereIn('id', $order->items->pluck('lab_test_id')->filter()->unique())->whereNotNull('interpretation')->pluck('interpretation', 'id');
        $order->items->each(fn (LabOrderItem $item) => $item->setAttribute('interpretation', filled($notes[$item->lab_test_id] ?? null) ? $notes[$item->lab_test_id] : null));

        return $order;
    }

    /**
     * Puts the patient's last reported value beside each result, so a change stands out while the new one is typed.
     * Only earlier orders of the same test count, matched parameter by parameter.
     */
    private function withPrevious(LabOrder $order): LabOrder
    {
        $testIds = $order->items->pluck('lab_test_id')->filter()->unique();
        $earlier = $testIds->isEmpty() ? collect() : LabOrderItem::query()
            ->whereIn('lab_test_id', $testIds)
            ->whereNotNull('reported_at')
            ->whereIn('lab_order_id', LabOrder::where('patient_id', $order->patient_id)->where('id', '<', $order->id)->select('id'))
            ->with('results')
            ->latest('reported_at')->latest('id')
            ->get()->unique('lab_test_id')->keyBy('lab_test_id');

        foreach ($order->items as $item) {
            $last = $earlier->get($item->lab_test_id);
            $values = $last?->results->filter(fn (LabResult $r) => filled($r->value))->keyBy('parameter');
            foreach ($item->results as $result) {
                $before = $values?->get($result->parameter);
                $result->setAttribute('previous', $before ? ['value' => $before->value, 'flag' => $before->flag, 'on' => $last->reported_at->format('Y-m-d')] : null);
            }
        }

        return $order;
    }
}
