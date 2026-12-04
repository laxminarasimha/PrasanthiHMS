<?php

namespace App\Support;

use App\Enums\Role;
use App\Models\Admission;
use App\Models\AdmissionNote;
use App\Models\AdmissionOrder;
use App\Models\Appointment;
use App\Models\Bed;
use App\Models\Bill;
use App\Models\ConsultantPayment;
use App\Models\ConsultantVisit;
use App\Models\Consultation;
use App\Models\DayClose;
use App\Models\DoctorBlock;
use App\Models\Expense;
use App\Models\LabOrder;
use App\Models\LabOrderItem;
use App\Models\PastRecord;
use App\Models\Patient;
use App\Models\PharmacySale;
use App\Models\RepSample;
use App\Models\RepVisit;
use App\Models\StockCount;
use App\Models\User;
use App\Workforce\Models\Attendance;
use App\Workforce\Models\AttendanceCorrection;
use App\Workforce\Models\Employee;
use App\Workforce\Models\LeaveRequest;
use App\Workforce\Models\PayrollRun;
use App\Workforce\Models\Payslip;
use App\Workforce\Support\Access;
use App\Workforce\Support\Period;
use App\Workforce\Support\Settings;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Collection as EloquentCollection;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Cache;

/**
 * The work the system itself knows is waiting for one person, by what that person is allowed to do: patients
 * waiting for a doctor, results a lab has to enter, bills with money due, medicines to order, leave to decide.
 * Nothing here is written by anyone; each line is read from the records as they stand, and goes away by itself
 * when the work is done. Each line points at the screen where it is done.
 *
 * A person only ever gets the lists of work they may do, so this shows nothing the menu would not.
 */
class ToDoList
{
    /** The most lines listed under one heading; the count is always the full number, and "more" the lines left out. */
    private const LIST = 25;

    /** How far back unfinished work is looked for. Older than this it is a report, not something to do today. */
    private const DAYS = 14;

    /**
     * Days a test may be out at another lab before its result counts as late. Nothing in the hospital's setup says
     * how long an outside lab takes, so this is a plain rule of thumb.
     */
    private const OUTSIDE_LATE_DAYS = 2;

    /** How many finished months back consultants' fees still due are looked for. */
    private const CONSULTANT_MONTHS = 3;

    /** Hours after admission before unsigned admission pages are listed: time to print them and have them signed. */
    private const PAPERS_HOURS = 2;

    /** Said for a patient whose medicines the chart could not work out, so nobody takes "nothing listed" as "nothing due". */
    private const MEDICINES_NOT_WORKED_OUT = 'The medicines could not be worked out: open the chart and check by hand.';

    /**
     * The most rows each nursing line lists, pressing first: on a full ward the rest are on the Ward view, under that
     * line's choice, where its "and N more" goes.
     */
    private const NURSING_LIST = 10;

    /**
     * @return list<array{key: string, label: string, items: list<array<string, mixed>>}>
     */
    public static function for(User $user): array
    {
        $sections = [
            ['key' => 'doctor', 'label' => 'Your patients', 'items' => self::doctor($user)],
            ['key' => 'front_desk', 'label' => 'Front desk', 'items' => self::frontDesk($user)],
            ['key' => 'lab', 'label' => 'Lab', 'items' => self::lab($user)],
            ['key' => 'pharmacy', 'label' => 'Pharmacy', 'items' => self::pharmacy($user)],
            ['key' => 'ipd', 'label' => 'IPD', 'items' => self::ipd($user)],
            ['key' => 'office', 'label' => 'Office', 'items' => self::office($user)],
        ];

        // A heading with nothing under it is left out: the screen shows what is waiting, not what is not.
        return collect($sections)->map(fn (array $s) => ['items' => array_values(array_filter($s['items'], fn (array $i) => $i['count'] > 0))] + $s)
            ->filter(fn (array $s) => $s['items'] !== [])->values()->all();
    }

    private static function who(?object $patient, ?string $fallback = null): string
    {
        return $patient ? trim(($patient->title ? $patient->title.' ' : '').$patient->name) : ($fallback ?: 'Walk-in');
    }

    private static function rupees(float $amount): string
    {
        return '₹'.rtrim(rtrim(number_format($amount, 2), '0'), '.');
    }

    /**
     * One kind of waiting work. `urgent` is for what should not wait until later in the day. `count` is how much is
     * waiting, which may be more than one thing to a row (the medicines of one patient, say); `more` is how many rows
     * are left out of the list. `limit` is how many rows are listed (LIST unless said).
     *
     * @param  iterable<array{text: string, detail: ?string, to: ?string}>  $rows
     * @return array<string, mixed>
     */
    private static function item(string $key, string $label, string $help, string $to, iterable $rows, bool $urgent = false, ?int $count = null, int $limit = self::LIST): array
    {
        $rows = collect($rows)->values();

        return [
            'key' => $key, 'label' => $label, 'help' => $help, 'to' => $to, 'urgent' => $urgent, 'count' => $count ?? $rows->count(),
            'more' => max(0, $rows->count() - $limit), 'rows' => $rows->take($limit)->all(),
        ];
    }

    /** A doctor's own day: who is waiting, which visits are not written up, who is admitted under them. */
    private static function doctor(User $user): array
    {
        if ($user->role !== Role::Doctor || ! $user->allows('canConsult')) {
            return [];
        }
        $with = ['patient:id,uhid,title,name', 'consultation:id,appointment_id,completed_at'];
        $today = Appointment::where('doctor_id', $user->id)->whereDate('scheduled_at', today())->with($with)->orderBy('token_no')->get();
        $earlier = Appointment::where('doctor_id', $user->id)->where('scheduled_at', '>=', today()->subDays(self::DAYS))->where('scheduled_at', '<', today())
            ->whereIn('status', ['ongoing', 'reviewed'])->with($with)->orderBy('scheduled_at')->get();
        $row = fn (Appointment $a, string $detail, ?string $to = null) => [
            'text' => ($a->token_no ? "Token {$a->token_no} · " : '').self::who($a->patient), 'detail' => $detail, 'to' => $to ?? "/visits/{$a->id}",
        ];

        $items = [
            self::item('waiting', 'Patients waiting for you', 'They have arrived and are waiting to be seen.', '/doctor',
                $today->where('status', 'arrived')->map(fn (Appointment $a) => $row($a, 'Arrived '.($a->arrived_at ? Carbon::parse($a->arrived_at)->format('g:i A') : $a->scheduled_at->format('g:i A')))), true),
            self::item('unfinished', 'Visits started and not finished', 'Finish the visit pad so the prescription and advice are on record.', '/doctor',
                $today->where('status', 'ongoing')->concat($earlier->where('status', 'ongoing'))->map(fn (Appointment $a) => $row($a, 'Started '.$a->scheduled_at->format('j M, g:i A')))),
            self::item('no_pad', 'Seen, but nothing written', 'Marked as seen at the desk, with no visit pad from you.', '/doctor',
                $today->where('status', 'reviewed')->concat($earlier->where('status', 'reviewed'))->filter(fn (Appointment $a) => ! $a->consultation?->completed_at)
                    ->map(fn (Appointment $a) => $row($a, $a->scheduled_at->format('j M, g:i A')))),
            self::item('to_come', 'Booked for today, not here yet', 'Still to come today.', '/doctor',
                $today->where('status', 'booked')->map(fn (Appointment $a) => $row($a, 'Booked for '.$a->scheduled_at->format('g:i A').($a->booked_via === 'app' ? ' · from the patient app' : ''), '/doctor'))),
        ];

        // Medical representatives who have come to meet this doctor today and are still waiting.
        $reps = RepVisit::where('doctor_id', $user->id)->where('status', 'waiting')->whereDate('arrived_at', today())->with(['rep:id,rep_company_id,name', 'rep.company:id,name'])->orderBy('arrived_at')->get();
        $ready = LabOrder::unseenBy($user->id)->where('ready_at', '>=', today()->subDays(self::DAYS))->with(['patient:id,uhid,title,name', 'items:id,lab_order_id,test_name,reported_at', 'items.results:id,lab_order_item_id,flag'])->latest('ready_at')->get();
        $outside = fn (LabOrder $o) => $o->items->flatMap->results->whereIn('flag', ['high', 'low'])->count();
        $items[] = self::item('results_ready', 'Lab results ready to see', 'The tests you asked for are back. Open the report; it leaves this list once you have looked.', '/doctor/results',
            // The doctor's results page, scrolled to this report and marked, with its Open report button.
            $ready->map(fn (LabOrder $o) => ['text' => self::who($o->patient), 'to' => '/doctor/results?open='.$o->id,
                'detail' => $o->items->whereNotNull('reported_at')->pluck('test_name')->unique()->take(4)->implode(', ').($outside($o) ? ' · '.$outside($o).' outside the normal range' : '').' · '.$o->ready_at->format('j M, g:i A')]),
            $ready->contains(fn (LabOrder $o) => $outside($o) > 0));
        $items[] = self::item('reps', 'Medical representatives waiting', 'They are logged at the desk; see them when you are free, or ask them to come another day.', '/reps',
            $reps->map(fn (RepVisit $v) => ['text' => $v->rep->name.' · '.$v->rep->company->name, 'detail' => 'Came at '.$v->arrived_at->format('g:i A'), 'to' => '/reps?day='.$v->arrived_at->toDateString().'&visit='.$v->id]));

        if ($user->allows('canWorkIpd')) {
            $stays = Admission::where('doctor_id', $user->id)->where('status', 'admitted')->with('patient:id,uhid,title,name')->orderBy('admitted_at')->get();
            $items[] = self::item('inpatients', 'Your inpatients', 'Admitted under you now.', '/ipd', $stays->map(fn (Admission $a) => [
                'text' => "{$a->ipd_no} · ".self::who($a->patient), 'detail' => 'Admitted '.$a->admitted_at->format('j M Y'), 'to' => "/ipd/{$a->id}",
            ]));
        }

        return $items;
    }

    /**
     * The front desk's day list for a day, narrowed to one patient by their ID in its search box: the row on which the
     * work is done (the visit's status, its bills, the Tests button). The list keeps the day and the search in its address.
     */
    private static function deskFor(?Patient $patient, Carbon $day): string
    {
        $query = array_filter(['day' => $day->isToday() ? null : $day->toDateString(), 'q' => $patient?->uhid]);

        return '/front-desk'.($query ? '?'.http_build_query($query) : '');
    }

    /** A lab order, open, on the lab's list of the day it was ordered. */
    private static function labOrder(int $orderId, Carbon $orderedAt): string
    {
        return '/lab?'.http_build_query(array_filter(['day' => $orderedAt->isToday() ? null : $orderedAt->toDateString(), 'open' => $orderId]));
    }

    /** A medicine's own page, with its stock batch by batch, its suppliers and last prices; the pharmacy's overview if unknown. */
    private static function medicine(?int $id): string
    {
        return $id ? "/pharmacy/medicines/{$id}" : '/pharmacy/manager';
    }

    private static function frontDesk(User $user): array
    {
        if (! $user->allows('canWorkFrontDesk')) {
            return [];
        }
        $visits = Appointment::whereDate('scheduled_at', today())->whereIn('status', ['booked', 'arrived'])
            ->with(['patient:id,uhid,title,name', 'doctor:id,name'])->orderBy('scheduled_at')->get();
        $visit = fn (Appointment $a) => [
            'text' => ($a->token_no ? "Token {$a->token_no} · " : '').self::who($a->patient),
            // The day list, narrowed to this patient: their row has the status to change and the visit to cancel.
            'detail' => ($a->doctor?->name ?? 'No doctor').' · '.$a->scheduled_at->format('g:i A'), 'to' => self::deskFor($a->patient, $a->scheduled_at),
        ];
        $labBills = LabOrder::whereNotNull('bill_id')->where('ordered_at', '>=', today()->subDays(self::DAYS + 1))->pluck('bill_id');
        $dues = Bill::where('created_at', '>=', today()->subDays(self::DAYS))->whereNull('cancelled_at')->whereColumn('paid', '<', 'total')->whereNotIn('id', $labBills)
            ->with('patient:id,uhid,title,name')->withIpdTransfers()->latest()->get()->filter(fn (Bill $b) => $b->due > 0);
        $bill = fn (Bill $b) => [
            // The bill itself, open, with the money to collect on it.
            'text' => "{$b->bill_no} · ".self::who($b->patient), 'detail' => self::rupees($b->due).' due · '.$b->created_at->format('j M'), 'to' => "/front-desk/bills?open={$b->id}",
        ];
        [$todays, $older] = $dues->partition(fn (Bill $b) => $b->created_at->isToday());
        $late = FollowUps::notReturned(today()->subDays(self::DAYS)->startOfDay(), today()->endOfDay());

        $items = [
            self::item('late', 'Booked and not arrived, time gone', 'Ring them, or cancel the visit if they are not coming.', '/front-desk',
                $visits->where('status', 'booked')->filter(fn (Appointment $a) => $a->scheduled_at->lt(now()))->map($visit)),
            self::item('desk_dues', 'Today’s bills with money due', 'Collect before the patient leaves.', '/front-desk', $todays->map($bill), true),
            self::item('desk_old_dues', 'Earlier bills still unpaid', 'From the last '.self::DAYS.' days. Collect, or give a discount for what will not come.', '/front-desk/bills', $older->map($bill)),
            // Billed as a plain service before that was refused: on no doctor's list, counted for no one. Each opens ready to be made a visit.
            self::item('desk_loose_consultations', 'Consultations billed with no visit', 'They are on no doctor’s list and are counted for no one. Make each a visit to its doctor.', '/front-desk/bills?loose=1',
                Bill::query()->looseConsultations()->with('patient:id,uhid,title,name')->latest()->latest('id')->limit(60)->get()
                    ->map(fn (Bill $b) => ['text' => "{$b->bill_no} · ".self::who($b->patient), 'detail' => self::rupees((float) $b->total).' · '.$b->created_at->format('j M Y'), 'to' => "/front-desk/bills?loose=1&make={$b->id}"])),
            self::item('follow_ups', 'Asked to come back, not come', 'Patients a doctor asked to return in the last '.self::DAYS.' days who have not been seen since.', '/front-desk',
                $late->map(fn (array $r) => ['text' => self::who($r['patient'] ?? null), 'detail' => 'Was due '.Carbon::parse($r['follow_up_on'])->format('j M').(($r['doctor'] ?? null) ? ' · '.$r['doctor']->name : ''), 'to' => isset($r['patient']) ? '/front-desk?book='.$r['patient']->id : null])),
        ];
        // The two lines below name a doctor's patients, so a doctor is shown only their own.
        $doctorOnly = $user->role === Role::Doctor ? $user->id : null;

        // Tests a doctor advised at a visit finished today that the lab has not been asked for, of those our own lab
        // does, under the lab's names: a test, or a package under the package's name. The rest were advised to be done
        // outside, and are in the tests-not-done report.
        $tests = TestsNotDone::ourLab(TestsNotDone::between(today()->startOfDay(), today()->endOfDay(), $doctorOnly));
        $items[] = self::item('tests_not_ordered', 'Tests advised today, no lab order', 'A doctor advised these tests at today’s visit and the lab has not been asked for them. Make the lab order from the Tests button on the day list. Tests our lab does not do are left out.', '/front-desk',
            $tests->map(fn (array $r) => [
                'text' => ($r['visit']->appointment?->token_no ? "Token {$r['visit']->appointment->token_no} · " : '').self::who($r['visit']->patient),
                'detail' => ($r['visit']->doctor?->name ?? 'Doctor').' · '.$r['missing']->take(4)->implode(', ').($r['missing']->count() > 4 ? ' and '.($r['missing']->count() - 4).' more' : ''),
                'to' => self::deskFor($r['visit']->patient, today()),
            ]));
        // Patients booked for a doctor on a day that doctor is now away: someone has to ring them and move the visit.
        $blocks = DoctorBlock::whereDate('to_date', '>=', today())->with('doctor:id,name')->get();
        $stranded = $blocks->flatMap(fn (DoctorBlock $b) => $b->booked()->where('status', 'booked')->filter(fn (Appointment $a) => $a->scheduled_at->gte(today()))
            ->map(fn (Appointment $a) => ['id' => $a->id, 'text' => self::who($a->patient), 'detail' => ($b->doctor?->name ?? 'The doctor').' is away · booked for '.$a->scheduled_at->format('j M, g:i A'), 'to' => '/front-desk/calendar?day='.$a->scheduled_at->toDateString().'&doctor='.$a->doctor_id]))
            ->unique('id')->map(fn (array $row) => array_diff_key($row, ['id' => 1]))->values();
        $items[] = self::item('doctor_away', 'Booked on a day the doctor is away', 'Ring the patient and move the visit to another day or doctor.', '/front-desk/calendar', $stranded, true);

        // Visits patients booked on their own phone, still to come today or tomorrow. One whose time has gone is under
        // "Booked and not arrived". Never the note the patient typed, nor their number: the patient's page has that.
        $fromApp = Appointment::where('booked_via', 'app')->where('status', 'booked')->where('scheduled_at', '>=', now())->where('scheduled_at', '<', today()->addDays(2))
            ->when($doctorOnly, fn ($q) => $q->where('doctor_id', $doctorOnly))->with(['patient:id,uhid,title,name', 'doctor:id,name'])->orderBy('scheduled_at')->get();
        $items[] = self::item('app_bookings', 'Booked from the patient app', 'Patients booked these on their own phone. Ring them if anything needs checking, and see who they are when they come.', '/front-desk/calendar',
            $fromApp->map(fn (Appointment $a) => [
                'text' => self::who($a->patient),
                'detail' => ($a->doctor?->name ?? 'No doctor').' · '.($a->scheduled_at->isToday() ? 'Today ' : 'Tomorrow ').$a->scheduled_at->format('g:i A').($a->token_no ? " · Token {$a->token_no}" : ''),
                'to' => self::deskFor($a->patient, $a->scheduled_at),
            ]));

        // Representatives asked to come back today who have not been logged yet: the desk knows whom to expect.
        $due = RepVisit::where('status', 'come_back')->whereDate('next_on', today())->with(['rep:id,rep_company_id,name', 'rep.company:id,name', 'doctor:id,name'])->get()
            ->reject(fn (RepVisit $v) => RepVisit::where('medical_rep_id', $v->medical_rep_id)->whereDate('arrived_at', today())->exists());
        $items[] = self::item('reps_due', 'Medical representatives asked to come today', 'Log them under Medical reps when they arrive.', '/reps',
            $due->map(fn (RepVisit $v) => ['text' => $v->rep->name.' · '.$v->rep->company->name, 'detail' => 'To meet '.($v->doctor?->name ?? 'the doctor'), 'to' => '/reps?day='.$v->arrived_at->toDateString().'&visit='.$v->id]));

        // Samples left by representatives that are about to go out of date, or already have, and are still on the shelf.
        $samples = RepSample::whereNotNull('expiry')->whereDate('expiry', '<=', today()->addDays(30))->with(['company:id,name', 'issues'])->orderBy('expiry')->get()->filter(fn (RepSample $s) => $s->in_hand > 0);
        $items[] = self::item('samples_expiring', 'Samples expired or expiring within 30 days', 'Give them out while they are in date, or throw away what has expired.', '/reps?tab=samples',
            $samples->map(fn (RepSample $s) => ['text' => $s->name.' · '.($s->company?->name ?? ''), 'detail' => $s->in_hand.' left · '.($s->expiry->lt(today()) ? 'expired ' : 'expires ').$s->expiry->format('j M Y'), 'to' => '/reps?tab=samples&sample='.$s->id]));
        if ($user->allows('canFilePastRecords')) {
            $items[] = self::item('old_papers', 'Old papers waiting to be checked', 'Scanned and read; someone has to check them and file them.', '/past-records', [], false, PastRecord::where('status', 'to_check')->count());
        }

        return $items;
    }

    private static function lab(User $user): array
    {
        if (! $user->allows('canRunLab')) {
            return [];
        }
        $orders = LabOrder::where('ordered_at', '>=', today()->subDays(self::DAYS))->where('status', '!=', 'cancelled')
            ->with('patient:id,uhid,title,name')->get(['id', 'order_no', 'patient_id', 'ordered_at', 'admission_id', 'appointment_id'])->keyBy('id');
        $items = LabOrderItem::whereIn('lab_order_id', $orders->keys())->whereNull('approved_at')->orderBy('id')->get();
        // One line per order, naming its tests at that stage.
        $byOrder = fn (Collection $rows) => $rows->groupBy('lab_order_id')->map(fn (Collection $same, $orderId) => [
            'text' => $orders[$orderId]->order_no.' · '.self::who($orders[$orderId]->patient),
            'detail' => $same->pluck('test_name')->take(4)->implode(', ').($same->count() > 4 ? ' and '.($same->count() - 4).' more' : '').' · '.$orders[$orderId]->ordered_at->format('j M, g:i A'),
            // The order itself, open, on the lab's list of the day it was ordered: its sample is marked collected there,
            // its results typed and approved.
            'to' => self::labOrder($orderId, $orders[$orderId]->ordered_at),
        ])->values();
        // A sample sent to an outside lab is waited for there, not entered here: it is on its own line, and counted once.
        $sentOut = fn (LabOrderItem $i) => filled($i->outside_lab) && $i->sent_at && ! $i->reported_at;
        $toCollect = $items->filter(fn (LabOrderItem $i) => ! $i->collected_at && ! $i->reported_at);
        $toReport = $items->filter(fn (LabOrderItem $i) => $i->collected_at && ! $i->reported_at && ! $sentOut($i));
        $toApprove = $items->filter(fn (LabOrderItem $i) => $i->reported_at);
        $away = self::ownPatientsOnly($user, $items->filter($sentOut), $orders);

        $out = [
            self::item('samples', 'Samples to collect', 'Ordered, and the sample is not marked as collected.', '/lab', $byOrder($toCollect), true, $toCollect->count()),
            self::item('results', 'Results to enter', 'The sample is collected; the result is not entered yet.', '/lab', $byOrder($toReport), false, $toReport->count()),
            // Never what the outside lab charges: only which lab, which test and since when.
            self::item('outside', 'Sent to an outside lab, result not back', 'The sample has gone to another lab. Ring them for the result if it is late, then enter it here.', '/lab',
                $away->groupBy('lab_order_id')->map(fn (Collection $same, $orderId) => [
                    'text' => $orders[$orderId]->order_no.' · '.self::who($orders[$orderId]->patient),
                    'detail' => $same->map(fn (LabOrderItem $i) => $i->label().' at '.$i->outside_lab)->take(3)->implode(', ').($same->count() > 3 ? ' and '.($same->count() - 3).' more' : '')
                        .' · sent '.$same->sortBy('sent_at')->first()->sent_at->format('j M, g:i A'),
                    'to' => self::labOrder($orderId, $orders[$orderId]->ordered_at),
                ])->values(),
                $away->contains(fn (LabOrderItem $i) => $i->sent_at->lt(now()->subDays(self::OUTSIDE_LATE_DAYS))), $away->count()),
        ];
        if ($user->allows('canApproveLab')) {
            $out[] = self::item('approve', 'Results to approve', 'Entered, and waiting for approval before the report goes out.', '/lab', $byOrder($toApprove), false, $toApprove->count());
        }

        return $out;
    }

    /**
     * For a doctor, only the tests of their own patients: whose the order is goes by the IPD case it was made from,
     * else the visit it was made at. An order made at the lab counter is nobody's here. Anyone else gets them all.
     *
     * @param  Collection<int, LabOrderItem>  $tests
     * @param  Collection<int, LabOrder>  $orders  by id
     * @return Collection<int, LabOrderItem>
     */
    private static function ownPatientsOnly(User $user, Collection $tests, Collection $orders): Collection
    {
        if ($user->role !== Role::Doctor || $tests->isEmpty()) {
            return $tests;
        }
        $theirs = $orders->only($tests->pluck('lab_order_id')->unique()->all());
        $admittedUnder = Admission::whereIn('id', $theirs->pluck('admission_id')->filter())->pluck('doctor_id', 'id');
        $seenBy = Appointment::whereIn('id', $theirs->pluck('appointment_id')->filter())->pluck('doctor_id', 'id');

        return $tests->filter(function (LabOrderItem $i) use ($orders, $admittedUnder, $seenBy, $user) {
            $order = $orders[$i->lab_order_id];
            $doctor = ($order->admission_id ? ($admittedUnder[$order->admission_id] ?? null) : null) ?? ($order->appointment_id ? ($seenBy[$order->appointment_id] ?? null) : null);

            return (int) $doctor === (int) $user->id;
        });
    }

    private static function pharmacy(User $user): array
    {
        $audits = $user->allows('canAuditPharmacy');
        if (! $user->allows('canRunPharmacy')) {
            // Stock counts are approved by those trusted with the audit, who may be allowed only to look at the rest of
            // the pharmacy. Such a person cannot pay a supplier, so the suppliers' bills are not theirs.
            return $audits && $user->allows('canViewPharmacy') ? [self::stockCounts()] : [];
        }
        // A doctor is shown only their own patients' prescriptions and ward orders. The money and stock lines stay as they
        // are, and so do the pharmacy's own screens.
        $doctorOnly = $user->role === Role::Doctor ? $user->id : null;
        // Today's prescriptions with medicines that no pharmacy bill has filled, and none has been made for the patient since.
        $written = Consultation::whereDate('completed_at', today())->whereHas('medicines')->when($doctorOnly, fn ($q) => $q->where('doctor_id', $doctorOnly))
            ->with(['patient:id,uhid,title,name', 'doctor:id,name'])->latest('completed_at')->get();
        $billed = PrescriptionFill::bills($written);
        $waiting = $written->reject(fn (Consultation $c) => isset($billed[$c->id]));

        $dues = PharmacySale::where('sold_at', '>=', today()->subDays(self::DAYS))->whereNull('voided_at')->with('patient:id,uhid,title,name')->latest('sold_at')->get()
            ->filter(fn (PharmacySale $s) => $s->due > 0);
        $order = PharmacyDesk::reorder();
        $expiry = PharmacyDesk::expiry();
        $soon = $expiry['expiring']->where('days_left', '<=', 30);
        $batch = fn (array $b) => ['text' => $b['medicine'].' · batch '.$b['batch_no'], 'detail' => $b['units'].' on the shelf · '.Carbon::parse($b['expiry'])->format('M Y'), 'to' => self::medicine($b['medicine_id'] ?? null)];

        // Medicines ordered on the ward that nothing has been sent for yet, one line for each patient.
        $ward = WardMedicines::waiting();
        $cases = Admission::whereIn('id', $ward->keys())->when($doctorOnly, fn ($q) => $q->where('doctor_id', $doctorOnly))->with(['patient:id,uhid,title,name', 'bed:id,ward,bed_no,room'])->get()->keyBy('id');
        $ward = $ward->filter(fn ($orders, $id) => $cases->has($id));
        // Orders placed with a stockist that have not come by the day expected. Suggested orders not yet approved are not late.
        $notCome = PharmacyDesk::unmatched()['orders']->where('status', 'open')->sortByDesc('days_late');

        $items = [
            self::item('ward_orders', 'Ward medicine orders to send', 'Ordered by a doctor for a patient in the ward; no pharmacy bill has been made for the patient since.', '/pharmacy',
                $ward->map(fn ($orders, $id) => [
                    'text' => $cases[$id]->ipd_no.' · '.self::who($cases[$id]->patient).($cases[$id]->bed ? ' · '.Bed::label($cases[$id]->bed->ward, $cases[$id]->bed->room, $cases[$id]->bed->bed_no) : ''),
                    'detail' => $orders->pluck('title')->take(4)->implode(', ').($orders->count() > 4 ? ' and '.($orders->count() - 4).' more' : ''),
                    'to' => '/pharmacy?patient='.$cases[$id]->patient_id,
                ])->values(), true, $ward->flatten(1)->count()),
            self::item('prescriptions', 'Prescriptions not billed yet', 'Written by a doctor today; no pharmacy bill has been made for the patient since.', '/pharmacy/orders',
                $waiting->map(fn (Consultation $c) => ['text' => self::who($c->patient), 'detail' => ($c->doctor?->name ?? 'Doctor').' · '.$c->completed_at->format('g:i A'), 'to' => '/pharmacy?patient='.$c->patient_id]), true),
            self::item('pharmacy_dues', 'Pharmacy bills with money due', 'From the last '.self::DAYS.' days. Collect on the bill, or take the medicines back.', '/pharmacy/bills',
                $dues->map(fn (PharmacySale $s) => ['text' => "{$s->bill_no} · ".self::who($s->patient, $s->customer_name), 'detail' => self::rupees($s->due).' due · '.$s->sold_at->format('j M'), 'to' => '/pharmacy/bills?open='.$s->id])),
            self::item('out_of_stock', 'Medicines out of stock or nearly', 'Sold regularly, with nothing or very little left. Order these first.', '/pharmacy/manager',
                $order->whereIn('class', ['out', 'urgent'])->map(fn (array $m) => ['text' => $m['name'], 'detail' => $m['class'] === 'out' ? 'None left' : $m['usable'].' left'.($m['days_cover'] !== null ? ', about '.$m['days_cover'].' days' : ''), 'to' => self::medicine($m['medicine_id'] ?? null)]), true),
            self::item('reorder', 'Medicines to order', 'Below the level kept for them.', '/pharmacy/manager',
                $order->where('class', 'low')->map(fn (array $m) => ['text' => $m['name'], 'detail' => $m['usable'].' left · order '.$m['suggest_packs'].' pack(s)', 'to' => self::medicine($m['medicine_id'] ?? null)])),
            self::item('orders_late', 'Supplier orders not arrived', 'Ordered from a stockist and not received by the day expected. Ring the supplier, or cancel the order if it is not coming.', '/pharmacy/purchase-orders',
                $notCome->map(fn (array $o) => [
                    'text' => $o['order_no'].' · '.($o['stockist'] ?? 'Stockist'),
                    'detail' => 'Expected '.Carbon::parse($o['expected_on'])->format('j M').' · '.$o['days_late'].($o['days_late'] === 1 ? ' day' : ' days').' late · '.$o['items'].($o['items'] === 1 ? ' medicine' : ' medicines'),
                    'to' => '/pharmacy/purchase-orders?open='.$o['id'],
                ])),
            self::item('expired', 'Expired stock still on the shelf', 'Take it off the shelf and return it or write it off.', '/pharmacy/manager', $expiry['expired']->map($batch), true),
            self::item('expiring', 'Expiring within 30 days', 'Sell first, or send back to the supplier while it can still be returned.', '/pharmacy/manager', $soon->map($batch)),
        ];

        return [...$items, ...($audits ? [self::stockCounts(), self::supplierBills()] : [])];
    }

    /** For those who approve the pharmacy's stock counts: counts handed in, each opening its count. */
    private static function stockCounts(): array
    {
        $counts = StockCount::where('status', 'submitted')->orderBy('submitted_at')->get(['id', 'title', 'submitted_at']);

        return self::item('stock_counts', 'Stock counts waiting for approval', 'Counted and handed in; the differences have to be looked at and approved.', '/pharmacy/audit',
            $counts->map(fn (StockCount $c) => ['text' => $c->title, 'detail' => 'Handed in '.Carbon::parse($c->submitted_at)->format('j M'), 'to' => "/pharmacy/audit/counts/{$c->id}"]));
    }

    /** For those who run the pharmacy and are trusted with its audit: medicine suppliers' bills past their date. */
    private static function supplierBills(): array
    {
        $overdue = PharmacyDesk::payables()['invoices']->where('days_overdue', '>', 0);

        return self::item('supplier_bills', 'Supplier bills past their date', 'Invoices from medicine suppliers that should have been paid by now.', '/pharmacy/purchases',
            $overdue->sortByDesc('days_overdue')->map(fn (array $i) => ['text' => $i['stockist'].' · '.$i['invoice_no'], 'detail' => self::rupees((float) $i['owed']).' · '.$i['days_overdue'].' days late', 'to' => '/pharmacy/purchases?invoice='.$i['id']]));
    }

    private static function ipd(User $user): array
    {
        if (! $user->allows('canWorkIpd')) {
            return [];
        }
        $with = ['patient:id,uhid,title,name', 'doctor:id,name'];
        $stay = fn (Admission $a, string $detail, string $tab = '') => ['text' => "{$a->ipd_no} · ".self::who($a->patient), 'detail' => $detail, 'to' => "/ipd/{$a->id}".($tab ? "?tab={$tab}" : '')];
        $admitted = Admission::where('status', 'admitted')->with($with)->orderBy('admitted_at')->get();
        $gone = Admission::where('discharged_at', '>=', today()->subDays(self::DAYS))->with($with)->latest('discharged_at')->get();

        $items = [
            // First for those who give the ward's medicines: what the medicine chart says is due now, then the nursing
            // checks (vitals, the handover, the fall risk).
            ...($user->onWard() ? [...self::guarded(fn () => self::medicinesDue($admitted)), ...self::nursing($user, $admitted)] : []),
            self::item('advised', 'Advised admission, not admitted yet', 'A doctor advised admission at an OPD visit in the last '.AdmitAdvice::DAYS.' days. Admit the patient, or mark that they are not coming.', '/ipd',
                AdmitAdvice::waiting()->map(fn ($c) => ['text' => self::who($c->patient), 'detail' => trim(($c->doctor?->name ?? 'Doctor').' · '.$c->admit_advised_at->format('j M').($c->admit_reason ? ' · '.$c->admit_reason : '')), 'to' => '/ipd']), true),
            // The two money lines open the case at its bill: those on the ward open a case at its chart.
            self::item('ready_home', 'Bill approved, patient still admitted', 'Ready to go home once the money is settled and the case is closed.', '/ipd',
                $admitted->filter(fn (Admission $a) => $a->bill_approved_at !== null)->map(fn (Admission $a) => $stay($a, self::rupees(max(0, $a->due)).' due', 'bill'))),
            self::item('gone_unpaid', 'Discharged with a balance unpaid', 'From the last '.self::DAYS.' days. Collect the balance, or give a discount on the IPD bill.', '/ipd',
                $gone->filter(fn (Admission $a) => $a->due > 0)->map(fn (Admission $a) => $stay($a, self::rupees($a->due).' due · went home '.$a->discharged_at->format('j M'), 'bill')), true),
            // The last step of a stay (the owner, 2026-12-04: "the patient gets discharged, then finalise all the bills
            // and finally the case is closed"): the patient has left and the bill is still open to changes.
            self::item('gone_open', 'Discharged, bills not finalised', 'From the last '.self::DAYS.' days. Check the bill, then finalise it on the case to close it.', '/ipd',
                $gone->filter(fn (Admission $a) => $a->status !== 'admitted' && $a->bill_approved_at === null)->map(fn (Admission $a) => $stay($a, 'Went home '.$a->discharged_at->format('j M').' · bill '.self::rupees($a->net), 'bill')), true),
            self::item('long_stay', 'Admitted for more than 7 days', 'Long stays to review, and their bills to keep up with.', '/ipd',
                $admitted->filter(fn (Admission $a) => $a->admitted_at->lt(today()->subDays(7)))->map(fn (Admission $a) => $stay($a, 'Since '.$a->admitted_at->format('j M').' · '.($a->doctor?->name ?? 'No doctor')))),
        ];
        // The admission pages: printed, signed or thumb-marked by the patient or attendant, and filed. Shown from two hours
        // after admission until Signed and filed is pressed, and again while the pages have changed since they were
        // signed. For the desk and the ward: a doctor does not file papers.
        if ($user->role !== Role::Doctor) {
            $unsigned = $admitted->filter(fn (Admission $a) => ! $a->papers_signed_at && $a->admitted_at->gte(today()->subDays(self::DAYS)) && $a->admitted_at->lte(now()->subHours(self::PAPERS_HOURS)));
            $changed = Admission::where('status', 'admitted')->whereNotNull('papers_signed_at')->with(AdmissionPapers::with())->orderBy('admitted_at')->get()
                ->map(fn (Admission $a) => [$a, AdmissionPapers::changedSinceSigning($a)])->filter(fn (array $pair) => $pair[1] !== []);
            $items[] = self::item('papers', 'Admission papers not signed', 'Print the admission pages, have the patient or attendant sign them or put a left thumb impression, file them, then press Signed and filed on the case.', '/ipd',
                $unsigned->map(fn (Admission $a) => $stay($a, 'Admitted '.$a->admitted_at->format('j M, g:i A').' · '.($a->papers_printed_at ? 'printed, not signed' : 'not printed yet')))
                    ->concat($changed->map(fn (array $pair) => $stay($pair[0], 'Changed after signing ('.implode(', ', $pair[1]).'): print again'))));
        }
        if ($user->allows('canApproveIpd')) {
            // A doctor is shown their own cases; anyone else who approves is shown them all.
            $summaries = Admission::where('admitted_at', '>=', today()->subDays(60))->when($user->role === Role::Doctor, fn ($q) => $q->where('doctor_id', $user->id))
                ->whereHas('summary', fn ($q) => $q->whereNull('approved_at'))->with([...$with, 'summary:id,admission_id,ready_at'])->orderBy('admitted_at')->get();
            // Each opens the case at its summary, saying whether it has been handed over for approval or is still a draft.
            $items[] = self::item('summaries', 'Discharge summaries to approve', 'Written, and waiting for the doctor’s approval.', '/ipd',
                $summaries->map(fn (Admission $a) => $stay($a, 'Admitted '.$a->admitted_at->format('j M').' · '.($a->summary?->ready_at ? 'sent for approval '.$a->summary->ready_at->format('j M') : 'draft'), 'summary')));
            // From the medicine chart, for those who write and stop orders there. Each opens the chart, which only
            // those with the bedside chart can open, so nobody else is sent to it.
            if ($user->chartsIpd()) {
                $items = [...$items, ...self::guarded(fn () => self::coursesEnding($user, $admitted)), ...self::guarded(fn () => self::telephoneOrders($user))];
            }
        }

        return $items;
    }

    /**
     * A line read from the medicine chart, kept apart from the rest: if it cannot be worked out, what went wrong is
     * reported and the line is left out, and everything else on the list is still shown. Odd data on one chart must
     * never blank the To do of everyone in IPD.
     *
     * @param  callable(): array<string, mixed>  $line
     * @return list<array<string, mixed>>
     */
    private static function guarded(callable $line): array
    {
        return DoseSlots::safely(fn () => [$line()], []);
    }

    /**
     * For those who give the ward's medicines: one row for each patient with a medicine due now or overdue, or a STAT
     * still to be given, those with anything pressing first, then in the order of the beds. What is due is the
     * medicine chart's own answer (DoseSlots, as on the Ward view), so the two never disagree: never a medicine given
     * as needed or one with no set times, a time another dose of it covers, a stopped order, a patient gone home or a
     * time already recorded. Only the medicines are named, never a dose: least of all one decided at each time. A
     * patient whose medicines cannot be worked out is listed to be checked by hand.
     *
     * @param  EloquentCollection<int, Admission>  $admitted
     * @return array<string, mixed>
     */
    private static function medicinesDue(EloquentCollection $admitted): array
    {
        $now = now();
        $today = $now->toDateString();
        $ward = $admitted->isEmpty() ? [] : DoseSlots::ward($admitted->loadMissing('bed:id,ward,bed_no,room'), $now, DoseSlots::settings());

        $rows = [];
        $count = 0;
        foreach ($admitted->values() as $place => $a) {
            if (! isset($ward[$a->id])) {
                continue;
            }
            [$detail, $listed, $pressing] = DoseSlots::safely(fn () => self::medicinesOf($ward[$a->id], $today, $now), [self::MEDICINES_NOT_WORKED_OUT, 1, true]);
            if ($listed === 0) {
                continue;
            }
            $count += $listed;
            $bed = $a->bed;
            $rows[] = [
                // Anything pressing first; then as the bed board lists them: ward, then bed number; no bed yet, last.
                'order' => [$pressing ? 0 : 1, $bed ? 0 : 1, $bed ? mb_strtolower((string) $bed->ward) : '', $bed ? strlen((string) $bed->bed_no) : 0, $bed ? (string) $bed->bed_no : '', $place],
                'pressing' => $pressing,
                'row' => [
                    'text' => ($bed ? Bed::label($bed->ward, $bed->room, $bed->bed_no) : 'No bed yet').' · '.self::who($a->patient),
                    'detail' => $detail,
                    'to' => self::medicineChart($a),
                ],
            ];
        }
        usort($rows, fn (array $x, array $y) => $x['order'] <=> $y['order']);

        return self::item('medicines_due', 'Medicines due now or overdue',
            'Due from an hour before the time on the chart, overdue an hour after it (a STAT, 30 minutes after it is written). Overdue means nothing was recorded: check whether it was given before giving it, then record it with the time it was given, or mark it not given with the reason.',
            '/ipd?view=ward', array_column($rows, 'row'), in_array(true, array_column($rows, 'pressing'), true), $count);
    }

    /**
     * One patient's medicines on the line, in this order: STATs still within their 30 minutes, STATs not recorded
     * after them, STATs held, bottles of stopped orders still running, times overdue, bottles with no set times and no
     * end recorded for a day, times due now; four of them, then how many more; then the medicines with no set times,
     * which are never due themselves (a bottle of one running, by when it started). Also how many are listed (a STAT
     * held counts), and whether any of it presses: a time overdue, a STAT not recorded, or a bottle to check.
     *
     * The bottles' fields (bottles_stopped on the bed, running_since and check_from on a medicine with no set times,
     * open_bottle on a time) come from the IV chart's part of DoseSlots, and only when there is something to say.
     *
     * @param  array<string, mixed>  $bed  one stay from DoseSlots::ward()
     * @return array{0: string, 1: int, 2: bool}
     */
    private static function medicinesOf(array $bed, string $today, ?CarbonInterface $now = null): array
    {
        if ($bed['failed']) {
            return [self::MEDICINES_NOT_WORKED_OUT, 1, true];
        }
        $now ??= now();
        $said = ['stat_due' => [], 'stat_late' => [], 'stat_held' => [], 'stopped' => [], 'overdue' => [], 'unended' => [], 'due' => []];
        foreach ($bed['stat'] as $i) {
            if ($i['state'] === 'not_given') {
                // The reason whole, as the Ward card says it.
                $said['stat_held'][] = 'STAT not given'.(filled($i['remarks']) ? ' ('.$i['remarks'].')' : '').': '.$i['title'].self::besides($i, $today);
            } elseif ($i['state'] === 'overdue') {
                $said['stat_late'][] = 'STAT not recorded since '.self::momentAt($i['at'], $today).': '.$i['title'].', check whether it was given'.self::besides($i, $today);
            } else {
                $said['stat_due'][] = 'STAT: '.$i['title'].self::besides($i, $today);
            }
        }
        // A bottle still running on an order the doctor stopped: taken down and recorded Finished, then it goes.
        foreach ($bed['bottles_stopped'] ?? [] as $b) {
            $said['stopped'][] = 'Stopped '.WardNursing::saidAt(Carbon::parse($b['stopped_at']), $today).(filled($b['stopped_by'] ?? null) ? ' by '.$b['stopped_by'] : '')
                .' while running (since '.self::momentAt($b['started_at'], $today).'): '.$b['title'].', take it down, then record Finished';
        }
        foreach ($bed['overdue'] as $i) {
            $said['overdue'][] = 'Overdue since '.self::chartTimeAt($i['late_from'], $today).', nothing recorded: '.$i['title'].self::besides($i, $today);
        }
        $untimed = [];
        $running = [];
        foreach ($bed['untimed'] as $u) {
            $since = $u['running_since'] ?? null;
            $check = $u['check_from'] ?? null;
            if (filled($since) && filled($check) && $now->format('Y-m-d H:i') >= $check) {
                // A bottle with no set times recorded as running for a day: asked about, as an overdue time is.
                $said['unended'][] = 'No end recorded since '.self::momentAt($since, $today).' ('.(int) floor(Carbon::parse($since)->diffInMinutes($now) / 60).' h): '.$u['title'].', check it';
            } elseif (filled($since)) {
                $running[] = 'Running since '.self::momentAt($since, $today).': '.$u['title'];
            } else {
                $untimed[] = $u['title'];
            }
        }
        foreach ($bed['due'] as $i) {
            $said['due'][] = 'Due '.self::chartTimeAt($i['at'], $today).': '.$i['title'].self::besides($i, $today);
        }
        $items = array_merge(...array_values($said));
        if ($items === []) {
            return ['', 0, false];
        }

        return [
            implode(' · ', array_slice($items, 0, 4)).(count($items) > 4 ? ' and '.(count($items) - 4).' more' : '')
                .($running !== [] ? ' · '.implode(' · ', $running) : '').($untimed !== [] ? ' · Times not set: '.self::names($untimed) : ''),
            count($items),
            $said['stat_due'] !== [] || $said['stat_late'] !== [] || $said['stopped'] !== [] || $said['overdue'] !== [] || $said['unended'] !== [],
        ];
    }

    /**
     * What is said after a medicine on the line: the same medicine given under another of its orders near this time,
     * a course whose last day has gone by while the order still runs, and an earlier bottle of the order still
     * recorded as running.
     *
     * @param  array<string, mixed>  $item  one medicine from DoseSlots::ward()
     */
    private static function besides(array $item, string $today): string
    {
        $other = $item['other_order_dose'] ?? null;
        $ended = $item['course_ended_on'] ?? null;
        $open = $item['open_bottle'] ?? null;

        return (is_array($other) ? ' (given '.self::momentAt($other['at'], $today).' under another order, check first)' : '')
            .($ended ? ' (course ended '.Carbon::parse($ended)->format('j M').', ask the doctor)' : '')
            .(is_array($open) ? ' ('.self::bottleOf($open['at'], $today).' is still recorded as running: check it)' : '');
    }

    /** "the 9:00 AM bottle"; "the bottle started yesterday 9:00 PM" when it was not started today. */
    private static function bottleOf(string $at, string $today): string
    {
        return Carbon::parse($at)->toDateString() === $today ? 'the '.self::momentAt($at, $today).' bottle' : 'the bottle started '.self::momentAt($at, $today);
    }

    // ---- The nursing checks ----

    /**
     * For those who give the ward's medicines, the nursing checks, from the reader the Ward view uses too
     * (WardNursing), so the two never disagree: vitals not recorded, the handover notes to write and to take, and the
     * fall risk to assess. Each line lists at most NURSING_LIST rows, pressing first, then in bed order; its "and N
     * more" goes to the Ward view showing that line's beds. Inside a handover's window the two handover lines come
     * first. A patient whose facts could not be worked out is listed on each line to be checked by hand, never left
     * out; when nothing could be read at all, each line says so once.
     *
     * @param  EloquentCollection<int, Admission>  $admitted
     * @return list<array<string, mixed>>
     */
    private static function nursing(User $user, EloquentCollection $admitted): array
    {
        $now = now();
        $settings = NursingTimes::settings();
        $read = DoseSlots::safely(fn () => WardNursing::read($admitted->loadMissing('bed:id,ward,bed_no,room'), $now, $settings), null);
        $current = NursingTimes::current($now, $settings);
        $hours = (int) $settings['vitals_hours'];
        $times = WardNursing::listed(array_map(fn (string $t) => self::chartTimeAt(today()->toDateString().' '.$t, today()->toDateString()), (array) $settings['handover_times']));
        $lines = [
            'vitals' => self::nursingLine('vitals_due', 'Vitals not recorded in '.$hours.' hour'.($hours === 1 ? '' : 's'),
                'Temperature, pulse and breathing rate, taken together in one round, are due every '.$hours.' hour'.($hours === 1 ? '' : 's').'; a BP or SpO₂ check alone does not count. A patient is listed an hour after they fell due, and presses at '.(2 * $hours).' hours. Record the round on the TPR and I/O chart.',
                'vitals', $read, fn () => self::vitalsRows($admitted, $read, $now)),
            'write' => self::nursingLine('handover_write', 'Handover notes to write',
                "Before each handover ({$times}), the nurse going off duty writes a nursing note for each patient, marked as the handover. Listed from an hour before the handover; presses from its time.",
                // Outside every window nothing is written for a handover: no rows, nor any "check by hand".
                'handover', $current === null ? ['beds' => []] : $read, fn () => $current === null ? [] : self::writeRows($user, $admitted, $read, $now)),
            'take' => self::nursingLine('handover_take', 'Handover notes to take',
                'Handover notes given for your patients: read each and press Taken on it (never your own). Presses '.(int) $settings['handover_take_urgent_minutes'].' minutes after the handover.',
                'handover', $read, fn () => self::takeRows($user, $admitted, $read, $now, $settings)),
            'fall' => self::nursingLine('fall_risk', 'Fall risk to assess',
                'The Morse fall-risk score: at admission, every day, and again after a bed move, a fall or an operation, or when a case is reopened. Score it on the chart’s Fall risk part.',
                'fall_risk', $read, fn () => self::fallRows($admitted, $read, $now)),
        ];
        $order = $current !== null ? ['write', 'take', 'vitals', 'fall'] : ['vitals', 'write', 'take', 'fall'];

        return array_map(fn (string $key) => $lines[$key], $order);
    }

    /**
     * One nursing line. Its rows come from `$rows`, in a guard of its own: should they fail, or should nothing have
     * been read at all, the line says once that the checks could not be worked out, pressing, never nothing.
     *
     * @param  array<string, mixed>|null  $read  WardNursing::read(), null when it failed whole
     * @param  callable(): list<array<string, mixed>>  $rows
     * @return array<string, mixed>
     */
    private static function nursingLine(string $key, string $label, string $help, string $show, ?array $read, callable $rows): array
    {
        $to = "/ipd?view=ward&show={$show}";
        $unknown = [['pressing' => true, 'order' => [0], 'row' => ['text' => 'The admitted patients', 'detail' => WardNursing::NOT_WORKED_OUT, 'to' => $to]]];
        $listed = $read === null ? $unknown : DoseSlots::safely(function () use ($rows) {
            $all = $rows();
            usort($all, fn (array $x, array $y) => $x['order'] <=> $y['order']);

            return $all;
        }, $unknown);

        return self::item($key, $label, $help, $to, array_column($listed, 'row'), in_array(true, array_column($listed, 'pressing'), true), null, self::NURSING_LIST);
    }

    /**
     * Vitals not recorded: listed an hour after they fell due, pressing from twice the hours.
     *
     * @param  EloquentCollection<int, Admission>  $admitted
     * @param  array<string, mixed>  $read
     * @return list<array<string, mixed>>
     */
    private static function vitalsRows(EloquentCollection $admitted, array $read, CarbonInterface $now): array
    {
        $at = $now->format('Y-m-d H:i');
        $rows = [];
        foreach ($admitted->values() as $place => $a) {
            $facts = $read['beds'][$a->id] ?? null;
            if ($facts === null) {
                continue;
            }
            $to = "/ipd/{$a->id}?tab=charts&part=vitals";
            if ($facts['failed']['vitals']) {
                $rows[] = self::stayRow($a, $place, WardNursing::NOT_WORKED_OUT, $to, true);
            } elseif ($at >= $facts['vitals']['late_from']) {
                $rows[] = self::stayRow($a, $place, WardNursing::vitalsWords($facts['vitals'], $a->admitted_at?->format('Y-m-d H:i'), $now->toDateString()), $to, $at >= $facts['vitals']['urgent_from']);
            }
        }

        return $rows;
    }

    /**
     * The fall risk to assess: listed from when it fell due, pressing after a fall at once, otherwise from the first
     * handover the shift should have scored it by. Each opens the score's window.
     *
     * @param  EloquentCollection<int, Admission>  $admitted
     * @param  array<string, mixed>  $read
     * @return list<array<string, mixed>>
     */
    private static function fallRows(EloquentCollection $admitted, array $read, CarbonInterface $now): array
    {
        $at = $now->format('Y-m-d H:i');
        $rows = [];
        foreach ($admitted->values() as $place => $a) {
            $facts = $read['beds'][$a->id] ?? null;
            if ($facts === null) {
                continue;
            }
            $to = "/ipd/{$a->id}?tab=charts&part=morse&assess=1";
            $risk = $facts['fall_risk'];
            if ($facts['failed']['fall_risk']) {
                $rows[] = self::stayRow($a, $place, WardNursing::NOT_WORKED_OUT, $to, true);
            } elseif ($risk['due_from'] !== null && $at >= $risk['due_from']) {
                $rows[] = self::stayRow($a, $place, (string) $risk['why'], $to, $risk['urgent_from'] !== null && $at >= $risk['urgent_from']);
            }
        }

        return $rows;
    }

    /**
     * The handover notes to write, inside a handover's window: each patient with no note marked for it, once the stay
     * has been entered half an hour; pressing from the handover's time. A nurse who has taken any note for this
     * handover is the one coming on duty, and is not asked to write.
     *
     * @param  EloquentCollection<int, Admission>  $admitted
     * @param  array<string, mixed>  $read
     * @return list<array<string, mixed>>
     */
    private static function writeRows(User $user, EloquentCollection $admitted, array $read, CarbonInterface $now): array
    {
        $at = $now->format('Y-m-d H:i');
        $rows = [];
        foreach ($admitted->values() as $place => $a) {
            $facts = $read['beds'][$a->id] ?? null;
            if ($facts === null) {
                continue;
            }
            $to = "/ipd/{$a->id}?tab=notes&write=handover";
            $h = $facts['handover'];
            if ($facts['failed']['handover']) {
                $rows[] = self::stayRow($a, $place, WardNursing::NOT_WORKED_OUT, $to, true);
            } elseif ($h !== null && $h['written'] === [] && $at >= $h['opens_at'] && $at < $h['write_until'] && ! in_array((int) $user->id, $read['took'][$h['for']] ?? [], true)) {
                $rows[] = self::stayRow($a, $place, 'For '.self::handoverName($h['for'], $now->toDateString()), $to, $at >= $h['urgent_from']);
            }
        }

        return $rows;
    }

    /**
     * The handover notes to take: one row for each note this login may take now (NursingTimes::toTake(), the Taken
     * button's own rule: never its author, until the next handover's line opens, and again after a change only for its
     * taker), from the handover's time; pressing from half an hour after it. A nurse who gave any note for a handover
     * is the one going off duty, and is not asked to take that handover's notes.
     *
     * @param  EloquentCollection<int, Admission>  $admitted
     * @param  array<string, mixed>  $read
     * @param  array<string, mixed>  $settings
     * @return list<array<string, mixed>>
     */
    private static function takeRows(User $user, EloquentCollection $admitted, array $read, CarbonInterface $now, array $settings): array
    {
        $at = $now->format('Y-m-d H:i');
        $today = $now->toDateString();
        $rows = [];
        foreach ($admitted->values() as $place => $a) {
            $facts = $read['beds'][$a->id] ?? null;
            if ($facts === null) {
                continue;
            }
            if ($facts['failed']['handover']) {
                $rows[] = self::stayRow($a, $place, WardNursing::NOT_WORKED_OUT, "/ipd/{$a->id}?tab=notes", true);

                continue;
            }
            foreach ($facts['to_take'] as $n) {
                $note = $read['notes']->get($n['id']);
                if (! $note instanceof AdmissionNote || $at < $n['for'] || ! NursingTimes::toTake($note, $user, $now, $settings)) {
                    continue;
                }
                if ($n['kind'] === 'shift' && in_array((int) $user->id, $read['gave'][$n['for']] ?? [], true)) {
                    continue;
                }
                $given = 'given by '.($n['given_by']['name'] ?? 'someone');
                $detail = match (true) {
                    $n['changed'] => 'Changed after you took it '.WardNursing::saidAt(Carbon::parse((string) $n['taken_at']), $today).': read it again',
                    $n['kind'] === 'other' => 'Handover '.WardNursing::saidAt(Carbon::parse($n['for']), $today).' · '.$given,
                    $n['kind'] === 'move' => 'Handover for a bed move '.WardNursing::saidAt(Carbon::parse($n['for']), $today).' · '.$given,
                    default => 'For '.self::handoverName($n['for'], $today).' · '.$given.' '.WardNursing::saidAt(Carbon::parse($n['given_at']), $today),
                };
                $rows[] = self::stayRow($a, $place, $detail, "/ipd/{$a->id}?tab=notes&note={$n['id']}", $at >= $n['urgent_from']);
            }
        }

        return $rows;
    }

    /**
     * A shift handover by its time, as a row names it: "the 8 PM handover"; "yesterday’s 8 PM handover" after
     * midnight; "the 27 Nov 8 PM handover" further back. The Ward card (wardDue.ts) says it the same way.
     */
    private static function handoverName(string $for, string $today): string
    {
        $at = Carbon::parse($for);
        $day = $at->toDateString();
        $time = self::chartTimeAt($for, $day);
        if ($day === $today) {
            return "the {$time} handover";
        }

        return $day === Carbon::parse($today)->subDay()->toDateString() ? "yesterday’s {$time} handover" : 'the '.$at->format('j M')." {$time} handover";
    }

    /**
     * One patient's row of a nursing line, with what puts it in order: anything pressing first; then as the bed board
     * lists them (ward, then bed number; no bed yet, last), as the medicines line does.
     *
     * @return array{order: list<mixed>, pressing: bool, row: array{text: string, detail: string, to: string}}
     */
    private static function stayRow(Admission $a, int $place, string $detail, string $to, bool $pressing): array
    {
        $bed = $a->bed;

        return [
            'order' => [$pressing ? 0 : 1, $bed ? 0 : 1, $bed ? mb_strtolower((string) $bed->ward) : '', $bed ? strlen((string) $bed->bed_no) : 0, $bed ? (string) $bed->bed_no : '', $place],
            'pressing' => $pressing,
            'row' => ['text' => ($bed ? Bed::label($bed->ward, $bed->room, $bed->bed_no) : 'No bed yet').' · '.self::who($a->patient), 'detail' => $detail, 'to' => $to],
        ];
    }

    /**
     * For a doctor: medicines written for a number of days whose last day is today or has gone by, while the order
     * still runs. Nothing stops by itself, so each stays here until a doctor stops it; to go on with it, it is stopped
     * and written again. A doctor is shown the patients admitted under them; anyone else who approves, all of them.
     * Pressing once a course has ended.
     *
     * @param  Collection<int, Admission>  $admitted
     * @return array<string, mixed>
     */
    private static function coursesEnding(User $user, Collection $admitted): array
    {
        $cases = ($user->role === Role::Doctor ? $admitted->where('doctor_id', $user->id) : $admitted)->keyBy('id');
        $orders = $cases->isEmpty() ? collect() : AdmissionOrder::query()->whereIn('admission_id', $cases->keys()->all())->where('kind', 'medicine')->whereNull('stopped_at')
            ->whereNotNull('planned_stop_on')->whereDate('planned_stop_on', '<=', today())->orderBy('planned_stop_on')->orderBy('id')->get(['id', 'admission_id', 'title', 'planned_stop_on']);
        $today = today()->toDateString();
        $lastDay = fn (AdmissionOrder $o) => $o->planned_stop_on->toDateString();

        return self::item('courses_ending', 'Courses ending',
            'Medicines written for a number of days whose last day is today or has gone by. Nothing stops by itself: stop each on the medicine chart, or, to go on with it, stop it and write it again.', '/ipd',
            $cases->filter(fn (Admission $a) => $orders->contains('admission_id', $a->id))->map(fn (Admission $a) => [
                'text' => "{$a->ipd_no} · ".self::who($a->patient),
                'detail' => $orders->where('admission_id', $a->id)->groupBy($lastDay)
                    ->map(fn (Collection $same, string $day) => self::names($same->pluck('title')).' · '.($day === $today ? 'last day today' : 'course ended '.Carbon::parse($day)->format('j M').', still running'))->implode('; '),
                'to' => self::medicineChart($a),
            ]), $orders->contains(fn (AdmissionOrder $o) => $lastDay($o) < $today), $orders->count());
    }

    /**
     * For a doctor: the orders they gave by telephone that are still to be confirmed. The same rule as the Confirm
     * button (AdmissionOrder::toConfirmBy): only the doctor each names, while they may approve IPD work and have the
     * bedside chart. Listed for a patient still in, however old the order, and for one sent home in the last DAYS days,
     * since the countersign is still owed. One row for each patient, naming the medicines and who took them down when.
     *
     * @return array<string, mixed>
     */
    private static function telephoneOrders(User $user): array
    {
        $stays = Admission::query()->where(fn ($q) => $q->where('status', 'admitted')->orWhere('discharged_at', '>=', today()->subDays(self::DAYS)))->select('id');
        $orders = AdmissionOrder::query()->toConfirmBy($user)->whereIn('admission_id', $stays)
            ->with(['orderer:id,name', 'admission:id,ipd_no,patient_id', 'admission.patient:id,uhid,title,name'])->orderBy('started_at')->orderBy('id')->get();
        $today = today()->toDateString();

        return self::item('telephone_orders', 'Telephone orders to confirm', 'Orders you gave by telephone, written on the medicine chart by the ward and marked T.O. Check each and confirm it there.', '/ipd',
            $orders->groupBy('admission_id')->map(fn (Collection $same) => [
                'text' => "{$same->first()->admission->ipd_no} · ".self::who($same->first()->admission->patient),
                // Who took each down, and when: "Inj X, Tab Y · taken by Sample Nurse, 9:40 PM".
                'detail' => $same->groupBy(fn (AdmissionOrder $o) => $o->ordered_by.'|'.$o->started_at?->format('Y-m-d H:i'))
                    ->map(fn (Collection $taken) => self::names($taken->pluck('title')).' · taken by '.($taken->first()->orderer?->name ?? 'someone')
                        .($taken->first()->started_at ? ', '.self::momentAt($taken->first()->started_at->format('Y-m-d H:i'), $today) : ''))->implode('; '),
                'to' => self::medicineChart($same->first()->admission),
            ]), false, $orders->count());
    }

    /** Where a case opens at its medicine chart. */
    private static function medicineChart(Admission $a): string
    {
        return "/ipd/{$a->id}?tab=charts&part=medicines";
    }

    /**
     * Up to four names, then how many more: "Inj X, Tab Y, Syp Z, Tab W and 2 more".
     *
     * @param  iterable<string>  $names
     */
    private static function names(iterable $names): string
    {
        $names = collect($names)->values();

        return $names->take(4)->implode(', ').($names->count() > 4 ? ' and '.($names->count() - 4).' more' : '');
    }

    /** A time on the medicine chart as it is said: "10 AM", "2:30 PM", "12 noon"; "yesterday 11 PM" when it is not today. */
    private static function chartTimeAt(string $at, string $today): string
    {
        $at = Carbon::parse($at);
        [$hours, $minutes] = [(int) $at->format('G'), (int) $at->format('i')];
        $clock = match (true) {
            $minutes === 0 && $hours === 0 => '12 midnight',
            $minutes === 0 && $hours === 12 => '12 noon',
            default => $at->format($minutes === 0 ? 'g A' : 'g:i A'),
        };

        return self::dayBefore($at, $today).$clock;
    }

    /** A moment as it is said: "9:45 AM"; "yesterday 11:40 PM", or "27 Nov 9:45 AM", when it is not today. */
    private static function momentAt(string $at, string $today): string
    {
        $at = Carbon::parse($at);

        return self::dayBefore($at, $today).$at->format('g:i A');
    }

    /** "yesterday " or "27 Nov " before a time that is not today; nothing before one that is. */
    private static function dayBefore(Carbon $at, string $today): string
    {
        $day = $at->toDateString();
        if ($day === $today) {
            return '';
        }

        return $day === Carbon::parse($today)->subDay()->toDateString() ? 'yesterday ' : $at->format('j M').' ';
    }

    /** The day's accounts, the staff office, and the person's own attendance. */
    private static function office(User $user): array
    {
        $items = [];

        if ($user->allows('canCloseDay')) {
            // A day on which money moved and whose accounts were never closed.
            $busy = collect(Bill::where('created_at', '>=', today()->subDays(7))->where('created_at', '<', today())->pluck('created_at')->map->toDateString())
                ->merge(PharmacySale::where('sold_at', '>=', today()->subDays(7))->where('sold_at', '<', today())->pluck('sold_at')->map->toDateString())->unique();
            $closed = DayClose::whereNull('reopened_at')->whereDate('day', '>=', today()->subDays(7))->get(['day'])->map(fn (DayClose $c) => $c->day->toDateString());
            $items[] = self::item('day_close', 'Days not closed', 'Count the cash and close each day, so its bills and money cannot be changed afterwards.', '/reports?tab=close',
                $busy->diff($closed)->sort()->values()->map(fn (string $day) => ['text' => Carbon::parse($day)->format('l, j M'), 'detail' => 'Accounts still open', 'to' => '/reports?tab=close&day='.$day]));
        }

        if ($user->allows('wf:leave:view')) {
            $leave = Access::narrow(LeaveRequest::query(), $user, 'wf:leave:view')->where('status', 'pending')->with('employee:id,name')->orderBy('from_date')->get();
            $items[] = self::item('leave', 'Leave requests to decide', 'Staff are waiting to hear.', '/workforce/leave',
                $leave->map(fn (LeaveRequest $l) => ['text' => $l->employee?->name ?? 'Staff', 'detail' => Carbon::parse($l->from_date)->format('j M').' to '.Carbon::parse($l->to_date)->format('j M'), 'to' => '/workforce/leave?request='.$l->id]), true);
        }
        if ($user->allows('wf:attendance:view')) {
            $items[] = self::item('corrections', 'Attendance corrections to decide', 'Staff have asked for a day’s attendance to be put right.', '/workforce/attendance', [], false,
                Access::narrow(AttendanceCorrection::query(), $user, 'wf:attendance:view')->where('status', 'pending')->count());
        }
        if ($user->allows('wf:expenses:approve') && $user->allows('canRecordExpenses')) {
            $expenses = Expense::whereNull('cancelled_at')->whereIn('status', ['submitted', 'approved'])->orderBy('id')->get(['id', 'status', 'description', 'paid_to', 'amount']);
            $line = fn (string $show) => fn (Expense $e) => ['text' => $e->description ?: ($e->paid_to ?: 'Expense'), 'detail' => self::rupees((float) $e->amount), 'to' => '/expenses?show='.$show.'&expense='.$e->id];
            // The expenses list showing only those waiting for this step.
            $items[] = self::item('expenses_approve', 'Expenses to approve', 'Handed in, and waiting for a yes or a no.', '/expenses?show=waiting', $expenses->where('status', 'submitted')->map($line('waiting')));
            $items[] = self::item('expenses_pay', 'Approved expenses to pay', 'Approved, and the money has not been paid out yet.', '/expenses?show=to_pay', $expenses->where('status', 'approved')->map($line('to_pay')));
        }
        if ($user->allows('canPayConsultants')) {
            $items[] = self::consultants();
        }
        if ($user->allows('wf:payroll:view')) {
            $items = [...$items, ...self::payroll($user)];
        }

        // The person's own attendance, where the hospital has people mark themselves in.
        if ($user->allows('wf:self:view') && (Settings::get('attendance')['self_check_in'] ?? false)) {
            $employee = Employee::query()->where('user_id', $user->id)->first();
            if ($employee && $employee->isRegular() && ! Attendance::query()->where('employee_id', $employee->id)->whereDate('work_date', today())->exists()) {
                $items[] = self::item('check_in', 'You have not checked in today', 'Mark your attendance for today.', '/workforce/me', [['text' => 'Check in', 'detail' => today()->format('l, j M'), 'to' => '/workforce/me']], true);
            }
        }

        if ($user->role === Role::Admin && ($alert = DatabaseBackup::alert())) {
            $items[] = self::item('backup', 'Backups need attention', $alert, '/admin?tab=backups', [], true, 1);
        }

        return $items;
    }

    /**
     * Consultants whose fees for one of the last few finished months are not all paid: one line for each doctor and
     * month. The month still running is left out, as it is still being earned. Names and months only; what is owed is
     * on the Consultants page. Working a month out takes many sums, so the answer is kept for up to an hour, and is
     * worked out afresh on a new day and as soon as a payment or a ward visit is written down, changed or taken back.
     * It is kept in one place that each fresh answer writes over, so nothing old is left lying in the cache.
     */
    private static function consultants(): array
    {
        $latest = fn (string $model) => $model::query()->toBase()->selectRaw('max(id) as id, max(updated_at) as at')->first();
        [$paid, $visit] = [$latest(ConsultantPayment::class), $latest(ConsultantVisit::class)];
        $version = today()->toDateString().".{$paid?->id}.{$visit?->id}.".md5($paid?->at.'|'.$visit?->at);

        $kept = Cache::get('todo.consultants');
        if (is_array($kept) && ($kept['version'] ?? null) === $version && is_array($kept['rows'] ?? null)) {
            $rows = $kept['rows'];
        } else {
            $rows = collect(range(self::CONSULTANT_MONTHS, 1))->flatMap(function (int $back) {
                // From the first of the month, so the 31st never slips a month.
                $month = today()->startOfMonth()->subMonths($back);

                return ConsultantFees::month($month->format('Y-m'))->filter(fn (array $r) => $r['due'] >= 0.01)->map(fn (array $r) => [
                    'text' => $r['doctor'],
                    'detail' => $month->format('F Y').' · '.($r['paid'] > 0 ? 'part paid' : 'nothing paid yet').($r['visits'] > 0 ? ' · '.$r['visits'].($r['visits'] === 1 ? ' ward visit' : ' ward visits') : ''),
                    'to' => '/workforce/consultants?month='.$month->format('Y-m').'&doctor='.$r['doctor_id'],
                ]);
            })->values()->all();
            Cache::put('todo.consultants', ['version' => $version, 'rows' => $rows], now()->addHour());
        }

        return self::item('consultants', 'Consultants to pay', 'Their share of their own cases and their ward visit fees for a finished month, not all paid yet. The amounts are on the Consultants page.',
            // The screen itself opens on the month of the first line, with no one consultant open.
            isset($rows[0]) ? preg_replace('/&doctor=\d+$/', '', $rows[0]['to']) : '/workforce/consultants', $rows);
    }

    /**
     * Payroll runs waiting at the step this person takes them through, and finalised payrolls whose salaries are not
     * yet written down as paid. Counts and names only: what anyone is paid stays on the payroll page.
     */
    private static function payroll(User $user): array
    {
        // Each step, the permission it needs, and how it is put.
        $steps = array_filter(['draft' => ['wf:payroll:edit', 'to check'], 'reviewed' => ['wf:payroll:approve', 'to approve'], 'approved' => ['wf:payroll:finalise', 'to finalise']], fn (array $step) => $user->allows($step[0]));
        $runs = $steps === [] ? collect() : PayrollRun::query()->select(['id', 'period', 'label', 'status', 'created_by', 'reviewed_by'])->withCount('payslips')
            ->whereIn('status', array_keys($steps))->orderBy('period')->orderBy('id')->get()
            // As the payroll page has it: approved by someone other than whoever prepared or reviewed it, unless an admin.
            ->reject(fn (PayrollRun $r) => $r->status === 'reviewed' && $user->role !== Role::Admin && in_array((int) $user->id, [(int) $r->created_by, (int) $r->reviewed_by], true));
        $name = fn (PayrollRun $r) => Period::name($r->period).' payroll'.($r->label ? ' · '.$r->label : '');
        $items = [self::item('payroll', 'Payroll waiting for you', 'At the step you take it through: a draft to check, a reviewed one to approve, an approved one to finalise.', '/workforce/payroll',
            $runs->map(fn (PayrollRun $r) => ['text' => $name($r), 'detail' => $r->payslips_count.' staff · '.$steps[$r->status][1], 'to' => '/workforce/payroll?run='.$r->id]))];

        if ($user->allows('wf:payroll:approve')) {
            // A payslip held back on purpose is not waiting to be paid; only those still marked unpaid are.
            $unpaid = Payslip::query()->where('payment_status', 'unpaid')->whereNotNull('live_period')->whereHas('run', fn ($q) => $q->whereIn('status', ['finalised', 'paid']))
                ->selectRaw('run_id, count(*) as slips')->groupBy('run_id')->pluck('slips', 'run_id');
            $items[] = self::item('salaries_unpaid', 'Salaries not marked paid', 'The payroll is finalised. Write each payslip down as paid once the money has gone.', '/workforce/payroll',
                PayrollRun::query()->whereIn('id', $unpaid->keys())->orderBy('period')->orderBy('id')->get(['id', 'period', 'label'])->map(fn (PayrollRun $r) => [
                    'text' => $name($r), 'detail' => $unpaid[$r->id].((int) $unpaid[$r->id] === 1 ? ' payslip' : ' payslips').' not marked paid', 'to' => '/workforce/payroll?run='.$r->id,
                ]), false, (int) $unpaid->sum());
        }

        return $items;
    }
}
