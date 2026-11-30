<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Admission;
use App\Models\AdmissionBed;
use App\Models\AdmissionNote;
use App\Models\AdmissionPayment;
use App\Models\AuditLog;
use App\Models\Bed;
use App\Models\DischargeSummary;
use App\Models\IpdBillTemplate;
use App\Support\MoneyFigures;
use App\Support\PhoneNotice;
use App\Support\StaySummary;
use App\Support\ReportLinks;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/** The written record of a stay (notes and the discharge summary), bill templates, and the IPD reports. */
class IpdRecordsController extends Controller
{
    // ---- Clinical, nursing and operation notes ----

    public function notes(Admission $admission): JsonResponse
    {
        return response()->json($admission->notes()->with('author:id,name')->get());
    }

    public function storeNote(Request $request, Admission $admission): JsonResponse
    {
        $data = $this->noteData($request);
        $admission->notes()->create($data + ['created_by' => $request->user()->id]);

        return response()->json($admission->notes()->with('author:id,name')->get(), 201);
    }

    public function updateNote(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless($note->admission_id === $admission->id, 404);
        $note->update($this->noteData($request, $note->kind) + ['updated_by' => $request->user()->id]);

        return response()->json($admission->notes()->with('author:id,name')->get());
    }

    public function destroyNote(Admission $admission, AdmissionNote $note): JsonResponse
    {
        abort_unless($note->admission_id === $admission->id, 404);
        $note->delete();

        return response()->json($admission->notes()->with('author:id,name')->get());
    }

    // ---- Nursing handovers (each answers "Not built yet" until its part of the nursing chart is built) ----

    /** POST …/notes/{note}/handover: one's own nursing note marked as the handover. */
    public function giveHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** DELETE …/notes/{note}/handover: the mark taken back by the one who gave it, before it is taken. */
    public function takeBackHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** POST …/notes/{note}/taken {mark}: the handover taken by the next nurse, as her screen showed it. */
    public function takeHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /** DELETE …/notes/{note}/taken: a Taken pressed by mistake taken back, by the one who pressed it. */
    public function untakeHandover(Request $request, Admission $admission, AdmissionNote $note): JsonResponse
    {
        return response()->json(['message' => 'Not built yet.'], 501);
    }

    /**
     * @return array<string, mixed>
     */
    private function noteData(Request $request, ?string $kind = null): array
    {
        $kind ??= (string) $request->input('kind');
        $data = $request->validate([
            'kind' => [$kind && in_array($kind, AdmissionNote::KINDS, true) ? 'sometimes' : 'required', Rule::in(AdmissionNote::KINDS)],
            'noted_at' => ['required', 'date', 'before_or_equal:'.now()->addMinutes(5)->format('Y-m-d H:i:s')],
            'body' => ['nullable', 'string', 'max:20000'],
            'details' => ['nullable', 'array'],
            'details.*' => ['nullable', 'string', 'max:2000'],
        ], ['noted_at.before_or_equal' => 'A note cannot be dated in the future.']);

        $details = array_filter(array_intersect_key($data['details'] ?? [], array_flip(AdmissionNote::DETAILS[$kind] ?? [])), 'filled');
        if (blank($data['body'] ?? null) && ! $details) {
            throw ValidationException::withMessages(['body' => 'Write something in the note.']);
        }

        return ['kind' => $kind, 'noted_at' => $data['noted_at'], 'body' => $data['body'] ?? null, 'details' => $details ?: null];
    }

    // ---- Discharge summary ----

    public function summary(Admission $admission): JsonResponse
    {
        return response()->json($this->presentSummary($admission));
    }

    /** What the stay's own records offer for the summary: results, medicines given and operations, ready to add and edit. */
    public function summaryFromStay(Request $request, Admission $admission): JsonResponse
    {
        return response()->json(StaySummary::for($admission, $request->user()->chartsIpd()));
    }

    public function saveSummary(Request $request, Admission $admission): JsonResponse
    {
        $rules = array_fill_keys(DischargeSummary::TEXTS, ['nullable', 'string', 'max:20000']);
        $data = $request->validate($rules + [
            'follow_up_on' => ['nullable', 'date'],
            'medicines' => ['nullable', 'array', 'max:40'],
            'medicines.*.medicine' => ['required', 'string', 'max:255'],
            'medicines.*.dose' => ['nullable', 'string', 'max:50'],
            'medicines.*.frequency' => ['nullable', 'string', 'max:50'],
            'medicines.*.timing' => ['nullable', 'string', 'max:30'],
            'medicines.*.duration' => ['nullable', 'string', 'max:50'],
            'medicines.*.instructions' => ['nullable', 'string', 'max:255'],
        ], ['medicines.*.medicine.required' => 'Enter the medicine name or remove the empty row.']);

        $summary = $admission->summary()->firstOrNew();
        if ($summary->approved_at) {
            throw ValidationException::withMessages(['summary' => 'This summary has been approved. Withdraw the approval to change it.']);
        }
        $summary->fill($data + ['medicines' => null]);
        $summary->prepared_by ??= $request->user()->id;
        $summary->save();

        return response()->json($this->presentSummary($admission));
    }

    /**
     * Hands the written summary to the doctor for approval. The doctor of the case is told on their phone (or, where
     * they cannot be, those who approve summaries), once: handing it over again, before an approval is withdrawn, tells
     * nobody a second time.
     */
    public function markSummaryReady(Request $request, Admission $admission): JsonResponse
    {
        $summary = $admission->summary;
        if (! $summary) {
            throw ValidationException::withMessages(['summary' => 'Write and save the summary first.']);
        }
        if ($summary->approved_at) {
            throw ValidationException::withMessages(['summary' => 'The summary is already approved.']);
        }
        // Marked in one step, so two people pressing at the same moment send the doctor one notice, not two.
        $marked = DischargeSummary::whereKey($summary->id)->whereNull('ready_at')->whereNull('approved_at')->update(['ready_at' => now(), 'ready_by' => $request->user()->id]);
        if ($marked === 1) {
            AuditLog::record('ipd.summary_ready', $admission->patient_id, $admission, 'IPD '.$admission->ipd_no.': discharge summary sent for approval');
            PhoneNotice::summaryReady($summary->fresh(), $admission, $request->user());
        }

        return response()->json($this->presentSummary($admission));
    }

    /** Approves the summary (locking it) or withdraws the approval. Withdrawn, it is no longer waiting for approval either. */
    public function approveSummary(Request $request, Admission $admission): JsonResponse
    {
        abort_unless($request->user()->allows('canApproveIpd'), 403, 'You are not allowed to approve discharge summaries.');
        $data = $request->validate(['approved' => ['required', 'boolean']]);
        $summary = $admission->summary;
        if (! $summary) {
            throw ValidationException::withMessages(['summary' => 'Write and save the summary first.']);
        }
        $summary->update($data['approved'] ? ['approved_at' => now(), 'approved_by' => $request->user()->id] : ['approved_at' => null, 'approved_by' => null, 'ready_at' => null, 'ready_by' => null]);

        return response()->json($this->presentSummary($admission));
    }

    /**
     * The summary with the people who wrote, handed over and approved it, and whether the admission's doctor is the one
     * told when it is handed over (`doctor_hears`), so the screen names whoever really is. Before one is written, the
     * diagnosis and course are suggested from what the case already records, so the doctor is not starting blank.
     *
     * @return array<string, mixed>
     */
    private function presentSummary(Admission $admission): array
    {
        // The very check the notice is sent by, so the screen and the phone never disagree.
        $doctorHears = PhoneNotice::doctorHearsSummary($admission);
        $summary = $admission->summary()->with(['preparer:id,name', 'approver:id,name,signature_text', 'readier:id,name'])->first();
        if (! $summary) {
            return [
                'id' => null, 'diagnosis' => $admission->reason, 'course' => $admission->discharge_summary, 'medicines' => null,
                'approved_at' => null, 'follow_up_on' => null, 'ready_at' => null, 'ready_by' => null, 'doctor_hears' => $doctorHears,
            ];
        }
        $shown = $summary->toArray();
        unset($shown['readier']);

        return array_replace($shown, ['ready_by' => $summary->readier?->only(['id', 'name']), 'doctor_hears' => $doctorHears]);
    }

    // ---- Bill templates ----

    public function templates(): JsonResponse
    {
        return response()->json(IpdBillTemplate::orderBy('name')->get());
    }

    public function storeTemplate(Request $request): JsonResponse
    {
        return response()->json(IpdBillTemplate::create($this->templateData($request)), 201);
    }

    public function updateTemplate(Request $request, IpdBillTemplate $template): JsonResponse
    {
        $template->update($this->templateData($request, $template));

        return response()->json($template);
    }

    public function destroyTemplate(IpdBillTemplate $template): JsonResponse
    {
        $template->delete();

        return response()->json(null, 204);
    }

    /**
     * @return array<string, mixed>
     */
    private function templateData(Request $request, ?IpdBillTemplate $template = null): array
    {
        return $request->validate([
            'name' => ['required', 'string', 'max:255', Rule::unique('ipd_bill_templates')->ignore($template)],
            'items' => ['required', 'array', 'min:1', 'max:60'],
            'items.*.ipd_service_id' => ['required', 'distinct', 'exists:ipd_services,id'],
            'items.*.quantity' => ['required', 'numeric', 'gt:0', 'max:9999'],
        ], ['items.required' => 'Add at least one service to the template.', 'name.unique' => 'There is already a template with this name.']);
    }

    // ---- Reports ----

    public const REPORTS = ['cases' => 'Case report', 'beds' => 'Bed report', 'moves' => 'Bed history', 'payments' => 'Payment report'];

    /** Same shape as the pharmacy reports, so one screen shows them all. */
    public function report(Request $request, string $type): JsonResponse
    {
        abort_unless(isset(self::REPORTS[$type]), 404, 'There is no such report.');
        $range = $request->validate(['from' => ['nullable', 'date'], 'to' => ['nullable', 'date', 'after_or_equal:from']]);
        $from = Carbon::parse($range['from'] ?? today())->startOfDay();
        $to = Carbon::parse($range['to'] ?? $from)->endOfDay();
        abort_if($from->diffInDays($to) > 366, 422, 'Choose a range of one year or less.');

        [$columns, $rows] = $this->{$type}($from, $to);
        $rows = collect($rows)->values();
        $totals = [];
        foreach ($columns as $column) {
            if (in_array($column['type'], ['money', 'number'], true) && $column['total']) {
                $totals[$column['key']] = round((float) $rows->sum($column['key']), 2);
            }
        }

        return response()->json([
            'type' => $type, 'title' => self::REPORTS[$type], 'from' => $from->toDateString(), 'to' => $to->toDateString(),
            'columns' => $columns, 'rows' => ReportLinks::add(collect($rows)), 'totals' => $totals, 'reports' => self::REPORTS,
        ] + ($type === 'payments' ? ['received' => MoneyFigures::received('ipd', $from, $to)] : []));
    }

    private static function col(string $key, string $label, string $type = 'text', bool $total = true): array
    {
        return compact('key', 'label', 'type', 'total');
    }

    /** Stays that began in the period. */
    private function cases(Carbon $from, Carbon $to): array
    {
        $rows = Admission::whereBetween('admitted_at', [$from, $to])->with(['patient:id,title,name,uhid', 'doctor:id,name', 'bed:id,ward,bed_no'])->orderBy('admitted_at')->get()
            ->map(fn (Admission $a) => [
                'ipd_no' => $a->ipd_no, 'patient' => $a->patient->name, 'uhid' => $a->patient->uhid, 'doctor' => $a->doctor?->name,
                'admitted' => $a->admitted_at->format('Y-m-d H:i'), 'discharged' => $a->discharged_at?->format('Y-m-d H:i'),
                'bed' => $a->bed ? "{$a->bed->ward} {$a->bed->bed_no}" : null,
                'total' => $a->net, 'paid' => $a->paid, 'due' => max(0, $a->due), 'advance' => max(0, -$a->due), 'status' => ucfirst($a->status),
            ]);

        return [[
            self::col('ipd_no', 'IPD no.'), self::col('patient', 'Patient'), self::col('uhid', 'Patient ID'), self::col('doctor', 'Doctor'),
            self::col('admitted', 'Admitted'), self::col('discharged', 'Discharged'), self::col('bed', 'Bed'),
            self::col('total', 'Net bill', 'money'), self::col('paid', 'Paid', 'money'), self::col('due', 'Due', 'money'),
            self::col('advance', 'Advance left', 'money'), self::col('status', 'Status'),
        ], $rows];
    }

    /**
     * Each bed, who is in it now, and how much of the period it was in use. A patient who changed beds is counted
     * against each bed for the time they were in it.
     */
    private function beds(Carbon $from, Carbon $to): array
    {
        $end = $to->copy()->min(now());
        $days = max(1, (int) ceil($from->diffInHours($end) / 24));
        $stays = AdmissionBed::during($from, $end)->filter(fn (AdmissionBed $s) => $s->bed_id)->groupBy('bed_id');
        $current = Admission::where('status', 'admitted')->whereNotNull('bed_id')->with('patient:id,title,name')->get()->keyBy('bed_id');

        $rows = Bed::orderBy('ward')->orderBy('bed_no')->get()->map(function (Bed $bed) use ($stays, $current, $from, $end, $days) {
            $mine = $stays->get($bed->id, collect());
            $used = $mine->sum(fn (AdmissionBed $s) => max(0, $s->from_at->max($from)->diffInHours(($s->to_at ?? $end)->min($end)) / 24));
            $now = $current->get($bed->id);

            return [
                'ward' => $bed->ward, 'bed' => $bed->bed_no,
                'status' => ! $bed->is_active ? 'Not in use' : ($now ? 'Occupied' : 'Free'),
                'patient' => $now?->patient->name, 'ipd_no' => $now?->ipd_no, 'since' => $mine->firstWhere('to_at', null)?->from_at->format('Y-m-d H:i') ?? $now?->admitted_at->format('Y-m-d H:i'),
                'stays' => $mine->count(), 'days_used' => round($used, 1), 'usage' => min(100, round($used / $days * 100, 1)),
            ];
        });

        return [[
            self::col('ward', 'Ward'), self::col('bed', 'Bed'), self::col('status', 'Status'), self::col('patient', 'Allotted to'),
            self::col('ipd_no', 'IPD no.'), self::col('since', 'Allotted on'), self::col('stays', 'Stays', 'number'),
            self::col('days_used', 'Days used', 'number'), self::col('usage', 'Usage %', 'number', false),
        ], $rows];
    }

    /** Who was in which bed, and when: every move in the period, newest first. */
    private function moves(Carbon $from, Carbon $to): array
    {
        $ipd = Admission::query()->with('patient:id,title,name,uhid');
        // Newest first, and no more than the newest 2000. Each row's sort key is worked out once.
        $rows = AdmissionBed::during($from, $to, ['mover:id,name'])
            ->sortByDesc(fn (AdmissionBed $s) => [$s->from_at->getTimestamp(), $s->id])
            ->take(2000)->values();
        $cases = $ipd->whereIn('id', $rows->pluck('admission_id')->unique())->get()->keyBy('id');

        return [[
            self::col('ward', 'Ward'), self::col('bed', 'Bed'), self::col('patient', 'Patient'), self::col('ipd_no', 'IPD no.'),
            self::col('from', 'From'), self::col('until', 'Until'), self::col('days', 'Days', 'number'), self::col('by', 'Entered by'),
        ], $rows->map(fn (AdmissionBed $s) => [
            'ward' => $s->ward, 'bed' => $s->bed_no, 'patient' => $cases->get($s->admission_id)?->patient->name, 'ipd_no' => $cases->get($s->admission_id)?->ipd_no,
            'from' => $s->from_at->format('Y-m-d H:i'), 'until' => $s->to_at?->format('Y-m-d H:i') ?? 'Still there',
            'days' => round($s->from_at->diffInHours($s->to_at ?? now()) / 24, 1), 'by' => $s->mover?->name,
        ])];
    }

    /** Money taken or refunded on IPD cases in the period. Refunds show as negative amounts. */
    private function payments(Carbon $from, Carbon $to): array
    {
        $rows = AdmissionPayment::whereBetween('created_at', [$from, $to])->with(['receiver:id,name'])->orderBy('created_at')->get()
            ->map(function (AdmissionPayment $p) {
                $admission = Admission::with('patient:id,title,name')->find($p->admission_id);

                return [
                    'date' => $p->created_at->format('Y-m-d H:i'), 'ipd_no' => $admission?->ipd_no, 'patient' => $admission?->patient->name,
                    'type' => ucfirst($p->type), 'amount' => $p->type === 'refund' ? -1 * (float) $p->amount : (float) $p->amount,
                    'mode' => $p->mode, 'reference' => $p->reference, 'person' => $p->receiver?->name,
                ];
            });

        return [[
            self::col('date', 'Date'), self::col('ipd_no', 'IPD no.'), self::col('patient', 'Patient'), self::col('type', 'Type'),
            self::col('amount', 'Amount', 'money'), self::col('mode', 'Mode'), self::col('reference', 'Reference'), self::col('person', 'Collected by'),
        ], $rows];
    }
}
