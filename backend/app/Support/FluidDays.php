<?php

namespace App\Support;

use App\Models\Admission;
use App\Models\AdmissionDose;
use App\Models\AdmissionFluid;
use Carbon\CarbonImmutable;
use Carbon\CarbonInterface;
use DateTimeInterface;
use Illuminate\Support\Facades\DB;

/**
 * A stay's fluid days, 8 AM to 8 AM (the owner, 30 Nov; fixed in this release): the one rule every reader files an
 * intake, an output, a round or a finished bottle by, so the screen, the day totals and the printed TPR sheet agree.
 *
 * A day is (start, next start]: an entry at exactly 8:00 AM closes the day ending then, as the night nurse empties the
 * bags at 8 AM and writes the 24-hour total under that row. The first day is [admission, the first start after it],
 * so a 2:00 AM admission has a short first day, "29 Nov, 2:00 AM to 8:00 AM", and two days may share a date (each is
 * keyed by its end, and sent with its own from). The first day also holds anything timed before the admission, and
 * on a closed case the last day (the one the discharge falls in) holds everything after it: such rows are marked
 * "after the discharge time", never dropped. Times are read to the minute, by the server's clock, in PHP; never by a
 * clock in SQL. Only days that hold something are listed.
 */
final class FluidDays
{
    /** The headings of the four columns of the booklet's intake and output, as the TPR chart's columns say what they hold. */
    public const COLUMNS = [
        ['key' => 'iv', 'label' => 'IV'],
        ['key' => 'oral_rt', 'label' => 'Oral / RT'],
        ['key' => 'output', 'label' => 'Urine'],
        ['key' => 'others', 'label' => 'Other output'],
    ];

    /** The end of the first day: the first start after the admission. */
    private string $firstEnd;

    /** The end of the last day on a closed case: the day the discharge falls in. Null while admitted. */
    private ?string $lastEnd;

    /** @var array<string, string> */
    private array $nextDates = [];

    /** @var array<string, string> */
    private array $previousDates = [];

    /**
     * @param  string  $admitted  the admission, to the minute
     * @param  string|null  $discharged  the discharge on a closed case, to the minute; null while admitted
     * @param  string  $now  the server's now, to the minute
     * @param  string  $start  the fluid day's start, HH:mm
     */
    private function __construct(
        private readonly string $admitted,
        private readonly ?string $discharged,
        private readonly string $now,
        private readonly string $start,
    ) {
        $this->firstEnd = $this->boundary($admitted, true);
        $this->lastEnd = $discharged === null ? null : max($this->firstEnd, $this->boundary($discharged, false));
    }

    /** The fluid days of this stay, as they stand now. */
    public static function of(Admission $admission, CarbonInterface $now, ?array $settings = null): self
    {
        $start = NursingTimes::fluidDayStart($settings ?? NursingTimes::settings());
        $minute = self::minute($now);
        $admitted = $admission->admitted_at ? self::minute($admission->admitted_at) : $minute;
        $closed = $admission->status !== 'admitted' && $admission->discharged_at !== null;

        return new self($admitted, $closed ? self::minute($admission->discharged_at) : null, $minute, $start);
    }

    /** "YYYY-MM-DD HH:mm" of a time as stored ("…:30", "…T…") or a date-time: read to the minute. */
    public static function minute(string|DateTimeInterface $at): string
    {
        if ($at instanceof DateTimeInterface) {
            return CarbonImmutable::instance($at)->format('Y-m-d H:i');
        }

        return str_replace('T', ' ', substr($at, 0, 16));
    }

    /** The day's start, HH:mm. */
    public function start(): string
    {
        return $this->start;
    }

    public function isClosed(): bool
    {
        return $this->discharged !== null;
    }

    /** A time later than the discharge time, on a closed case. */
    public function afterDischarge(string $minute): bool
    {
        return $this->discharged !== null && $minute > $this->discharged;
    }

    /** The day an entry timed then is filed in, by the end of that day ("YYYY-MM-DD 08:00"): its key. */
    public function keyOf(string|DateTimeInterface $at): string
    {
        $key = $this->boundary(self::minute($at), false);
        if ($key < $this->firstEnd) {
            $key = $this->firstEnd;
        }
        if ($this->lastEnd !== null && $key > $this->lastEnd) {
            $key = $this->lastEnd;
        }

        return $key;
    }

    /**
     * The day ending at $key: its date (the date it starts on, kept inside the stay), when it runs from, the label of
     * its end (the next start; the discharge; or, for the day still running, the latest entry so far), and whether it
     * is a whole 24 hours.
     *
     * @return array{date: string, from: string, to: string, whole: bool}
     */
    public function frame(string $key, ?string $latest = null): array
    {
        $full = $this->previousDate(substr($key, 0, 10)).' '.$this->start;
        $from = $key === $this->firstEnd ? $this->admitted : $full;
        $limit = $this->discharged ?? $this->now;
        if ($this->discharged !== null && $key === $this->lastEnd) {
            // The day the patient left: it ends at the discharge (and holds what was timed after it).
            $to = $this->discharged;
        } elseif ($key > $limit) {
            // The day still running: so far, to its latest entry.
            $to = $latest ?? $this->now;
        } else {
            $to = $key;
        }

        return ['date' => substr($from, 0, 10), 'from' => $from, 'to' => $to, 'whole' => $from === $full && $key <= $limit];
    }

    /** The day of the stay holding now (while admitted) or the discharge: the day the chart shows first. */
    public function lastKey(): string
    {
        return $this->lastEnd ?? $this->keyOf($this->now);
    }

    /** The date of the day before the last one (or of the last, when it is the first): what "the last two fluid days" reads from. */
    public function lastTwoFrom(): string
    {
        $last = $this->lastKey();
        if ($last === $this->firstEnd) {
            return $this->frame($last)['date'];
        }

        return $this->frame($this->previousDate(substr($last, 0, 10)).' '.$this->start)['date'];
    }

    /** Whether the day ending at $key is one of the days from..to, by their dates (two days may share one). */
    public function within(string $key, ?string $from, ?string $to): bool
    {
        $date = $this->frame($key)['date'];

        return ($from === null || $date >= $from) && ($to === null || $date <= $to);
    }

    /**
     * A time window that holds every entry of the days from..to, a little wider than they are (each entry is then
     * filed by keyOf()): the start of the first day asked for, and a minute after the end of the last, each left out
     * where the first or the last day of the stay is asked for, since those hold what is timed before or after them.
     *
     * @return array{0: string|null, 1: string|null}
     */
    public function window(?string $from, ?string $to): array
    {
        $low = $from === null || $from <= $this->frame($this->firstEnd)['date'] ? null : $from.' '.$this->start;
        $high = $to === null || $to >= $this->frame($this->lastKey())['date'] ? null : $this->nextDate($to).' '.self::addMinute($this->start);

        return [$low, $high];
    }

    /**
     * The totals of some entries of intake and output, by the booklet's columns: IV, Oral / RT and the rest of the
     * intake ("Other", or a kind an older page wrote), all taken in; urine, the other output, all passed out; and the
     * balance. Every entry counts on its own side, whatever its kind.
     *
     * @param  iterable<object|array<string, mixed>>  $entries  each with direction, kind and amount_ml
     * @return array{iv: int, oral_rt: int, other_in: int, intake: int, output: int, others: int, out: int, balance: int}
     */
    public static function totals(iterable $entries): array
    {
        $sum = ['iv' => 0, 'oral_rt' => 0, 'other_in' => 0, 'output' => 0, 'others' => 0, 'other_out' => 0];
        foreach ($entries as $entry) {
            $entry = (object) $entry;
            $amount = (int) $entry->amount_ml;
            $column = AdmissionFluid::columnOf((string) $entry->direction, (string) $entry->kind);
            if ($column !== null) {
                $sum[$column] += $amount;
            } elseif ($entry->direction === 'in') {
                $sum['other_in'] += $amount;
            } else {
                $sum['other_out'] += $amount;
            }
        }
        $intake = $sum['iv'] + $sum['oral_rt'] + $sum['other_in'];
        $out = $sum['output'] + $sum['others'] + $sum['other_out'];

        return ['iv' => $sum['iv'], 'oral_rt' => $sum['oral_rt'], 'other_in' => $sum['other_in'], 'intake' => $intake, 'output' => $sum['output'], 'others' => $sum['others'], 'out' => $out, 'balance' => $intake - $out];
    }

    /**
     * The stay's bottles: every start of an order given as an infusion (the one rule for which doses are bottles,
     * AdmissionDose::scopeInfusionStarts), with its end, the volume that went in, whether it was added to the intake,
     * and whether it is still running by the one rule for a running bottle of the stay (AdmissionDose::scopeRunning).
     * Read on its own and guarded: a database not yet given the IV chart's columns has none.
     *
     * @return list<array{dose_id: int, order_id: int, title: string, started_at: string, ended_at: string|null, volume_ml: int|null, added: bool, running: bool}>
     */
    public static function bottles(Admission $admission): array
    {
        return DoseSlots::safely(function () use ($admission) {
            $running = array_flip(AdmissionDose::query()->running()->ofStay($admission->id)->pluck('id')->map(fn ($id) => (int) $id)->all());

            return AdmissionDose::query()->infusionStarts()->ofStay($admission->id)
                ->with(['order:id,title', 'intake:id,admission_dose_id'])
                ->orderBy('given_at')->orderBy('id')
                ->get(['id', 'admission_order_id', 'given_at', 'ended_at', 'volume_ml'])
                ->map(fn (AdmissionDose $dose) => [
                    'dose_id' => (int) $dose->id, 'order_id' => (int) $dose->admission_order_id, 'title' => (string) ($dose->order?->title ?? 'IV fluid'),
                    'started_at' => self::minute($dose->given_at), 'ended_at' => $dose->ended_at ? self::minute($dose->ended_at) : null,
                    'volume_ml' => $dose->volume_ml === null ? null : (int) $dose->volume_ml, 'added' => $dose->intake !== null,
                    'running' => isset($running[(int) $dose->id]),
                ])->values()->all();
        }, []);
    }

    /**
     * The keys of the days a finished bottle left something out of: ended with no intake entry, or with no volume.
     *
     * @param  list<array<string, mixed>>  $bottles
     * @return list<string>
     */
    public function keysLeftOut(array $bottles): array
    {
        $keys = [];
        foreach ($bottles as $bottle) {
            if (! $bottle['running'] && $bottle['ended_at'] !== null && ! $bottle['added']) {
                $keys[] = $this->keyOf($bottle['ended_at']);
            }
        }

        return array_values(array_unique($keys));
    }

    /**
     * What the day ending at $key leaves out of its intake (said under its total): bottles finished in it and not added
     * to the intake, or finished with no volume; and bottles still running at its end, which count on the day they
     * finish ("bottle running since 6:30 AM, counted when finished": the owner, 30 Nov). Never split, never worked out
     * from a rate. A bottle running at a day's end that has finished since says when (`ended_at`) and whether its volume
     * went on the intake (`added`), so a day read later never calls it running.
     *
     * @param  list<array<string, mixed>>  $bottles
     * @return list<array{dose_id: int, order_id: int, title: string, why: string, at: string, volume_ml: int|null, ended_at?: string|null, added?: bool}>
     */
    public function notCounted(string $key, array $bottles): array
    {
        $out = [];
        foreach ($bottles as $bottle) {
            $ended = $bottle['running'] ? null : $bottle['ended_at'];
            $line = ['dose_id' => $bottle['dose_id'], 'order_id' => $bottle['order_id'], 'title' => $bottle['title']];
            if ($ended !== null && ! $bottle['added'] && $this->keyOf($ended) === $key) {
                $out[] = $line + ['why' => $bottle['volume_ml'] === null ? 'no_volume' : 'not_added', 'at' => $ended, 'volume_ml' => $bottle['volume_ml']];
            } elseif ($bottle['started_at'] < $key && ($bottle['running'] || ($ended !== null && $this->keyOf($ended) > $key))) {
                $out[] = $line + ['why' => 'running', 'at' => $bottle['started_at'], 'volume_ml' => $bottle['volume_ml'], 'ended_at' => $ended, 'added' => (bool) $bottle['added']];
            }
        }

        return $out;
    }

    /**
     * The stay's intake and output a line a fluid day, newest first, for the whole stay: read uncapped, only the
     * columns the totals need, and filed in PHP. The keys of the one-line-a-day answer are kept (date, in, out,
     * balance), and each day says when it runs and what its intake leaves out. The chart's own answer passes the fluid
     * days and the bottles it has already read.
     *
     * @param  list<array<string, mixed>>|null  $bottles  self::bottles()
     * @return list<array<string, mixed>>
     */
    public static function lines(Admission $admission, CarbonInterface $now, ?self $days = null, ?array $bottles = null): array
    {
        $days ??= self::of($admission, $now);
        $byDay = [];
        $latest = [];
        foreach (DB::table('admission_fluids')->where('admission_id', $admission->id)->get(['recorded_at', 'direction', 'kind', 'amount_ml']) as $entry) {
            $at = self::minute((string) $entry->recorded_at);
            $key = $days->keyOf($at);
            $byDay[$key][] = $entry;
            $latest[$key] = max($latest[$key] ?? $at, $at);
        }
        $bottles ??= self::bottles($admission);
        foreach ($days->keysLeftOut($bottles) as $key) {
            $byDay[$key] ??= [];
        }
        krsort($byDay, SORT_STRING);

        $lines = [];
        foreach ($byDay as $key => $entries) {
            $frame = $days->frame((string) $key, $latest[$key] ?? null);
            $totals = self::totals($entries);
            $lines[] = [
                'date' => $frame['date'], 'in' => $totals['intake'], 'out' => $totals['out'], 'balance' => $totals['balance'],
                'from' => $frame['from'], 'to' => $frame['to'], 'whole' => $frame['whole'],
                'iv' => $totals['iv'], 'oral_rt' => $totals['oral_rt'], 'other_in' => $totals['other_in'], 'output' => $totals['output'], 'others' => $totals['others'],
                'not_counted' => $days->notCounted((string) $key, $bottles),
            ];
        }

        return $lines;
    }

    /**
     * The fluid days' boundary at or after a minute (the day it closes), or strictly after it: "YYYY-MM-DD HH:mm".
     */
    private function boundary(string $minute, bool $strict): string
    {
        $date = substr($minute, 0, 10);
        $time = substr($minute, 11, 5);

        return ($strict ? $time < $this->start : $time <= $this->start) ? $date.' '.$this->start : $this->nextDate($date).' '.$this->start;
    }

    private function nextDate(string $date): string
    {
        return $this->nextDates[$date] ??= CarbonImmutable::createFromFormat('!Y-m-d', $date)->addDay()->format('Y-m-d');
    }

    private function previousDate(string $date): string
    {
        return $this->previousDates[$date] ??= CarbonImmutable::createFromFormat('!Y-m-d', $date)->subDay()->format('Y-m-d');
    }

    /** HH:mm one minute later (within the day: the fluid day never starts at 23:59). */
    private static function addMinute(string $time): string
    {
        [$hours, $minutes] = array_map('intval', explode(':', $time));
        $total = min($hours * 60 + $minutes + 1, 23 * 60 + 59);

        return sprintf('%02d:%02d', intdiv($total, 60), $total % 60);
    }
}
